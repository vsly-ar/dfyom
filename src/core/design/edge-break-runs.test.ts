// RE3: a target resolves to runs of the part's edges after every edit, and what became of an edge
// is a finding that stops nothing. One test per row of
// docs/plans/proposal-real-edges.md#storing-an-edge (stock 100 × 60 × 20).
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { chosenRuns } from '../geometry/edge-break-runs'
import { evaluatePart, evaluateStep, type PartEvaluation } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { ChamferGeometry, PartGeometryInput, Vec3 } from '../geometry/model'
import { stepInput } from '../geometry/part-at-step'
import type { SolidKernel } from '../geometry/solid-port'
import { loadPart } from './load'
import { partWarnings } from './warnings'
import {
  chamfer,
  inputOf,
  noBevelAt,
  part,
  partSetup,
  pocket,
  rect,
  region2d,
  runs,
} from './edge-break.fixture'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})
const evaluate = (input: PartGeometryInput): PartEvaluation =>
  expectOk(kernel.withSolids((s) => evaluatePart(input, s, undefined, region2d)))

/** Length per face of the runs a chamfer breaks; the reason when there are none. */
function broken(input: PartGeometryInput, id = 'edgeBreak1_edge1') {
  const g = input.edgeBreaks!.findIndex((x) => x.some((e) => e.operation === id))
  const edge = input.edgeBreaks![g]!.find((e) => e.operation === id)!
  const op = input.operations.find((o) => o.id === id) as ChamferGeometry
  const c = chosenRuns(op, edge, evaluate(input).edges[g]!.runs!, input)
  if (c.why !== undefined) return c.why
  const out: Record<string, number> = {}
  for (const r of c.runs) out[r.face] = Math.round(((out[r.face] ?? 0) + r.length) * 100) / 100
  return out
}
/** The edge break findings, without their messages. */
const findings = (e: PartEvaluation) =>
  e.warnings
    .filter((w) => w.code.startsWith('dfm.edgeBreak'))
    .map((w) => ({ code: w.code, operation: w.operation, ...w.params }))
const rim = pocket(5, rect(50, 30, 40, 20))

