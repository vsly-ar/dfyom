// design.reference.import { asGroup } (DF1286): the bodies of a layout keep their places to each
// other, at any height, turned, scaled, on a framed part, and through "Update from file".
// Spec: docs/modes/import.md#bodies-kept-together-df1286
import { describe, expect, it } from 'vitest'
import { boxesStep, type StepBox } from '../import/step/step.testing'
import { testStock } from './design.fixture'
import { placedBox } from './reference'
import type { ReferenceDTO } from './reference.dto'
import { stepSetup, type StepImported, type StepSetup } from './reference-step.testing'

const LAYOUT = '/models/layout.step'
const REVISED = '/models/revised.step'

/** Three plates far from the file's origin; the ledge is raised and lower than the lid's top. */
const lid: StepBox = { name: 'Lid', min: [500, 200, 5], size: [40, 30, 12] }
const ledge: StepBox = { name: 'Ledge', min: [545, 205, 8], size: [20, 10, 4] }
const foot: StepBox = { name: 'Foot', min: [500, 235, 2], size: [10, 20, 6] }
// common box: 500…565, 200…255, 2…17 = 65 × 55 × 15

type Args = Record<string, unknown>
type Row = readonly [min: number[], max: number[]]

const setup = (boxes: StepBox[] = [lid, ledge, foot], revised: StepBox[] = []) =>
  stepSetup({
    stock: { ...testStock(), length: '200', width: '100' },
    extra: {
      [LAYOUT]: boxesStep(boxes),
      ...(revised.length === 0 ? {} : { [REVISED]: boxesStep(revised) }),
    },
  })

const load = async (s: StepSetup, args: Args = {}) =>
  (await s.run('design.reference.import', {
    partId: s.partId,
    path: LAYOUT,
    asGroup: true,
    ...args,
  })) as StepImported & { stock: object; placed: object }

const placed = (s: StepSetup): Record<string, Row> =>
  Object.fromEntries(
    Object.values(s.d.doc.references as Record<string, ReferenceDTO>).map((r) => {
      const mm = (q: { source: string }) => parseFloat(q.source)
      const b = placedBox(r.asset.bounds, {
        sourceUnit: r.sourceUnit,
        scale: parseFloat(r.scale.source),
        rotation: { x: mm(r.rotation.x), y: mm(r.rotation.y), z: mm(r.rotation.z) },
        position: { x: mm(r.position.x), y: mm(r.position.y), z: mm(r.position.z) },
      })
      return [r.step!.body, [Object.values(b.min), Object.values(b.max)] as Row]
    }),
  )

const near = (actual: Record<string, Row>, expected: Record<string, Row>) => {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort())
  for (const [name, rows] of Object.entries(expected))
    for (const [k, row] of rows.entries())
      for (const [i, v] of row.entries())
        expect(actual[name]![k]![i], `${name} ${k === 0 ? 'min' : 'max'} ${'xyz'[i]}`).toBeCloseTo(
          v,
          2,
        )
}

/** Centred in X and Y on 200 × 100, the highest top (the lid's) at the stock top. */
const CENTRED: Record<string, Row> = {
  Lid: [
    [67.5, 22.5, -12],
    [107.5, 52.5, 0],
  ],
  Ledge: [
    [112.5, 27.5, -9],
    [132.5, 37.5, -5],
  ],
  Foot: [
    [67.5, 57.5, -15],
    [77.5, 77.5, -9],
  ],
}

