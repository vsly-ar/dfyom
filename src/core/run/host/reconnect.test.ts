// @module-tag heavy
// Auto-reconnect (hardening DF129, RC4): port matching by path and USB serial number, the backoff
// and the 2-minute limit (fake timers), a port's arrival; and on the loopback port and the virtual
// machine: a connection lost mid-run comes back by itself with nothing sent but the handshake and
// reads, never at launch, after a user's disconnect, while idle or with the setting off.
// Spec: docs/modes/run-recovery.md#auto-reconnect, #implementation-rc4
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, Ok, type AppResult } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { systemTimerHost, type TimerHost } from '../clock'
import { FakeTimers } from '../clock.fixture'
import { FAST } from '../grbl/emulator.fixture'
import { loopbackSerialNumber, loopbackSerialPorts } from '../grbl/loopback.fixture'
import type { SerialPortInfo } from '../serial'
import type { RunJournal, RunJournalPort } from '../journal'
import type { RunStatus } from '../service'
import type { PendingRestore, SettingsRestorePort } from '../work-area-seek'
import { MachineClient, SIMULATED_UNPLUG_MS } from './client'
import { inProcessHostFactory } from './in-process'
import { matchPort, RECONNECT_WINDOW_MS, Reconnector, type ReconnectProgress } from './reconnect'

const usb = (path: string, serialNumber?: string, extra: Partial<SerialPortInfo> = {}) => ({
  path,
  usb: true,
  vendorId: '2341',
  productId: '0043',
  ...(serialNumber === undefined ? {} : { serialNumber }),
  ...extra,
})

describe('matchPort', () => {
  const lost = {
    path: '/dev/cu.usbmodem1101',
    serialNumber: 'A1',
    vendorId: '2341',
    productId: '0043',
  }

  it('the same path, or the same serial number under a new path; never another device', () => {
    expect(matchPort([usb('/dev/cu.usbmodem1101', 'A1')], lost)).toBe('/dev/cu.usbmodem1101')
    // re-enumerated: the OS gave the device a new path
    expect(matchPort([usb('/dev/cu.usbmodem1201', 'A1')], lost)).toBe('/dev/cu.usbmodem1201')
    // another device took the path, ours is elsewhere
    expect(
      matchPort([usb('/dev/cu.usbmodem1101', 'B2'), usb('/dev/cu.usbmodem1301', 'A1')], lost),
    ).toBe('/dev/cu.usbmodem1301')
    expect(matchPort([usb('/dev/cu.usbmodem1101', 'B2')], lost)).toBeUndefined()
    // the same serial number on another VID:PID is another device
    expect(
      matchPort([usb('/dev/cu.usbmodem1201', 'A1', { vendorId: '1a86', productId: '7523' })], lost),
    ).toBeUndefined()
    expect(matchPort([usb('/dev/cu.usbmodem1201', 'B2')], lost)).toBeUndefined()
    expect(matchPort([], lost)).toBeUndefined()
  })

  it('without a serial number: the path only', () => {
    const bare = { path: '/dev/ttyUSB0' }
    expect(matchPort([usb('/dev/ttyUSB0')], bare)).toBe('/dev/ttyUSB0')
    expect(matchPort([usb('/dev/ttyUSB1', 'A1')], bare)).toBeUndefined()
    // DF1480: another kind of device took the path
    expect(
      matchPort([usb('/dev/ttyUSB0', undefined, { vendorId: '1a86', productId: '7523' })], {
        ...bare,
        vendorId: '2341',
        productId: '0043',
      }),
    ).toBeUndefined()
    // the OS reports no serial number at the path: still the path
    expect(matchPort([usb('/dev/cu.usbmodem1101')], lost)).toBe('/dev/cu.usbmodem1101')
  })
})

