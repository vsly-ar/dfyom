// @module-tag heavy
// DF1402: the Stats summary over generated toolpaths: a roughing pass with the clearing's tool and
// no stock to leave leaves the clearing nothing; every other pass shows a time.
// Doc: docs/modes/plan-v0.3.md#a-pass-with-nothing-to-cut-df1402
import { expect, it } from 'vitest'
import { block, built, rectangle } from '../../../../../core/plan/feed-oracle.testing'
import { operationPasses } from '../../../../../core/plan/passes/persisted'
import { passPlanOperationId } from '../../../../../core/plan/passes/roughing'
import { addRoughPass, opsOf } from '../../../../../core/plan/plan.fixture'
import { passStatsSummary } from './PassStats'

const summaries = async (roughed: boolean) => {
  const b = await built(
    block(),
    async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        shape: rectangle('50', '30', '30', '24', '4'),
        depth: '4',
      })
    },
    async (s, planId) => {
      if (!roughed) return
      // the roughing takes the operation's tool; nothing left on the walls and the floor
      const id = opsOf(s.plan(planId))[0]!.id
      await addRoughPass(s, planId, [id], { wall: '0', floor: '0' })
    },
  )
  await b.generate()
  const plan = b.s.plan(b.planId)
  const op = opsOf(plan)[0]!
  return Object.fromEntries(
    operationPasses(plan, op).map((p) => {
      const own = passPlanOperationId(op.id, p)
      const input = b.inputs().find((i) => i.planOperationId === (own ?? op.id))!
      return [
        p.type,
        passStatsSummary(b.toolpath(input), own === undefined ? p.type : undefined, false),
      ]
    }),
  )
}

it('each pass its own time', async () => {
  expect(await summaries(false)).toEqual({
    clear: expect.stringMatching(/^\d/) as string,
    walls: expect.stringMatching(/^\d/) as string,
  })
})

it('a clearing the roughing left nothing: Nothing to cut', async () => {
  const all = await summaries(true)
  expect(all).toMatchObject({
    rough: expect.stringMatching(/^\d/) as string,
    clear: 'Nothing to cut',
  })
})