describe('design.reference.import { asGroup }', () => {
  it('fits the bodies as one: places and heights as in the file; one undo step', async () => {
    const s = await setup()
    const before = s.d.doc
    const r = await load(s)
    expect(r.referenceIds).toHaveLength(3)
    expect(r.warnings).toEqual([])
    near(placed(s), CENTRED)
    expect(r.bodies!.map((b) => (b as { min?: number[] }).min)).toEqual([
      [500, 200, 5],
      [545, 205, 8],
      [500, 235, 2],
    ])
    for (const ref of Object.values(s.d.doc.references as Record<string, ReferenceDTO>))
      expect(ref.source?.options).toEqual({ asGroup: true })
    await s.undo()
    expect(s.d.doc.references).toEqual(before.references)
  })

  it('without it each body is centred on its own, as before', async () => {
    const s = await setup()
    await load(s, { asGroup: undefined })
    const p = placed(s)
    for (const [min, max] of Object.values(p)) {
      expect((min[0]! + max[0]!) / 2).toBeCloseTo(100, 2)
      expect((min[1]! + max[1]!) / 2).toBeCloseTo(50, 2)
      expect(max[2]).toBeCloseTo(0, 2)
    }
  })

  it('only the chosen bodies count; one body lands as without the option', async () => {
    const s = await setup()
    await load(s, {
      bodies: ['Lid', 'Ledge'],
      fit: { anchor: { u: 'min', v: 'min' }, z: 'bottom' },
    })
    near(placed(s), {
      Lid: [
        [0, 0, -20],
        [40, 30, -8],
      ],
      Ledge: [
        [45, 5, -17],
        [65, 15, -13],
      ],
    })
    const one = await setup([ledge])
    await load(one)
    const alone = await setup([ledge])
    await load(alone, { asGroup: undefined })
    expect(placed(one)).toEqual(placed(alone))
  })

  it('turns and scales the group as a whole', async () => {
    const s = await setup()
    // a quarter turn: file x → stock y, file y → −x; the box is 55 × 65
    await load(s, { turnZ: 90, fit: { anchor: { u: 'min', v: 'min' } } })
    near(placed(s), {
      Lid: [
        [25, 0, -12],
        [55, 40, 0],
      ],
      Ledge: [
        [40, 45, -9],
        [50, 65, -5],
      ],
      Foot: [
        [0, 0, -15],
        [20, 10, -9],
      ],
    })
    const over = await setup()
    // turned over: the foot's underside (the file's lowest) is now the highest
    await load(over, { orientation: '-z' })
    const p = placed(over)
    expect(p['Foot']![1][2]).toBeCloseTo(0, 2)
    expect(p['Lid']![1][2]).toBeCloseTo(-3, 2)
    expect(p['Ledge']![1][2]).toBeCloseTo(-6, 2)
    const big = await setup()
    // 65 → 200 along X: one scale for all, the gap lid–ledge (5) with it
    await load(big, { fit: { scaleTo: ['x'] } })
    const q = placed(big)
    const k = 200 / 65
    expect(q['Ledge']![0][0]! - q['Lid']![1][0]!).toBeCloseTo(5 * k, 2)
    expect(q['Lid']![0][0]).toBeCloseTo(0, 2)
    expect(q['Ledge']![1][0]).toBeCloseTo(200, 1)
  })

  it('on a framed part the group is centred on the part frame', async () => {
    const s = await setup()
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['100', '80'], at: ['20', '10'] },
    })
    await load(s)
    // the frame's centre is (70, 50), the stock's (100, 50)
    near(
      placed(s),
      Object.fromEntries(
        Object.entries(CENTRED).map(([n, rows]) => [
          n,
          rows.map(([x, y, z]) => [x! - 30, y!, z!]) as unknown as Row,
        ]),
      ),
    )
  })

  it("sizeStock: the stock holds the group's box, the lowest body on its bottom", async () => {
    const s = await setup()
    const r = await load(s, { sizeStock: true, fit: { margin: '5' } })
    expect(r.stock).toEqual({ length: 75, width: 65, thickness: 15 })
    expect(r.warnings).toEqual([])
    const p = placed(s)
    expect(p['Lid']![0]).toEqual([5, 5, -12])
    expect(p['Foot']![0][2]).toBeCloseTo(-15, 2)
  })

  it('is refused with new parts, with lay flat and for an STL', async () => {
    const s = await setup()
    const refuse = async (args: Args) =>
      (
        await s.fail(
          'design.reference.import',
          { partId: s.partId, path: LAYOUT, asGroup: true, ...args },
          'input.malformed',
        )
      ).issues[0]
    expect(await refuse({ asParts: true })).toMatchObject({
      path: ['asGroup'],
      rule: 'notWithAsParts',
    })
    expect(await refuse({ orientation: 'layFlat' })).toMatchObject({
      path: ['asGroup'],
      rule: 'notWithLayFlat',
    })
    expect(await refuse({ path: '/models/x.stl' })).toMatchObject({
      path: ['asGroup'],
      rule: 'stepOnly',
    })
    expect(s.d.doc.references).toEqual({})
    expect(s.work.size).toBe(0)
  })
})