describe('an edge break finds its edge after an edit', () => {
  it('moved, resized, deeper, a facing or a slope before it: the bevel follows', async () => {
    expect(broken(await part(rim, chamfer('pocket1')))).toEqual({ 'stock.top': 120 })
    const s = await partSetup(rim, chamfer('pocket1'))
    const target = { partId: s.partId, operationId: 'pocket1' }
    await s.run('design.pocket.update', { ...target, shape: rect(40, 25, 50, 30), depth: '8' })
    expect(broken(inputOf(s))).toEqual({ 'stock.top': 160 })
    const faced = await part(['facing', { depth: '1' }], rim, chamfer('pocket1'))
    expect(broken(faced)).toEqual({ 'facing1.floor': 120 })
    for (const input of [inputOf(s), faced]) expect(findings(evaluate(input))).toEqual([])
  })

  it('split by a crossing pocket: every part, with `at` only the picked one', async () => {
    const cross = pocket(2, rect(50, 45, 10, 20))
    expect(broken(await part(rim, cross, chamfer('pocket1')))).toEqual({
      'stock.top': 110,
      'pocket2.floor': 10,
    })
    const at = (at: object) => part(rim, cross, chamfer('pocket1', { at }))
    expect(broken(await at({ face: 'pocket2.floor' }))).toEqual({ 'pocket2.floor': 10 })
    const e = evaluate(await part(rim, cross, chamfer('pocket1')))
    const back = e.edges[0]!.runs!.filter(
      (r) => r.wall === 'pocket1.wall[2]' && r.face === 'stock.top' && r.direction === '+z',
    )
    expect(back.map((r) => r.length)).toEqual([15, 15])
    for (const { face, ends } of back) {
      expect(broken(await at({ face, ends }))).toEqual({ 'stock.top': 15 })
      // the other way round is the same run
      expect(broken(await at({ face, ends: [...ends!].reverse() }))).toEqual({ 'stock.top': 15 })
    }
  })

  it('merged again: an `at` whose ends are gone takes the one run left on its face', async () => {
    const ends = ['pocket2.wall[1]', 'pocket1.wall[1]']
    const side = { sides: [2], at: { face: 'stock.top', ends } }
    expect(broken(await part(rim, chamfer('pocket1', side)))).toEqual({ 'stock.top': 40 })
    // several left: never a guess
    const input = await part(rim, chamfer('pocket1', { at: { face: 'stock.top', ends } }))
    expect(broken(input)).toBe('at')
    expect(findings(evaluate(input))).toMatchObject([
      { code: 'dfm.edgeBreakStale', operation: 'edgeBreak1_edge1', reason: 'at' },
    ])
  })

  it('vanished: a finding, the target stays and the edge returns', async () => {
    // the wide pocket goes as deep: the first one has no wall left
    const s = await partSetup(rim, pocket(5, rect(50, 30, 60, 40)), chamfer('pocket1'))
    expect(findings(evaluate(inputOf(s)))).toMatchObject([
      { code: 'dfm.edgeBreakStale', reason: 'gone', edgeOf: 'pocket1' },
    ])
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket2',
      depth: '3',
    })
    expect(findings(evaluate(inputOf(s)))).toEqual([])
    expect(broken(inputOf(s))).toEqual({ 'pocket2.floor': 120 })
  })

  it('another number of sides: the design says so, once', async () => {
    const s = await partSetup(rim, chamfer('pocket1', { sides: [1] }))
    expect(broken(inputOf(s))).toEqual({ 'stock.top': 20 })
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: rect(50, 30, 40, 20, 3),
    })
    const e = evaluate(inputOf(s))
    expect(findings(e)).toEqual([])
    expect(e.surfaces).not.toContain('edgeBreak1_edge1.bevel')
    const loaded = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const w = expectOk(
      partWarnings(loaded.part, loaded.stock, 'mm', [], {}, region2d, loaded.features),
    )
    expect(w.filter((x) => x.code === 'dfm.edgeBreakStale').length).toBe(1)
  })

  it('cut lower later: a finding naming the cut to move after', async () => {
    const wide = pocket(3, rect(50, 30, 60, 40))
    const away = { code: 'dfm.edgeBreakCutAway', operation: 'edgeBreak1_edge1', edgeOf: 'pocket1' }
    const seen = async (...f: Parameters<typeof part>) => findings(evaluate(await part(...f)))
    expect(await seen(rim, chamfer('pocket1'), wide)).toEqual([
      { ...away, by: 'pocket2', lowered: true },
    ])
    expect(await seen(rim, wide, chamfer('pocket1'))).toEqual([])
    // a facing after it, and a cut across a part of the rim
    expect(await seen(rim, chamfer('pocket1'), ['facing', { depth: '1' }])).toEqual([
      { ...away, by: 'facing1', lowered: true },
    ])
    expect(await seen(rim, chamfer('pocket1'), pocket(2, rect(50, 45, 10, 20)))).toEqual([
      { ...away, by: 'pocket2', lowered: true },
    ])
    // all of it gone, nothing to move for
    expect(await seen(rim, chamfer('pocket1'), pocket(6, rect(50, 30, 60, 40)))).toEqual([
      { ...away, by: 'pocket2', lowered: false },
    ])
    // a deeper crossing leaves no edge there: moving would change nothing
    expect(await seen(rim, chamfer('pocket1'), pocket(6, rect(50, 45, 10, 20)))).toEqual([])
    expect(await seen(rim, chamfer('pocket1'), pocket(9, rect(85, 30, 10, 20)))).toEqual([])
  })

  it('On: only the runs on that surface', async () => {
    const step: [string, object][] = [
      ['facing', { depth: '0.4' }],
      pocket(6, rect(15, 30, 30, 80), { on: 'facing1.floor' }),
      ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) }],
    ]
    const on = (levelFrom: string) => {
      const [kind, args] = chamfer('profile1')
      return part(...step, [kind, { ...args, levelFrom }])
    }
    expect(broken(await on('facing1.floor'))).toEqual({ 'facing1.floor': 160 })
    expect(broken(await on('pocket1.floor'))).toEqual({ 'pocket1.floor': 80 })
    const none = await on('stock.top')
    expect(broken(none)).toBe('level')
    expect(findings(evaluate(none))).toMatchObject([
      { code: 'dfm.edgeBreakStale', reason: 'level', level: 'stock.top' },
    ])
  })

  it('copies: each on its own wall and face', async () => {
    const input = await part(
      pocket(3, rect(20, 20, 20, 20)),
      pocket(6, rect(20, 20, 10, 10), { on: 'pocket1.floor' }),
      chamfer('pocket2', { on: 'pocket1.floor', at: { face: 'pocket1.floor' } }),
      [
        'clones',
        {
          source: { operationIds: ['pocket1', 'pocket2'] },
          rows: [{ kind: 'grid', du: '40', dv: '0', cols: 2, rows: 1 }],
        },
      ],
    )
    const e = evaluate(input)
    expect(findings(e)).toEqual([])
    const ids = input.edgeBreaks!.flat().map((x) => x.operation)
    expect(ids.length).toBe(2)
    expect(ids.map((id) => broken(input, id))).toEqual([
      { 'pocket1.floor': 40 },
      { 'clones1_2_pocket1.floor': 40 },
    ])
  })

  it('a hole, a groove side, islands and the stock outline', async () => {
    const hole = await part(
      ['drilling', { center: ['50', '30'], diameter: '8', depth: '12', bottom: 'flat' }],
      chamfer('drill1'),
      chamfer('stock.top', { sides: [0, 2] }),
    )
    expect(broken(hole)).toEqual({ 'stock.top': 25.13 })
    expect(broken(hole, 'edgeBreak2_edge1')).toEqual({ 'stock.top': 200 })
    const groove = await part(
      ['profile', { side: 'on', slotWidth: '6', depth: '4', shape: rect(50, 30, 40, 20) }],
      chamfer('profile1', { edgeSide: 'left' }),
    )
    expect(broken(groove)).not.toBe('gone')
    const both = runs(evaluate(groove), 'profile1')
    expect(Object.values(broken(groove))[0]).toBeLessThan(Object.values(both)[0]!)
  })
})

