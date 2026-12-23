// @module-tag heavy
// Hardening DF1205: the Console through the run commands, on a real-type (loopback) connection and
// the virtual machine: what goes out, what is refused, and that nothing gets past the host's check.
// Doc: docs/modes/run-console.md#edge-cases-and-tests
import { afterEach, describe, expect, it } from 'vitest'
import type { AppResult } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { agent, closeClients, ui, waitFor } from './commands.fixture'
import { begin, connect, kept, part, type T } from './commands.run.fixture'
import type { ConsoleEffect } from './console-effect'
import type { ConsoleOutcome } from './host/protocol'

afterEach(closeClients)

const FILE = '/files/part.nc'
const PROGRAM = ['G21 G90', 'G0 Z5', 'G1 X10 F900', 'T2 M6', 'G0 X12', 'G1 X40 F300', 'M30']

async function connected(target: 'serial' | 'virtual' = 'serial') {
  const t = await part(kept(), false, false, true, new Map([[FILE, PROGRAM.join('\n')]]))
  await connect(t, target)
  return { t, port: t.serial!.opened.at(-1)! }
}
const send = (t: T, line: string, effects?: readonly ConsoleEffect[], source = ui) =>
  t.run('run.console.send', { line, ...(effects === undefined ? {} : { effects }) }, source)
const check = (t: T, line: string) =>
  expectOk(t.d.query('run.console.check', { line }, agent)).value
const answer = (r: AppResult<unknown>) => expectOk(r) as ConsoleOutcome
const rule = (r: AppResult<unknown>, code: Parameters<typeof expectErrCode>[1] = 'run.state') =>
  expectErrCode(r, code).issues[0]?.rule
/** The effects a line is refused with until they are confirmed. */
const effectsOf = (r: AppResult<unknown>, expected = 'consoleConfirm') => {
  expect(rule(r)).toBe(expected)
  return r.unwrapErr().frames[0]?.data?.['effects'] as ConsoleEffect[]
}
const confirmed = async (t: T, line: string) => send(t, line, effectsOf(await send(t, line)))
const sent = (port: { written: number[] }, from = 0) =>
  String.fromCharCode(...port.written.slice(from))

