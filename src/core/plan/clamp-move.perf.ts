// What a clamp moved on a large plan costs (docs/architecture/commands.md#kept-without-the-workholding):
// the Z references and touch-off places alone, and the whole warning list.
import { expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { loadPlan } from './plan'
import { clamps, port, queryPlan } from './plan-queries.fixture'
import { setupTouchOffs } from './touch-off'
import { planZReferences } from './z-reference'

const median = (xs: readonly number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

const timed = (run: () => unknown): number => {
  const t = performance.now()
  run()
  return performance.now() - t
}

it('finds the touch-off spots again fast after a clamp moved', async () => {
  const p = await queryPlan({ pockets: 50, drills: 4, length: 400, width: 300 })
  p.query('plan.warning.list')
  await p.generate()
  p.query('plan.warning.list')
  const first = expectOk(loadPlan(p.d.doc, p.planId, 'test'))
  const spots = planZReferences(first, port).flatMap((r) => r.zRef?.at ?? [])
  /** Ten moves of the clamps, `on` the first spots of the plan or nowhere near one. */
  const move = async (on: boolean) => {
    const refs: number[] = []
    const all: number[] = []
    for (let i = 0; i < 10; i++) {
      const blocks = [0, 2, 4].map((k) => ({
        kind: 'block',
        center: [`${spots[k]! + i}`, `${spots[k + 1]!}`],
        length: '12',
        width: '12',
        top: '10',
      }))
      await p.run('plan.workholding.set', {
        planId: p.planId,
        setupId: p.setupId,
        items: [...clamps('12', `${60 + i}`), ...(on ? blocks : [])],
      })
      const plan = expectOk(loadPlan(p.d.doc, p.planId, 'test'))
      refs.push(
        timed(() => {
          planZReferences(plan, port)
          for (const s of plan.setups) setupTouchOffs(plan, s, port)
        }),
      )
      all.push(timed(() => p.query('plan.warning.list')))
    }
    console.log(
      `${on ? 'on the spots' : 'beside them'}: references and places ${median(refs).toFixed(1)} ms, warnings after them ${median(all).toFixed(1)} ms`,
    )
    return median(refs)
  }
  console.log(`${spots.length / 2} tool runs`)
  expect(await move(false)).toBeLessThan(45) // 11 ms (1 before DF1592)
  expect(await move(true)).toBeLessThan(200) // 70 ms (1): a new place for every run
})
