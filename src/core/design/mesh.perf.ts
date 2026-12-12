/**
 * Mesh import budgets on the enclosure STL (docs/modes/reference-tools.md#test-plans): its levels from the top,
 * the bottom's foot holes, a mid-wall reference section and the worker's ghost mesh with edges.
 * Wall-clock budgets, so outside `npm run check` (hardening DF625: a timing in a check test fails
 * on a loaded machine; what each one finds is checked in mesh-levels, mesh-holes,
 * reference-section and mesh-section.test.ts): `npm run perf`.
 */
import { expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { stlMesh } from '../workers/tasks'
import { meshHoles } from './mesh-holes'
import { meshLevels } from './mesh-levels'
import { sectionChains } from './mesh-section'
import { fitSection } from './reference-section'
import { createStlParser, STL_LIMITS, StlPositions } from './stl'
import {
  ENCLOSURE_FULL_TRIANGLES,
  ENCLOSURE_TRIANGLES,
  enclosureFullStl,
  enclosureStl,
} from './stl.testing'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function enclosure(): Float32Array {
  const bytes = enclosureFullStl()
  const keep = new StlPositions(ENCLOSURE_FULL_TRIANGLES)
  const p = expectOk(createStlParser(bytes.length, STL_LIMITS, keep.add))
  expectOk(p.push(bytes))
  expectOk(p.finish())
  return keep.positions()
}

const timed = <T>(fn: () => T): { value: T; ms: number } => {
  const t0 = performance.now()
  const value = fn()
  return { value, ms: performance.now() - t0 }
}

it('the enclosure’s levels from its top in under 2 s (≈ 120 ms on the dev machine)', () => {
  const positions = enclosure()
  const top = 60.523
  const matrix = [...IDENTITY.slice(0, 12), 0, 0, -top, 1]
  const opts = { minArea: 1, limit: 32, sides: 'both' as const, extent: top }
  const { value, ms } = timed(() => expectOk(meshLevels(positions, matrix, opts)))
  expect(value.levels.length).toBeGreaterThan(0)
  expect(ms).toBeLessThan(2000)
})

it('the four foot holes from the bottom in under 5 s (≈ 0.2 s on the dev machine)', () => {
  const positions = enclosure()
  const bottom = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]
  const { value, ms } = timed(() =>
    expectOk(meshHoles(positions, bottom, { maxDiameter: 50, limit: 64 })),
  )
  expect(value.holes.length).toBeGreaterThanOrEqual(4)
  expect(ms).toBeLessThan(5000)
})

it('a mid-wall reference section in under 2 s (≈ 6 ms on the dev machine)', () => {
  const positions = enclosure()
  const { value, ms } = timed(() =>
    fitSection(expectOk(sectionChains(positions, IDENTITY, 20)), {
      tolerance: 0.01,
      cornerAngle: 15,
    }),
  )
  expect(value).toHaveLength(2)
  expect(ms).toBeLessThan(2000)
})

it('the worker sends the ghost mesh with its edges in under 5 s', async () => {
  const workers = createInProcessWorkers({
    files: memoryFiles(new Map([['/e.stl', enclosureStl()]])),
  })
  const ctl = { signal: new AbortController().signal, progress: () => undefined }
  const t0 = performance.now()
  const mesh = expectOk(
    await workers.run(stlMesh, { path: '/e.stl', triangles: ENCLOSURE_TRIANGLES }, ctl),
  )
  expect(performance.now() - t0).toBeLessThan(5_000)
  expect(mesh.edges.length / 6).toBeGreaterThan(100)
})
