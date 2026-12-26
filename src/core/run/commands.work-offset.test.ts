// @module-tag heavy
// Hardening DF1205: a leftover `G92` or tool length offset blocks a run, Continue at a tool change,
// a work zero and a probe until it is cleared; Stop, hold, resume and jogs are never held back.
// Through the run commands, on a real-type (loopback) connection.
// Doc: docs/modes/run-machine.md#leftover-offsets-df1205
import { afterEach, describe, expect, it } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { agent, closeClients, sleep, ui, waitFor } from './commands.fixture'
import { begin, connect, finish, kept, part, type T } from './commands.run.fixture'

afterEach(closeClients)

const FILE = '/files/part.nc'
const PROGRAM = [
  'G21 G90',
  'G0 Z5',
  'G0 X10 Y10',
  'G1 Z-1 F900',
  'G0 Z5',
  'T2 M6',
  'G0 X12 Y10',
  'G1 Z-2 F900',
  'G1 X40 F300',
  'G0 Z5',
  'M30',
].join('\n')

async function connected() {
  const t = await part(kept(), false, false, true, new Map([[FILE, PROGRAM]]))
  await connect(t, 'serial')
  return { t, port: t.serial!.opened[0]! }
}
const refused = (r: AppResult<unknown>) => {
  const e = expectErrCode(r, 'run.state')
  expect(e.issues[0]?.rule).toBe('workOffsetActive')
  return e
}
/** The job's own checks refuse. */
const startRefused = async (t: T) => {
  const { jobId } = expectOk(await t.run('run.job.start', { file: FILE }, ui)) as { jobId: string }
  refused(await t.d.job(jobId).unwrap().result)
}
const clear = (t: T, source = ui) => t.run('run.workOffset.clear', {}, source)
const zero = (t: T) => t.run('run.workZero.set', { axes: ['x'] }, ui)
const sent = (port: { written: number[] }, from = 0) =>
  String.fromCharCode(...port.written.slice(from))

describe('leftover offsets (DF1205)', () => {
  it('G92: a zero, a probe and a run are refused, nothing moves; Clear, then the run goes', async () => {
    const { t, port } = await connected()
    port.setOffsets({ g92: [0, 0, -3.2] })
    const { mpos, workZero } = t.status()
    const from = port.written.length
    expect(refused(await zero(t)).message).toBe(
      'the controller has a leftover offset: G92 (Z -3.200 mm); clear it first',
    )
    expect(t.status().workOffset).toEqual({ g92: [0, 0, -3.2] })
    const probe = expectOk(
      await t.run('run.machine.probeZ', { plateThickness: 5, feed: 300 }, ui),
    ) as { jobId: string }
    refused(await t.d.job(probe.jobId).unwrap().result)
    await startRefused(t)
    expect(sent(port, from)).not.toMatch(/G10|G38|G92|G0|G1/)
    expect(t.status()).toMatchObject({ mpos, workZero })
    // a jog does not depend on the offsets
    expectOk(await t.run('run.machine.jog', { by: [1, 0, 0], feed: 3000 }, ui))
    // there and stopped: right after the jog the last status read may still be the Idle before it
    const there = () => t.status().state === 'Idle' && t.status().mpos[0] > mpos[0] + 0.99
    expect(await waitFor(there)).toBe(true)

    expectOk(await clear(t))
    expect(sent(port, from)).toMatch(/G92\.1\n/)
    expect(sent(port, from)).not.toMatch(/G49/)
    expect(t.status().workOffset).toBeUndefined()
    expect(t.status().wpos[2]).toBeCloseTo(t.status().mpos[2] - workZero[2], 3)
    expectOk(await finish(t, await begin(t, { file: FILE })))
  })

  it('set behind the app after the last read: the start itself finds it', async () => {
    const { t, port } = await connected()
    port.setOffsets({ toolLength: 1.5 })
    expect(t.status().workOffset).toBeUndefined()
    await startRefused(t)
    expect(await waitFor(() => t.status().job === undefined)).toBe(true)
    expect(t.status().workOffset).toEqual({ toolLength: [0, 0, 1.5] })
    expectOk(await clear(t))
    expect(sent(port)).toMatch(/G49\n/)
    expect(t.status().workOffset).toBeUndefined()
  })

  it('at a tool change: Continue waits for Clear; hold, resume and Stop do not', async () => {
    const { t, port } = await connected()
    const r = await begin(t, { file: FILE })
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    port.setOffsets({ g92: [2, 0, 0] })
    refused(await t.run('run.job.continue', { zIsRight: true }, ui))
    refused(await zero(t))
    expect(t.status()).toMatchObject({
      job: { phase: 'toolChange' },
      workOffset: { g92: [2, 0, 0] },
    })
    expectOk(await clear(t))
    port.setTimeScale(1)
    expectOk(await t.run('run.job.continue', { zIsRight: true }, ui))
    expect(await waitFor(() => t.status().state === 'Run')).toBe(true)
    // while it cuts: no `$#`, and neither the hold nor its end asks for one
    port.setOffsets({ g92: [2, 0, 0] })
    const from = port.written.length
    expectErrCode(await clear(t), 'run.state')
    expectOk(await t.run('job.pause', { jobId: r.jobId }, ui))
    expectOk(await t.run('job.resume', { jobId: r.jobId }, ui))
    await sleep(100)
    expect(sent(port, from)).not.toContain('$#')
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    expectErrCode(await r.result, 'op.aborted')
  })

  it('an agent is refused the same way', async () => {
    const { t, port } = await connected()
    port.setOffsets({ g92: [1, 0, 0] })
    refused(await zero(t))
    const e = refused(await t.run('run.job.check', { file: FILE }, agent))
    expect(e.issues[0]?.message).toBe('run.workOffset.clear clears it')
  })
})
