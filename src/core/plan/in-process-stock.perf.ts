/**
 * The in-process stock mesh's budget (C5, docs/modes/cut-state.md#in-process-stock-display-c5):
 * the faced block less the cut pocket, the truth's surface (≈ 142 k vertices), in under 1 s, fast
 * enough to run in the window. A wall-clock budget, so outside `npm run check` (hardening DF625;
 * the mesh itself: in-process-stock.test.ts): `npm run perf`.
 */
import { expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { inProcessStock, inProcessStockInput } from './in-process-stock'
import { cutPart } from './in-process-stock.fixture'

it('the faced top and the cut pocket in under 1 s', async () => {
  const { s, toolpathOf, loaded } = await cutPart()
  await s.run('design.part.update', { partId: s.partId, alreadyCut: ['facing1', 'pocket1'] })
  await s.run('project.apply', {})
  const input = inProcessStockInput(loaded(), toolpathOf)
  if (input.kind !== 'ready') throw new Error(`not ready: ${JSON.stringify(input)}`)
  const t0 = performance.now()
  const mesh = expectOk(inProcessStock(input.simulate, input.stamps))
  expect(performance.now() - t0).toBeLessThan(1000)
  expect(mesh.positions.length / 3).toBeLessThan(160_000)
})
