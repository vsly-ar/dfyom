// @module-tag heavy
// The head switch in Run (DF234 LZ3): main, the machine host and the sender on emulated
// controllers (a loopback serial port and the virtual machine). What must never happen is asserted
// on the emulator's motion tap: laser power outside a feed move of a laser stretch, and a spindle
// that turns with `$32=1`. Spec: docs/modes/run-laser.md#testing
import { afterEach, describe, expect, it } from 'vitest'
import { fail, Ok, type AppResult } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import type { LaserDTO } from '../../library/laser.dto'
import { machineValues, num, watt } from '../../library/library.fixture'
import type { MachineValuesDTO } from '../../library/machine.dto'
import { systemTimerHost } from '../clock'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import type { RunSummary, SenderProgram } from '../grbl/sender'
import { loopbackSerialPorts, type LoopbackPort } from '../grbl/loopback.fixture'
import {
  headRecordFor,
  type HeadMachine,
  type HeadRecord,
  type HeadRestorePort,
} from '../laser-switch'
import type { RunStatus } from '../service'
import { MachineClient } from './client'
import { inProcessHostFactory } from './in-process'
import type { MachineAction } from './protocol'

const PATH = '/dev/cu.usbmodem1101'
/** The spindle's `$30`/`$31` of the test machine. */
const SPINDLE = { 30: 24000, 31: 2400, 32: 0 }
const LASER = { 30: 1000, 31: 0, 32: 1 }
const SETTINGS: Record<number, number> = {
  24: 600,
  25: 6000,
  27: 1,
  110: 6000,
  111: 6000,
  112: 6000,
  120: 500,
  121: 500,
  122: 500,
  130: 100,
  131: 100,
  132: 60,
  ...SPINDLE,
}
const strings = (s: Record<number, number>) =>
  Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v]))

const laserDto = (over: Partial<LaserDTO> = {}): LaserDTO => ({
  name: 'IR 2 W',
  power: watt('2'),
  wavelength: num('1064'),
  ...over,
})
const machineWith = (laser: LaserDTO = laserDto()): MachineValuesDTO =>
  ({ ...machineValues(), laser }) as MachineValuesDTO
const SEPARATE = laserDto({ wiring: 'ownOutput', separateSignalConfirmed: true })

const TO_LASER = '(DFYOM HEAD CHANGE 1: laser IR 2 W)'
const TO_SPINDLE = '(DFYOM HEAD CHANGE 2: spindle)'
const MILL = ['G21 G90', 'M3 S18000', 'G1 X2 F3000', 'G1 X4', 'M5']
const MARK = ['M4 S300', 'G0 X5', 'G1 X8 F1200', 'G1 X10', 'G0 X6', 'G1 X9', 'M5 S0']
const program = (lines: readonly string[]): SenderProgram => ({ lines: [...lines], sections: [] })
const ROUND_TRIP = [...MILL, TO_LASER, ...MARK, TO_SPINDLE, 'M3 S12000', 'G1 X1 F3000', 'M5']
/** A long laser move to interrupt. */
const LONG = [
  ...MILL,
  TO_LASER,
  'M4 S500',
  ...Array.from({ length: 40 }, (_, i) => `G1 X${5 + (i % 2) * 20} F600`),
  'M5 S0',
]

function memoryStore(initial: readonly HeadRecord[] = []) {
  let records = [...initial]
  const log: string[] = []
  let refuse = false
  const store: HeadRestorePort = {
    load: () => Promise.resolve([...records]),
    save: (r) => {
      log.push('save')
      if (refuse) return Promise.resolve(fail('persist.io', 'disk full'))
      kept.onSave?.(r)
      records = [...records.filter((x) => !headRecordFor(x, r)), r]
      return Promise.resolve(Ok(undefined))
    },
    clear: (m: HeadMachine) => {
      log.push('clear')
      records = records.filter((x) => !headRecordFor(x, m))
      return Promise.resolve()
    },
  }
  const kept = {
    store,
    log,
    records: () => records,
    refuse: (v: boolean) => (refuse = v),
    /** Called as a record is saved. */
    onSave: undefined as ((r: HeadRecord) => void) | undefined,
  }
  return kept
}

const waitFor = async (done: () => boolean, ms = 15_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (done()) return true
    await new Promise((r) => setTimeout(r, 2))
  }
  return done()
}

const clients: MachineClient[] = []
afterEach(() => {
  for (const c of clients.splice(0)) c.close()
})

