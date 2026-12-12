/**
 * Line E1's evaluation budget (docs/modes/engraved-patterns.md#implementation-e1): the removal
 * solid of ≈ 1 400 mm of line (20 copies of a 71.4 mm curve, 60° V-bit, 0.2 → 1 mm) in under 5 s
 * (0.53 s measured). A wall-clock budget, so outside `npm run check` (hardening DF625; the
 * volumes: line.test.ts): `npm run perf`.
 */
import { beforeAll, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { arc, line } from './2d/model'
import { evaluatePart } from './evaluate'
import { loadManifold } from './manifold'
import type { LineGeometry, Shape, StockGeometry } from './model'
import type { SolidKernel } from './solid-port'

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const STOCK: StockGeometry = { length: 100, width: 60, thickness: 10 }

it('costs within the evaluation budget on ≈ 1 400 mm of line (measured, E1)', () => {
  const paths = Array.from({ length: 20 }, (_, i): Shape => ({
    center: [50, 4 + i * 2.6],
    contour: {
      kind: 'path',
      path: { elements: [line([-30, 0], [10, 0]), arc([10, 0], [30, 0], [20, 0], true)] },
    },
  }))
  const op: LineGeometry = {
    kind: 'line',
    id: 'line1',
    onZ: 0,
    paths,
    depth: { start: 0.2, end: 1 },
    cutter: { kind: 'vBit', diameter: 6, angle: 60, tipDiameter: 0 },
  }
  const t0 = performance.now()
  const e = expectOk(kernel.withSolids((s) => evaluatePart({ stock: STOCK, operations: [op] }, s)))
  expect(performance.now() - t0).toBeLessThan(5_000)
  expect(e.volume).toBeLessThan(STOCK.length * STOCK.width * STOCK.thickness)
  expect(kernel.liveObjects()).toBe(0)
})