describe('Reconnector (fake timers)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const timers: TimerHost = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => {
      const h = setTimeout(fn, ms)
      return () => clearTimeout(h)
    },
  }

  function setup(opts: {
    ok?: (n: number) => boolean
    ports?: () => SerialPortInfo[]
    serial?: boolean
  }) {
    const t0 = Date.now()
    const at: number[] = []
    const paths: (string | undefined)[] = []
    const changes: ReconnectProgress[] = []
    const r = new Reconnector({
      timers,
      attempt: (path) => {
        at.push(Date.now() - t0)
        paths.push(path)
        return Promise.resolve(
          opts.ok?.(at.length) === true
            ? Ok(undefined)
            : (fail('machine.connection', 'no port') as AppResult<unknown>),
        )
      },
      ...(opts.serial === false
        ? {}
        : {
            serial: {
              lost: { path: '/dev/cu.usbmodem1101', serialNumber: 'A1' },
              list: () => Promise.resolve(Ok(opts.ports?.() ?? [])),
            },
          }),
      onChange: (p) => changes.push(p),
    })
    return { r, at, paths, changes }
  }

  it('tries at once, then after 1, 2, 4 and 8 s, then every 10 s, and gives up after 2 minutes', async () => {
    // the port stays listed (the controller does not answer): no arrival, the backoff only
    const s = setup({ ports: () => [usb('/dev/cu.usbmodem1101', 'A1')] })
    s.r.start()
    await vi.advanceTimersByTimeAsync(RECONNECT_WINDOW_MS - 1)
    expect(s.at).toEqual([
      0, 1000, 3000, 7000, 15000, 25000, 35000, 45000, 55000, 65000, 75000, 85000, 95000, 105000,
      115000,
    ])
    expect(s.r.progress.phase).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    expect(s.r.progress).toEqual({ phase: 'gaveUp', attempt: 15 })
    expect(s.r.active).toBe(false)
    // nothing after giving up
    await vi.advanceTimersByTimeAsync(60_000)
    expect(s.at).toHaveLength(15)
    expect(s.changes.at(-1)?.phase).toBe('gaveUp')
    // each attempt says so, then the wait for the next
    expect(s.changes.slice(0, 2)).toEqual([
      { phase: 'connecting', attempt: 1 },
      { phase: 'waiting', attempt: 1, nextInMs: 1000 },
    ])
  })

  it('a port that appears is tried at once; reconnected ends it', async () => {
    let listed = false
    const s = setup({
      ports: () => (listed ? [usb('/dev/cu.usbmodem1201', 'A1')] : []),
      ok: () => listed,
    })
    s.r.start()
    await vi.advanceTimersByTimeAsync(5000)
    // at 0 (nothing listed: no attempt reaches a port), then the backoff's 1 s and 3 s
    expect(s.paths).toEqual([])
    listed = true
    await vi.advanceTimersByTimeAsync(1000)
    // the scan saw it within a second, before the backoff's 7 s
    expect(s.at).toEqual([6000])
    expect(s.paths).toEqual(['/dev/cu.usbmodem1201'])
    expect(s.r.progress).toEqual({ phase: 'reconnected', attempt: 4 })
    await vi.advanceTimersByTimeAsync(RECONNECT_WINDOW_MS)
    expect(s.at).toHaveLength(1)
  })

  it('cancel stops trying at once', async () => {
    const s = setup({ serial: false })
    s.r.start()
    await vi.advanceTimersByTimeAsync(1500)
    expect(s.at).toEqual([0, 1000])
    expect(s.paths).toEqual([undefined, undefined])
    s.r.cancel()
    await vi.advanceTimersByTimeAsync(RECONNECT_WINDOW_MS)
    expect(s.at).toHaveLength(2)
  })
})

/** Timers fired by hand (the reconnect's backoff), each followed by real time for the attempt. */
class ManualTimers implements TimerHost {
  private t = 0
  private seq = 0
  private timers: { at: number; seq: number; fn: () => void }[] = []
  now(): number {
    return this.t
  }
  setTimeout(fn: () => void, ms: number): () => void {
    const timer = { at: this.t + ms, seq: this.seq++, fn }
    this.timers.push(timer)
    return () => {
      this.timers = this.timers.filter((x) => x !== timer)
    }
  }
  async advance(ms: number): Promise<void> {
    const end = this.t + ms
    for (;;) {
      const next = this.timers
        .filter((x) => x.at <= end)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0]
      if (next === undefined) break
      this.timers = this.timers.filter((x) => x !== next)
      this.t = next.at
      next.fn()
      await new Promise((r) => setTimeout(r, 15))
    }
    this.t = end
  }
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await new Promise((r) => setTimeout(r, 5))
  }
  return cond()
}

const clients: MachineClient[] = []
afterEach(() => {
  for (const c of clients.splice(0)) c.close()
})

