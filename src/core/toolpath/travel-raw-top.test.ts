// Travel over an uneven raw top (hardening DF1331): links, the travel pass and the material check
// count the raw face as standing the stock's flatness higher where nothing cut it yet; what a cut
// removes and how deep it goes does not change.
// Spec: docs/modes/safe-links.md#an-uneven-raw-top-df1331
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { planLinks, type LinkOperation, type LinkSettings } from './links'
import { claimField, materialCheck, materialField, type MaterialOperation } from './material-check'
import type { FeedRole, Move, Toolpath, Vec3 } from './model'
import { NO_CLASS_STATS } from './stats'
import { endMill } from './testing/fixtures'

const D6 = endMill(6)
const RAW = { off: 0.5 }
const rapid = (to: Vec3, role: 'approach' | 'retract' | 'traverse' = 'traverse'): Move => ({
  kind: 'rapid',
  to,
  role,
})
const line = (to: Vec3, role: FeedRole = 'cut', feed = 1000): Move => ({
  kind: 'line',
  to,
  feed,
  role,
})
const toolpath = (moves: Move[]): Toolpath => ({
  planOperationId: 'op',
  tool: D6.id,
  spindleSpeed: 18000,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const FLAT: LinkSettings = {
  retraction: 'minimum',
  clearance: 10,
  margin: 2,
  clampHeight: 0,
  stock: [100, 60, 20],
  rates: [5000, 5000, 1000],
}
const UNEVEN: LinkSettings = { ...FLAT, raw: RAW }
const op = (tp: Toolpath, extra: Partial<LinkOperation> = {}): LinkOperation => ({
  toolpath: tp,
  tool: D6,
  pauseBefore: true,
  ...extra,
})
const checked = (tps: readonly Toolpath[], raw?: { off: number }, measure = false) => {
  const field = materialField([100, 60], [0, 0], tps, 3, undefined, undefined, raw)
  const ops = tps.map((tp): MaterialOperation => ({ tool: D6, toolpath: tp, measure }))
  return expectOk(materialCheck(field, ops))
}
const moves = (tp: Toolpath): Move[] => tp.passes.flatMap((p) => p.moves)
const at = (tp: Toolpath) => moves(tp).map((m) => (m.kind === 'drill' ? m.at : m.to))

/** Two cuts at Z −2 with a traverse at `z` between them, each entered from `z`. */
const twoCuts = (z: number, clearance = 10) =>
  toolpath([
    rapid([20, 30, clearance]),
    rapid([20, 30, z], 'approach'),
    line([20, 30, -2], 'plunge', 150),
    line([30, 30, -2]),
    rapid([30, 30, z], 'retract'),
    rapid([60, 30, z]),
    line([60, 30, -2], 'plunge', 150),
    line([70, 30, -2]),
    rapid([70, 30, clearance], 'retract'),
  ])

describe('travel over an uneven raw top (DF1331)', () => {
  it('a traverse 1 mm over the nominal top is raised by the flatness', () => {
    const tp = twoCuts(1)
    expect(planLinks([op(tp)], FLAT).toolpaths[0]).toBe(tp)
    expect(checked([tp]).hits).toEqual([])
    expect(checked([tp], RAW).hits).toMatchObject([
      { kind: 'travel', role: 'traverse', material: 0.5, raw: RAW },
    ])
    const out = planLinks([op(tp)], UNEVEN)
    expect(out.collisions).toEqual([])
    expect(out.raised.map((r) => r.level)).toEqual([1.5])
    expect(checked(out.toolpaths, RAW).hits).toEqual([])
  })

  it('a descent stops 0.5 mm over the highest raw top and feeds the rest', () => {
    const tp = twoCuts(0.6)
    const out = planLinks([op(tp)], UNEVEN)
    expect(out.collisions).toEqual([])
    const downs = moves(out.toolpaths[0]!).filter(
      (m) => m.kind !== 'drill' && m.role === 'approach',
    )
    expect(downs).toEqual([
      { kind: 'rapid', to: [20, 30, 1], role: 'approach' },
      { kind: 'line', to: [20, 30, 0.6], feed: 150, role: 'approach' },
      { kind: 'rapid', to: [60, 30, 1], role: 'approach' },
      { kind: 'line', to: [60, 30, 0.6], feed: 150, role: 'approach' },
    ])
    for (const r of out.raised) expect(r.seconds).toBeGreaterThan(0)
    const after = checked(out.toolpaths, RAW)
    expect([after.hits, after.engagements]).toEqual([[], []])
  })

  it('an operation entered 0.5 mm over the top (its first rapid) too', () => {
    const tp = toolpath([rapid([20, 30, 0.5], 'approach'), line([20, 30, -2], 'plunge', 150)])
    expect(planLinks([op(tp)], FLAT).toolpaths[0]).toBe(tp)
    const out = planLinks([op(tp)], UNEVEN)
    expect(out.collisions).toEqual([])
    expect(at(out.toolpaths[0]!).map((p) => p[2])).toEqual([1, 0.5, -2])
    expect(checked(out.toolpaths, RAW).hits).toEqual([])
  })

  it('a descent into the nominal stock stays refused, in the same words', () => {
    const tp = twoCuts(0.2)
    const flat = planLinks([op(tp)], FLAT).collisions
    expect(flat).toHaveLength(1)
    expect(planLinks([op(tp)], UNEVEN).collisions).toEqual(flat)
  })

  it('over what was cut nothing changes: the floor of a slot, and a claimed cut', () => {
    const back = toolpath([
      rapid([20, 30, 10]),
      rapid([20, 30, 2], 'approach'),
      line([20, 30, -2], 'plunge', 150),
      line([30, 30, -2]),
      rapid([30, 30, -1], 'retract'),
      rapid([22, 30, -1]),
    ])
    expect(planLinks([op(back)], UNEVEN).toolpaths[0]).toBe(back)
    // a claim whose margin reaches the nominal top: its raw face is gone all the same
    const f = materialField([100, 60], [0, 0], [], 3, undefined, undefined, RAW)
    const k = f.cellAt(50, 30)
    expect([f.top[k], f.standing(k)]).toEqual([0, 0.5])
    const cells = Int32Array.from([100, 60])
    claimField(f, [{ on: 0, floor: -0.5, margin: 0.5, cells }], [])
    expect([f.top[k], f.standing(k), f.copy().standing(k)]).toEqual([0, 0, 0])
  })

  it('a link crosses the raw top higher by the flatness', () => {
    const first = toolpath([
      rapid([20, 30, 10]),
      rapid([20, 30, 2], 'approach'),
      line([20, 30, -2], 'plunge', 150),
      rapid([20, 30, 10], 'retract'),
    ])
    const next = toolpath([
      rapid([60, 30, 10]),
      rapid([60, 30, 2], 'approach'),
      line([60, 30, -2], 'plunge', 150),
      rapid([60, 30, 10], 'retract'),
    ])
    const level = (s: LinkSettings) =>
      planLinks([op(first), op(next, { pauseBefore: false })], s).links.map((l) => l.level)
    expect(level(FLAT)).toEqual([2])
    expect(level(UNEVEN)).toEqual([2.5])
  })

  it('a clearance height too low for it is refused, within an operation and between two', () => {
    const tp = twoCuts(1, 1.2)
    const s = { ...UNEVEN, clearance: 1.2 }
    expect(planLinks([op(tp)], { ...FLAT, clearance: 1.2 }).collisions).toEqual([])
    expect(planLinks([op(tp)], s).collisions).toMatchObject([
      { travel: { rapid: true, material: 0.5, raw: RAW } },
    ])
    const single = (x: number) =>
      toolpath([
        rapid([x, 30, 1.2]),
        line([x, 30, -2], 'plunge', 150),
        rapid([x, 30, 1.2], 'retract'),
      ])
    const two = [single(20), single(60)]
    expect(checked(two).hits).toEqual([])
    expect(checked(two, RAW).hits).toMatchObject([{ index: 1, kind: 'travel', raw: RAW }])
  })

  it('cuts read the nominal top: depth, cutting height, engagement and the field left', () => {
    const tp = twoCuts(2)
    const flat = checked([tp], undefined, true)
    expect(checked([tp], RAW, true)).toEqual(flat)
    expect(flat.deepest!.get(0)!.max).toBeCloseTo(2, 9)
    // a short flute: 2 mm deep is all it may cut
    const short = { ...D6, fluteLength: 2 }
    const field = materialField([100, 60], [0, 0], [tp], 3, undefined, undefined, RAW)
    const left = materialField([100, 60], [0, 0], [tp], 3)
    expect(expectOk(materialCheck(field, [{ tool: short, toolpath: tp }])).hits).toEqual([])
    expect(expectOk(materialCheck(left, [{ tool: short, toolpath: tp }])).hits).toEqual([])
    expect(field.top).toEqual(left.top)
  })

  it('a rapid down beside the stock counts its raw side', () => {
    // 0.5 mm beside the right side, down to 0.2 mm over the nominal top
    const tp = toolpath([rapid([103.5, 30, 10]), rapid([103.5, 30, 0.2], 'approach')])
    expect(checked([tp]).hits).toEqual([])
    expect(checked([tp], RAW).hits).toMatchObject([{ beside: true, raw: RAW }])
  })
})
