// RE4: the bevels follow the part's real edges, at their real height and on slopes, and each one
// says whether a plan can cut it yet (stock 100 × 60 × 20).
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart, evaluateStep, type PartEvaluation } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { PartGeometryInput } from '../geometry/model'
import { stepInput } from '../geometry/part-at-step'
import type { SolidKernel } from '../geometry/solid-port'
import { chamfer, inputOf, part, partSetup, pocket, rect, region2d } from './edge-break.fixture'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})
const evaluate = (input: PartGeometryInput): PartEvaluation =>
  expectOk(kernel.withSolids((s) => evaluatePart(input, s, undefined, region2d)))
const without = (input: PartGeometryInput): PartGeometryInput => {
  const { edgeBreaks: _, ...rest } = input
  return { ...rest, operations: input.operations.filter((o) => o.kind !== 'chamfer') }
}
/** What the chamfers take off (mm³). */
const taken = (input: PartGeometryInput): number =>
  evaluate(without(input)).volume - evaluate(input).volume
const result = (e: PartEvaluation) => {
  const { runs, ...rest } = e.breaks[0]!
  return { ...rest, ...(runs === undefined ? {} : { runs: runs.length }) }
}
/** The bevel's lowest and highest z per place along its edge. */
function bevelZ(e: PartEvaluation, role = 'edgeBreak1_edge1.bevel'): [number, number] {
  const s = e.surfaces.indexOf(role)
  let [lo, hi] = [Infinity, -Infinity]
  e.triangleSurface.forEach((x, t) => {
    if (x !== s) return
    for (let k = 0; k < 3; k++) {
      const z = e.positions[3 * e.indices[3 * t + k]! + 2]!
      lo = Math.min(lo, z)
      hi = Math.max(hi, z)
    }
  })
  // to 0.05: a solid from the loops runs a little into the air beside the edge
  return [Math.round(lo * 20) / 20, Math.round(hi * 20) / 20]
}
const rim = pocket(5, rect(50, 30, 40, 20))

/** A block with a slope over its whole top, hinged at the left, and an outline of 40 × 20 on it. */
async function onSlope(angle: number, width: string, side?: number) {
  const s = await partSetup()
  await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: `${angle}°` })
  await s.run('design.pocket.add', {
    partId: s.partId,
    depth: '0',
    slope: 'plane1',
    shape: rect(15, 30, 30.2, 70),
  })
  await s.run('design.pocket.add', { partId: s.partId, depth: '19', shape: rect(15, 30, 10, 20) })
  const [, args] = chamfer('pocket2', side === undefined ? {} : { sides: [side] }, width)
  await s.run('design.edgeBreak.add', { partId: s.partId, ...args })
  return inputOf(s)
}