describe('auto-reconnect on the loopback port', () => {
  const PATH = '/dev/cu.usbmodem1101'
  const NEW_PATH = '/dev/cu.usbmodem1201'
  const program = {
    lines: ['G21 G91', 'M3 S1000', ...Array.from({ length: 200 }, () => 'G1 X-1 F600')],
    sections: [],
  }

  async function connected(opts: { enabled?: boolean; timers?: TimerHost } = {}) {
    const ports = loopbackSerialPorts(systemTimerHost, {
      emulator: { settings: { ...FAST } },
      timeScale: 'max',
    })
    const statuses: RunStatus[] = []
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: systemTimerHost, serial: ports }),
      logLevel: 'warn',
      reconnect: {
        ...(opts.enabled === undefined ? {} : { enabled: () => opts.enabled === true }),
        ...(opts.timers === undefined ? {} : { timers: opts.timers }),
      },
    })
    clients.push(client)
    client.onStatus((s) => statuses.push(s))
    expectOk(await client.connect({ kind: 'serial', path: PATH, baud: 115_200, machineKey: 'k' }))
    return { ports, client, statuses, port: ports.opened[0]! }
  }

  async function runThenUnplug(c: Awaited<ReturnType<typeof connected>>) {
    expectOk(await c.client.machine({ kind: 'home' }))
    c.port.setTimeScale(1)
    const started = expectOk(
      await c.client.startJob(
        'job-1',
        program,
        { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
        { workZero: c.client.status().workZero, machineKey: 'k' },
      ),
    )
    expect(await waitFor(() => (c.client.status().job?.line ?? 0) > 5)).toBe(true)
    c.port.unplug()
    expectErrCode(await started.ended, 'machine.connection')
  }

  it('re-enumerated under a new path with the same serial number: reconnects, sends only the handshake and reads', async () => {
    const c = await connected()
    // the USB identity is in the record for matching
    await runThenUnplug(c)
    expect(c.client.runRecord()?.machine.usb).toEqual({
      serialNumber: loopbackSerialNumber(0),
      vendorId: '2341',
      productId: '0043',
    })
    expect(c.client.runRecord()).toMatchObject({ state: 'interrupted', reason: 'connectionLost' })
    expect(c.client.status().connection).toMatchObject({
      state: 'closed',
      lost: { target: 'serial' },
      reconnect: { phase: expect.stringMatching(/waiting|connecting/) },
    })
    c.port.replug({ afterMs: 1500, path: NEW_PATH })
    expect(
      await waitFor(() => c.client.status().connection.reconnect?.phase === 'reconnected'),
    ).toBe(true)
    const s = c.client.status()
    expect(s.connection).toMatchObject({ state: 'open', port: { path: NEW_PATH } })
    expect(s.connection.lost).toBeUndefined()
    // the controller restarted: locked, not homed; G54 kept
    expect(s.homed).toBe(false)
    expect(s.state).toMatch(/^Alarm/)
    const second = c.ports.opened[1]!
    expect(second.emulator).toBe(c.port.emulator)
    const mpos = second.emulator.status().mpos
    // nothing more is sent while it waits for the user: three more status polls go out, and
    // nothing else (a wait on the host's own activity, not a wall-clock sleep: hardening DF432)
    const polls = () => second.written.filter((b) => b === 0x3f).length
    const before = polls()
    expect(await waitFor(() => polls() >= before + 3)).toBe(true)
    expect(second.emulator.status().mpos).toEqual(mpos)
    expect(second.emulator.status().state).toBe('Alarm')
    // the exact bytes: the handshake's reads and status polls, never $H, $X, a jog or a line
    const sent = String.fromCharCode(...second.written)
    expect(sent.replaceAll('?', '')).toBe('$I\n$$\n$#\n$G\n')
    expect(c.statuses.some((x) => x.connection.reconnect?.phase === 'waiting')).toBe(true)
    // the next run clears "Reconnected"; a disconnect too
    expectOk(await c.client.disconnect())
    expect(c.client.status().connection.reconnect).toBeUndefined()
  })

  it('gives up after 2 minutes when the port never comes back', async () => {
    const timers = new ManualTimers()
    const c = await connected({ timers })
    await runThenUnplug(c)
    await timers.advance(RECONNECT_WINDOW_MS - 1000)
    expect(c.client.status().connection.reconnect?.phase).toBe('waiting')
    await timers.advance(1000)
    expect(c.client.status().connection).toMatchObject({
      state: 'closed',
      lost: { target: 'serial' },
      reconnect: { phase: 'gaveUp' },
    })
    // the port was never there: no attempt opened anything
    expect(c.ports.opened).toHaveLength(1)
    // a manual connect clears it
    c.port.replug()
    expectOk(await c.client.connect({ kind: 'serial', path: PATH, baud: 115_200, machineKey: 'k' }))
    expect(c.client.status().connection.reconnect).toBeUndefined()
  })

  it('"Stop trying" ends it; the lost warning stays', async () => {
    const timers = new ManualTimers()
    const c = await connected({ timers })
    await runThenUnplug(c)
    c.client.cancelReconnect()
    c.port.replug()
    await timers.advance(RECONNECT_WINDOW_MS)
    expect(c.client.status().connection.reconnect).toBeUndefined()
    expect(c.client.status().connection).toMatchObject({
      state: 'closed',
      lost: { target: 'serial' },
    })
    expect(c.ports.opened).toHaveLength(1)
  })

  it('never at launch, after a user disconnect, after a loss while idle, or with the setting off', async () => {
    // launch: a connect that fails is not retried
    const timers = new ManualTimers()
    const ports = loopbackSerialPorts(systemTimerHost, { openError: 'Resource busy' })
    const launch = new MachineClient({
      factory: inProcessHostFactory({ timers: systemTimerHost, serial: ports }),
      logLevel: 'error',
      reconnect: { timers },
    })
    clients.push(launch)
    expectErrCode(
      await launch.connect({ kind: 'serial', path: PATH, baud: 115_200, machineKey: 'k' }),
      'machine.connection',
    )
    await timers.advance(10_000)
    expect(launch.status().connection.reconnect).toBeUndefined()

    // a user disconnect
    const d = await connected({ timers })
    expectOk(await d.client.disconnect())
    await timers.advance(10_000)
    expect(d.client.status().connection.reconnect).toBeUndefined()
    expect(d.ports.opened).toHaveLength(1)

    // lost while idle (no run)
    const idle = await connected({ timers })
    idle.port.unplug()
    expect(await waitFor(() => idle.client.status().connection.state === 'closed')).toBe(true)
    idle.port.replug()
    await timers.advance(10_000)
    expect(idle.client.status().connection.reconnect).toBeUndefined()
    expect(idle.ports.opened).toHaveLength(1)

    // the setting off
    const off = await connected({ timers, enabled: false })
    await runThenUnplug(off)
    off.port.replug()
    await timers.advance(10_000)
    expect(off.client.status().connection.reconnect).toBeUndefined()
    expect(off.ports.opened).toHaveLength(1)
  })
})