describe('one bad chamfer stops nothing', () => {
  it('a bevel wider than the strip beside a step ends at the step (DF1342)', async () => {
    // an outline over a step, 2 mm beside the step's wall, with a bevel of 3 mm
    const input = await part(
      ['facing', { depth: '0.4' }],
      pocket(6, rect(6, 30, 12, 80), { on: 'facing1.floor' }),
      ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) }],
      pocket(3, rect(60, 30, 20, 20), { on: 'facing1.floor' }),
      chamfer('profile1', {}, '3'),
      chamfer('pocket2'),
    )
    const e = evaluate(input)
    expect(findings(e)).toEqual([
      {
        code: 'dfm.edgeBreakBeside',
        operation: 'edgeBreak1_edge1',
        edgeOf: 'profile1',
        length: 40,
        of: 240,
        at: [10, 30],
        width: 1.95,
      },
    ])
    expect(e.surfaces).toContain('edgeBreak2_edge1.bevel')
    expect(e.surfaces).toContain('edgeBreak1_edge1.bevel')
  })

  it('left out whole where no stretch of it can be made', async () => {
    const input = await part(rim, chamfer('pocket1'))
    const sides: Vec3[] = [
      [50, 19.9, -0.1],
      [50, 40.1, -0.1],
      [29.9, 30, -0.1],
      [70.1, 30, -0.1],
    ]
    const kept = noBevelAt(kernel, ...sides)
    const e = expectOk(kept.withSolids((s) => evaluatePart(input, s, undefined, region2d)))
    expect(findings(e)).toMatchObject([
      { code: 'dfm.edgeBreakStale', operation: 'edgeBreak1_edge1', reason: 'failed' },
    ])
  })

  // DF1336: no gap and no spike where the bevels beside it end or meet each other
  it.each([0, 4])('one that fails on one side leaves the others, corners R%d', async (r) => {
    const volume = (input: PartGeometryInput, k = kernel) =>
      expectOk(k.withSolids((s) => evaluatePart(input, s, undefined, region2d)))
    for (const [id, front, sides, features] of [
      [
        'profile1',
        10.3,
        [80, 40, 80, 40],
        ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40, r) }],
      ],
      ['pocket1', 14.7, [50, 30, 50, 30], pocket(6, rect(50, 30, 50, 30, r))],
    ] as [string, number, number[], [string, object]][])
      // its section 1 mm wide: the area, how far its middle is from the wall, and the volume of a
      // corner where two of them cross (a round's area with its chords: 4 % over 1 − π / 4)
      for (const [form, area, middle, corner] of [
        [{ width: '1' }, 1 / 2, 1 / 3, 1 / 3],
        [{ form: 'fillet', radius: '1' }, 0.2234, 0.2234, 5 / 3 - Math.PI / 2],
      ] as const) {
        const input = await part(features, ['edgeBreak', { ...form, targets: [{ edgeOf: id }] }])
        const e = volume(input, noBevelAt(kernel, [50, front, -0.1]))
        const [made] = e.breaks
        const [lost, ...kept] = sides.map((l) => l - 2 * r)
        expect(made).toMatchObject({ bevel: 'runs' })
        expect(made!.runs).toHaveLength(r === 0 ? 3 : 7)
        expect(made!.failed).toBeCloseTo(lost!, 3)
        expect(findings(e)).toMatchObject([{ code: 'dfm.edgeBreakPartly', sharp: lost }])
        const inside = id === 'pocket1'
        // of the four corners the two at the sharp side have one bevel each, cut off square
        const corners =
          r === 0
            ? 2 * corner * (inside ? Math.PI / 4 : -1)
            : 2 * Math.PI * (r + (inside ? middle : -middle)) * area
        const want = kept.reduce((n, l) => n + l, 0) * area + corners
        const { edgeBreaks: _, ...rest } = input
        const uncut = volume({
          ...rest,
          operations: input.operations.filter((o) => o.kind !== 'chamfer'),
        })
        expect(Math.abs((uncut.volume - e.volume) / want - 1), `${id} R${r}`).toBeLessThan(0.01)
      }
  })
})