describe('a bevel on the real edge (RE4)', () => {
  it('keeps the solid of its loops where nothing differs', async () => {
    expect(result(evaluate(await part(rim, chamfer('pocket1'))))).toEqual({
      operation: 'edgeBreak1_edge1',
      bevel: 'loops',
      runs: 4,
    })
  })

  it.each([10, 20, 30])('takes w² · g / 2 per mm off an edge that climbs %d°', async (deg) => {
    const w = 2
    const t = Math.tan((deg * Math.PI) / 180)
    // the pocket's front side runs up the slope: 10 mm in plan view, both ends in the corners
    const input = await onSlope(deg, `${w}`, 0)
    const e = evaluate(input)
    expect(result(e)).toEqual({ operation: 'edgeBreak1_edge1', bevel: 'runs', runs: 1 })
    const want = (10 * w * w * Math.sqrt(1 - t * t)) / 2
    expect(Math.abs(taken(input) / want - 1)).toBeLessThan(0.005)
  })

  it.each([10, 20])(
    'starts at the face, without a step, along an edge across a %d° slope',
    async (deg) => {
      const t = Math.tan((deg * Math.PI) / 180)
      // a side level in itself: the slope falls to +u, so one side climbs away and the other falls
      for (const [side, sign] of [
        [3, 1],
        [1, -1],
      ] as const) {
        const input = await onSlope(deg, '2', side)
        const want = (20 * 2 * 2 * (1 - sign * t)) / 2
        expect(Math.abs(taken(input) / want - 1)).toBeLessThan(0.005)
      }
    },
  )

  it.each([10, 25, 38])('goes round sharp and rounded corners on a %d° slope', async (deg) => {
    for (const [kind, radius] of [
      ['pocket', 0],
      ['pocket', 3],
      ['profile', 0],
      ['profile', 3],
    ] as const) {
      const shape = rect(12, 30, 8, 20, radius)
      const s = await partSetup()
      const add = (name: string, args: object) =>
        s.run(`design.${name}`, { partId: s.partId, ...args })
      await add('plane.set', { hinge: 'uMin', angle: `${deg}°` })
      await add('pocket.add', { depth: '0', slope: 'plane1', shape: rect(15, 30, 30.2, 70) })
      if (kind === 'pocket') await add('pocket.add', { depth: '19', shape })
      else await add('profile.add', { side: 'outside', slotWidth: '3', shape })
      const edge = kind === 'pocket' ? 'pocket2' : 'profile1'
      await add('edgeBreak.add', chamfer(edge, {}, '1')[1])
      const input = inputOf(s)
      const e = evaluate(input)
      expect(result(e), `${kind} ${radius}`).toMatchObject({ bevel: 'runs' })
      expect(result(e)).not.toHaveProperty('uncut')
      expect(taken(input)).toBeGreaterThan(5)
    }
  })

  it.each([5, 20, 38])('goes round a circle on a %d° slope', async (deg) => {
    const s = await partSetup()
    const add = (name: string, args: object) =>
      s.run(`design.${name}`, { partId: s.partId, ...args })
    await add('plane.set', { hinge: 'uMin', angle: `${deg}°` })
    await add('pocket.add', { depth: '0', slope: 'plane1', shape: rect(14, 30, 28.2, 70) })
    const shape = { kind: 'circle', center: ['12', '30'], diameter: '16' }
    await add('profile.add', { side: 'outside', slotWidth: '3', shape })
    await add('edgeBreak.add', chamfer('profile1', {}, '1')[1])
    const input = inputOf(s)
    expect(result(evaluate(input))).toMatchObject({ bevel: 'runs', runs: 1 })
    expect(taken(input)).toBeGreaterThan(10)
  })

  it('leaves an edge steeper than the V-bit reaches sharp', async () => {
    const input = await onSlope(45, '0.5', 0)
    const e = evaluate(input)
    expect(result(e)).toEqual({ operation: 'edgeBreak1_edge1', bevel: 'none', none: 'steep' })
    expect(taken(input)).toBeCloseTo(0, 6)
    expect(e.warnings.map((w) => [w.code, w.params['reason']])).toContainEqual([
      'dfm.edgeBreakStale',
      'steep',
    ])
  })

  it('a cut from a side face lowers a stretch: the bevel is there, the plan follows it (RE7)', async () => {
    const input = await part(
      rim,
      pocket(20, rect(50, 18.5, 60, 3), { on: 'stock.side[0]' }),
      chamfer('pocket1'),
    )
    const e = evaluate(input)
    expect(result(e)).toEqual({ operation: 'edgeBreak1_edge1', bevel: 'runs', runs: 4 })
    expect(bevelZ(e)[0]).toBeCloseTo(-3.5, 2)
    expect(e.warnings.map((w) => w.code)).not.toContain('dfm.edgeBreakNotCut')
  })

  it('an outline over a step: every level is bevelled', async () => {
    const outline: [string, object] = [
      'profile',
      { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) },
    ]
    const before: [string, object][] = [
      ['facing', { depth: '0.4' }],
      pocket(6, rect(15, 30, 30, 80), { on: 'facing1.floor' }),
      outline,
    ]
    const all = evaluate(await part(...before, chamfer('profile1')))
    expect(result(all)).toMatchObject({ bevel: 'runs' })
    expect(result(all).uncut).toBeUndefined()
    expect(bevelZ(all)).toEqual([-6.9, -0.4])
    const [kind, args] = chamfer('profile1')
    const on = evaluate(await part(...before, [kind, { ...args, levelFrom: 'facing1.floor' }]))
    expect(result(on)).toEqual({ operation: 'edgeBreak1_edge1', bevel: 'loops', runs: 3 })
    expect(bevelZ(on)).toEqual([-0.9, -0.4])
  })

  it('beside a slope the toolpath runs out over the edge that was left out', async () => {
    const s = await partSetup()
    const add = (name: string, args: object) =>
      s.run(`design.${name}`, { partId: s.partId, ...args })
    await add('plane.set', { hinge: 'uMax', angle: '45°' })
    // 45° down from x = 20 to x = 10, level beyond
    await add('pocket.add', { depth: '0', slope: 'plane1', shape: rect(15, 30, 10, 80) })
    await add('pocket.add', { depth: '10', shape: rect(4, 30, 12, 80) })
    await add('profile.add', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) })
    const [, args] = chamfer('profile1')
    await add('edgeBreak.add', { ...args, levelFrom: 'stock.top' })
    const e = evaluate(inputOf(s))
    expect(result(e)).toEqual({ operation: 'edgeBreak1_edge1', bevel: 'loops', runs: 3 })
    expect(e.warnings.map((w) => w.code)).not.toContain('dfm.edgeBreakNotCut')
  })

  it('a round mouth under a facing or in a pocket', async () => {
    const hole: [string, object] = [
      'drilling',
      { center: ['50', '30'], diameter: '8', depth: '12', bottom: 'flat' },
    ]
    for (const [cut, z] of [
      [['facing', { depth: '1' }], -1],
      [pocket(3, rect(50, 30, 30, 30)), -3],
    ] as [[string, object], number][]) {
      const input = await part(hole, cut, chamfer('drill1'))
      const e = evaluate(input)
      expect(bevelZ(e, 'edgeBreak1_edge1.cone')).toEqual([z - 0.5, z])
      expect(result(e)).toEqual({ operation: 'edgeBreak1_edge1', bevel: 'loops', runs: 1 })
    }
  })

  it('at a step the bevel is where the whole part has it', async () => {
    const input = await part(
      rim,
      pocket(20, rect(50, 18.5, 60, 3), { on: 'stock.side[0]' }),
      chamfer('pocket1'),
    )
    const whole = evaluate(input)
    const step = stepInput(input, ['pocket1', 'edgeBreak1_edge1'], whole.breaks)
    const s = expectOk(kernel.withSolids((k) => evaluateStep(step, k, undefined, region2d)))
    expect(s.surfaces).toContain('edgeBreak1_edge1.bevel')
    expect(bevelZ(s as PartEvaluation)[0]).toBeCloseTo(-3.5, 2)
    // left out of the part: left out of its steps
    const gone = await onSlope(45, '0.5', 0)
    const at = stepInput(
      gone,
      gone.operations.map((o) => o.id),
      evaluate(gone).breaks,
    )
    const g = expectOk(kernel.withSolids((k) => evaluateStep(at, k, undefined, region2d)))
    expect(g.surfaces).not.toContain('edgeBreak1_edge1.bevel')
  })
})