describe('"Simulate a lost connection" on the virtual machine', () => {
  it('lost mid-run, reconnects by itself: Alarm, not homed, G54 kept, the record interrupted', async () => {
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: systemTimerHost }),
      logLevel: 'warn',
    })
    clients.push(client)
    const settings = Object.fromEntries(Object.entries(FAST).map(([k, v]) => [k, v]))
    expectOk(
      await client.connect({
        kind: 'virtual',
        settings,
        homing: true,
        timeScale: 1,
        machineKey: 'k',
        position: [-500, -500, -500],
        prepare: { workZero: [-400, -300, -50] },
      }),
    )
    expect(client.status().homed).toBe(true)
    // not without a run, not on another target
    expectErrCode(await client.simulateConnectionLoss(), 'run.state')
    const program = {
      lines: ['G21 G91', ...Array.from({ length: 100 }, () => 'G1 X-1 F600')],
      sections: [],
    }
    const started = expectOk(
      await client.startJob(
        'job-1',
        program,
        { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
        { workZero: client.status().workZero, machineKey: 'k' },
      ),
    )
    expect(await waitFor(() => (client.status().job?.line ?? 0) > 3)).toBe(true)
    const before = client.status().mpos
    const lost = Date.now()
    expectOk(await client.simulateConnectionLoss())
    expectErrCode(await started.ended, 'machine.connection')
    expect(client.runRecord()).toMatchObject({ state: 'interrupted', reason: 'connectionLost' })
    expect(client.status().connection).toMatchObject({
      state: 'closed',
      lost: { target: 'virtual' },
      reconnect: { phase: expect.stringMatching(/waiting|connecting/) },
    })
    expect(
      await waitFor(() => client.status().connection.reconnect?.phase === 'reconnected', 30_000),
    ).toBe(true)
    // the simulated cable stayed out for its time: at least one attempt failed first
    expect(Date.now() - lost).toBeGreaterThanOrEqual(SIMULATED_UNPLUG_MS - 50)
    const s = client.status()
    expect(s.connection.reconnect?.attempt).toBeGreaterThan(1)
    expect(s.connection).toMatchObject({ state: 'open', target: 'virtual' })
    expect(s.homed).toBe(false)
    expect(s.state).toMatch(/^Alarm/)
    expect(s.workZero).toEqual([-400, -300, -50])
    // where it stopped (it ran on a little until the host saw the cable go): not moved since
    expect(s.mpos[0]).toBeLessThanOrEqual(before[0] + 1e-6)
  })
})

describe('the recovery record on the virtual machine (DF129 RC5)', () => {
  const connect = async () => {
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: systemTimerHost }),
      logLevel: 'warn',
    })
    clients.push(client)
    const settings = Object.fromEntries(Object.entries(FAST).map(([k, v]) => [k, v]))
    expectOk(
      await client.connect({
        kind: 'virtual',
        settings,
        homing: true,
        timeScale: 1,
        machineKey: 'k',
        position: [-500, -500, -500],
        prepare: { workZero: [-400, -300, -50] },
      }),
    )
    return client
  }
  // two passes: each a rapid over, a plunge, then cuts
  const program = {
    lines: [
      'G21 G90',
      'G0 Z5',
      'G0 X0 Y0',
      'G1 Z-1 F300',
      ...Array.from({ length: 60 }, (_, i) => `G1 X${-(i + 1)} F600`),
      'G0 Z5',
      'G0 X0 Y-5',
      'G1 Z-1 F300',
      ...Array.from({ length: 60 }, (_, i) => `G1 X${-(i + 1)} F600`),
    ],
    sections: [],
  }
  const about = { file: { name: 'a.nc', path: '/a.nc' }, origin: { programHash: 'h' } }

  it('an interrupted file run: lastRun.interruption with the suggestion; Reconnect now; Dismiss', async () => {
    const client = await connect()
    const started = expectOk(
      await client.startJob(
        'job-1',
        program,
        { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
        { workZero: client.status().workZero, machineKey: 'k' },
        about,
      ),
    )
    expect(await waitFor(() => (client.status().job?.line ?? 0) > 70)).toBe(true)
    expectOk(await client.simulateConnectionLoss())
    expectErrCode(await started.ended, 'machine.connection')
    const last = client.status().lastRun
    expect(last).toMatchObject({
      jobId: 'job-1',
      file: { path: '/a.nc' },
      outcome: 'failed',
      interruption: { reason: 'connectionLost', programHash: 'h', lines: program.lines.length },
    })
    const i = last!.interruption!
    expect(i.executing).toBeGreaterThan(0)
    expect(i.executing).toBeLessThanOrEqual(i.acknowledged)
    expect(i.acknowledged).toBeLessThanOrEqual(i.sent)
    expect(i.lastReport?.wpos).toBeDefined()
    // the latest pass start at or before the executing line
    expect(i.suggestion?.line).toBe(i.executing >= 67 ? 67 : 4)
    expect(i.safest?.line).toBe(4)
    // "Reconnect now" while waiting: an attempt at once (the simulated cable is still out)
    expect(await waitFor(() => client.status().connection.reconnect?.phase === 'waiting')).toBe(
      true,
    )
    const attempts = client.status().connection.reconnect?.attempt ?? 0
    expectOk(client.reconnectNow())
    expect(
      await waitFor(() => (client.status().connection.reconnect?.attempt ?? 0) > attempts),
    ).toBe(true)
    expect(
      await waitFor(() => client.status().connection.reconnect?.phase === 'reconnected', 30_000),
    ).toBe(true)
    // the record outlives the reconnect, until dismissed
    expect(client.status().lastRun?.interruption).toBeDefined()
    client.dismissInterruption()
    expect(client.status().lastRun).toBeUndefined()
  })

  it('"The machine lost power" after a Stop: interrupted, the operation start, not homed', async () => {
    const client = await connect()
    // nothing ended yet (RC6: the Position menu while idle): only the position is lost
    expect(client.status().homed).toBe(true)
    expectOk(await client.markMachinePowerLost())
    expect(await waitFor(() => !client.status().homed)).toBe(true)
    expect(client.status().lastRun).toBeUndefined()
    expectOk(await client.machine({ kind: 'home' }))
    expect(await waitFor(() => client.status().homed && client.status().state === 'Idle')).toBe(
      true,
    )
    const started = expectOk(
      await client.startJob(
        'job-2',
        program,
        { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
        { workZero: client.status().workZero, machineKey: 'k' },
        about,
      ),
    )
    expect(await waitFor(() => (client.status().job?.line ?? 0) > 70)).toBe(true)
    expectOk(await client.controlJob('job-2', 'stop'))
    expectErrCode(await started.ended, 'op.aborted')
    // a stopped file run keeps no record (DF93)…
    expect(client.status().lastRun).toBeUndefined()
    expect(await waitFor(() => client.status().state === 'Idle')).toBe(true)
    expect(client.status().homed).toBe(true)
    // …until the operator says the machine lost power
    expectOk(await client.markMachinePowerLost())
    expect(client.status().lastRun?.interruption).toMatchObject({
      reason: 'machinePowerLost',
      // no operation starts in this program: its first pass is the operation's start
      suggestion: { line: 4 },
    })
    expect(client.runRecord()).toMatchObject({ state: 'interrupted', reason: 'machinePowerLost' })
    expect(await waitFor(() => !client.status().homed)).toBe(true)
  })
})

