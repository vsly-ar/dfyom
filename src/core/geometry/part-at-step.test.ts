// Spec: docs/architecture/geometry.md#part-at-a-step
import { beforeAll, describe, expect, it } from 'vitest'
import { fail, Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { evaluatePart, evaluateStep, type PartAtStep } from './evaluate'
import { loadManifold } from './manifold'
import type { OperationGeometry, PartGeometryInput } from './model'
import { OperationCache } from './operation-cache'
import { stepInput } from './part-at-step'
import type { SolidKernel } from './solid-port'
import { drillVolume, pocketVolume } from './testing/analytic'
import { roundedRectArea } from './testing/mesh-oracles'
import { testPart, testPartChordBound, testPartVolume } from './testing/test-part'

let kernel: SolidKernel

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const at = (input: PartGeometryInput, ids: readonly string[]): PartAtStep =>
  expectOk(kernel.withSolids((s) => evaluateStep(stepInput(input, ids), s)))

/** The surfaces' owners (`pocket1.wall[0]` → `pocket1`). */
const owners = (e: PartAtStep) => new Set(e.surfaces.map((s) => s.slice(0, s.indexOf('.'))))

describe('the part at a step', () => {
  it('has the volume of the stock minus what each step has cut', () => {
    const part = testPart()
    const ids = part.operations.map((o) => o.id)
    // hand values, cumulative: 100 × 60 × 20, faced to 19.5, then each operation
    const cuts: Record<string, number> = {
      facing1: 100 * 60 * 0.5,
      pocket1: pocketVolume(40, 25, 4, 8, 2),
      drill1: drillVolume(6, 19.5),
      drill2: drillVolume(6, 12),
      drill3: drillVolume(6, 12, 118),
      drill4: drillVolume(6, 12, 118),
      // 6 mm slot around 84 × 44 R5, less four 8 × 6 × 3 tabs
      profile1: (roundedRectArea(96, 56, 11) - roundedRectArea(84, 44, 5)) * 19.5 - 4 * 8 * 6 * 3,
    }
    expect(at(part, []).volume).toBeCloseTo(120_000, 3)
    let left = 120_000
    for (const [i, id] of ids.entries()) {
      left -= cuts[id]!
      const e = at(part, ids.slice(0, i + 1))
      expect(Math.abs(e.volume - left), id).toBeLessThanOrEqual(testPartChordBound())
      expect(owners(e), id).toEqual(new Set(['stock', ...ids.slice(0, i + 1)]))
    }
    expect(left).toBeCloseTo(testPartVolume(), 6)
    expect(kernel.liveObjects()).toBe(0)
  })

  it('ends at the finished part, mesh and all', () => {
    const part = testPart()
    const whole = expectOk(kernel.withSolids((s) => evaluatePart(part, s)))
    const last = at(
      part,
      part.operations.map((o) => o.id),
    )
    const { positions, indices, triangleSurface, surfaces, volume } = whole
    expect(last).toMatchObject({ positions, indices, triangleSurface, surfaces, volume })
    expect(Object.keys(last)).not.toContain('warnings')
  })

  it('keeps the heights of the whole part, in its order, and skips unknown ids', () => {
    const part = testPart()
    // without the facing the pocket still ends 8.5 below the raw top: 0.5 more to cut above it
    const e = at(part, ['drill2', 'gone', 'pocket1'])
    const cut = pocketVolume(40, 25, 4, 8, 2) + 0.5 * roundedRectArea(40, 25, 4)
    const left = 120_000 - cut - drillVolume(6, 12.5)
    expect(Math.abs(e.volume - left)).toBeLessThanOrEqual(testPartChordBound())
    expect(stepInput(part, ['drill2', 'gone', 'pocket1']).operations).toEqual([
      part.operations[1],
      part.operations[3],
    ])
  })

  it('cuts a part of a clone group', () => {
    const hole = (i: number): OperationGeometry => ({
      kind: 'drilling',
      id: `h${i}`,
      onZ: 0,
      center: [10 + 10 * i, 10],
      diameter: 4,
      bottom: { kind: 'flat', depth: 5 },
    })
    const input: PartGeometryInput = {
      stock: { length: 60, width: 20, thickness: 10 },
      operations: [hole(0), hole(1), hole(2), { kind: 'facing', id: 'f', depth: 1 }],
      cloneGroups: [['h0', 'h1', 'h2']],
    }
    expect(stepInput(input, ['h0', 'h2']).cloneGroups).toEqual([['h0', 'h2']])
    expect(stepInput(input, ['f'])).not.toHaveProperty('cloneGroups')
    expect(owners(at(input, ['h0', 'h2']))).toEqual(new Set(['stock', 'h0', 'h2']))
  })

  it('shares the operations’ solids with the normal evaluation', async () => {
    const own = expectOk(await loadManifold())
    own.keepSolids(300_000)
    const cache = new OperationCache()
    const part = testPart()
    expectOk(own.withSolids((s) => evaluatePart(part, s, undefined, undefined, cache)))
    const built = cache.size
    expectOk(
      own.withSolids((s) =>
        evaluateStep(stepInput(part, ['facing1', 'pocket1']), s, undefined, undefined, cache),
      ),
    )
    expect(cache.size).toBe(built)
  })

  it('leaves no objects when it is aborted, at any step', () => {
    const input = stepInput(testPart(), ['facing1', 'pocket1', 'drill1'])
    let total = 0
    const count = { step: () => (total++, Ok(undefined)) }
    expectOk(kernel.withSolids((s) => evaluateStep(input, s, count)))
    expect(total).toBeGreaterThan(4)
    for (let stop = 0; stop < total; stop++) {
      let n = 0
      const steps = { step: () => (n++ === stop ? fail('op.aborted', 'aborted') : Ok(undefined)) }
      expectErrCode(
        kernel.withSolids((s) => evaluateStep(input, s, steps)),
        'op.aborted',
      )
      expect(kernel.liveObjects()).toBe(0)
    }
  })
})
