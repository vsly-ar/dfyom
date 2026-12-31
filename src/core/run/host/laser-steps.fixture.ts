// Test-only: an emulated controller behind a loopback serial line with a laser head, a run brought
// to the steps before Start laser, and the motion tap that says when the beam was on. Not app code.
// Spec: docs/modes/run-laser.md#testing
import { afterEach, expect } from 'vitest'
import { Ok, type AppResult } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { machineValues, num, watt } from '../../library/library.fixture'
import type { MachineValuesDTO } from '../../library/machine.dto'
import { systemTimerHost } from '../clock'
import type { EmulatorOptions } from '../grbl/emulator/emulator'
import type { MotionSegment } from '../grbl/emulator/motion-tap'
import { loopbackSerialPorts } from '../grbl/loopback.fixture'
import type { RunSummary } from '../grbl/sender'
import type { HeadRecord, LaserJobKind } from '../laser-switch'
import { laserFromDTO } from '../../library/laser'
import { laserTestProgram } from '../laser-tests'
import { MachineClient } from './client'
import { inProcessHostFactory } from './in-process'
import type { LaserFire, LaserStep } from './protocol'

const SPINDLE = { 30: 24000, 31: 2400, 32: 0 }
export const SETTINGS: Record<number, number> = {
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
const MACHINE = {
  ...machineValues(),
  laser: { name: 'IR 2 W', power: watt('2'), wavelength: num('1064') },
} as MachineValuesDTO
/** Marks in work coordinates; the work zero is at [-60, -50, -30] (machine). */
export const marks = (feed = 600) => [
  'G21 G90 G54',
  'M3 S18000',
  'G1 X1 F3000',
  'M5',
  'G0 Z12',
  '(DFYOM HEAD CHANGE 1: laser IR 2 W)',
  'G90 G94 G17 G21',
  'G0 Z12',
  'M4 S0',
  'X10 Y5',
  'Z4',
  `G1 X16 F${feed} S500`,
  'G0 Z12 S0',
  'X20 Y15',
  'Z4',
  'G1 X24 S500',
  'G0 Z12 S0',
  'M5',
  '(DFYOM HEAD CHANGE 2: spindle)',
  'M3 S12000',
  'G1 X1 F3000',
  'M5',
]

/** The Laser tab's session (DF1230), as `run.laserTest.start` builds it. */
export const session = (): readonly string[] =>
  expectOk(
    laserTestProgram(
      { test: 'fire' },
      {
        generator: 'DFYOM test',
        laser: expectOk(laserFromDTO(MACHINE.laser!)),
        spindleControl: 'gcode',
        tip: [0, 0, 0],
        topZ: 30,
        maxFeed: 6000,
        acceleration: 500,
      },
    ),
  ).lines

const clients: MachineClient[] = []
afterEach(() => {
  for (const c of clients.splice(0)) c.close()
})
export const waitFor = async (done: () => boolean, ms = 15_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (done()) return true
    await new Promise((r) => setTimeout(r, 2))
  }
  return done()
}