describe('the interrupted run found at launch (DF129 RC6)', () => {
  it('becomes the last run with its program, until Dismiss; never over a newer record', () => {
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: systemTimerHost }),
      logLevel: 'warn',
    })
    clients.push(client)
    const interruption = {
      reason: 'appCrashed' as const,
      at: '2026-11-27T10:05:00.000Z',
      startedAt: '2026-11-27T10:00:00.000Z',
      lines: 3,
      sent: 3,
      acknowledged: 2,
      executing: 2,
      executingFrom: 'estimate' as const,
      workZero: { start: [0, 0, 0] as const, last: [0, 0, 0] as const },
      spindle: { dir: 'off' as const, rpm: 0 },
      launch: { machine: { target: 'virtual' as const }, file: 'same' as const, program: true },
    }
    const lastRun = {
      jobId: 'job-l',
      file: { name: 'a.nc', path: '/a.nc' },
      outcome: 'failed' as const,
      interruption,
    }
    const program = {
      jobId: 'job-l',
      lines: ['G0 X1', 'G1 X2 F100', 'G1 X3'],
      sections: [],
      operations: [],
    }
    client.restoreLaunch({ lastRun, program })
    expect(client.status().lastRun).toEqual(lastRun)
    expect(client.program('job-l')?.lines).toEqual(program.lines)
    // a second record (none in practice) does not replace the first
    client.restoreLaunch({ lastRun: { ...lastRun, jobId: 'other' } })
    expect(client.status().lastRun?.jobId).toBe('job-l')
    // no connection: nothing reconnects by itself at launch (Q158); Dismiss forgets it
    expect(client.status().connection.state).toBe('closed')
    client.dismissInterruption()
    expect(client.status().lastRun).toBeUndefined()
  })
})