describe('the part at a step', () => {
  const at = (input: PartGeometryInput, ...ids: string[]) =>
    expectOk(kernel.withSolids((s) => evaluateStep(stepInput(input, ids), s, undefined, region2d)))
      .surfaces

  it('has a bevel from the step that cuts it, never one that cannot be made', async () => {
    const good = await part(rim, chamfer('pocket1'), pocket(2, rect(10, 10, 10, 10)))
    expect(at(good, 'pocket1')).not.toContain('edgeBreak1_edge1.bevel')
    expect(at(good, 'pocket1', 'edgeBreak1_edge1')).toContain('edgeBreak1_edge1.bevel')
    expect(at(good, 'pocket1', 'edgeBreak1_edge1', 'pocket2')).toContain('edgeBreak1_edge1.bevel')
    const bad = await part(
      ['facing', { depth: '0.4' }],
      pocket(6, rect(6, 30, 12, 80), { on: 'facing1.floor' }),
      ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) }],
      chamfer('profile1', {}, '3'),
    )
    const all = at(bad, ...bad.operations.map((o) => o.id))
    expect(all).toContain('pocket1.floor')
    expect(all).not.toContain('edgeBreak1_edge1.bevel')
  })
})

describe('the target in the document', () => {
  it('names one run, and saved parts without it stay as they are', async () => {
    const at = { face: 'pocket2.floor', ends: ['pocket2.wall[1]', 'pocket2.wall[3]'] }
    const s = await partSetup(rim, pocket(2, rect(50, 45, 10, 20)), chamfer('pocket1'))
    const feature = () => s.d.doc.parts[s.partId]!.features![0]! as Record<string, unknown>
    expect(feature()['targets']).toEqual([{ n: 1, edgeOf: 'pocket1' }])
    expect(inputOf(s).edgeBreaks).toEqual([[{ operation: 'edgeBreak1_edge1' }]])
    const update = (targets: object[]) =>
      s.run('design.edgeBreak.update', { partId: s.partId, featureId: 'edgeBreak1', targets })
    // two runs of one edge are two targets
    await update([
      { edgeOf: 'pocket1', at },
      { edgeOf: 'pocket1', at: { face: 'stock.top' } },
    ])
    expect(feature()['targets']).toEqual([
      { n: 1, edgeOf: 'pocket1', at },
      { n: 2, edgeOf: 'pocket1', at: { face: 'stock.top' } },
    ])
    expect(broken(inputOf(s))).toEqual({ 'pocket2.floor': 10 })
    expect(broken(inputOf(s), 'edgeBreak1_edge2')).toEqual({ 'stock.top': 110 })
    // the same run twice is refused
    await s.fail(
      'design.edgeBreak.update',
      {
        partId: s.partId,
        featureId: 'edgeBreak1',
        targets: [{ edgeOf: 'pocket1', at }, { edgeOf: 'pocket1' }],
      },
      'model.invariant',
    )
  })

  it('takes the bottom edge of a cut that starts on a floor, round ones where they are', async () => {
    const faced = await part(
      ['facing', { depth: '0.5' }],
      pocket(5, rect(40, 20, 30, 20), { on: 'facing1.floor', through: true }),
      chamfer('pocket1', { on: 'stock.bottom' }),
    )
    expect(broken(faced)).toEqual({ 'stock.bottom': 100 })
    const e = evaluate(faced)
    expect(findings(e)).toEqual([])
    expect(e.surfaces).toContain('edgeBreak1_edge1.bevel')
    const round = await part(
      pocket(5, { kind: 'circle', center: ['30', '15'], diameter: '12' }, { through: true }),
      chamfer('pocket1', { on: 'stock.bottom' }),
    )
    const before = evaluate({ ...round, operations: round.operations.slice(0, 1) })
    // a 0.5 mm × 45° bevel of a Ø 12 mm hole
    expect(before.volume - evaluate(round).volume).toBeCloseTo(
      Math.PI * (0.5 * 0.5 * 6 + 0.5 ** 3 / 3),
      1,
    )
  })
})