describe('update from file of a group', () => {
  // the lid grows 6 mm to −X and 2 mm down, the ledge moves 7 mm along X and 1 mm up
  const lid2: StepBox = { name: 'Lid', min: [494, 200, 3], size: [46, 30, 14] }
  const ledge2: StepBox = { name: 'Ledge', min: [552, 205, 9], size: [20, 10, 4] }

  const update = async (s: StepSetup, body: string) => {
    const refs = Object.values(s.d.doc.references as Record<string, ReferenceDTO>)
    return (await s.run('design.reference.import', {
      partId: s.partId,
      path: REVISED,
      update: { referenceId: refs.find((r) => r.step?.body === body)!.id },
    })) as { changed: boolean }
  }

  it('bodies move and grow as in the file, the others stay; undo brings the place back', async () => {
    const s = await setup([lid, ledge, foot], [lid2, ledge2, foot])
    await load(s)
    expect((await update(s, 'Lid')).changed).toBe(true)
    expect((await update(s, 'Ledge')).changed).toBe(true)
    expect((await update(s, 'Foot')).changed).toBe(false)
    near(placed(s), {
      Lid: [
        [61.5, 22.5, -14],
        [107.5, 52.5, 0],
      ],
      Ledge: [
        [119.5, 27.5, -8],
        [139.5, 37.5, -4],
      ],
      Foot: CENTRED['Foot']!,
    })
    // the option stays with the link, so the next update keeps the places too
    for (const r of Object.values(s.d.doc.references as Record<string, ReferenceDTO>))
      expect(r.source?.options).toEqual({ asGroup: true })
    await s.undo()
    await s.undo()
    await s.undo()
    near(placed(s), CENTRED)
  })

  it('follows a turned group', async () => {
    const s = await setup([lid, ledge], [lid2, ledge2])
    await load(s, { turnZ: 90, fit: { anchor: { u: 'min', v: 'min' } } })
    const before = placed(s)
    await update(s, 'Ledge')
    // file +X is stock +Y after the quarter turn
    near(placed(s), {
      Lid: before['Lid']!,
      Ledge: before['Ledge']!.map(([x, y, z]) => [x!, y! + 7, z! + 1]) as unknown as Row,
    })
  })

  it('keeps a move made since, and the formula of a coordinate that stays', async () => {
    const s = await setup([lid, ledge], [lid2, ledge2])
    await load(s)
    const id = Object.values(s.d.doc.references as Record<string, ReferenceDTO>).find(
      (r) => r.step?.body === 'Ledge',
    )!.id
    await s.run('design.reference.update', {
      partId: s.partId,
      referenceId: id,
      position: { x: '30', y: 'stock.top.z + 12' },
    })
    await update(s, 'Ledge')
    const ref = s.d.doc.references[id] as ReferenceDTO
    expect(ref.position.y.source).toBe('stock.top.z + 12')
    expect(parseFloat(ref.position.x.source)).toBeCloseTo(37, 3)
  })

  it('a body gone from the file is refused; the reference stays', async () => {
    const s = await setup([lid, ledge], [lid2])
    await load(s)
    const before = s.d.doc.references
    const id = Object.values(before as Record<string, ReferenceDTO>).find(
      (r) => r.step?.body === 'Ledge',
    )!.id
    const e = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: REVISED, update: { referenceId: id } },
      'input.malformed',
    )
    expect(e.issues[0]?.rule).toBe('bodyGone')
    expect(s.d.doc.references).toEqual(before)
  })
})