// Hardening DF221: the pending `$20`/`$21` restore of Work area calibration
// (docs/modes/run.md#work-area-calibration-df221).
describe('the pending settings restore (DF221)', () => {
  function memoryStore(initial?: PendingRestore) {
    let record = initial
    const saves: PendingRestore[] = []
    const store: SettingsRestorePort = {
      load: () => Promise.resolve(record === undefined ? [] : [record]),
      save: (r) => {
        saves.push(r)
        record = r
        return Promise.resolve(Ok(undefined))
      },
      clear: () => {
        record = undefined
        return Promise.resolve()
      },
      notes: () => Promise.resolve([]),
      note: () => Promise.resolve(),
    }
    return { store, saves, record: () => record }
  }
  const settings = (over: Record<number, number>) =>
    Object.fromEntries(
      Object.entries({ ...FAST, 22: 1, 25: 800, 27: 1, 130: 60, 131: 60, ...over }).map(
        ([k, v]) => [k, v],
      ),
    )
  const pending: PendingRestore = {
    format: 1,
    machineKey: 'k',
    frame: { '130': 60, '131': 60 },
    settings: { '20': 1, '21': 1 },
    at: '2026-12-02T10:00:00.000Z',
  }
  /** A client whose real controller (loopback serial) was left with `$20=0` and `$21=0`. */
  function realLeftOff(store: SettingsRestorePort) {
    const client = new MachineClient({
      factory: inProcessHostFactory({
        timers: systemTimerHost,
        serial: loopbackSerialPorts(systemTimerHost, {
          emulator: { settings: settings({ 20: 0, 21: 0 }), homing: true },
          timeScale: 'max',
        }),
      }),
      logLevel: 'warn',
      settingsRestore: store,
    })
    clients.push(client)
    return client
  }
  const serial = { kind: 'serial' as const, path: '/dev/cu.usbmodem1101', baud: 115_200 }
  /** `p` with the fake wall time running `ms` per event loop turn until it settles. */
  async function pump<T>(w: FakeTimers, p: Promise<T>, ms: number): Promise<T> {
    let done = false
    void p.finally(() => (done = true))
    while (!done) {
      await new Promise((r) => setImmediate(r))
      if (!done) w.advance(ms)
    }
    return p
  }

  it('the next connect for the same machine writes them back; another machine leaves them', async () => {
    const m = memoryStore(pending)
    const client = realLeftOff(m.store)
    // another machine: nothing written, the record kept
    expectOk(await client.connect({ ...serial, machineKey: 'other' }))
    expect(client.status().settingsRestored).toBeUndefined()
    expect(m.record()).toEqual(pending)
    expectOk(await client.disconnect())
    // the machine the calibration was interrupted on
    expectOk(await client.connect({ ...serial, machineKey: 'k' }))
    expect(client.status().settingsRestored).toEqual(['$20=1', '$21=1'])
    expect(m.record()).toBeUndefined()
  })

  it('matches the library machine after an edit changed its key; another machine is offered (DF237)', async () => {
    // the user's report (2026-12-06): the record named the machine by the hash of its values; a
    // library edit between the calibration and the reconnect changed it and `$21=0` stayed
    const record: PendingRestore = {
      ...pending,
      machineKey: 'before-edit',
      libraryMachineId: 'lib-1',
    }
    const m = memoryStore(record)
    const client = realLeftOff(m.store)
    // another library machine: nothing written by itself, offered in the status, the record kept
    expectOk(
      await client.connect({ ...serial, machineKey: 'other' }, { libraryMachineId: 'lib-2' }),
    )
    expect(client.status().settingsRestored).toBeUndefined()
    expect(client.status().pendingRestore).toEqual({
      settings: { '20': 1, '21': 1 },
      lines: ['$20=1', '$21=1'],
      at: record.at,
    })
    expect(m.record()).toEqual(record)
    expectOk(await client.disconnect())
    // the same library machine under a new key: written back at connect
    expectOk(
      await client.connect({ ...serial, machineKey: 'after-edit' }, { libraryMachineId: 'lib-1' }),
    )
    expect(client.status().settingsRestored).toEqual(['$20=1', '$21=1'])
    expect(client.status().pendingRestore).toBeUndefined()
    expect(m.record()).toBeUndefined()
  })

  it('an offered restore is written when the user asks, then forgotten (DF237)', async () => {
    const m = memoryStore({ ...pending, settings: { '20': 0, '21': 1 } })
    const client = realLeftOff(m.store)
    expectOk(await client.connect({ ...serial, machineKey: 'unknown' }))
    const offer = client.status().pendingRestore
    expect(offer?.lines).toEqual(['$21=1'])
    expectOk(await client.machine({ kind: 'restoreSettings', settings: offer!.settings }))
    expect(client.status().pendingRestore).toBeUndefined()
    expect(client.status().settingsRestored).toEqual(['$21=1'])
    expect(m.record()).toBeUndefined()
  })

  it('a virtual machine keeps no record and leaves a real one alone (DF780)', async () => {
    // a real calibration was interrupted on this library machine, then it is simulated
    const real = { ...pending, libraryMachineId: 'lib-1' }
    const m = memoryStore(real)
    // fake wall timers (DF1658): the calibration runs at 5x, so 1 ms here is 5 ms of the machine
    const w = new FakeTimers()
    const pumped = <T>(p: Promise<T>) => pump(w, p, 1)
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: w }),
      logLevel: 'warn',
      settingsRestore: m.store,
      now: () => Date.parse('2026-12-02T10:00:00.000Z'),
    })
    clients.push(client)
    expectOk(
      await pumped(
        client.connect(
          {
            kind: 'virtual',
            settings: settings({ 20: 1, 21: 1 }),
            homing: true,
            timeScale: 'max',
            machineKey: 'k',
            limitSwitches: 'travelEnds',
          },
          { libraryMachineId: 'lib-1' },
        ),
      ),
    )
    expectOk(await pumped(client.machine({ kind: 'home' })))
    const r = expectOk(
      await pumped(client.machine({ kind: 'workAreaCalibrate', axes: ['x'] })),
    ) as {
      axes: { travel: number }[]
    }
    expect(r.axes[0]!.travel).toBeCloseTo(66, 0)
    expect(client.status().pendingRestore).toBeUndefined()
    expect(m.saves).toEqual([])
    expect(m.record()).toEqual(real)
  })

  it('a virtual machine with other limits neither takes nor is offered a real record (DF780)', async () => {
    for (const libraryMachineId of ['lib-1', 'lib-2']) {
      const real = { ...pending, libraryMachineId: 'lib-1' }
      const m = memoryStore(real)
      const client = new MachineClient({
        factory: inProcessHostFactory({ timers: systemTimerHost }),
        logLevel: 'warn',
        settingsRestore: m.store,
      })
      clients.push(client)
      expectOk(
        await client.connect(
          {
            kind: 'virtual',
            settings: settings({ 20: 0, 21: 0 }),
            homing: true,
            timeScale: 'max',
            machineKey: 'k',
          },
          { libraryMachineId },
        ),
      )
      expect(client.status().settingsRestored).toBeUndefined()
      expect(client.status().pendingRestore).toBeUndefined()
      expect(m.record()).toEqual(real)
    }
  })

  it('calibrates on a serial board with $21=0 whose hard limits are armed anyway (DF239)', async () => {
    // the user's report (2026-12-06 21:57Z): `$$` read `$20=0 $21=0`, the calibration wrote
    // nothing and the first switch raised ALARM:1; the board prints its banner after `$H`, arms
    // its hard limits at every start and restarts by itself after ALARM:1.
    // Fake wall timers (hardening DF431): the seek sees a switch at most `SEEK_LATENCY_MS` late
    // (100 ms) and backs off by the overshoot that allows; on real timers at 5x a loaded test
    // process saw the switch far later in machine time and ended "still pressed after backing
    // off" (9 s of wall time; 'max' fails the same way: the jog ends before any poll)
    const w = new FakeTimers()
    const m = memoryStore()
    const ports = loopbackSerialPorts(w, {
      emulator: {
        settings: settings({ 20: 0, 21: 0, 27: 3 }),
        homing: true,
        build: { letters: 'VMZHL', blocks: 35, rx: 254 },
        bannerAfterHoming: true,
        hardLimitsArmedAtStart: true,
        restartAfterHardLimit: 630,
        position: [-30, -30, -40],
        limitSwitches: { x: { min: -63, max: 3 }, y: { min: -63, max: 3 }, z: { max: 3 } },
      },
    })
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: w, serial: ports }),
      logLevel: 'warn',
      settingsRestore: m.store,
      now: () => Date.parse(pending.at),
    })
    clients.push(client)
    const pumped = <T>(p: Promise<T>) => pump(w, p, 10)
    expectOk(
      await pumped(client.connect({ ...serial, machineKey: 'k' }, { libraryMachineId: 'lib-1' })),
    )
    expectOk(await pumped(client.machine({ kind: 'home' })))
    const r = expectOk(
      await pumped(client.machine({ kind: 'workAreaCalibrate', axes: ['x'] })),
    ) as {
      axes: { travel: number }[]
    }
    expect(r.axes[0]!.travel).toBeGreaterThan(60)
    // the originals were kept while it ran, and forgotten once restored
    expect(m.saves).toEqual([
      {
        ...pending,
        libraryMachineId: 'lib-1',
        serialNumber: loopbackSerialNumber(0),
        frame: expect.objectContaining({ '130': 60, '131': 60 }),
        settings: { '20': 0, '21': 0 },
      },
    ])
    expect(m.record()).toBeUndefined()
    expect(client.status().pendingRestore).toBeUndefined()
  })
})