describe('the console (DF1205)', () => {
  it('reads: sent as classified, the answer with its ok', async () => {
    const { t, port } = await connected()
    const from = port.written.length
    expect(answer(await send(t, '  $g ; the modes'))).toMatchObject({ line: '$G' })
    expect(sent(port, from)).toContain('$G\n')
    expect(sent(port, from)).not.toContain('modes')
    const settings = answer(await send(t, '$$')).replies
    expect(settings).toEqual(expect.arrayContaining([expect.stringMatching(/^\$110=\d/)]))
    expect(settings.at(-1)).toBe('ok')
    expect(answer(await send(t, '?')).replies[0]).toMatch(/^<Idle\|MPos:/)
    expect(answer(await send(t, '$I')).replies.join()).toContain('[VER:')
  })

  it('what it does not know never reaches the port', async () => {
    const { t, port } = await connected()
    const from = port.written.length
    for (const [line, why] of [
      ['$RST=*', 'restoreDefaults'],
      ['G28', 'storedPosition'],
      ['G0 X1!', 'realTimeInLine'],
      ['$G\nG0 X100', 'severalLines'],
      ['$G\u0018', 'characters'],
      ['$G\u0085', 'severalLines'],
      ['M6', 'toolChange'],
      ['FOO', 'number'],
      ['A1', 'unknown'],
    ] as const)
      expect(rule(await send(t, line), 'input.malformed'), line).toBe(why)
    const only = sent(port, from).replaceAll('?', '')
    expect(only).toBe('')
  })

  it('$H and $X go through the app: named first, then done and remembered', async () => {
    const { t, port } = await connected()
    const effects = effectsOf(await send(t, '$h'))
    expect(effects).toEqual([{ kind: 'home' }])
    let from = port.written.length
    expect(rule(await send(t, '$H', [{ kind: 'unlock' }]))).toBe('consoleChanged')
    expect(sent(port, from)).not.toContain('$H')
    from = port.written.length
    expect(answer(await send(t, '$H', effects)).replies).toEqual(['ok'])
    expect(sent(port, from)).toContain('$H\n')
    expect(t.status()).toMatchObject({ homed: true, state: 'Idle' })
    expect(answer(await confirmed(t, '$X')).replies).toEqual(['ok'])
    // one axis: the app's own rule (a controller built without it)
    expect(rule(await confirmed(t, '$HX'))).toBe('singleAxisHoming')
  })

  it('never during a run or at a tool change, nor while something moves', async () => {
    const { t, port } = await connected()
    expectOk(await t.run('run.machine.jog', { by: [-60, 0, 0], feed: 300 }, ui))
    expect(await waitFor(() => t.status().state === 'Jog')).toBe(true)
    expect(rule(await send(t, '$G'))).toBe('consoleNotIdle')
    expectOk(await t.run('run.machine.jogCancel', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)

    const r = await begin(t, { file: FILE })
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    const from = port.written.length
    for (const line of ['$G', '$X', '!', '~', '?'])
      expect(rule(await send(t, line)), line).toBe('consoleRunning')
    expect(sent(port, from)).not.toMatch(/[$!~]/)
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
  })

  it('one at a time: a second line and the app wait for no answer, they are refused', async () => {
    const { t, port } = await connected()
    port.answer = (line) => (line === '$G' ? [] : undefined)
    const first = send(t, '$G')
    expect(await waitFor(() => sent(port).endsWith('$G\n') || sent(port).includes('$G\n?'))).toBe(
      true,
    )
    expect(rule(await send(t, '$#'))).toBe('consoleBusy')
    expectErrCode(await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 300 }, ui), 'run.busy')
    expectErrCode(await t.run('run.workZero.set', { axes: ['x'] }, ui), 'run.busy')
    const { jobId } = expectOk(await t.run('run.job.start', { file: FILE }, ui)) as {
      jobId: string
    }
    expectErrCode(await t.d.job(jobId).unwrap().result, 'run.busy')
    // Stop's reset is never held back, and ends the wait
    port.answer = undefined
    expectOk(await t.run('run.machine.reset', {}, ui))
    expectErrCode(await first, 'op.aborted')
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(answer(await send(t, '$G')).replies.at(-1)).toBe('ok')
  })

  it('in an alarm: questions and $X; after a hard limit nothing before the reset', async () => {
    const { t, port } = await connected()
    expectOk(await t.run('run.settings.write', { changes: [{ n: 21, value: 1 }] }, ui))
    port.limitPin('x', true)
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(rule(await send(t, '$$'))).toBe('consoleReset')
    port.limitPin('x', false)
    expectOk(await t.run('run.machine.reset', {}, ui))
    expect(await waitFor(() => t.status().alarm?.reset === true)).toBe(true)
    expect(await waitFor(() => t.status().state === 'Alarm')).toBe(true)
    expect(answer(await send(t, '$G')).replies.at(-1)).toBe('ok')
    expect(answer(await confirmed(t, '$X')).replies).toEqual(['ok'])
    expect(t.status().alarm).toBeUndefined()
  })

  it('an agent: refused on a real connection, reads too; allowed on the virtual machine', async () => {
    const { t, port } = await connected()
    const from = port.written.length
    for (const line of ['$$', '?', '$H', 'G0 X1'])
      expectErrCode(await send(t, line, undefined, agent), 'permission.denied')
    expect(sent(port, from).replaceAll('?', '')).toBe('')
    expect(check(t, '$h')).toEqual({
      line: '$H',
      classes: ['own'],
      effects: [{ kind: 'home' }],
    })
    expect(check(t, 'G28')).toMatchObject({
      refusal: { rule: 'storedPosition' },
    })
    const v = await connected('virtual')
    expect(answer(await send(v.t, '$G', undefined, agent)).replies.at(-1)).toBe('ok')
  })
})