type Store = ReturnType<typeof memoryStore>

/** The wrong things a tap may show; empty when the laser and the spindle behaved. */
function violations(segments: readonly MotionSegment[]): string[] {
  const out: string[] = []
  for (const s of segments) {
    const where = `${s.kind} ${s.from.join(',')} → ${s.to.join(',')}`
    if (s.laser === undefined) {
      if (s.spindleOn && s.kind !== 'feed' && s.kind !== 'rapid') out.push(`spindle on in ${where}`)
      continue
    }
    if (s.kind !== 'feed' && s.laser.peak > 0) out.push(`laser on in ${where}`)
    // the fixture programs' spindle speeds: they must never reach the laser
    if (s.laser.s > 1000) out.push(`spindle S${s.laser.s} in laser mode in ${where}`)
  }
  return out
}

/** A serial connection to a loopback controller with the machine's laser, homed. */
async function serial(
  o: {
    settings?: Record<number, number>
    /** Homing set up ($22): without it GRBL starts Idle, not locked. */
    homing?: boolean
    machine?: MachineValuesDTO
    store?: Store
    home?: boolean
    libraryMachineId?: string
    machineKey?: string
    ports?: ReturnType<typeof loopbackSerialPorts>
    noStore?: boolean
    reconnect?: boolean
  } = {},
) {
  const store = o.store ?? memoryStore()
  const ports =
    o.ports ??
    loopbackSerialPorts(systemTimerHost, {
      timeScale: 60,
      emulator: {
        homing: o.homing ?? true,
        settings: { ...SETTINGS, ...o.settings },
        position: [-5, -5, -5],
      },
    })
  const client = new MachineClient({
    factory: inProcessHostFactory({ timers: systemTimerHost, serial: ports, throttleMs: 5 }),
    logLevel: 'error',
    ...(o.noStore === true ? {} : { headRestore: store.store }),
    reconnect: { enabled: () => o.reconnect === true },
  })
  clients.push(client)
  const connect = (key = o.machineKey ?? 'k', id: string | undefined = o.libraryMachineId) =>
    client.connect(
      { kind: 'serial', path: PATH, baud: 115_200, machineKey: key },
      {
        machine: o.machine ?? machineWith(),
        ...(id === undefined ? {} : { libraryMachineId: id }),
      },
    )
  const info = expectOk(await connect())
  const segments: MotionSegment[] = []
  const port = (): LoopbackPort => ports.opened.at(-1)!
  port().emulator.setMotionTap((s) => segments.push(s))
  if (o.home !== false) {
    expectOk(await client.machine({ kind: 'home' }))
    expectOk(await client.machine({ kind: 'jog', to: [-60, -50, -30], feed: 6000 }))
    expect(
      await waitFor(() => client.status().state === 'Idle' && client.status().mpos[2] === -30),
    ).toBe(true)
    expectOk(await client.machine({ kind: 'setWorkZero', axes: ['x', 'y', 'z'] }))
    segments.length = 0
  }
  return { client, ports, port, store, segments, info, connect }
}
type Rig = Awaited<ReturnType<typeof serial>>

