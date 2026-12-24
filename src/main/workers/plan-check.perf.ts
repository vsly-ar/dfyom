/**
 * The checks of new toolpaths on the toolpath lane, through a real worker (hardening DF1261, KE5;
 * docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5): how long the main thread is held
 * by them until the end of the job, the first warning list after it, and the longest
 * step of the task. Run: `npm run perf`.
 */
import { afterAll, expect, inject, it } from 'vitest'
import type { WorkerPort } from '../../core/commands/jobs'
import { nodeCavalierWasm } from '../../core/geometry/2d/testing/node-wasm'
import { queryPlan } from '../../core/plan/plan-queries.fixture'
import { checkingNewToolpaths, type SetupCheckRequest } from '../../core/plan/setup-check'
import { createWorkerPool } from '../../core/workers/pool'
import { nodeWorkerFactory, readManifoldWasm } from './node'

const pool = createWorkerPool({
  factory: nodeWorkerFactory(inject('workerEntry')),
  wasm: readManifoldWasm,
  region2dWasm: () => nodeCavalierWasm().slice().buffer as ArrayBuffer,
})
afterAll(() => pool.terminate())

const timed = (run: () => unknown): number => {
  const t = performance.now()
  run()
  return performance.now() - t
}

/** The longest time the event loop did not turn since `reset`. */
function heldRecorder() {
  let on = true
  let last = performance.now()
  let longest = 0
  const turn = () => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
    if (on) setImmediate(turn)
  }
  turn()
  return {
    /** From here on; returns the longest before it. */
    thisTurn: () => {
      const before = longest
      longest = 0
      return before
    },
    stop: () => {
      on = false
      return Math.max(longest, performance.now() - last)
    },
  }
}

it.each([
  ['18 operations', { pockets: 12, drills: 4, length: 250, width: 200 }],
  ['56 operations', { pockets: 50, drills: 4, length: 400, width: 300 }],
])('%s: checked without holding the main thread', async (name, size) => {
  const report = (what: string, ms: number) =>
    console.log(`${`${name}: ${what}`.padEnd(60)} ${ms.toFixed(1)} ms`)
  const held: number[] = []
  const first: number[] = []
  // DF1327: by the generation before the checks (the air trim of a late operation), per round
  const generating: number[] = []
  const whole: number[] = []
  let request: SetupCheckRequest | undefined
  let recorder: ReturnType<typeof heldRecorder> | undefined
  let task = 0
  const workers: WorkerPort = {
    run: async (t, input, ctl) => {
      const t0 = performance.now()
      // the turn that made the request counts, the generation's before it do not
      if (t.name === 'plan.check' && recorder !== undefined) generating.push(recorder.thisTurn())
      const r = await pool.run(t, input, ctl)
      if (t.name === 'plan.check') {
        request = input as unknown as SetupCheckRequest
        task = performance.now() - t0
      }
      return r
    },
  }
  const p = await queryPlan(size, workers)
  // the window has shown the findings before it generates
  p.query('plan.warning.list')
  for (let i = 0; i < 5; i++) {
    for (const o of p.pocketOps()) await p.feed(o.id, 700 + i)
    p.query('plan.warning.list')
    recorder = heldRecorder()
    const t0 = performance.now()
    const { operations } = await p.generate()
    whole.push(performance.now() - t0)
    expect(operations.filter((o) => o.status === 'failed')).toEqual([])
    held.push(recorder.stop())
    first.push(timed(() => p.query('plan.warning.list')))
  }
  report('the task, posted to answered', task)
  report('output check on the main thread', pool.lastStats('toolpath')!.outputCheckMs)
  report('longest hold of the main thread by them, best', Math.min(...held))
  report('Generate, with its checks, best', Math.min(...whole))
  report('longest hold of the main thread while generating, best', Math.min(...generating))
  report('first warning list after Generate, best', Math.min(...first))
  report(
    'asked again',
    timed(() => p.query('plan.warning.list')),
  )

  // the steps, in this process
  const steps: number[] = []
  const work = checkingNewToolpaths(request!)
  for (let done = false; !done;) steps.push(timed(() => (done = work.next().done === true)))
  steps.sort((a, b) => b - a)
  report(`longest of ${steps.length} steps`, steps[0]!)
  expect(steps[0]!).toBeLessThan(75) // 50 for the bundled code
  expect(Math.min(...held)).toBeLessThan(75) // 50 for the bundled code
  expect(Math.min(...first)).toBeLessThan(200)
})
