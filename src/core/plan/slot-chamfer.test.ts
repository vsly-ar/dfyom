// @module-tag heavy
// DF1338: a one-sided chamfer cut before its Line goes through solid metal: no pass removes more than
// a slot of the material table would. The passes are replayed on a cross-section of the groove.
// Spec: docs/architecture/feeds-speeds.md#a-chamfer-in-a-solid-slot-hardening-df1338
import { describe, expect, it } from 'vitest'
import type { Toolpath } from '../toolpath/model'
import { mill, moves, run, toolpathOf, vbitOnly, type Plan } from './chamfer-recut.fixture'
import { planOf, type Features } from './left-out.fixture'

const step: Features[number] = [
  'facing',
  { depth: '2', region: { band: { edge: 'right', width: '40' } } },
]
const line = (depth = 'through'): Features[number] => [
  'line',
  { paths: [{ segment: { start: ['0', '30'], end: ['100', '30'] } }], depth, on: 'stock.top' },
]
const side = (width: string): Features[number] => [
  'edgeBreak',
  { width, targets: [{ edgeOf: 'line1', edgeSide: 'left' }] },
]
/** The table's slot in aluminium (mm of stepdown per mm of Ø). */
const SHARE = { hobby: 0.06, fixedGantry: 0.08, benchMill: 0.25 } as const
type Machine = keyof typeof SHARE

async function planned(features: Features, d: string, rigidity: Machine = 'fixedGantry') {
  const p = await planOf(features, { mill: false, tools: [mill(d)], rigidity })
  await vbitOnly(p)
  await p.evaluate()
  return p
}

/** What each fed pass over x = `at` removes there of solid metal up to `face` (mm²). */
function removed(tp: Toolpath, at: number, face: number, radius: number): number[] {
  const cell = 0.004
  const left = new Float64Array(Math.round(20 / cell)).fill(face)
  const out: number[] = []
  let from: readonly [number, number, number] | undefined
  for (const m of moves(tp)) {
    if (m.kind === 'drill') continue
    const a = from
    from = m.to
    if (a === undefined || m.kind !== 'line' || a[0] === m.to[0]) continue
    if ((a[0] - at) * (m.to[0] - at) > 0) continue
    const u = (at - a[0]) / (m.to[0] - a[0])
    const [y, z] = [a[1] + (m.to[1] - a[1]) * u, a[2] + (m.to[2] - a[2]) * u]
    let area = 0
    for (let i = 0; i < left.length; i++) {
      const rho = Math.abs(20 + (i + 0.5) * cell - y)
      if (rho > radius) continue
      const low = z + rho
      if (low < left[i]!) {
        area += (left[i]! - low) * cell
        left[i] = low
      }
    }
    if (area > 1e-6) out.push(area)
  }
  return out
}
const depths = (tp: Toolpath) => [
  ...new Set(
    moves(tp).flatMap((m) => (m.kind === 'line' && m.role === 'cut' ? [+m.to[2].toFixed(3)] : [])),
  ),
]
const enter = (p: Plan, overrides: object) =>
  p.run('plan.operation.update', { planOperationId: p.op().id, passes: [{ feeds: { overrides } }] })
const rules = (p: Plan) =>
  p
    .findings()
    .filter((w) => w.planOperationId === p.op().id)
    .map((w) => w.rule)