async function start(c: { client: MachineClient }, lines: readonly string[], id = 'job-1') {
  const r = await c.client.startJob(
    id,
    program(lines),
    { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
    {
      workZero: c.client.status().workZero,
      machineKey: c.client.machineKey ?? '',
      laserSafety: true,
    },
  )
  return r.map((running) => {
    let end: AppResult<RunSummary> | undefined
    void running.ended.then((e) => (end = e))
    return { ended: running.ended, result: () => end }
  })
}

const head = (c: { client: MachineClient }) => c.client.status().job?.headChange
const atHead = (c: { client: MachineClient }, n: number, stage: 'confirm' | 'power') =>
  waitFor(() => head(c)?.n === n && head(c)?.stage === stage)
/** The dialog's answer; into the laser also Start laser (LZ4; its steps: laser-steps.test.ts). */
const go = async (c: { client: MachineClient }, n: number, powerOff = true, id = 'job-1') => {
  const r = await c.client.controlJob(id, 'continue', { headChange: n, powerOff })
  return r.isOk() && head(c)?.stage === 'laser'
    ? c.client.controlJob(id, 'continue', { headChange: n, start: true })
    : r
}
const ruleOf = (r: AppResult<unknown>): string | undefined => r.unwrapErr().issues[0]?.rule
/** The lines written since `from`, without polls. */
const writtenSince = (p: LoopbackPort, from: number): string[] =>
  String.fromCharCode(...p.written.slice(from).filter((b) => b !== 0x3f && b < 0x80))
    .split('\n')
    .filter((l) => l !== '')
const eeprom = (p: LoopbackPort) => ({
  30: p.emulator.setting(30),
  31: p.emulator.setting(31),
  32: p.emulator.setting(32),
})
const settingWrites = (lines: readonly string[]) => lines.filter((l) => /^\$\d+=/.test(l))

/** Runs `LONG` until its laser moves. */
async function marking(c: Rig) {
  const run = expectOk(await start(c, LONG))
  expect(await atHead(c, 1, 'confirm')).toBe(true)
  expectOk(await go(c, 1))
  expect(await waitFor(() => c.segments.some((s) => (s.laser?.peak ?? 0) > 0))).toBe(true)
  expect(eeprom(c.port())).toEqual(LASER)
  expect(c.store.records()).toHaveLength(1)
  return run
}

describe('the head switch', () => {
  it('spindle → laser → spindle: stops before the marker, writes only what differs, reads back', async () => {
    const c = await serial()
    const from = c.port().written.length
    const run = expectOk(await start(c, ROUND_TRIP))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    // nothing of the laser's is sent or written before the operator confirms
    expect(writtenSince(c.port(), from)).not.toContain(TO_LASER)
    expect(settingWrites(writtenSince(c.port(), from))).toEqual([])
    expect(c.port().emulator.status().state).toBe('Idle')
    expect(head(c)).toEqual({
      n: 1,
      to: 'laser',
      name: 'IR 2 W',
      line: 6,
      stage: 'confirm',
      powerCheck: true,
      settings: ['$32=1', '$30=1000', '$31=0'],
    })
    expect(c.store.log).toEqual([])
    expectOk(await go(c, 1))
    expect(c.store.log).toEqual(['save'])
    // back: at once, without asking; then the laser's supply is ticked off
    expect(await atHead(c, 2, 'power')).toBe(true)
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(head(c)?.settings).toEqual(['$32=0', '$30=24000', '$31=2400'])
    expect(c.client.status().laserMode).toBeUndefined()
    expectOk(await go(c, 2))
    expectOk(await run.ended)
    const lines = writtenSince(c.port(), from)
    expect(settingWrites(lines)).toEqual([
      '$32=1',
      '$30=1000',
      '$31=0',
      '$30=24000',
      '$31=2400',
      '$32=0',
    ])
    // M5 goes out, confirmed by $G, before the first write of each switch
    const first = lines.indexOf('$32=1')
    expect(lines.slice(first - 2, first)).toEqual(['M5 S0', '$G'])
    expect(lines.indexOf(TO_LASER)).toBeGreaterThan(lines.indexOf('$31=0'))
    expect(lines.indexOf(TO_SPINDLE)).toBeGreaterThan(lines.indexOf('$32=0'))
    expect(c.store.records()).toEqual([])
    expect(violations(c.segments)).toEqual([])
    const fired = c.segments.filter((s) => (s.laser?.peak ?? 0) > 0)
    expect(fired.length).toBeGreaterThan(0)
    expect(Math.max(...fired.map((s) => s.laser!.peak))).toBeLessThanOrEqual(300)
    // and the spindle ran at its own speeds before and after
    const rpm = new Set(c.segments.filter((s) => s.laser === undefined).map((s) => s.spindleRpm))
    expect([...rpm].filter((r) => r > 0)).toEqual([18000, 12000])
  })

  it('a program ending in the laser head switches back before the run ends', async () => {
    const c = await serial()
    const run = expectOk(await start(c, [...MILL, TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expectOk(await go(c, 1))
    expect(await atHead(c, 2, 'power')).toBe(true)
    expect(head(c)).toMatchObject({ to: 'spindle', end: true })
    expect(run.result()).toBeUndefined()
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expectOk(await go(c, 2))
    expectOk(await run.ended)
    expect(c.store.records()).toEqual([])
    expect(violations(c.segments)).toEqual([])
  })

  it('writes only the settings that differ', async () => {
    const c = await serial({ settings: { 30: 1000 } })
    const from = c.port().written.length
    const run = expectOk(await start(c, [TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expectOk(await go(c, 1))
    expect(await atHead(c, 2, 'power')).toBe(true)
    expectOk(await go(c, 2))
    expectOk(await run.ended)
    expect(settingWrites(writtenSince(c.port(), from))).toEqual([
      '$32=1',
      '$31=0',
      '$31=2400',
      '$32=0',
    ])
  })

  it('needs the tick, in main and in the host; nothing is recorded or written without it', async () => {
    const c = await serial()
    const from = c.port().written.length
    const run = expectOk(await start(c, ROUND_TRIP))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expect(ruleOf(await go(c, 1, false))).toBe('powerOff')
    expect(c.store.log).toEqual([])
    expectOk(await go(c, 1))
    expect(await atHead(c, 2, 'power')).toBe(true)
    // the way back is the host's to refuse
    expect(ruleOf(await go(c, 2, false))).toBe('powerOff')
    expect(writtenSince(c.port(), from)).not.toContain(TO_SPINDLE)
    expectOk(await go(c, 2))
    expectOk(await run.ended)
  })

  it('no tick with a signal confirmed separate: the way back goes on by itself', async () => {
    const c = await serial({ machine: machineWith(SEPARATE) })
    const run = expectOk(await start(c, ROUND_TRIP))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expect(head(c)?.powerCheck).toBe(false)
    expectOk(await go(c, 1, false))
    expectOk(await run.ended)
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.store.records()).toEqual([])
  })

  it('a record that cannot be written refuses the switch; a retry goes on', async () => {
    const c = await serial()
    const from = c.port().written.length
    const run = expectOk(await start(c, [TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    c.store.refuse(true)
    expectErrCode(await go(c, 1), 'persist.io')
    expect(settingWrites(writtenSince(c.port(), from))).toEqual([])
    expect(head(c)?.stage).toBe('confirm')
    c.store.refuse(false)
    expectOk(await go(c, 1))
    expect(await atHead(c, 2, 'power')).toBe(true)
    expectOk(await go(c, 2))
    expectOk(await run.ended)
  })

  it('the record is saved before the first write, with the controller’s own values', async () => {
    const c = await serial()
    const run = expectOk(await start(c, [TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    let writtenAtSave: string[] | undefined
    c.store.onSave = () => void (writtenAtSave = settingWrites(writtenSince(c.port(), 0)))
    expectOk(await go(c, 1))
    expect(writtenAtSave).toEqual([])
    expect(c.store.records()[0]?.settings).toEqual(strings(SPINDLE))
    expect(await atHead(c, 2, 'power')).toBe(true)
    expectOk(await go(c, 2))
    expectOk(await run.ended)
  })

  it('a record that is not what the controller has writes nothing', async () => {
    const c = await serial()
    await start(c, [TO_LASER, ...MARK])
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    c.store.onSave = (r) => Object.assign(r.settings, { 30: 12345 })
    expect(ruleOf(await go(c, 1))).toBe('headNotRecorded')
    expect(settingWrites(writtenSince(c.port(), 0))).toEqual([])
  })

  it('no store: a real controller is not switched', async () => {
    const c = await serial({ noStore: true })
    const run = expectOk(await start(c, [TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expect(ruleOf(await go(c, 1))).toBe('headNotRecorded')
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expectOk(await c.client.controlJob('job-1', 'stop'))
    await run.ended
  })

  it('a hold at the head change keeps it until resumed', async () => {
    const c = await serial()
    const run = expectOk(await start(c, [TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expectOk(await c.client.controlJob('job-1', 'hold'))
    expect(ruleOf(await go(c, 1))).toBe('paused')
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expectOk(await c.client.controlJob('job-1', 'resume'))
    expectOk(await go(c, 1))
    expect(await atHead(c, 2, 'power')).toBe(true)
    expectOk(await go(c, 2))
    expectOk(await run.ended)
  })

  it('refuses a program with a laser on a machine without one', async () => {
    const c = await serial({ machine: machineValues() as MachineValuesDTO })
    expect(ruleOf(await start(c, ROUND_TRIP))).toBe('noLaser')
  })
})

describe('the restore', () => {
  it('Stop mid-laser: the spindle settings are back before the run ends', async () => {
    const c = await serial()
    const run = await marking(c)
    expectOk(await c.client.controlJob('job-1', 'stop'))
    expectErrCode(await run.ended, 'op.aborted')
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.store.records()).toEqual([])
    expect(c.client.controllerSettings).toMatchObject(strings(SPINDLE))
    expect(await waitFor(() => c.client.status().headRestored !== undefined)).toBe(true)
    expect(c.client.status().headRestored).toEqual(['$32=0', '$30=24000', '$31=2400'])
    expect(c.client.status().laserMode).toBeUndefined()
    expect(violations(c.segments)).toEqual([])
  })

  it('a feed hold mid-laser is dark and resumes; Stop in it restores', async () => {
    const c = await serial()
    const run = await marking(c)
    expectOk(await c.client.controlJob('job-1', 'hold'))
    expect(await waitFor(() => c.client.status().state === 'Hold:0')).toBe(true)
    expect(eeprom(c.port())).toEqual(LASER)
    // DF243's spindle stop is no laser switch
    expect(ruleOf(await c.client.machine({ kind: 'holdSpindle', stop: true }))).toBe('laserMode')
    expectOk(await c.client.controlJob('job-1', 'resume'))
    expect(await waitFor(() => c.client.status().state === 'Run')).toBe(true)
    expectOk(await c.client.controlJob('job-1', 'hold'))
    expectOk(await c.client.controlJob('job-1', 'stop'))
    expect((await run.ended).isErr()).toBe(true)
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.store.records()).toEqual([])
    expect(violations(c.segments)).toEqual([])
  })

  it('an alarm mid-laser (hard limit, critical): reset, then restored; the machine stays locked', async () => {
    const c = await serial({ settings: { 21: 1 } })
    const run = await marking(c)
    c.port().limitPin('x', true)
    expectErrCode(await run.ended, 'machine.alarm')
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.store.records()).toEqual([])
    const lines = writtenSince(c.port(), 0)
    expect(lines).not.toContain('$X')
    expect(lines.filter((l) => l === '$H')).toHaveLength(1)
    expect(c.port().emulator.status().state).toBe('Alarm')
  })

  it.each([
    ['the first write', '$32=1'],
    ['a later write', '$30=1000'],
  ])('%s fails: the run fails run.settings and the originals are back', async (_n, line) => {
    const c = await serial()
    const run = expectOk(await start(c, [TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    c.port().answer = (l) => (l === line ? ['error:9'] : undefined)
    expectErrCode(await go(c, 1), 'run.settings')
    expect(expectErrCode(await run.ended, 'run.settings').message).toBe(`${line} was not written`)
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.store.records()).toEqual([])
    expect(writtenSince(c.port(), 0)).not.toContain('M4 S300')
  })

  it('a write that reads back wrong fails the run; nothing of the laser stretch is sent', async () => {
    const c = await serial()
    const run = expectOk(await start(c, [TO_LASER, ...MARK]))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    // the controller says ok and keeps its value
    c.port().answer = (l) => (l === '$30=1000' ? ['ok'] : undefined)
    expectErrCode(await go(c, 1), 'run.settings')
    expectErrCode(await run.ended, 'run.settings')
    expect(writtenSince(c.port(), 0)).not.toContain('M4 S300')
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.store.records()).toEqual([])
  })

  it('the way back fails: the run fails, the record stays and is offered, no run starts', async () => {
    const c = await serial()
    const run = expectOk(await start(c, ROUND_TRIP))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    c.port().answer = (l) => (l === '$32=0' ? ['error:9'] : undefined)
    expectOk(await go(c, 1))
    expectErrCode(await run.ended, 'run.settings')
    expect(writtenSince(c.port(), 0)).not.toContain('M3 S12000')
    expect(c.store.records()).toHaveLength(1)
    expect(c.client.status().pendingHeadRestore?.lines).toEqual(['$32=0', '$30=24000', '$31=2400'])
    expect(c.client.status().laserMode).toBe(true)
    expect((await start(c, MILL, 'job-2')).isErr()).toBe(true)
    // the user's retry, once the controller takes it
    c.port().answer = undefined
    expectOk(await c.client.headRestore(true))
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.client.status().pendingHeadRestore).toBeUndefined()
    expect(await waitFor(() => c.store.records().length === 0)).toBe(true)
    expectOk(await (await start(c, MILL, 'job-2')).unwrap().ended)
    expect(violations(c.segments)).toEqual([])
  })

  it('a lost connection mid-laser: restored at the next connect to the same machine', async () => {
    const c = await serial()
    const run = await marking(c)
    c.port().unplug()
    expectErrCode(await run.ended, 'machine.connection')
    expect(c.store.records()).toHaveLength(1)
    expect(eeprom(c.port())).toEqual(LASER)
    c.port().replug()
    const info = expectOk(await c.connect())
    // the answer has the settings after the restore: the settings check goes by them
    expect(info.headRestored).toEqual(['$32=0', '$30=24000', '$31=2400'])
    expect(info.settings).toMatchObject(strings(SPINDLE))
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(await waitFor(() => c.store.records().length === 0)).toBe(true)
    // a connect sends settings only: no unlock, homing or move
    expect(writtenSince(c.port(), 0).filter((l) => /^(\$H|\$X|\$J|G|M)/.test(l))).toEqual([])
  })

  it('auto-reconnect restores too', async () => {
    const c = await serial({ reconnect: true })
    const run = await marking(c)
    c.port().unplug()
    expectErrCode(await run.ended, 'machine.connection')
    c.port().replug()
    expect(
      await waitFor(() => c.client.status().connection.reconnect?.phase === 'reconnected'),
    ).toBe(true)
    expect(eeprom(c.port())).toEqual(SPINDLE)
    expect(c.client.status().headRestored).toBeDefined()
  })

  it('disconnecting or quitting during a laser run restores first', async () => {
    const c = await serial()
    await marking(c)
    await c.client.shutdown(10_000)
    expect(eeprom(c.port())).toEqual(SPINDLE)
  })

  const record = (over: Partial<HeadRecord> = {}): HeadRecord => ({
    target: 'serial',
    machineKey: 'k',
    settings: strings(SPINDLE) as HeadRecord['settings'],
    at: '2026-12-14T10:00:00.000Z',
    ...over,
  })
  const switches = (c: Rig) => settingWrites(writtenSince(c.port(), 0))

  it('a crash between the record and the first write: nothing to write, the record goes', async () => {
    const store = memoryStore([record()])
    const c = await serial({ store, home: false })
    expect(switches(c)).toEqual([])
    expect(c.info.headRestored).toBeUndefined()
    expect(await waitFor(() => store.records().length === 0)).toBe(true)
  })

  it('a crash between two writes, or before the read-back: the rest goes back', async () => {
    const half = await serial({ store: memoryStore([record()]), home: false, settings: { 32: 1 } })
    expect(switches(half)).toEqual(['$32=0'])
    const all = await serial({ store: memoryStore([record()]), home: false, settings: LASER })
    expect(switches(all)).toEqual(['$30=24000', '$31=2400', '$32=0'])
    expect(eeprom(all.port())).toEqual(SPINDLE)
  })

  it('an Idle controller at the connect: the output off (M5) before its settings', async () => {
    const c = await serial({
      store: memoryStore([record()]),
      home: false,
      homing: false,
      settings: LASER,
    })
    const lines = writtenSince(c.port(), 0)
    expect(lines.filter((l) => l === 'M5 S0' || /^\$3[012]=/.test(l))).toEqual([
      'M5 S0',
      '$30=24000',
      '$31=2400',
      '$32=0',
    ])
  })

  it('another machine’s record is never written, and stays for its own', async () => {
    const store = memoryStore([record({ machineKey: 'other' }), record({ target: 'virtual' })])
    const c = await serial({ store, home: false, settings: LASER })
    expect(switches(c)).toEqual([])
    expect(c.client.status().pendingHeadRestore).toBeUndefined()
    expect(store.records()).toHaveLength(2)
  })

  it('the library machine decides when both have one (its key changes with an edit)', async () => {
    const mine = memoryStore([record({ machineKey: 'old', libraryMachineId: 'a' })])
    const a = await serial({ store: mine, home: false, settings: LASER, libraryMachineId: 'a' })
    expect(eeprom(a.port())).toEqual(SPINDLE)
    const other = memoryStore([record({ libraryMachineId: 'a' })])
    const b = await serial({ store: other, home: false, settings: LASER, libraryMachineId: 'b' })
    expect(switches(b)).toEqual([])
    expect(other.records()).toHaveLength(1)
  })

  it('$32=0 with another range was written since: offered, not written; Keep forgets it', async () => {
    const store = memoryStore([record()])
    const c = await serial({ store, settings: { 30: 10000 } })
    expect(switches(c)).toEqual([])
    expect(c.client.status().pendingHeadRestore?.lines).toEqual(['$32=0', '$30=24000', '$31=2400'])
    expect(ruleOf(await start(c, MILL))).toBe('headRestorePending')
    // DF1230: nor the beam over the point
    const { mpos } = c.client.status()
    const steps = [{ to: mpos, feed: 600 }]
    expect(ruleOf(await c.client.machine({ kind: 'laserMove', from: mpos, steps }))).toBe(
      'headRestorePending',
    )
    expectOk(await c.client.headRestore(false))
    expect(await waitFor(() => store.records().length === 0)).toBe(true)
    expect(switches(c)).toEqual([])
    expectOk(await (await start(c, MILL)).unwrap().ended)
  })
})

describe('laser mode found at connect (no record)', () => {
  it('nothing is written; runs and the spindle are refused; the settings write ends it', async () => {
    const c = await serial({ settings: LASER })
    expect(c.client.status().laserMode).toBe(true)
    expect(settingWrites(writtenSince(c.port(), 0))).toEqual([])
    expect(ruleOf(await start(c, MILL))).toBe('laserMode')
    expect(ruleOf(await start(c, ROUND_TRIP))).toBe('laserMode')
    const on = { kind: 'spindle', on: true, rpm: 12000, dwellSeconds: 0 } as MachineAction
    expect(ruleOf(await c.client.machine(on))).toBe('laserMode')
    expectOk(
      await c.client.machine({
        kind: 'writeSettings',
        changes: [
          { n: 30, value: 24000 },
          { n: 31, value: 2400 },
          { n: 32, value: 0 },
        ],
      }),
    )
    expect(await waitFor(() => c.client.status().laserMode === undefined)).toBe(true)
    expectOk(await (await start(c, MILL)).unwrap().ended)
    expect(violations(c.segments)).toEqual([])
  })
})

describe('a move in laser mode never fires it (DF771)', () => {
  const PROBE = { kind: 'probeZ', plateThickness: 10, maxTravel: 10, feed: 100, retract: 2 }
  const moves: [string, Record<string, unknown>][] = [
    ['a step jog', { kind: 'jog', by: [5, 0, 0], feed: 3000 }],
    ['hold to jog', { kind: 'jog', by: [1, 0, 0], feed: 3000, continuous: true }],
    ['go to', { kind: 'jog', to: [-40, -40, -20], feed: 3000 }],
    ['homing', { kind: 'home' }],
  ]

  /** Laser mode with another sender's modal `M3 S1000` left on. */
  async function lit() {
    const c = await serial({ settings: LASER })
    c.port().emulator.receive(Uint8Array.from('M3 S1000\n', (x) => x.charCodeAt(0)))
    return c
  }

  it.each(moves)('%s: M5 is sent and confirmed first', async (_name, action) => {
    const c = await lit()
    const from = c.port().written.length
    expectOk(await c.client.machine(action as MachineAction))
    expect(await waitFor(() => c.segments.length > 0)).toBe(true)
    if (action['continuous'] === true) expectOk(await c.client.machine({ kind: 'jogCancel' }))
    expect(await waitFor(() => c.client.status().state === 'Idle')).toBe(true)
    const lines = writtenSince(c.port(), from)
    expect(lines.slice(0, 2)).toEqual(['M5 S0', '$G'])
    expect(violations(c.segments)).toEqual([])
  })

  it.each([...moves, ['probing', PROBE] as [string, Record<string, unknown>]])(
    '%s: refused when M5 is not confirmed',
    async (_name, action) => {
      const c = await lit()
      const from = c.port().written.length
      c.port().answer = (l) =>
        l === '$G' ? ['[GC:G0 G54 G17 G21 G90 G94 M3 M9 T0 F0 S1000]', 'ok'] : undefined
      const r = await c.client.machine(action as MachineAction)
      expect(ruleOf(r)).toBe('laserOn')
      expect(writtenSince(c.port(), from)).toEqual(['M5 S0', '$G'])
      expect(c.segments.length).toBe(0)
    },
  )

  it('Unlock and back off asks $G between the unlock and its jog', async () => {
    const c = await serial({ settings: { ...LASER, 21: 1 } })
    expectOk(await c.client.machine({ kind: 'jog', by: [20, 0, 0], feed: 600 }))
    c.port().limitPin('x', true)
    expect(await waitFor(() => c.client.status().alarm?.code === 1)).toBe(true)
    c.port().limitPin('x', false)
    c.port().answer = (l) =>
      l === '$G' ? ['[GC:G0 G54 G17 G21 G90 G94 M4 M9 T0 F0 S1000]', 'ok'] : undefined
    const from = c.port().written.length
    expect(ruleOf(await c.client.machine({ kind: 'backOff', distance: 3, feed: 100 }))).toBe(
      'laserOn',
    )
    const lines = writtenSince(c.port(), from)
    expect(lines.slice(lines.indexOf('$X'))).toEqual(['$X', 'M5 S0', '$G'])
    c.port().answer = undefined
  })

  it('a release or a stop during the check drops the jog: nothing moves after it', async () => {
    const c = await lit()
    const from = c.port().written.length
    const jog = c.client.machine({ kind: 'jog', by: [1, 0, 0], feed: 3000, continuous: true })
    const cancel = c.client.machine({ kind: 'jogCancel' })
    expectErrCode(await jog, 'op.aborted')
    expectOk(await cancel)
    expect(writtenSince(c.port(), from).filter((l) => l.startsWith('$J'))).toEqual([])
    expect(c.segments.length).toBe(0)
  })

  it('every move from standstill asks again (an offline pendant); spindle mode asks nothing', async () => {
    const c = await serial({ settings: LASER })
    const jog = { kind: 'jog', by: [1, 0, 0], feed: 3000 } as MachineAction
    for (let i = 0; i < 2; i++) {
      c.port().emulator.receive(Uint8Array.from('M3 S1000\n', (x) => x.charCodeAt(0)))
      const n = c.segments.length
      expectOk(await c.client.machine(jog))
      expect(await waitFor(() => c.segments.length > n)).toBe(true)
      expect(await waitFor(() => c.client.status().state === 'Idle')).toBe(true)
    }
    expect(violations(c.segments)).toEqual([])
    const s = await serial()
    const at = s.port().written.length
    expectOk(await s.client.machine(jog))
    expect(writtenSince(s.port(), at).every((l) => l.startsWith('$J='))).toBe(true)
  })
})

describe('the virtual machine', () => {
  async function virtual(over: Record<number, number> = {}) {
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: systemTimerHost, throttleMs: 5 }),
      logLevel: 'error',
    })
    clients.push(client)
    expectOk(
      await client.connect(
        {
          kind: 'virtual',
          settings: strings({ ...SETTINGS, ...over }),
          homing: true,
          timeScale: 20,
          machineKey: 'v',
          position: [-60, -50, -30],
          prepare: { workZero: [-60, -50, -30] },
        },
        { machine: machineWith() },
      ),
    )
    return { client }
  }

  it('switches and back without a store', async () => {
    const c = await virtual()
    const run = expectOk(await start(c, ROUND_TRIP))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expectOk(await go(c, 1))
    expect(await atHead(c, 2, 'power')).toBe(true)
    expectOk(await go(c, 2))
    expectOk(await run.ended)
    expect(c.client.controllerSettings).toMatchObject(strings(SPINDLE))
  })

  it('refuses a spindle run and the spindle in laser mode (DF770)', async () => {
    const c = await virtual(LASER)
    expect(ruleOf(await start(c, MILL))).toBe('laserMode')
    const on = { kind: 'spindle', on: true, rpm: 12000, dwellSeconds: 0 } as MachineAction
    expect(ruleOf(await c.client.machine(on))).toBe('laserMode')
  })

  it('homes and zeroes for a plan (prepare) dark, also in laser mode', async () => {
    const c = await virtual(LASER)
    expect(c.client.status().homed).toBe(true)
  })

  it('keeps laser mode over a lost connection, as EEPROM does, and restores it', async () => {
    const c = await virtual()
    expectOk(await c.client.setTimeScale(1))
    const seen: (RunStatus['headRestored'] | undefined)[] = []
    c.client.onStatus((s) => seen.push(s.headRestored))
    const run = expectOk(await start(c, [TO_LASER, 'M4 S500', 'G1 X30 F600', 'M5 S0']))
    expect(await atHead(c, 1, 'confirm')).toBe(true)
    expectOk(await go(c, 1))
    expect(await waitFor(() => c.client.status().state === 'Run')).toBe(true)
    expectOk(await c.client.simulateConnectionLoss())
    expectErrCode(await run.ended, 'machine.connection')
    expect(
      await waitFor(() => c.client.status().connection.reconnect?.phase === 'reconnected'),
    ).toBe(true)
    expect(c.client.status().headRestored).toEqual(['$32=0', '$30=24000', '$31=2400'])
    expect(c.client.controllerSettings).toMatchObject(strings(SPINDLE))
  })
})