export async function rig(
  timeScale = 60,
  emulator: EmulatorOptions = {},
  laser: Partial<NonNullable<MachineValuesDTO['laser']>> = {},
) {
  const ports = loopbackSerialPorts(systemTimerHost, {
    timeScale: timeScale as 60,
    emulator: { homing: true, settings: SETTINGS, position: [-5, -5, -5], ...emulator },
  })
  const records: HeadRecord[] = []
  const client = new MachineClient({
    factory: inProcessHostFactory({ timers: systemTimerHost, serial: ports, throttleMs: 5 }),
    logLevel: 'error',
    headRestore: {
      load: () => Promise.resolve([...records]),
      save: (r) => {
        records.splice(0, Infinity, r)
        return Promise.resolve(Ok(undefined))
      },
      clear: () => {
        records.length = 0
        return Promise.resolve()
      },
    },
    reconnect: { enabled: () => false },
  })
  clients.push(client)
  const connect = async () =>
    expectOk(
      await client.connect(
        { kind: 'serial', path: '/dev/cu.usbmodem1101', baud: 115_200, machineKey: 'k' },
        { machine: { ...MACHINE, laser: { ...MACHINE.laser!, ...laser } } },
      ),
    )
  await connect()
  const port = () => ports.opened.at(-1)!
  const tap: MotionSegment[] = []
  port().emulator.setMotionTap((s) => tap.push(s))
  expectOk(await client.machine({ kind: 'home' }))
  expectOk(await client.machine({ kind: 'jog', to: [-60, -50, -30], feed: 6000 }))
  const idle = () => waitFor(() => client.status().state === 'Idle')
  await waitFor(() => client.status().mpos[2] === -30 && client.status().state === 'Idle')
  expectOk(await client.machine({ kind: 'setWorkZero', axes: ['x', 'y', 'z'] }))
  const start = async (lines: readonly string[], laserSafety = true, laserTest?: LaserJobKind) => {
    tap.length = 0
    const r = await client.startJob(
      'job',
      { lines: [...lines], sections: [] },
      { progress: () => {}, phase: () => {}, go: () => Promise.resolve(true) },
      {
        workZero: client.status().workZero,
        machineKey: client.machineKey ?? '',
        ...(laserSafety ? { laserSafety } : {}),
        ...(laserTest === undefined ? {} : { laserTest }),
      },
    )
    return r.map((run) => {
      const job: { result?: AppResult<RunSummary>; ended: Promise<AppResult<RunSummary>> } = {
        ended: run.ended,
      }
      void run.ended.then((e) => (job.result = e))
      return job
    })
  }
  const head = () => client.status().job?.headChange
  const go = (n: number, opts: object) =>
    client.controlJob('job', 'continue', { headChange: n, ...opts })
  /** Runs to the head change and switches: nothing burns yet. */
  const switched = async (lines: readonly string[] = marks(), laserTest?: LaserJobKind) => {
    const run = expectOk(await start(lines, true, laserTest))
    expect(await waitFor(() => head()?.stage === 'confirm')).toBe(true)
    expectOk(await go(1, { powerOff: true }))
    expect(await waitFor(() => head()?.stage === 'laser')).toBe(true)
    tap.length = 0
    return run
  }
  const step = (s: LaserStep, fire?: LaserFire) => client.laserStep('job', 1, s, fire)
  const steps = () => head()?.steps
  const standing = () =>
    waitFor(() => steps()?.running === undefined && client.status().state === 'Idle')
  const jog = async (by: [number, number, number]) => {
    const { mpos } = client.status()
    expectOk(await client.machine({ kind: 'jog', by, feed: 3000 }))
    expect(
      await waitFor(
        () =>
          client.status().state === 'Idle' &&
          client.status().mpos.every((v, i) => Math.abs(v - mpos[i]! - by[i]!) < 0.01),
      ),
    ).toBe(true)
  }
  const finish = async () => {
    expect(await waitFor(() => head()?.stage === 'power')).toBe(true)
    expectOk(await go(2, { powerOff: true }))
  }
  /** The controller's G54 changed behind the app (a pendant, another sender). */
  const pendantZero = (z: number) => port().setWorkZero([-60, -50, z])
  const eeprom = () => [30, 31, 32].map((n) => port().emulator.setting(n))
  return {
    client,
    connect,
    records,
    port,
    tap,
    start,
    head,
    go,
    switched,
    step,
    steps,
    standing,
    jog,
    finish,
    pendantZero,
    idle,
    eeprom,
  }
}
export const burns = (tap: readonly MotionSegment[]) => tap.filter((s) => (s.laser?.peak ?? 0) > 0)
export const length = (tap: readonly MotionSegment[]) =>
  tap.reduce((n, s) => n + Math.hypot(...s.to.map((v, i) => v - s.from[i]!)), 0)
export const rule = (r: AppResult<unknown>) => r.unwrapErr().issues[0]?.rule
/** Work coordinates of a segment's ends. */
export const work = (p: readonly number[]) =>
  [p[0]! + 60, p[1]! + 50, p[2]! + 30].map((v) => Number(v.toFixed(2)))