// Hardening DF172 TS3 (RQ5 (a)): the setter reference kept across a lost connection, re-homing
// and recovery: offered while G54 Z is unchanged, used only when asked, then a new bit re-zeroes on
// it at the resume's tool wait. Spec: docs/modes/run-tool-setter-outline.md#implementation-notes-ts3
describe('the tool setter reference across reconnect and recovery (DF172 TS3)', () => {
  const PATH = '/dev/cu.usbmodem1101'
  const spot = [-280, -20] as const
  // an 18 mm stock with its top at machine Z −50, a 10 mm plate at the setter spot: top at −58
  const plate = {
    kind: 'box' as const,
    min: [spot[0] - 15, spot[1] - 15, -68] as const,
    max: [spot[0] + 15, spot[1] + 15, -58] as const,
  }
  const settings = { ...FAST, 130: 300, 131: 200, 132: 100 }
  const probe = { spot, feed: 300, slowFeed: 50, retract: 2 }

  function device(journal?: RunJournalPort) {
    const ports = loopbackSerialPorts(systemTimerHost, {
      emulator: { settings, probeScene: { targets: [plate] } },
      timeScale: 'max',
    })
    const client = new MachineClient({
      factory: inProcessHostFactory({ timers: systemTimerHost, serial: ports }),
      logLevel: 'warn',
      ...(journal === undefined ? {} : { journal }),
    })
    clients.push(client)
    return { ports, client }
  }

  async function jogTo(client: MachineClient, to: readonly [number, number, number]) {
    expect(await waitFor(() => client.status().state === 'Idle')).toBe(true)
    expectOk(await client.machine({ kind: 'jog', to, feed: 6000 }))
    expect(
      await waitFor(() => {
        const s = client.status()
        return (
          s.state === 'Idle' &&
          Math.hypot(s.mpos[0] - to[0], s.mpos[1] - to[1], s.mpos[2] - to[2]) < 1e-3
        )
      }),
    ).toBe(true)
  }

  /** Connected, homed, Z zeroed on the stock top (G54 Z −50) and over the setter. */
  async function zeroed(client: MachineClient) {
    expectOk(await client.connect({ kind: 'serial', path: PATH, baud: 115_200, machineKey: 'k' }))
    expectOk(await client.machine({ kind: 'home' }))
    expectOk(await client.machine({ kind: 'setWorkZero', axes: ['z'], values: [0, 0, 49] }))
    await jogTo(client, [spot[0], spot[1], -1])
  }

  it('an interrupted run, reconnect, home, resume at a tool change: a new bit re-zeroed on the kept reference', async () => {
    const saved: RunJournal[] = []
    const { ports, client } = device({ save: (j) => saved.push(structuredClone(j)) })
    await zeroed(client)
    expectOk(await client.machine({ kind: 'probeSetter', step: 'measure', ...probe }))
    expect(client.status().toolSetter).toMatchObject({ height: expect.closeTo(-8, 3) })
    // the connection has it: nothing to offer
    expect(client.status().keptToolSetter).toBeUndefined()

    // a run, then the cable comes out mid-cut
    const port = ports.opened[0]!
    port.setTimeScale(1)
    const cut = {
      lines: ['G21 G91', 'M3 S1000', ...Array.from({ length: 200 }, () => 'G1 X1 F600')],
      sections: [],
    }
    const started = expectOk(
      await client.startJob(
        'job-1',
        cut,
        { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
        { workZero: client.status().workZero, machineKey: 'k' },
      ),
    )
    expect(await waitFor(() => (client.status().job?.line ?? 0) > 5)).toBe(true)
    port.unplug()
    expectErrCode(await started.ended, 'machine.connection')
    // the journal keeps the reference with the G54 Z it agreed with
    expect(saved.at(-1)).toMatchObject({
      state: 'interrupted',
      toolSetter: {
        height: expect.closeTo(-8, 3),
        lowestContact: expect.closeTo(-58, 3),
        workZeroZ: -50,
      },
    })

    // auto-reconnect: a new connection, not homed, no reference on the host, the kept one offered
    port.replug()
    expect(await waitFor(() => client.status().connection.reconnect?.phase === 'reconnected')).toBe(
      true,
    )
    ports.opened[1]!.setTimeScale('max')
    let s = client.status()
    expect(s.homed).toBe(false)
    expect(s.workZero[2]).toBe(-50)
    expect(s.toolSetter).toBeUndefined()
    expect(s.keptToolSetter).toMatchObject({ height: expect.closeTo(-8, 3), workZeroZ: -50 })
    expectOk(await client.machine({ kind: 'home' }))
    expect(client.status().keptToolSetter).toBeDefined()

    // the resume's lead-in: up, then the tool wait (a broken bit: the new one is 3 mm longer)
    const resume = {
      lines: [
        'G21 G90 G54',
        'M5',
        'G53 G0 Z-1',
        '(DFYOM TOOL CHANGE 2: 3 mm flat)',
        'M0',
        'G90 G94 G17 G21',
        'G53 G0 Z-1',
        'G0 X-150 Y-100',
        'G0 Z5',
        'M30',
      ],
      sections: [],
    }
    const resumed = expectOk(
      await client.startJob(
        'job-2',
        resume,
        { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
        { workZero: client.status().workZero, machineKey: 'k' },
      ),
    )
    expect(await waitFor(() => client.status().job?.phase === 'toolChange')).toBe(true)
    // still only offered (never used by itself); the resumed run's journal carries it from its start
    expect(client.status().toolSetter).toBeUndefined()
    expect(saved.at(-1)).toMatchObject({
      job: { jobId: 'job-2' },
      toolSetter: { workZeroZ: -50 },
    })
    expectOk(await client.machine({ kind: 'probeSetter', step: 'restore', ...probe }))
    expect(await waitFor(() => client.status().toolSetter !== undefined)).toBe(true)
    s = client.status()
    expect(s.toolSetter).toMatchObject({
      height: expect.closeTo(-8, 3),
      lowestContact: expect.closeTo(-58, 3),
    })
    expect(s.keptToolSetter).toBeUndefined()

    ports.opened[1]!.emulator.setToolLength(3)
    await jogTo(client, [spot[0], spot[1], -1])
    const r = expectOk(await client.machine({ kind: 'probeSetter', step: 'rezero', ...probe })) as {
      workZero: number[]
    }
    // the new tip at work Z 0 lies on the stock top
    expect(r.workZero[2]! - 3).toBeCloseTo(-50, 3)
    await jogTo(client, [spot[0], spot[1], -1])
    expectOk(await client.controlJob('job-2', 'continue', { toolChange: 2 }))
    expectOk(await resumed.ended)
    // the journal follows the re-zero (G54 Z for the new bit)
    expect(saved.at(-1)?.toolSetter?.workZeroZ).toBeCloseTo(r.workZero[2]!, 6)
  })

  it('found in the journal at launch: offered once connected to its machine with the same G54 Z; Clear forgets it', async () => {
    const kept = { height: -8, measuredAt: 1000, lowestContact: -58, workZeroZ: -50 }
    const lastRun = {
      jobId: 'job-l',
      file: { name: 'a.nc', path: '/a.nc' },
      outcome: 'failed' as const,
    }
    // another machine's reference is not offered here
    const other = device()
    other.client.restoreLaunch({ lastRun, toolSetter: { kept, machineKey: 'other' } })
    await zeroed(other.client)
    expect(other.client.status().keptToolSetter).toBeUndefined()
    const none = expectErrCode(
      await other.client.machine({ kind: 'probeSetter', step: 'restore', ...probe }),
      'run.state',
    )
    expect(none.issues[0]?.rule).toBe('noKeptSetter')

    const { client } = device()
    client.restoreLaunch({ lastRun, toolSetter: { kept, machineKey: 'k' } })
    expect(client.status().keptToolSetter).toBeUndefined()
    await zeroed(client)
    expect(client.status().keptToolSetter).toEqual(kept)
    // another Z zero: not offered (the stock or the zero may have moved)
    expectOk(await client.machine({ kind: 'setWorkZero', axes: ['z'], values: [0, 0, 48] }))
    expect(await waitFor(() => client.status().keptToolSetter === undefined)).toBe(true)
    expectOk(await client.machine({ kind: 'setWorkZero', axes: ['z'], values: [0, 0, 49] }))
    expect(await waitFor(() => client.status().keptToolSetter !== undefined)).toBe(true)
    // Clear forgets the kept one too
    expectOk(await client.machine({ kind: 'probeSetter', step: 'clear', ...probe }))
    expect(client.status().keptToolSetter).toBeUndefined()
  })
})