describe('a chamfer in its Line’s solid slot (DF1338)', () => {
  it.each(
    (['4', '8', '12'] as const).flatMap((d) =>
      (Object.keys(SHARE) as Machine[]).map((m) => [d, m] as const),
    ),
  )('Ø%s, %s: every pass within the table, plain and along its edges', async (d, machine) => {
    for (const width of ['0.8', '1.5'])
      for (const base of [[line()], [step, line()]]) {
        const p = await planned([...base, side(width)], d, machine)
        const tp = await toolpathOf(p)
        const h = Number(width)
        // De of a pointed 90° bit is twice its depth
        const limit = SHARE[machine] * (2 * h) ** 2
        const passes = Math.ceil((h * h) / limit - 1e-9)
        for (const [x, face] of base.length === 1
          ? [[50, 0]]
          : [
              [30, 0],
              [85, -2],
            ]) {
          const areas = removed(tp, x!, face!, Number(d) / 2)
          expect(areas, `${width} at ${x}`).toHaveLength(passes)
          expect(Math.max(...areas)).toBeLessThanOrEqual(limit * 1.02)
          // the whole bevel, cut from solid
          expect(areas.reduce((a, b) => a + b, 0)).toBeCloseTo(h * h, 1)
        }
        expect((await p.exported()).isOk()).toBe(true)
      }
  })

  it('one pass where the slot is open: the Line cut before it', async () => {
    const p = await planned([line(), side('0.8')], '8')
    const ops = p.d.doc.plans[p.planId]!.setups[0]!.operations
    await p.run('plan.operation.move', { planOperationId: p.op().id, toIndex: ops.length - 1 })
    await p.evaluate()
    expect(depths(await toolpathOf(p))).toEqual([-0.8])
    const blind = await planned([line('6'), side('0.8')], '8')
    expect(depths(await toolpathOf(blind))).toEqual([-0.8])
  })

  it('an entered stepdown wins, with a warning when a pass takes too much', async () => {
    const p = await planned([line(), side('0.8')], '8')
    expect(depths(await toolpathOf(p))).toEqual([-0.4, -0.566, -0.693, -0.8])
    expect(rules(p)).not.toContain('slotLoad')
    await enter(p, { stepdown: '0.4' })
    expect(depths(await toolpathOf(p))).toEqual([-0.4, -0.8])
    expect(rules(p)).toContain('slotLoad')
    await enter(p, { stepdown: '2' })
    expect(depths(await toolpathOf(p))).toEqual([-0.8])
    expect(rules(p)).toContain('slotLoad')
    await enter(p, { stepdown: '0.1' })
    expect(depths(await toolpathOf(p))).toHaveLength(8)
    expect(rules(p)).not.toContain('slotLoad')
    // the feed stays as entered
    await enter(p, { stepdown: null, feedRate: '123' })
    const feeds = moves(await toolpathOf(p)).flatMap((m) =>
      m.kind === 'line' && m.role === 'cut' ? [m.feed] : [],
    )
    expect(new Set(feeds)).toEqual(new Set([123]))
  })

  it('widened after a run, its Line not cut yet: the difference, still within the table', async () => {
    for (const base of [[line()], [step, line()]]) {
      const p = await planned([...base, side('0.8')], '8')
      const before = await toolpathOf(p)
      await p.program(true)
      const { partId } = p
      const mark = { partId, alreadyCut: ['edgeBreak1'], cutByRun: p.planId }
      await run(p, 'design.part.update', mark)
      await run(p, 'design.edgeBreak.update', { partId, featureId: 'edgeBreak1', width: '1.5' })
      await run(p, 'project.apply', {})
      await vbitOnly(p)
      await p.evaluate()
      const after = await toolpathOf(p)
      const areas = removed(
        { ...after, passes: [...before.passes, ...after.passes] },
        30,
        0,
        4,
      ).slice(4)
      expect(Math.max(...areas)).toBeLessThanOrEqual(0.08 * 9 * 1.02)
      expect(areas.reduce((a, b) => a + b, 0)).toBeCloseTo(1.5 ** 2 - 0.8 ** 2, 1)
      // along its edges no level runs wholly in the old bevel
      if (base.length > 1) expect(Math.max(...depths(after))).toBeLessThan(-0.8)
      expect((await p.exported()).isOk()).toBe(true)
    }
  })

  it('the time counts every level', async () => {
    const time = async (rigidity: Machine) =>
      (await toolpathOf(await planned([line(), side('1.5')], '8', rigidity))).stats
    const [one, four] = [await time('benchMill'), await time('fixedGantry')]
    expect(four.byClass.cutting.length).toBeCloseTo(4 * one.byClass.cutting.length, 3)
    expect(four.estimatedSeconds).toBeGreaterThan(3 * one.estimatedSeconds)
  })
})
