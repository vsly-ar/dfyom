// @module-tag heavy
// DF1397: links put on the wrong toolpath (as before the fix: always the one before in the list)
// are refused by the export, whatever numbered them.
// Doc: docs/modes/safe-links.md#entry-guard-df1397
import { expect, it, vi } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { rect, skinSheet } from '../plan/skin.fixture'
import { addMachine } from '../plan/tiling-oracle.testing'
import type * as Links from '../toolpath/links'
import { exportPlan } from './plan-export'

vi.mock('../toolpath/links', async (original) => {
  const real = await original<typeof Links>()
  type Args = Parameters<typeof real.planLinks>
  const wrong = (made: ReturnType<typeof real.planLinks>, ops: Args[0]) => {
    const edits = made.links.flatMap((l) =>
      l.edit === undefined ? [] : [{ index: l.index, from: l.index - 1, ...l.edit }],
    )
    const toolpaths = ops.map((o) => o.toolpath)
    return { ...made, toolpaths: real.programToolpaths(toolpaths, edits, made.raised) }
  }
  return {
    ...real,
    planLinks: (...args: Args) => wrong(real.planLinks(...args), args[0]),
    planningLinks: function* (...args: Args) {
      return wrong(yield* real.planningLinks(...args), args[0])
    },
  }
})

type Pocket = readonly [x: number, length: number, width: number, depth: string, on?: string]

it.each([
  [
    'on the stock top',
    [
      [30, 27, 30, '3 mm'],
      [90, 27, 30, '3 mm'],
      [150, 27, 30, '3 mm'],
    ],
    1,
    /^Pocket 3: .* Z -?[\d.]+, over/,
  ],
  // a G0 from Z 10 to Z -10, through the stock beside the deep pocket
  [
    'a rapid to a deep pocket’s floor',
    [
      [160, 70, 60, '12 mm'],
      [20, 27, 30, '3 mm'],
      [143, 20, 20, '1 mm', 'pocket1.floor'],
      [175, 20, 20, '1 mm', 'pocket1.floor'],
    ],
    2,
    /^Pocket 4: .* Z -10, over/,
  ],
] as [string, Pocket[], number, RegExp][])(
  'a link that rewrote the wrong operation stops the export: %s',
  async (_, pockets, middle, message) => {
    const s = await skinSheet({ stock: { thickness: '20 mm' } })
    for (const [x, length, width, depth, on] of pockets)
      await s.run('design.pocket.add', {
        partId: s.partId,
        ...(on === undefined ? {} : { on }),
        shape: { ...rect([x, 60], length, width), cornerRadius: '6.5 mm' },
        depth,
      })
    const planId = await s.planIt({
      machineLibraryItemId: await addMachine(s, { x: '400', y: '300' }),
    })
    const setup = () => s.plan(planId).setups[0]!
    const update = (args: object) =>
      s.run('plan.setup.update', { planId, setupId: setup().id, ...args })
    const run = () => exportPlan(s.d.doc, planId, s.services as never, {})
    await update({ clampHeight: '0 mm' })
    expectOk(await run())
    const mid = setup().operations.find((o) =>
      o.designOperationIds.includes(`pocket${middle + 1}`),
    )!.id
    const passes = setup()
      .passes.filter((p) => p.targets.some((t) => t.op === mid))
      .map((p) => ({ id: p.id, cut: true }))
    await s.run('plan.operation.update', { planId, planOperationId: mid, passes })
    const e = expectErrCode(await run(), 'plan.links.collision')
    expect(e.message).toMatch(message)
    expect(e.message).toMatch(/sideways .* set Retraction to Full and export again$/)
    expect(e.issues[0]).toMatchObject({ rule: 'slantedEntry' })
    await update({ retraction: 'full' })
    expectOk(await run())
  },
)
