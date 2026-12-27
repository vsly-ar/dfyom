/**
 * How long an export holds the main process (hardening DF1435, docs/architecture/workers.md
 * #an-export-in-slices): its toolpaths current, through a real worker, the program made anew and
 * then only its header changed. Run: `npm run perf`.
 */
import { afterAll, expect, inject, it } from 'vitest'
import { nodeCavalierWasm } from '../../core/geometry/2d/testing/node-wasm'
import { createOvercutService } from '../../core/plan/overcut-service'
import { queryPlan, ui } from '../../core/plan/plan-queries.fixture'
import { planExport, type ExportFiles } from '../../core/post/plan-export'
import { createWorkerPool } from '../../core/workers/pool'
import { planOvercutTask } from '../../core/workers/tasks'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeWorkerFactory, readManifoldWasm } from './node'

const pool = createWorkerPool({
  factory: nodeWorkerFactory(inject('workerEntry')),
  wasm: readManifoldWasm,
  region2dWasm: () => nodeCavalierWasm().slice().buffer as ArrayBuffer,
})
afterAll(() => pool.terminate())

/** The times (ms) the event loop did not turn while `work` ran, longest first, and the whole. */
async function holds(work: () => Promise<unknown>): Promise<{ held: number[]; whole: number }> {
  const held: number[] = []
  let on = true
  const t0 = performance.now()
  let last = t0
  const turn = () => {
    const now = performance.now()
    held.push(now - last)
    last = now
    if (on) setImmediate(turn)
  }
  setImmediate(turn)
  await work()
  on = false
  held.push(performance.now() - last)
  return { held: held.sort((a, b) => b - a), whole: performance.now() - t0 }
}

it.each([
  ['18 operations', { pockets: 12, drills: 4, length: 250, width: 200 }],
  ['56 operations', { pockets: 50, drills: 4, length: 400, width: 300 }],
])('%s: exported without holding the main process', async (name, size) => {
  const p = await queryPlan(size, pool)
  // the fixture's clamps lie in the outline: no program could be exported
  const { planId, setupId } = p
  await p.run('plan.workholding.set', { planId, setupId, items: [] })
  await p.evaluate()
  const overcut = createOvercutService((i, signal) =>
    pool.run(planOvercutTask, i, { signal, progress: () => undefined }),
  )
  const services = {
    ...p.services,
    overcut,
    exportFiles: {
      write: (filePath: string) => Promise.resolve(Ok({ filePath })),
    } as unknown as ExportFiles,
  }
  const args = { planId, setupId, target: '/tmp/x.nc', confirm: true }
  // the toolpaths current, as after Generate; then changed, so the export generates one itself
  for (const generated of [true, false]) {
    const longest: number[] = []
    for (let i = 0; i < 4; i++) {
      await p.feed(p.pocketOps()[0]!.id, (generated ? 700 : 800) + i)
      if (generated) {
        const { operations } = await p.generate()
        expect(operations.filter((o) => o.status === 'failed')).toEqual([])
      }
      p.query('plan.warning.list')
      const { held, whole } = await holds(async () =>
        expectOk(await planExport.run(p.d.doc, args, { services, source: ui } as never)),
      )
      longest.push(held[0]!)
      const three = held.slice(0, 3).map((x) => x.toFixed(0))
      console.log(
        `${name}, ${generated ? 'generated' : 'one toolpath stale'}: export ${whole.toFixed(0)} ms, longest holds ${three.join(', ')} ms`,
      )
    }
    expect(Math.min(...longest)).toBeLessThan(300)
  }
})
