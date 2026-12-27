import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { len, stockValues } from './library.fixture'
import { Stock, stockGeometry, suggestedForm } from './stock'
import { StockInputDtoSchema, stockFromInput, StockValuesDtoSchema } from './stock.dto'

const load = (raw: unknown) =>
  parseWith(StockValuesDtoSchema, raw, 'test').andThen((dto) => Stock.fromDTO(dto))

describe('Stock', () => {
  it('round-trips a block through its DTO', () => {
    const s = expectOk(load(stockValues()))
    expect(s.kind).toBe('stock')
    expect(s.length.canonical).toBe(100)
    expect(s.thickness.tolerance.isSome()).toBe(true)
    expect(s.notes.isNone()).toBe(true)
    expect(s.toDTO()).toEqual(stockValues())
  })

  it('keeps notes', () => {
    const s = expectOk(load({ ...stockValues(), notes: 'shelf 3' }))
    expect(s.notes.unwrap()).toBe('shelf 3')
    expect(s.toDTO().notes).toBe('shelf 3')
  })

  it('reports every non-positive dimension at once', () => {
    const e = expectErrCode(
      load({ ...stockValues(), length: len('0'), width: len('-5'), thickness: len('0') }),
      'model.invariant',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([
      ['length', 'positive'],
      ['width', 'positive'],
      ['thickness', 'positive'],
    ])
  })

  it('rejects a quantity of the wrong kind at the shape level', () => {
    const angle = { ...len('1'), kind: 'angle', defaultUnit: 'deg' }
    expectErrCode(load({ ...stockValues(), length: angle }), 'input.malformed')
  })

  it('rejects an unknown material class, empty names and long notes', () => {
    const e = expectErrCode(
      load({
        ...stockValues(),
        name: '',
        notes: 'x'.repeat(4001),
        material: { name: '', class: 'wood' },
      }),
      'input.malformed',
    )
    expect(e.issues.map((i) => i.path.join('.')).sort()).toEqual([
      'material.class',
      'material.name',
      'name',
      'notes',
    ])
  })

  it('create() checks the same rules as the schema', () => {
    const s = expectOk(load(stockValues()))
    const e = expectErrCode(
      s.with({ name: 'x'.repeat(121), material: { name: '', class: 'aluminum' } }),
      'model.invariant',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([
      ['name', 'length'],
      ['material.name', 'length'],
    ])
  })

  it('with() returns a new valid model and leaves the old one unchanged', () => {
    const s = expectOk(load(stockValues()))
    expect(expectOk(s.with({ name: 'Other' })).name).toBe('Other')
    expect(s.name).toBe('Alu plate 6061')
    expect(Object.isFrozen(s)).toBe(true)
  })
})

describe('round bar (DF1532)', () => {
  const { width: _w, thickness: _t, ...rest } = stockValues()
  const bar = { ...rest, shape: 'roundBar', length: len('100'), diameter: len('50'), axis: 'x' }

  it('round-trips; its box is the diameter in Y and Z, not stored', () => {
    const s = expectOk(load(bar))
    expect([s.length, s.width, s.thickness].map((q) => q.canonical)).toEqual([100, 50, 50])
    expect(s.toDTO()).toEqual(bar)
    expect(stockGeometry(s)).toEqual({ length: 100, width: 50, thickness: 50, shape: 'roundBar' })
    // a block says no shape, so its keys and programs stay what they were
    expect(stockGeometry(expectOk(load(stockValues())))).not.toHaveProperty('shape')
  })

  it('refuses a diameter of nothing and a form of another shape', () => {
    const issues = (raw: object) =>
      expectErrCode(load(raw), 'model.invariant').issues.map((i) => [i.path.join('.'), i.rule])
    expect(issues({ ...bar, diameter: len('0') })).toEqual([['diameter', 'positive']])
    expect(issues({ ...bar, form: 'plate' })).toEqual([['form', 'notForShape']])
    expect(expectOk(load({ ...bar, form: 'offcut' })).toDTO()).toMatchObject({ form: 'offcut' })
  })

  it('takes only the sizes of its shape as input', () => {
    const input = parseWith(StockInputDtoSchema, { ...bar, axis: undefined }, 't')
    expect(expectOk(input.andThen((v) => stockFromInput({ ...v })))).toEqual(bar)
    const rules = (raw: object) =>
      expectErrCode(
        parseWith(StockInputDtoSchema, raw, 't').andThen((v) => stockFromInput(v)),
        'model.invariant',
      ).issues.map((i) => [i.path.join('.'), i.rule])
    expect(rules({ ...bar, axis: undefined, width: len('50') })).toEqual([['width', 'notForShape']])
    expect(rules({ ...stockValues(), diameter: len('50') })).toEqual([['diameter', 'notForShape']])
    expect(rules({ ...rest, shape: 'roundBar' })).toEqual([['diameter', 'required']])
  })
})

describe('form (DF1531)', () => {
  it('is kept as picked; absent stays absent', () => {
    expect(expectOk(load({ ...stockValues(), form: 'offcut' })).toDTO().form).toBe('offcut')
    expect(expectOk(load(stockValues())).toDTO()).not.toHaveProperty('form')
    // DF1532: a form that does not fit the shape
    expectErrCode(load({ ...stockValues(), form: 'roundBar' }), 'model.invariant')
  })

  it.each([
    [[600, 400, 18], 'sheetGood', 'sheet'],
    [[600, 60, 18], 'sheetGood', 'strip'],
    [[300, 200, 5], 'aluminum', 'sheet'],
    [[300, 200, 6], 'aluminum', 'plate'],
    [[10, 200, 300], 'aluminum', 'plate'], // the way it lies does not matter
    [[500, 40, 10], 'aluminum', 'flatBar'],
    [[500, 40, 2], 'brass', 'strip'],
    [[500, 60, 20], 'hardwood', 'strip'],
    [[500, 20, 20], 'aluminum', 'block'],
    [[100, 60, 40], 'steel', 'block'],
  ] as const)('suggests for %j of %s: %s', (sizes, material, form) => {
    expect(suggestedForm(sizes, material)).toBe(form)
  })
})
