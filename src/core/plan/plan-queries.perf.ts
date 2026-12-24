/**
 * What the Plan window asks after one edit, of a plan with 56 operations (hardening DF1219), and
 * the warning list with every toolpath current, against the limits of the slices KE1–KE3 and KE5 in
 * docs/plans/proposal-plan-worker.md#slices (measured there at a load of 5 or less). Run:
 * `npm run perf`.
 */
import { expect, it } from 'vitest'
import { queryPlan, ui, type QueryPlan } from './plan-queries.fixture'

const LARGE = { pockets: 50, drills: 4, length: 400, width: 300 }
const EDITS = 10

const median = (xs: readonly number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

const timed = (run: () => unknown): number => {
  const t = performance.now()
  run()
  return performance.now() - t
}

/** Each query's time (ms) after an edit, in the window's order. */
function ask(p: QueryPlan): Record<string, number> {
  const out: Record<string, number> = {
    pending: timed(() => p.d.query('project.pending.get', {}, ui)),
    operations: timed(() => p.query('plan.operation.list')),
    warnings: timed(() => p.query('plan.warning.list')),
    stale: timed(() => p.query('plan.stale.list')),
    toolpaths: timed(() => {
      for (const o of p.ops()) p.query('plan.toolpath.get', { planOperationId: o.id })
    }),
  }
  out['all'] = Object.values(out).reduce((a, b) => a + b, 0)
  return out
}

it('answers the queries of an edit, and the warning list again, within the limits', async () => {
  const p = await queryPlan(LARGE)
  // the window has shown the findings before it generates
  p.query('plan.warning.list')
  await p.generate()
  const op = p.pocketOps()[25]!.id
  const report = (name: string, ms: number) => console.log(`${name.padEnd(40)} ${ms.toFixed(1)} ms`)
  console.log(`${p.ops().length} operations`)

  const first = timed(() => p.query('plan.warning.list'))
  report('warnings, first after Generate', first)
  const again = median(Array.from({ length: 5 }, () => timed(() => p.query('plan.warning.list'))))
  report('warnings, asked again', again)

  const command: number[] = []
  const after: Record<string, number>[] = []
  for (let i = 0; i <= EDITS; i++) {
    const t = performance.now()
    await p.feed(op, 700 + i)
    if (i > 0) command.push(performance.now() - t)
    const times = ask(p)
    if (i > 0) after.push(times)
  }
  report('the command', median(command))
  const of = (name: string) => median(after.map((x) => x[name]!))
  for (const name of Object.keys(after[0]!)) report(`after a feed edit: ${name}`, of(name))

  // the slices' limits are for the bundled code; vitest's runs about a third slower
  expect(of('warnings')).toBeLessThan(220) // KE1: 170, before it 287
  expect(again).toBeLessThan(140) // KE2: 100, before it 550
  expect(first).toBeLessThan(265) // KE5: 200, before it 3 600
  expect(of('toolpaths')).toBeLessThan(25) // KE3: 15, before it 66
})
