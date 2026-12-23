// The edges of a part at a step for the 3D view's picker (DF1122, RE5): read from the solid of the
// step, waste told by the whole part, ridges no V-bit fits, and what the chamfers break. Stock
// 100 × 60 × 20. Doc: docs/architecture/geometry.md#edges-of-a-step
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import {
  chamfer,
  inputOf,
  part,
  partSetup,
  pocket,
  rect,
  region2d,
} from '../design/edge-break.fixture'
import { evaluatePart, evaluateStep } from './evaluate'
import { loadManifold } from './manifold'
import type { PartGeometryInput } from './model'
import { stepInput } from './part-at-step'
import type { SolidKernel } from './solid-port'
import { faceSlope, stepEdges, vBitReaches, widestVBit, type StepEdge } from './step-edges'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const at = (input: PartGeometryInput, ids: readonly string[]) => {
  const { breaks } = expectOk(kernel.withSolids((s) => evaluatePart(input, s, undefined, region2d)))
  const step = expectOk(
    kernel.withSolids((s) =>
      evaluateStep(stepInput(input, ids, breaks, true), s, undefined, region2d),
    ),
  )
  return stepEdges(step.solidEdges!, input, ids, breaks)
}
const lengths = (runs: readonly StepEdge[], owner: string, direction = '+z') =>
  runs
    .filter((r) => r.wall.startsWith(`${owner}.`) && r.direction === direction)
    .reduce((n, r) => n + r.length, 0)

describe('stepEdges', () => {
  it('a step without edges asked for has none', async () => {
    const input = await part(pocket(5, rect(50, 30, 40, 20)))
    const step = expectOk(kernel.withSolids((s) => evaluateStep(stepInput(input, ['pocket1']), s)))
    expect(step.solidEdges).toBeUndefined()
  })

  it('has the edges as they are at the step, not after a later cut', async () => {
    const input = await part(
      pocket(5, rect(50, 30, 40, 20)),
      chamfer('pocket1'),
      pocket(2, rect(50, 30, 10, 60)),
    )
    expect(lengths(at(input, ['pocket1']).runs, 'pocket1')).toBeCloseTo(120, 6)
    // the later pocket lowers a part of the rim: the wall's edge goes on at another height
    const all = at(input, ['pocket1', 'pocket2']).runs.filter((r) => r.wall.startsWith('pocket1.'))
    expect(new Set(all.map((r) => r.points[0]![2]))).toEqual(new Set([0, -2]))
  })

  it('leaves out what a later outline cuts off', async () => {
    const input = await part(pocket(5, rect(50, 30, 10, 10)), [
      'profile',
      { shape: rect(50, 30, 60, 40), side: 'outside' },
    ])
    const { runs } = at(input, ['pocket1'])
    expect(lengths(runs, 'pocket1')).toBeCloseTo(40, 6)
    for (const d of ['+z', '-z'])
      expect(runs.filter((r) => r.wall.startsWith('stock.') && r.direction === d)).toEqual([])
  })

  it('says what each chamfer on an operation of the step breaks', async () => {
    const input = await part(
      pocket(5, rect(30, 30, 20, 20)),
      pocket(5, rect(70, 30, 20, 20)),
      chamfer('pocket1'),
      chamfer('pocket2'),
    )
    expect(
      at(input, ['pocket1']).broken.map((b) => [b.operation, lengths(b.runs, 'pocket1')]),
    ).toEqual([['edgeBreak1_edge1', 80]])
  })
})

