// DF1680: however a work area calibration ends, `$20`/`$21` come back as soon as the controller
// answers, and nothing moves before. The client and the host on the loopback serial emulator, on
// fake wall timers. Spec: docs/modes/run.md#limits-left-off-df1680
import { afterEach, describe, expect, it } from 'vitest'
import { Ok, type AppResult } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { FakeTimers } from '../clock.fixture'
import { FAST } from '../grbl/emulator.fixture'
import { loopbackSerialPorts } from '../grbl/loopback.fixture'
import type { MachineAction } from './protocol'
import type { FoundRestore, PendingRestore, SettingsRestorePort } from '../work-area-seek'
import { MachineClient, type MachineHostHandle } from './client'
import { inProcessHostFactory } from './in-process'

const PATH = '/dev/cu.usbmodem1101'
const ON = { '20': 1, '21': 1 }
const SETTINGS = { ...FAST, 20: 1, 21: 1, 22: 1, 25: 800, 27: 1, 130: 60, 131: 60 }
const serial = { kind: 'serial' as const, path: PATH, baud: 115_200, machineKey: 'k' }
const LIB = { libraryMachineId: 'lib-1' }

const clients: MachineClient[] = []
afterEach(() => {
  for (const c of clients.splice(0)) c.close()
})

/** The store as main's: one list, also after the app's end. */
function memoryStore(initial: readonly FoundRestore[] = []) {
  let records = [...initial]
  const store: SettingsRestorePort = {
    load: () => Promise.resolve([...records]),
    save: (r) => {
      records = [...records, r]
      return Promise.resolve(Ok(undefined))
    },
    clear: (r) => {
      records = records.filter((x) => x.at !== r.at || x.machineKey !== r.machineKey)
      return Promise.resolve()
    },
  }
  return { store, records: () => records }
}

function rig(o: { settings?: object; records?: readonly FoundRestore[] } = {}) {
  const w = new FakeTimers()
  const m = memoryStore(o.records)
  const emulator = {
    settings: { ...SETTINGS, ...o.settings } as Record<number, number>,
    homing: true,
    position: [-30, -30, -40] as const,
    limitSwitches: { x: { min: -63, max: 3 }, y: { min: -63, max: 3 }, z: { max: 3 } },
  }
  const ports = loopbackSerialPorts(w, { emulator })
  let host: MachineHostHandle | undefined
  const app = () => {
    const factory = inProcessHostFactory({ timers: w, serial: ports })
    const c = new MachineClient({
      factory: (events) => (host = factory(events)),
      logLevel: 'error',
      settingsRestore: m.store,
      reconnect: { timers: w },
      now: () => Date.parse('2026-12-30T10:00:00.000Z') + w.t,
    })
    clients.push(c)
    return c
  }
  const turn = async (ms: number) => {
    await new Promise((r) => setImmediate(r))
    w.advance(ms)
  }
  const until = async (what: string, f: () => boolean, ms = 60_000) => {
    const end = w.t + ms
    while (!f()) {
      if (w.t > end) throw new Error(`not in time: ${what}`)
      await turn(10)
    }
  }
  const pumped = async <T>(p: Promise<T>): Promise<T> => {
    let done = false
    void p.finally(() => (done = true))
    await until('the answer', () => done, 600_000)
    return p
  }
  const port = () => ports.opened.at(-1)!
  const limits = () => [port().emulator.setting(20), port().emulator.setting(21)]
  const client = app()
  const connect = async (c = client, more: object = {}) =>
    expectOk(await pumped(c.connect({ ...serial, ...more }, LIB)))
  /** Connected, homed, a calibration of X under way on its long move with the limits off. */
  const calibrating = async () => {
    await connect()
    expectOk(await pumped(client.machine({ kind: 'home' })))
    const run = client.machine({ kind: 'workAreaCalibrate', axes: ['x'] })
    await until('the far seek', () => client.status().calibration?.step === 'far')
    await until('it moves', () => client.status().state === 'Jog')
    expect(limits()).toEqual([0, 0])
    // boxed: an async function would wait for the calibration itself
    return { run }
  }
  const act = (a: MachineAction, c = client) => pumped(c.machine(a))
  return {
    w, m, client, app, emulator, ports, port, limits, connect, calibrating, act, pumped, until, turn,
    exitHost: () => host!.terminate(),
  } // prettier-ignore
}

const jog: MachineAction = { kind: 'jog', to: [-20, -20, -20], feed: 1000 }
const ruleOf = (r: AppResult<unknown>) => expectErrCode(r, 'run.state').issues[0]?.rule
const program = { lines: ['G21 G91', 'G1 X-1 F600'], sections: [] }

const left: PendingRestore = {
  format: 1,
  machineKey: 'k',
  libraryMachineId: 'lib-1',
  frame: { '130': 60, '131': 60 },
  settings: ON,
  at: '2026-12-29T10:00:00.000Z',
}
const OFF = { 20: 0, 21: 0 }

