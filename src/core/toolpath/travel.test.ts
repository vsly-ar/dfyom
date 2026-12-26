// The travel pass (hardening DF225 T2): `planLinks` raises every run of rapids that breaks TV-1
// over the in-process stock, seeded by the earlier setups of the face; what it cannot raise is a
// collision. Doc: docs/modes/safe-links.md#travel-pass-df225-t2
import { NO_CLASS_STATS } from './stats'
import { describe, expect, it } from 'vitest'
import { planLinks, type LinkOperation, type LinkSettings } from './links'
import { materialCheck, materialField, type MaterialOperation } from './material-check'
import { raisedToolpaths } from './travel'
import type { FeedRole, Move, Toolpath, Vec3 } from './model'
import { expectOk } from '../../shared/testing/result'
import { endMill } from './testing/fixtures'

const D6 = endMill(6)
const rapid = (to: Vec3, role: 'approach' | 'retract' | 'traverse' = 'traverse'): Move => ({
  kind: 'rapid',
  to,
  role,
})
const line = (to: Vec3, role: FeedRole = 'cut'): Move => ({ kind: 'line', to, feed: 1000, role })

function toolpath(moves: Move[], id = 'op'): Toolpath {
  return {
    planOperationId: id,
    tool: D6.id,
    spindleSpeed: 18000,
    passes: [{ kind: 'rough', moves }],
    stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
  }
}

const SETTINGS: LinkSettings = {
  retraction: 'minimum',
  clearance: 10,
  margin: 2,
  stock: [100, 60, 20],
  rates: [5000, 5000, 1000],
}

const op = (tp: Toolpath, extra: Partial<LinkOperation> = {}): LinkOperation => ({
  toolpath: tp,
  tool: D6,
  pauseBefore: true,
  ...extra,
})

/** T1's travel hits over the toolpaths (100 × 60 stock at Z0), after `before` cut the field. */
function travelHits(tps: readonly Toolpath[], before: readonly Toolpath[] = []) {
  const field = materialField([100, 60], [0, 0], [...tps, ...before], 3)
  for (const b of before) field.cut(D6, undefined, b.passes[0]!.moves, -Infinity)
  const ops: MaterialOperation[] = tps.map((toolpath) => ({ tool: D6, toolpath }))
  return expectOk(materialCheck(field, ops)).hits.filter((h) => h.kind === 'travel')
}

/** A cut at Z −2 from (20, 30) to (30, 30), then `rest` from there. */
const slot = (rest: Move[]): Move[] => [
  rapid([20, 30, 10]),
  rapid([20, 30, 1], 'approach'),
  line([20, 30, -2], 'plunge'),
  line([30, 30, -2]),
  ...rest,
]

const ends = (tp: Toolpath) =>
  tp.passes.flatMap((p) => p.moves).map((m) => [m.kind, m.kind === 'drill' ? 'drill' : m.role])

