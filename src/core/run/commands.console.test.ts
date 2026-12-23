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
      confirm: true,
    })
    expect(check(t, 'G28')).toMatchObject({
      refusal: { rule: 'storedPosition' },
    })
    const v = await connected('virtual')
    expect(answer(await send(v.t, '$G', undefined, agent)).replies.at(-1)).toBe('ok')
  })
})

describe('modes, zero, spindle and settings (DF1205)', () => {
  const modesOf = (o: ConsoleOutcome) => o.left ?? []

  it('a mode goes out at once and stays shown; the next jog puts it back first', async () => {
    const { t, port } = await connected()
    expect(modesOf(answer(await send(t, 'g 91 g20')))).toEqual(['G20', 'G91'])
    expect(t.status().leftModes).toEqual(['G20', 'G91'])
    const from = port.written.length
    expectOk(await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 3000 }, ui))
    expect(sent(port, from)).toMatch(/G21 G90\n[\s\S]*\$J=G21 G91 X-1/)
    expect(t.status().leftModes).toBeUndefined()
  })

  it('another work system: back to G54 before a zero and before a run', async () => {
    const { t, port } = await connected()
    const zero = t.status().workZero
    const x = t.status().wpos[0]
    expect(modesOf(answer(await send(t, 'G55')))).toEqual(['G55'])
    expect(t.status().wpos[0]).toBeCloseTo(t.status().mpos[0], 3)
    let from = port.written.length
    expectOk(await t.run('run.workZero.set', { axes: ['x'], values: [x, 0, 0] }, ui))
    expect(sent(port, from)).toMatch(/G54\n[\s\S]*G10 L20 P1 X/)
    expect(t.status().workZero).toEqual(zero)
    answer(await send(t, 'G55 G91'))
    from = port.written.length
    const r = await begin(t, { file: FILE })
    expect(await waitFor(() => t.status().job?.phase === 'toolChange')).toBe(true)
    expect(sent(port, from)).toMatch(/G54 G90\n[\s\S]*G0 Z5/)
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
  })

  it('G92 and the coolant are named, block a zero, and go with Restore', async () => {
    const { t, port } = await connected()
    const x = t.status().wpos[0]
    expect(effectsOf(await send(t, 'G92 X0'))).toEqual([
      { kind: 'offset', which: 'g92', from: [0, 0, 0], to: [x, 0, 0] },
    ])
    answer(await confirmed(t, 'G92 X0'))
    expect(t.status().workOffset).toEqual({ g92: [x, 0, 0] })
    expect(rule(await t.run('run.workZero.set', { axes: ['x'] }, ui))).toBe('workOffsetActive')
    expect(rule(await send(t, 'G10 L20 P1 X0'))).toBe('workOffsetActive')
    answer(await confirmed(t, 'M8'))
    answer(await send(t, 'G91'))
    expect(t.status().leftModes).toEqual(['G91', 'M8'])
    const from = port.written.length
    expectOk(await t.run('run.workOffset.clear', {}, ui))
    expect(sent(port, from).replace(/[?]/g, '')).toMatch(/G90\n[\s\S]*M9\n[\s\S]*G92\.1\n/)
    expect(sent(port, from)).not.toMatch(/G[01] ?[XYZ]|\$J/)
    expect(t.status().leftModes).toBeUndefined()
    expect(t.status().workOffset).toBeUndefined()
  })

  it('a zero: named with both values; moved meanwhile, it is asked again', async () => {
    const { t, port } = await connected()
    const [x, y, z] = t.status().workZero
    const at = t.status().mpos[0]
    const moved = () => Math.abs(t.status().mpos[0] - at + 5) < 0.01
    const first = effectsOf(await send(t, 'G10 L20 P1 X0'))
    expect(first).toMatchObject([{ kind: 'zero', system: 'G54', from: [x, y, z] }])
    expectOk(await t.run('run.machine.jog', { by: [-5, 0, 0], feed: 3000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && moved())).toBe(true)
    const from = port.written.length
    const again = effectsOf(await send(t, 'G10 L20 P1 X0', first), 'consoleChanged')
    expect(sent(port, from)).not.toContain('G10')
    answer(await send(t, 'G10 L20 P1 X0', again))
    expect(t.status().wpos[0]).toBeCloseTo(0, 3)
    answer(await confirmed(t, 'G10 L2 P1 Z-3'))
    expect(t.status().workZero[2]).toBe(-3)
    // another system: G54 stays
    answer(await confirmed(t, 'G10 L2 P2 X-7'))
    expect(t.status().workZero[2]).toBe(-3)
  })

  it('the spindle: its range, up to speed before the answer, known to the app, off again', async () => {
    const { t, port } = await connected()
    expect(rule(await send(t, 'M3 S99000'))).toBe('spindleRange')
    const from = port.written.length
    expect(answer(await confirmed(t, 'M3 S12000')).replies.at(-1)).toBe('ok')
    expect(sent(port, from).replace(/[?]/g, '')).toMatch(/M3 S12000\nG4 P\d+\nM3S12000\n/)
    expect(t.status().manualSpindle).toEqual({ rpm: 12000 })
    expect(t.status().spindle).toBe(12000)
    expect(rule(await send(t, 'M4'))).toBe('consoleReverse')
    expect(effectsOf(await send(t, 'M2'))).toEqual([{ kind: 'spindle', turn: 'off', rpm: 0 }])
    answer(await confirmed(t, 'M5'))
    expect(t.status().manualSpindle).toBeUndefined()
    // a spindle switched by hand
    const hand = await part(kept(), false, false, false)
    expectOk(await hand.run('run.connection.open', { target: 'virtual', planId: hand.planId }, ui))
    expectOk(
      await hand.d
        .job((expectOk(await hand.run('run.machine.home', {}, ui)) as { jobId: string }).jobId)
        .unwrap().result,
    )
    expect(rule(await send(hand, 'M3 S12000'))).toBe('manualSpindle')
  })

  it('$n=v: the settings write, with its checks, old and new value named', async () => {
    const { t, port } = await connected()
    const was = Number(
      answer(await send(t, '$$'))
        .replies.find((r) => r.startsWith('$110='))!
        .slice(5),
    )
    expect(effectsOf(await send(t, '$110=2222'))).toEqual([
      { kind: 'setting', n: 110, from: was, to: 2222 },
    ])
    expectErrCode(await send(t, '$110=-1'), 'input.malformed')
    const from = port.written.length
    expect(answer(await confirmed(t, '$110=2222')).replies).toEqual(['ok'])
    expect(sent(port, from)).toMatch(/\$110=2222\n[\s\S]*\$\$\n/)
    expect(answer(await send(t, '$$')).replies).toContain('$110=2222')
    // the host itself writes none: there is no way round the backup
    const direct = await t.client.machine({ kind: 'console', line: '$110=3000' })
    expect(expectErrCode(direct, 'run.state').issues[0]?.rule).toBe('consoleOwn')
  })

  it('modes that cannot be read: the next move reads them or is refused', async () => {
    const { t, port } = await connected()
    let asked = 0
    // the read before the line is answered, the one after it is not
    port.answer = (line) => (line === '$G' && ++asked > 1 ? ['error:3'] : undefined)
    answer(await send(t, 'G55'))
    const from = port.written.length
    expect((await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 300 }, ui)).isErr()).toBe(true)
    expect(sent(port, from)).not.toContain('$J')
    port.answer = undefined
    expectOk(await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 3000 }, ui))
    expect(sent(port, from)).toMatch(/G54\n[\s\S]*\$J/)
  })

  it('a run started elsewhere between the two Enters: refused', async () => {
    const { t, port } = await connected()
    const effects = effectsOf(await send(t, 'G10 L20 P1 Z0'))
    const r = await begin(t, { file: FILE })
    expect(await waitFor(() => t.status().job !== undefined)).toBe(true)
    const from = port.written.length
    expect(rule(await send(t, 'G10 L20 P1 Z0', effects))).toBe('consoleRunning')
    expect(sent(port, from)).not.toContain('G10')
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    await r.result
  })
})