describe('a calibration that ends early (DF1680)', () => {
  it('while it runs nothing else moves', async () => {
    const t = await start()
    expectErrCode(await t.act(jog), 'run.busy')
    expectOk(await t.act({ kind: 'jogCancel' }))
    await t.pumped(t.run)
  })

  it('Stop: the limits are back when it ends', async () => {
    const t = await start()
    expectOk(await t.act({ kind: 'reset' }))
    expect((await t.pumped(t.run)).isErr()).toBe(true)
    await t.until('restored', () => t.limits().join() === '1,1')
    expect(t.m.records()).toEqual([])
    expect(t.client.status().pendingRestore).toBeUndefined()
  })

  it('an alarm: the limits are back when it ends', async () => {
    const t = await start()
    t.port().emulator.triggerHardLimit()
    expect((await t.pumped(t.run)).isErr()).toBe(true)
    await t.until('restored', () => t.limits().join() === '1,1')
    expect(t.m.records()).toEqual([])
  })

  it('the controller refuses the values: nothing moves, and the user decides', async () => {
    const t = await start()
    t.port().answer = (l) => (/^\$2[01]=1$/.test(l) ? ['error:10'] : undefined)
    expectOk(await t.act({ kind: 'jogCancel' }))
    expect((await t.pumped(t.run)).isErr()).toBe(true)
    const pending = t.client.status().pendingRestore
    expect(pending?.lines).toEqual(['$20=1', '$21=1'])
    expect(t.m.records()).toHaveLength(1)
    for (const a of [
      jog,
      { kind: 'home' },
      { kind: 'workAreaCalibrate', axes: ['x'] },
      { kind: 'console', line: 'G0 X-10' },
    ] as MachineAction[])
      expect(ruleOf(await t.act(a))).toBe('limitsPending')
    const io = { progress: () => {}, phase: () => {} }
    const job = await t.pumped(
      t.client.startJob('j', program, io, {
        workZero: t.client.status().workZero,
        machineKey: 'k',
      }),
    )
    expect(ruleOf(job)).toBe('limitsPending')
    t.port().answer = undefined
    // the user's own word; `Idle` or `Alarm` both take it
    expectOk(await t.act({ kind: 'restoreSettings', settings: pending!.settings }))
    expect(t.limits()).toEqual([1, 1])
    expect(t.m.records()).toEqual([])
    expectOk(await t.act(jog))
  })

  it('reports missing for over 2 s: it reconnects by itself and writes them back', async () => {
    const t = await start()
    t.port().lagMs = 2600
    // the connect opens a new emulator: it has what the old one keeps in its EEPROM
    t.emulator.settings = { ...t.emulator.settings, ...OFF }
    expectErrCode(await t.pumped(t.run), 'machine.connection')
    expect(t.m.records()).toHaveLength(1)
    await t.until('restored', () => t.ports.opened.length === 2 && t.limits().join() === '1,1')
    await t.until('told', () => t.client.status().settingsRestored !== undefined)
    await t.until('forgotten', () => t.m.records().length === 0)
    expectOk(await t.act({ kind: 'home' }))
  })

  it('the cable out, and back in: written at the reconnect, before anything moves', async () => {
    const t = await start()
    t.port().unplug()
    expect((await t.pumped(t.run)).isErr()).toBe(true)
    expect(t.limits()).toEqual([0, 0])
    expect(t.m.records()).toMatchObject([{ settings: ON }])
    t.port().replug({ afterMs: 5000 })
    await t.until('restored', () => t.ports.opened.length === 2 && t.limits().join() === '1,1')
    await t.until('told', () => t.client.status().settingsRestored !== undefined)
    expect(t.client.status().settingsRestored).toEqual(['$20=1', '$21=1'])
    await t.until('forgotten', () => t.m.records().length === 0)
  })

  it('the host exits: it reconnects by itself and writes them back', async () => {
    const t = await start()
    t.emulator.settings = { ...t.emulator.settings, ...OFF }
    t.exitHost()
    expect((await t.pumped(t.run)).isErr()).toBe(true)
    await t.until('restored', () => t.ports.opened.length === 2 && t.limits().join() === '1,1')
    await t.until('forgotten', () => t.m.records().length === 0)
  })

  it('the app ends: its next start finds them at the connect', async () => {
    const t = await start()
    t.emulator.settings = { ...t.emulator.settings, ...OFF }
    t.client.close()
    const next = t.app()
    expect(t.m.records()).toHaveLength(1)
    await t.connect(next)
    expect(t.limits()).toEqual([1, 1])
    expect(t.m.records()).toEqual([])
  })

  it('the controller is locked for a while: asked again by itself until it takes them', async () => {
    const t = await start()
    t.port().answer = (l) => (/^\$2[01]=1$/.test(l) ? ['error:9'] : undefined)
    expectOk(await t.act({ kind: 'jogCancel' }))
    expect((await t.pumped(t.run)).isErr()).toBe(true)
    expect(ruleOf(await t.act(jog))).toBe('limitsPending')
    t.port().answer = undefined
    await t.until('restored', () => t.limits().join() === '1,1', 2000)
    await t.until('told', () => t.client.status().pendingRestore === undefined)
    expect(t.m.records()).toEqual([])
    expectOk(await t.act(jog))
  })

  it('the values never read: refused, nothing written', async () => {
    const t = rig()
    await t.connect()
    expectOk(await t.act({ kind: 'home' }))
    const conn = (t.client as unknown as { conn: { settings: Record<string, number> } }).conn
    delete conn.settings['21']
    expect(ruleOf(await t.act({ kind: 'workAreaCalibrate', axes: ['x'] }))).toBe('limitsUnknown')
    expect(t.limits()).toEqual([1, 1])
    expect(t.m.records()).toEqual([])
  })

  const start = async () => {
    const t = rig()
    return { ...t, ...(await t.calibrating()) }
  }
})