describe('travel pass (DF225 T2)', () => {
  it('raises a generator traverse 0.5 mm over the uncut stock to up–across–down at Z 1', () => {
    const tp = toolpath(
      slot([
        rapid([30, 30, 0.5], 'retract'),
        rapid([60, 30, 0.5]),
        line([60, 30, -2], 'plunge'),
        line([70, 30, -2]),
        rapid([70, 30, 10], 'retract'),
      ]),
    )
    expect(travelHits([tp]).map((h) => h.role)).toEqual(['traverse'])
    const out = planLinks([op(tp)], SETTINGS)
    expect(out.collisions).toEqual([])
    expect(out.raised).toHaveLength(1)
    expect(out.raised[0]).toMatchObject({ index: 0, from: [30, 30, -2], to: [60, 30, 0.5] })
    expect(out.raised[0]!.level).toBeCloseTo(1, 9)
    expect(out.raised[0]!.seconds).toBeGreaterThan(0)
    expect(out.summary.raised).toBe(1)
    expect(out.summary.raisedSeconds).toBeCloseTo(out.raised[0]!.seconds, 9)
    // DF225 U2: the length it adds: up 0.5 at the start, down 0.5 at the end
    expect(out.raised[0]!.length).toBeCloseTo(1, 9)
    expect(out.summary.raisedLength).toBeCloseTo(1, 9)
    const moves = out.toolpaths[0]!.passes[0]!.moves
    expect(moves.slice(4, 7)).toEqual([
      { kind: 'rapid', to: [30, 30, 1], role: 'retract' },
      { kind: 'rapid', to: [60, 30, 1], role: 'traverse' },
      { kind: 'rapid', to: [60, 30, 0.5], role: 'approach' },
    ])
    // DF225: the run as an edit of the toolpath the pass got (the scenes apply it)
    expect(out.raised[0]!.edit).toEqual({ start: 4, count: 2, moves: moves.slice(4, 7) })
    expect(raisedToolpaths([tp], out.raised)).toEqual(out.toolpaths)
    // the cut is unchanged, and the check finds nothing now
    const feeds = (t: Toolpath) => t.passes[0]!.moves.filter((m) => m.kind !== 'rapid')
    expect(feeds(out.toolpaths[0]!)).toEqual(feeds(tp))
    expect(travelHits(out.toolpaths)).toEqual([])
  })

  it('leaves a traverse that keeps the margin, and its toolpath object', () => {
    const tp = toolpath(
      slot([rapid([30, 30, 2], 'retract'), rapid([60, 30, 2]), line([60, 30, -2], 'plunge')]),
    )
    const out = planLinks([op(tp)], SETTINGS)
    expect(out.raised).toEqual([])
    expect(out.toolpaths[0]).toBe(tp)
  })

  it('a traverse over its own cut floor keeps 1 mm over the floor, not over the stock top', () => {
    // back along the slot at Z −1.5: 0.5 mm over the floor (Z −2), raised to Z −1
    const tp = toolpath(slot([rapid([30, 30, -1.5], 'retract'), rapid([22, 30, -1.5])]))
    const out = planLinks([op(tp)], SETTINGS)
    expect(out.raised.map((r) => r.level)).toEqual([-1])
    expect(travelHits(out.toolpaths)).toEqual([])
  })

  it('keeps the path of a run with corners and only raises (at least its highest point)', () => {
    const tp = toolpath(
      slot([
        rapid([30, 30, 0.5], 'retract'),
        rapid([30, 50, 0.5]),
        rapid([60, 50, 3]),
        rapid([60, 30, 0.5]),
        line([60, 30, -2], 'plunge'),
      ]),
    )
    const out = planLinks([op(tp)], SETTINGS)
    expect(out.raised.map((r) => r.level)).toEqual([3])
    expect(
      out.toolpaths[0]!.passes[0]!.moves.slice(4, 9).map((m) => (m as { to: Vec3 }).to),
    ).toEqual([
      [30, 30, 3],
      [30, 50, 3],
      [60, 50, 3],
      [60, 30, 3],
      [60, 30, 0.5],
    ])
    expect(ends(out.toolpaths[0]!).slice(4, 9)).toEqual([
      ['rapid', 'retract'],
      ['rapid', 'traverse'],
      ['rapid', 'traverse'],
      ['rapid', 'traverse'],
      ['rapid', 'approach'],
    ])
  })

  it('raises with full retraction too', () => {
    const tp = toolpath(slot([rapid([30, 30, 0.5], 'retract'), rapid([60, 30, 0.5])]))
    const out = planLinks([op(tp)], { ...SETTINGS, retraction: 'full' })
    expect(out.raised).toHaveLength(1)
    expect(out.links).toEqual([])
  })

  it('a rapid descent into material cannot be raised: a collision with the move', () => {
    const tp = toolpath(
      slot([
        rapid([30, 30, 2], 'retract'),
        rapid([60, 30, 2]),
        rapid([60, 30, -1], 'approach'),
        line([60, 30, -2], 'plunge'),
      ]),
    )
    const out = planLinks([op(tp)], SETTINGS)
    expect(out.raised).toEqual([])
    expect(out.toolpaths[0]).toBe(tp)
    expect(out.collisions).toHaveLength(1)
    expect(out.collisions[0]).toMatchObject({
      index: 0,
      from: [60, 30, 2],
      to: [60, 30, -1],
      travel: { role: 'approach', rapid: true, material: 0 },
    })
    expect(out.collisions[0]!.needed).toBeCloseTo(0.5, 9)
  })

  it('a level above the clearance height cannot be used: a collision', () => {
    const tp = toolpath(slot([rapid([30, 30, 0.5], 'retract'), rapid([60, 30, 0.5])]))
    const out = planLinks([op(tp)], { ...SETTINGS, clearance: 0.8 })
    expect(out.collisions.map((c) => c.travel?.role)).toEqual(['traverse'])
  })

  it('a fed approach sideways into the stock is not raised: a collision', () => {
    const tp = toolpath(slot([rapid([30, 30, 2], 'retract'), line([40, 30, -1], 'approach')]))
    const out = planLinks([op(tp)], SETTINGS)
    expect(out.collisions.map((c) => [c.travel?.role, c.travel?.rapid])).toEqual([
      ['approach', false],
    ])
  })

  it('the earlier setups of the face seed the field: a re-entry into what they cut', () => {
    // an earlier tile cut a slot at Z −3 round (60, 30); this one comes down into it
    const earlier = toolpath(
      [rapid([50, 30, 10]), line([50, 30, -3], 'plunge'), line([70, 30, -3])],
      'tile1',
    )
    const tp = toolpath([
      rapid([60, 30, 10]),
      rapid([60, 30, -2.4], 'approach'),
      line([60, 30, -3], 'plunge'),
      line([65, 30, -3]),
      rapid([65, 30, 10], 'retract'),
    ])
    const seeded = planLinks([op(tp)], SETTINGS, [{ tool: D6, toolpath: earlier }])
    expect(seeded.collisions).toEqual([])
    expect(travelHits(seeded.toolpaths, [earlier])).toEqual([])
    // without the seed the stock top is there: the descent ends in it
    expect(planLinks([op(tp)], SETTINGS).collisions.map((c) => c.travel?.role)).toEqual([
      'approach',
    ])
  })

  it('a cut operation (DF135, or before a section resume) lowers the field, unwalked', () => {
    const first = toolpath(
      [rapid([50, 30, 10]), line([50, 30, -3], 'plunge'), line([70, 30, -3])],
      'first',
    )
    const tp = toolpath([
      rapid([60, 30, 10]),
      rapid([60, 30, -2.4], 'approach'),
      line([60, 30, -3], 'plunge'),
    ])
    const out = planLinks([op(first, { cut: true }), op(tp)], SETTINGS)
    expect(out.collisions).toEqual([])
    // an unchecked operation (a recut unit) lowers it too and is left as generated
    const bad = toolpath([rapid([10, 10, 10]), rapid([10, 10, -1], 'approach')], 'recut')
    const un = planLinks([op(first, { cut: true }), op(bad, { unchecked: true }), op(tp)], SETTINGS)
    expect(un.collisions).toEqual([])
    expect(un.toolpaths[1]).toBe(bad)
  })

  it("a recut's as-cut claim lowers the field (DF252): its rework rapid into the claimed air passes", () => {
    // the claim: a pocket at x 40..80, y 20..40 cut to Z −5 (field to −4.5); the recut comes down
    // to −4 as its first move (the link's head) and cuts on
    const cells: number[] = []
    for (let j = 40; j < 80; j++) for (let i = 80; i < 160; i++) cells.push(i, j)
    const claim = { on: 0, floor: -5, margin: 0.5, cells: Int32Array.from(cells) }
    const tp = toolpath([rapid([60, 30, -4], 'approach'), line([60, 30, -5.5], 'plunge')])
    expect(planLinks([op(tp)], SETTINGS, [], [claim]).collisions).toEqual([])
    // without it the stock top is there: the entry ends in it
    expect(planLinks([op(tp)], SETTINGS).collisions.map((c) => c.travel?.role)).toEqual([
      'approach',
    ])
  })

  // DF1418: metal that an operation left stands 0.5 mm inside the radius of the next one's tool,
  // where the field (read 1 mm inside) does not see it
  const first = toolpath(
    [rapid([50, 10, 10]), line([50, 10, -3], 'plunge'), line([50, 50, -3])],
    'first',
  )
  const beside = toolpath([
    rapid([49.5, 15, 10]),
    rapid([49.5, 15, -2], 'approach'),
    line([49.5, 15, -3], 'plunge'),
    line([49.5, 20, -3]),
    rapid([49.5, 20, -2], 'retract'),
    rapid([49.5, 45, -2]),
    line([49.5, 45, -3], 'plunge'),
    rapid([49.5, 45, 10], 'retract'),
  ])
  const run = (s: LinkSettings) =>
    planLinks([op(first, { cut: true }), op(beside)], s).toolpaths[1]!.passes.flatMap((p) =>
      p.moves.map((m) => [m.kind, ...(m.kind === 'drill' || m.kind === 'dwell' ? [] : m.to)]),
    )

  it('a rapid into stock at the edge of the tool stops over it and is fed (DF1418)', () => {
    const raised = run({ ...SETTINGS, rims: true })
    expect(raised.slice(0, 4)).toEqual([
      ['rapid', 49.5, 15, 10],
      ['rapid', 49.5, 15, 0.5],
      ['line', 49.5, 15, -2],
      ['line', 49.5, 15, -3],
    ])
    // across it goes over the stock, not through it
    const low = raised.filter(([kind, , y, z]) => kind === 'rapid' && y === 45 && Number(z) < 0.5)
    expect(low).toEqual([])
    expect(raised).toContainEqual(['line', 49.5, 45, -2])
  })

  it('where the stock is not known from moves the field alone tells', () => {
    expect(run(SETTINGS)).toEqual(
      beside.passes[0]!.moves.map((m) => [
        m.kind,
        ...(m.kind === 'line' || m.kind === 'rapid' ? m.to : []),
      ]),
    )
  })
})
