// @module-tag heavy
// Hardening DF1216: Continue at a tool change is refused while the program after it does not fit
// the travel at the zero just set; the run stays paused, nothing is sent, and goes on once it fits.
// Through the run commands, on a virtual and a real-type (loopback) connection.
// Doc: docs/modes/run.md#the-travel-after-a-tool-change-df1216
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { agent, closeClients, sleep, ui, waitFor } from './commands.fixture'
import { begin, connect, finish, kept, part, type T, type Target } from './commands.run.fixture'

afterEach(closeClients)

const FILE = '/files/part.nc'
/** Tool 1 is in; tool 2 goes shallow first, then to −10.2; tool 3 to `deep`. */
const program = (deep: string) =>
  [
    'G21 G90',
    'G0 Z5',
    'G0 X10 Y10',
    'G1 Z-1 F900',
    'G0 Z5',
    'T2 M6',
    'G0 X12 Y10',
    'G0 Z5',
    'G1 Z-3 F900',
    'G1 X15',
    'G1 Z-10.2',
    'G0 Z5',
    'T3 M6',
    'G0 X20 Y20',
    'G0 Z5',
    `G1 Z${deep} F900`,
    'G0 Z5',
    'M30',
  ].join('\n')

async function started(target: Target, deep = '-2') {
  const t = await part(kept(), false, false, true, new Map([[FILE, program(deep)]]))
  await connect(t, target)
  const r = await begin(t, { file: FILE })
  await atTool(t, 2)
  return { t, r }
}
const atTool = async (t: T, n: number) =>
  expect(
    await waitFor(
      () => t.status().job?.phase === 'toolChange' && t.status().job?.toolChange?.n === n,
    ),
  ).toBe(true)
const next = (t: T, source = ui) => t.run('run.job.continue', {}, source)
/** Touched off: the work Z zero at machine Z `z`. */
const zeroAt = async (t: T, z: number) => {
  const values = [0, 0, t.status().mpos[2] - z]
  expectOk(await t.run('run.workZero.set', { axes: ['z'], values }, ui))
}
const bottom = (t: T) => -t.client.controllerSettings!['132']!

describe('Continue at a tool change (DF1216)', () => {
  it.each(['virtual', 'serial'] as const)(
    'refuses a zero too low for the deepest cut, stays paused, and goes on once it fits: %s',
    async (target) => {
      const { t, r } = await started(target)
      // the case met at the machine: 6.07 mm above the end of the travel, 10.2 mm to cut
      await zeroAt(t, bottom(t) + 6.07)
      expect(t.status().job?.zeroMisses).toMatchObject([{ axis: 'z', end: 'low', at: -10.2 }])
      const { mpos, job } = t.status()
      const e = expectErrCode(await next(t), 'run.softLimit')
      expect(e.message).toBe(
        'With this tool the program goes down to Z -10.2 mm, 4.13 mm past the bottom of the Z travel. The tool sticks out too little: pull it out by at least 4.13 mm, touch off again, then continue.',
      )
      expect(e.issues[0]).toMatchObject({
        rule: 'toolChangeTravel',
        params: { axis: 'z', end: 'low', at: -10.2 },
      })
      await sleep(50)
      expect(t.status().mpos).toEqual(mpos)
      expect(t.status().job).toMatchObject({
        phase: 'toolChange',
        line: job!.line,
        sent: job!.sent,
      })
      // the operator can jog and touch off again
      expectOk(await t.run('run.machine.jog', { by: [0, 0, -1], feed: 600 }, ui))
      expect(
        await waitFor(
          () => t.status().state === 'Idle' && Math.abs(t.status().mpos[2] - mpos[2] + 1) < 0.01,
        ),
      ).toBe(true)
      await zeroAt(t, bottom(t) + 10.2)
      expect(t.status().job?.zeroMisses).toBeUndefined()
      expect(expectOk(await finish(t, r))).toMatchObject({ file: FILE })
    },
  )

  it('says the same to an agent', async () => {
    const { t, r } = await started('virtual')
    await zeroAt(t, bottom(t) + 6.07)
    expect(expectErrCode(await next(t, agent), 'run.softLimit').message).toContain('4.13 mm')
    // Stop is never held back
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    expectErrCode(await r.result, 'op.aborted')
  })

  it('refuses only the tool change whose own cuts do not fit', async () => {
    const { t, r } = await started('virtual', '-20')
    await zeroAt(t, bottom(t) + 12)
    expectOk(await next(t))
    await atTool(t, 3)
    // the same zero: 20 mm do not fit where 10.2 did
    const e = expectErrCode(await next(t), 'run.softLimit')
    expect(e.issues[0]?.params).toMatchObject({ axis: 'z', end: 'low', at: -20 })
    await zeroAt(t, bottom(t) + 21)
    expectOk(await finish(t, r))
  })

  it('refuses a zero too high for the clearance height, and an X zero moved in the wait', async () => {
    const { t, r } = await started('virtual')
    await zeroAt(t, -2)
    const high = expectErrCode(await next(t), 'run.softLimit')
    expect(high.issues.map((i) => i.params)).toMatchObject([{ axis: 'z', end: 'high', at: 5 }])
    expect(high.message).toContain('push it in by at least 3 mm')
    await zeroAt(t, -40)
    const x = t.status().mpos[0]
    // X0 15 mm from the right end: the third tool goes to X20
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [x + 15, 0, 0] }, ui))
    const side = expectErrCode(await next(t), 'run.softLimit')
    expect(side.issues.map((i) => i.params)).toMatchObject([{ axis: 'x', end: 'high', at: 20 }])
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [x + 40, 0, 0] }, ui))
    expectOk(await finish(t, r))
  })

  it('leaves a program that fits, a feed hold and its resume alone', async () => {
    const { t, r } = await started('virtual')
    expect(t.status().job?.zeroMisses).toBeUndefined()
    expectOk(await t.run('job.pause', { jobId: r.jobId }, ui))
    expectOk(await t.run('job.resume', { jobId: r.jobId }, ui))
    expectOk(await finish(t, r))
  })
})
