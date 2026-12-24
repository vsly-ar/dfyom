// DF1405: an add item of a shape that later items take away whole.
// Spec: docs/modes/design-v0.3.md#an-item-that-is-gone-df1405
import { describe, expect, it } from 'vitest'
import type { DfmWarning } from '../geometry/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { designSetup } from './design.fixture'

const ui = uiSource()
const at = (x: number, y: number) => [`${x} mm`, `${y} mm`]
const rect = (op: string, x: number, y: number, l: number, w: number, more: object = {}) => ({
  kind: 'rectangle',
  op,
  center: at(x, y),
  length: `${l} mm`,
  width: `${w} mm`,
  cornerRadius: '0 mm',
  ...more,
})
const circle = (op: string, x: number, y: number, d: number, more: object = {}) => ({
  kind: 'circle',
  op,
  center: at(x, y),
  diameter: `${d} mm`,
  ...more,
})

const PLATE = rect('add', 0, 0, 60, 40)
const SLOT = rect('add', 40, 0, 10, 6)

type Out = { shapeId: string; warnings: DfmWarning[] }

async function setup() {
  const s = await designSetup({ services: { region2d: nodeRegion2d() } })
  const add = async (items: object[]) =>
    (await s.run('design.shape.add', { partId: s.partId, items })) as Out
  return { s, add }
}
const goneIn = (w: readonly DfmWarning[]) => w.filter((x) => x.code === 'dfm.shapeItemGone')

/** The finding's indexes, "1<2+3", of a shape of `items`; '' for none. */
async function found(items: object[]): Promise<string> {
  const { add } = await setup()
  return goneIn((await add(items)).warnings)
    .map((w) => `${w.params['index'] as number}<${(w.params['byIndexes'] as number[]).join('+')}`)
    .join()
}

describe('an item of a shape that is gone (DF1405)', () => {
  it('names both items in the result of design.shape.add, on the shape itself', async () => {
    const { add } = await setup()
    const out = await add([PLATE, SLOT, circle('subtract', 40, 0, 16)])
    const [w, ...rest] = goneIn(out.warnings)
    expect(rest).toEqual([])
    expect(w).toMatchObject({ severity: 'warning', operation: out.shapeId })
    // a parameter would hide it: no inspector field answers to a shape's item
    expect(w).not.toHaveProperty('parameter')
    expect(w!.message).toContain('item 2 (add rectangle)')
    expect(w!.message).toContain('item 3 (subtract circle)')
    expect(w!.params).toMatchObject({ index: 1, byIndexes: [2], byKinds: ['circle'], more: 0 })
  })

  it('sits on the operation that uses the shape, in the list and after an update', async () => {
    const { s, add } = await setup()
    const { shapeId } = await add([PLATE, SLOT])
    const { operationId } = (await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId, center: at(50, 30) },
      depth: '2 mm',
    })) as { operationId: string }
    const list = () =>
      goneIn(
        (
          expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
            warnings: DfmWarning[]
          }
        ).warnings,
      ).map((w) => w.operation)
    expect(list()).toEqual([])
    const update = async (items: object[]) =>
      goneIn(
        ((await s.run('design.shape.update', { partId: s.partId, shapeId, items })) as Out)
          .warnings,
      )
    expect(await update([PLATE, SLOT, circle('subtract', 40, 0, 16)])).toHaveLength(1)
    expect(list()).toEqual([operationId])
    // one item changed: the hole no longer reaches the whole slot
    const item = (await s.run('design.shape.item.update', {
      partId: s.partId,
      shapeId,
      index: 2,
      diameter: '8 mm',
    })) as Out
    expect(goneIn(item.warnings)).toEqual([])
    expect(await update([PLATE, circle('subtract', 40, 0, 16), SLOT])).toEqual([])
  })

  it.each([
    ['subtracted by the same outline', [PLATE, SLOT, { ...SLOT, op: 'subtract' }], '1<2'],
    ['outside a later intersect', [PLATE, SLOT, rect('intersect', 0, 0, 50, 30)], '1<2'],
    [
      'by two together, each a part',
      [PLATE, SLOT, rect('subtract', 36, 0, 10, 8), rect('subtract', 44, 0, 10, 8)],
      '1<2+3',
    ],
    [
      'by the one that takes all, not one that took a part before',
      [PLATE, SLOT, rect('subtract', 36, 0, 10, 8), circle('subtract', 40, 0, 16)],
      '1<3',
    ],
    [
      'with all its copies',
      [
        PLATE,
        { ...circle('add', 40, -10, 4), repeat: { kind: 'linear', count: '3', step: at(0, 10) } },
        rect('subtract', 40, 0, 8, 40),
      ],
      '1<2',
    ],
  ])('is found: %s', async (_, items, expected) => {
    expect(await found(items)).toBe(expected)
  })

  it.each([
    ['a part of it stays', [PLATE, SLOT, circle('subtract', 42, 0, 8)]],
    ['a thin rim of it stays', [PLATE, SLOT, rect('subtract', 40, 0, 9.9, 5.9)]],
    ['a hole in a plate', [PLATE, circle('subtract', 0, 0, 20)]],
    [
      'an island in a hole, added after it',
      [PLATE, circle('subtract', 0, 0, 20), circle('add', 0, 0, 8)],
    ],
    ['a ring', [circle('add', 0, 0, 30), circle('subtract', 0, 0, 29.8)]],
    ['a later item puts it back', [PLATE, SLOT, circle('subtract', 40, 0, 16), SLOT]],
    [
      'an item inside another that stays',
      [PLATE, circle('add', 0, 0, 5), circle('subtract', 20, 0, 5)],
    ],
    [
      'one of its copies stays',
      [
        PLATE,
        { ...circle('add', 40, -10, 4), repeat: { kind: 'linear', count: '3', step: at(0, 10) } },
        rect('subtract', 40, 5, 8, 20),
      ],
    ],
    ['an intersect that keeps a part', [PLATE, SLOT, rect('intersect', 10, 0, 60, 30)]],
  ])('is none: %s', async (_, items) => {
    expect(await found(items)).toBe('')
  })

  it('counts the other items that are gone', async () => {
    const { add } = await setup()
    const out = await add([PLATE, SLOT, circle('add', 40, 0, 4), circle('subtract', 40, 0, 16)])
    expect(goneIn(out.warnings).map((w) => w.params['more'])).toEqual([1])
  })
})
