// @module-tag heavy
// DF1562: a run with Z0 on a surface that is oblique in its setup does not start, on the virtual
// machine nor on a real connection (the loopback emulator).
// Doc: docs/modes/z-reference.md#a-tilted-setup-df1562
import { afterEach, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { closeClients, setup, ui } from './commands.fixture'
import { begin, connect, type Target } from './commands.run.fixture'

afterEach(closeClients)

const square = (x: string, a: string) => ({
  kind: 'rectangle',
  center: [x, '30'],
  length: a,
  width: a,
  cornerRadius: '4',
})

it.each<Target>(['virtual', 'serial'])(
  '%s: a floor on a plane chosen for Z0 of the top stops Start run',
  async (target) => {
    const t = await setup({
      region2d: true,
      serial: (settings) => ({ emulator: { settings, trace: true }, timeScale: 50 }),
      part: async (s) => {
        const { partId } = s
        await s.run('design.plane.set', { partId, angle: '10°' })
        await s.run('design.pocket.add', { partId, shape: square('25', '20'), depth: '3' })
        await s.run('design.pocket.add', {
          partId,
          on: 'plane1',
          shape: square('70', '16'),
          depth: '2',
        })
      },
    })
    const { planId } = t
    const setups = () => t.s.plan(planId).setups
    const tilted = setups().find((x) => x.plane !== undefined)!
    expectOk(await t.run('plan.setup.move', { planId, setupId: tilted.id, toIndex: 0 }, ui))
    const top = setups().find((x) => x.plane === undefined)!
    expectOk(
      await t.run(
        'plan.operation.update',
        { planId, planOperationId: top.operations[0]!.id, zRef: { surface: 'pocket2.floor' } },
        ui,
      ),
    )
    await connect(t, target)
    const { result } = await begin(t, { setupId: top.id })
    const e = expectErrCode(await result, 'plan.check')
    expect(e.issues[0]).toMatchObject({ rule: 'notLevel', params: { surface: 'pocket2.floor' } })
    expect(t.status().job).toBeUndefined()
  },
  60_000,
)