describe('limits found off at a connect (DF1680)', () => {
  it('nothing moves while the connection still opens', async () => {
    const t = rig({ settings: OFF, records: [left] })
    const opening = t.client.connect(serial, LIB)
    await t.until('open', () => t.client.status().connection.state === 'open')
    if (t.limits()[0] === 0) expectErrCode(await t.act(jog), 'run.busy')
    expectOk(await t.pumped(opening))
    expect(t.limits()).toEqual([1, 1])
  })

  it.each([
    ['another travel', { frame: { '130': 400, '131': 60 } }],
    ['another USB serial number', { serialNumber: 'B2' }],
    ['a record that does not say', { frame: undefined }],
  ])('%s: maybe another controller, so asked, never written', async (_, other) => {
    const { frame, ...rest } = { ...left, ...other }
    const record = frame === undefined ? rest : { ...rest, frame }
    const t = rig({ settings: OFF, records: [record] })
    await t.connect()
    for (let i = 0; i < 300; i++) await t.turn(10)
    expect(t.limits()).toEqual([0, 0])
    expect(t.client.status().pendingRestore?.lines).toEqual(['$20=1', '$21=1'])
    expect(ruleOf(await t.act({ kind: 'home' }))).toBe('limitsPending')
    expectOk(await t.pumped(t.client.keepLimits()))
    expect(t.client.status().pendingRestore).toBeUndefined()
    expectOk(await t.act({ kind: 'home' }))
    expect(t.limits()).toEqual([0, 0])
    // the other controller still gets it
    expect(t.m.records()).toHaveLength(frame === undefined ? 0 : 1)
  })

  it('left by the other copy of the app: written back', async () => {
    const t = rig({ settings: OFF, records: [{ ...left, copy: 'DFYSM' }] })
    await t.connect()
    expect(t.limits()).toEqual([1, 1])
    expect(t.m.records()).toEqual([])
  })

  it('only what the calibration turned off: $20=1 again and $21=0 before it stay', async () => {
    const t = rig({ settings: { 20: 1, 21: 0 }, records: [{ ...left, settings: { '20': 0, '21': 0 } }] }) // prettier-ignore
    await t.connect()
    expect(t.limits()).toEqual([1, 0])
    expect(t.client.status().pendingRestore).toBeUndefined()
    expect(t.m.records()).toEqual([])
  })

  it.each(['another controller', 'the virtual machine'])(
    'the store answers after the connection closed and %s opened: nothing of the first reaches it',
    async (second) => {
      const t = rig({ settings: OFF })
      const answers: ((r: readonly FoundRestore[]) => void)[] = []
      t.m.store.load = () => new Promise((r) => answers.push(r))
      const first = t.client.connect(serial, LIB)
      await t.until('the first load', () => answers.length === 1)
      const firstPort = t.port()
      expectOk(await t.pumped(t.client.disconnect()))
      // the same library machine chosen, another travel behind the port
      t.emulator.settings = { ...t.emulator.settings, 130: 400 }
      const real = second === 'another controller'
      const next = t.client.connect(
        real
          ? serial
          : {
              kind: 'virtual',
              settings: { ...SETTINGS, ...OFF },
              homing: true,
              timeScale: 1,
              machineKey: 'k',
            },
        LIB,
      )
      if (real) await t.until('the second load', () => answers.length === 2)
      else expectOk(await t.pumped(next))
      const sent = () => (real ? t.port().written.length : 0)
      const before = sent()
      answers[0]!([left])
      await t.pumped(first)
      expect(t.client.status().pendingRestore).toBeUndefined()
      if (real) {
        // the second connect is not done looking: still nothing moves
        expectErrCode(await t.act(jog), 'run.busy')
        expect(t.port()).not.toBe(firstPort)
        answers[1]!([])
        expectOk(await t.pumped(next))
      }
      for (let i = 0; i < 300; i++) await t.turn(10)
      expect(t.client.status().pendingRestore).toBeUndefined()
      expect(t.client.status().settingsRestored).toBeUndefined()
      if (!real) return
      expect(t.limits()).toEqual([0, 0])
      const text = String.fromCharCode(...t.port().written.slice(before))
      expect(text).not.toMatch(/\$2[01]=/)
    },
  )
})