describe('edges on a slope', () => {
  /** A slope of `angle` over the left third of the top, a pocket in it. */
  async function sloped(angle: number) {
    const s = await partSetup()
    await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: `${angle}°` })
    const slope = { depth: '0', slope: 'plane1', shape: rect(15, 30, 30.2, 70) }
    await s.run('design.pocket.add', { partId: s.partId, ...slope })
    const hole = { depth: '19', shape: rect(15, 30, 10, 20) }
    await s.run('design.pocket.add', { partId: s.partId, ...hole })
    return inputOf(s)
  }

  it('a V-bit of 90° reaches a gentle one; a steep one names the widest that does', async () => {
    const gentle = at(await sloped(8), ['pocket1', 'pocket2']).runs.filter(
      (r) => r.wall.startsWith('pocket2.') && r.direction === '+z',
    )
    expect(gentle.length).toBeGreaterThan(0)
    for (const r of gentle) expect(vBitReaches(r, 90)).toBe(true)
    // a face that climbs 45° along the edge
    const steep: StepEdge = {
      ...gentle[0]!,
      points: [
        [0, 0, 0],
        [10, 0, 10],
      ],
      gradient: [1, 0],
    }
    expect(faceSlope(steep)).toBeCloseTo(45, 6)
    expect(vBitReaches(steep, 90)).toBe(false)
    // cot(half) ≥ 2/√3
    expect(widestVBit(steep)).toBe(81)
    expect(widestVBit({ ...steep, gradient: [20, 0] })).toBeUndefined()
  })

  it('a flat floor that a slope falls away from meets it in a ridge: no wall, so no run', async () => {
    const input = async (angle: number) => {
      const s = await partSetup()
      await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: `${angle}°` })
      const slope = { depth: '0', slope: 'plane1', shape: rect(15, 30, 30.2, 70) }
      await s.run('design.pocket.add', { partId: s.partId, ...slope })
      const flat = { on: 'stock.top', depth: '3', shape: rect(9, 30, 18.2, 70) }
      await s.run('design.pocket.add', { partId: s.partId, ...flat })
      return inputOf(s)
    }
    const ridges = async (angle: number) =>
      at(await input(angle), ['pocket1', 'pocket2']).ridges.filter((r) => r.direction === '+z')
    const [ridge, ...more] = await ridges(35)
    expect(more).toEqual([])
    expect([ridge!.wall, ridge!.face].sort()).toEqual(['pocket1.floor', 'pocket2.floor'])
    expect(ridge!.length).toBeCloseTo(60, 4)
    // under 20° it is no edge
    expect(await ridges(15)).toEqual([])
  })

  it('a drill’s point that breaks through a floor: no wall there either (DF1275)', async () => {
    const step = async (depth: string) =>
      at(
        await part(pocket(9, rect(50, 30, 90, 50), { on: 'stock.bottom' }), [
          'drilling',
          { center: ['70', '30'], diameter: '8', bottom: 'drillPoint', depth },
        ]),
        ['pocket1', 'drill1'],
      )
    const { runs, ridges } = await step('9.5')
    expect(lengths(runs, 'drill1', '-z')).toBe(0)
    expect(ridges.map((r) => [r.direction, r.wall, r.face])).toEqual([
      ['-z', 'drill1.bottom', 'pocket1.floor'],
    ])
    // the 118° point is 4 / tan 59° long: 1.5 mm below its shoulder it is still 1.5 wide
    const across = 2 * (4 - 1.5 * Math.tan((59 * Math.PI) / 180))
    expect(ridges[0]!.length).toBeCloseTo(Math.PI * across, 1)
    // the full diameter through: the exit edge, no ridge
    const whole = await step('12')
    expect(lengths(whole.runs, 'drill1', '-z')).toBeCloseTo(8 * Math.PI, 1)
    expect(whole.ridges).toEqual([])
    // a pocket that takes the hole down to its point leaves a cone in its floor
    const mouth = at(
      await part(
        ['drilling', { center: ['70', '30'], diameter: '8', bottom: 'drillPoint', depth: '9' }],
        pocket(10, rect(50, 30, 90, 50)),
      ),
      ['drill1', 'pocket1'],
    )
    expect(mouth.ridges.map((r) => [r.direction, r.wall])).toEqual([['+z', 'drill1.bottom']])
  })
})
