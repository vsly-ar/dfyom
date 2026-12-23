// @module-tag heavy
// The laser calibration's commands (DF234 LZ5): who may start a test and save what it says, the
// checks of the place on the stock and on scrap, the whole Offset and Grid flow on a real-type
// (loopback) connection, and the open connection following what is saved.
// Spec: docs/modes/run-laser-calibration.md
import { afterEach, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { LaserDTO } from '../library/laser.dto'
import { laserPlan } from '../plan/laser-marks.fixture'
import { agent, closeClients, setup, ui, waitFor } from './commands.fixture'
import { begin, connect, kept, moving, PATH, type T } from './commands.run.fixture'
import { LASER_TEST_COMMANDS } from './laser-test-job'
import type { LaserTestInput } from './laser-tests'

afterEach(closeClients)

const OFFSET: LaserTestInput = { test: 'offset' }
/** The Laser tab's session (DF1230). */
const FIRE: LaserTestInput = { test: 'fire' }
const GRID: LaserTestInput = {
  test: 'grid',
  stickout: 30,
  power: { from: 0.2, to: 1, steps: 2 },
  speed: { from: 1000, to: 2000, steps: 2 },
  interval: 1,
}
const SCRAP = { on: 'scrap', size: [100, 100], clear: true } as const

interface Check {
  lines: number
  area?: { x: number[]; y: number[] }
  keepClear?: { x: number[]; y: number[] }
  cells?: { column: number; row: number; power: number; speed: number }[]
  problems: { rule: string }[]
  warnings: { rule: string }[]
  findings: { code: string }[]
  laser: object
}

/** The laser machine connected and homed, the tip 5 mm inside the stock's front left corner. */
async function rig(
  target: 'serial' | 'virtual' = 'virtual',
  opts: { laser?: Parameters<typeof laserPlan>[0] & object; at?: number[]; zero?: boolean } = {},
) {
  const made = await laserPlan({ marks: false, ...opts.laser })
  const t = await setup({
    made,
    serial: (settings) => ({ emulator: { settings }, timeScale: 50 }),
    client: {
      headRestore: {
        load: () => Promise.resolve([]),
        save: () => Promise.resolve(Ok(undefined)),
        clear: () => Promise.resolve(),
      },
    },
  })
  const open = { target, machineId: made.machineId }
  expectOk(
    await t.run(
      'run.connection.open',
      target === 'serial' ? { ...open, path: PATH } : { ...open, timeScale: 'max' },
      ui,
    ),
  )
  const job = async (name: string, args: object) => {
    const { jobId } = expectOk(await t.run(name, args, ui)) as { jobId: string }
    return { jobId, result: t.d.job(jobId).unwrap().result }
  }
  expectOk(await (await job('run.machine.home', {})).result)
  if (opts.zero !== false)
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [200, 150, 60] }, ui))
  const go = async (to: readonly number[]) => {
    const by = to.map((v, i) => v - t.status().wpos[i]!)
    expectOk(await t.run('run.machine.jog', { by, feed: 3000 }, ui))
    const there = () =>
      t.status().state === 'Idle' && to.every((v, i) => Math.abs(v - t.status().wpos[i]!) < 1e-3)
    expect(await waitFor(there, 10_000)).toBe(true)
  }
  if (opts.at !== undefined) await go(opts.at)
  const check = async (spec: LaserTestInput, place?: object) =>
    t.run('run.laserTest.check', { spec, ...(place === undefined ? {} : { place }) }, ui)
  const stock = { on: 'stock', planId: made.planId, setupId: made.setupId }
  const machine = () =>
    made.s.query('library.machine.get', { id: made.machineId }) as {
      revision: number
      laser: LaserDTO
    }
  return { t, made, job, go, check, stock, machine }
}
const ruleOf = (r: { unwrapErr(): { issues: readonly { rule: string }[] } }) =>
  r.unwrapErr().issues[0]?.rule
const problems = (r: Awaited<ReturnType<Awaited<ReturnType<typeof rig>>['check']>>) =>
  (expectOk(r) as Check).problems.map((p) => p.rule)

describe('who', () => {
  it('no agent has them as tools, and none starts or saves on a real connection', async () => {
    const { t, made } = await rig('serial')
    for (const c of LASER_TEST_COMMANDS) expect(c.agentTool, c.name).toBe(false)
    for (const [name, args] of [
      ['run.laserTest.start', { spec: OFFSET }],
      ['run.laserTest.start', { spec: OFFSET, laserSafety: true }],
      ['run.laserTest.start', { spec: FIRE, laserSafety: true }],
      ['run.laser.calibrate', { machineId: made.machineId, revision: 1, focusBelowNose: 40 }],
    ] as const)
      expectErrCode(await t.run(name, args, agent), 'permission.denied')
    expect(t.status().job).toBeUndefined()
  })
})

describe('the place', () => {
  it('on the stock: on it, at its height, with the zero set', async () => {
    const r = await rig('virtual', { at: [5, 5, 0] })
    const ok = expectOk(await r.check(GRID, r.stock)) as Check
    expect(ok.problems).toEqual([])
    expect(ok.findings).toEqual([])
    expect(ok.area).toEqual({ x: [0, 15], y: [0, 15] })
    expect(ok.cells).toHaveLength(4)
    expect(ok.laser).toMatchObject({ name: 'IR 2 W', wavelength: 1064 })
    // the nozzle's distance is not entered in this fixture: said, not hidden
    expect(ok.warnings.map((w) => w.rule)).toEqual(['nozzleUnchecked'])
    await r.go([90, 5, 0])
    expect(problems(await r.check(GRID, r.stock))).toContain('offStock')
    await r.go([5, 5, 10])
    expect(problems(await r.check(GRID, r.stock))).toContain('tipHeight')
  })

  it('without a work zero the stock’s place is not known', async () => {
    const r = await rig('virtual', { zero: false, at: [-100, -100, -40] })
    expect(problems(await r.check(GRID, r.stock))).toEqual(['zeroUnset'])
  })

  it('on scrap: its size and the look round', async () => {
    const r = await rig('virtual', { at: [0, 0, 0] })
    const ok = expectOk(await r.check(GRID, SCRAP)) as Check
    expect(ok.problems).toEqual([])
    // the module over the marks, and the nose 45 mm to their right
    expect(ok.keepClear).toEqual({ x: [-22, 92], y: [-34, 45] })
    expect(problems(await r.check(GRID, { ...SCRAP, size: [10, 100] }))).toEqual(['offScrap'])
    expect(problems(await r.check(GRID, { ...SCRAP, clear: false }))).toEqual(['notClear'])
    expect(ruleOf(await r.check(GRID))).toBe('required')
  })

  it('a program that leaves the travel is found and not started', async () => {
    const r = await rig('virtual', { at: [0, 0, 0] })
    // the machine homes back right: the spindle has to go 45 mm further right than the tip
    const { mpos, wpos } = r.t.status()
    await r.go([wpos[0] - mpos[0] - 20, 0, 0])
    const c = expectOk(await r.check(GRID, SCRAP)) as Check
    expect(c.findings.length).toBeGreaterThan(0)
    const job = await r.job('run.laserTest.start', { spec: GRID, place: SCRAP })
    expectErrCode(await job.result, 'run.softLimit')
    expect(r.t.status().job).toBeUndefined()
  })

  it('not while the spindle turns: the tip could not stand on the piece', async () => {
    const spindle = { control: 'gcode', minSpeed: '6000', maxSpeed: '24000' }
    const r = await rig('virtual', { laser: { machine: { spindle } }, at: [0, 0, 20] })
    expectOk(await r.t.run('run.machine.spindle', { on: true, rpm: 10000 }, ui))
    expect(await waitFor(() => r.t.status().spindle > 0)).toBe(true)
    expect(ruleOf(await r.check(OFFSET))).toBe('spindleOn')
  })

  it('an unmeasured laser, a machine without one, and a problem at Start', async () => {
    const r = await rig('virtual', { laser: { laser: { offset: undefined } }, at: [0, 0, 0] })
    expect(ruleOf(await r.check(GRID, SCRAP))).toBe('unmeasured')
    expectOk(await r.check(OFFSET))
    const bare = await rig('virtual', { laser: { laser: null } })
    expect(ruleOf(await bare.check(OFFSET))).toBe('noLaser')
    const q = await rig('virtual', { at: [0, 0, 0] })
    const job = await q.job('run.laserTest.start', {
      spec: GRID,
      place: { ...SCRAP, clear: false },
    })
    expect(ruleOf(await job.result)).toBe('notClear')
  })
})

describe('on a real connection', () => {
  it('needs the safety list; measures, saves, and the connection follows', async () => {
    const r = await rig('serial', { at: [0, 0, 0] })
    const { t, made } = r
    const refused = (
      await (
        await r.job('run.laserTest.start', { spec: OFFSET })
      ).result
    ).unwrapErr()
    expect(refused.issues[0]?.rule).toBe('laserSafety')
    // main refuses it itself: the machine host, which would too, is not asked
    expect(refused.frames[0]?.where).toBe('run.laserTest.start')
    const tip = t.status().mpos
    const run = await r.job('run.laserTest.start', { spec: OFFSET, laserSafety: true })
    const stage = (s: string) => waitFor(() => t.status().job?.headChange?.stage === s, 10_000)
    expect(await stage('confirm')).toBe(true)
    const { jobId } = run
    expectOk(await t.run('run.job.headChange', { jobId, n: 1, powerOff: true }, ui))
    expect(await stage('laser')).toBe(true)
    await r.go([38, -7, 20])
    const step = (s: string, over = {}) =>
      t.run('run.job.laser', { jobId, n: 1, step: s, ...over }, ui)
    expectErrCode(
      await t.run('run.job.laser', { jobId, n: 1, step: 'measure' }, agent),
      'permission.denied',
    )
    expectOk(await step('testFire', { fire: { power: 0.6, feed: 600 } }))
    const { reading } = expectOk(await step('measure')) as {
      reading: { tip: number[]; beam: number[]; fired: boolean }
    }
    expect(reading.fired).toBe(true)
    expect(reading.tip).toEqual(tip)
    expect(reading.beam.map((v, i) => Math.round((v - tip[i]!) * 1000) / 1000)).toEqual([
      38, -7, 20,
    ])
    expectOk(await step('start'))
    expect(await stage('power')).toBe(true)
    expectOk(await t.run('run.job.headChange', { jobId, n: 2, powerOff: true }, ui))
    expectOk(await run.result)
    // saved on the library machine; the grid of this very connection goes by it
    const { revision } = r.machine()
    const save = { machineId: made.machineId, revision, offset: { x: -38, y: 7 } }
    expectOk(await t.run('run.laser.calibrate', { ...save, focusBelowNose: 50 }, ui))
    expect(r.machine().laser.offset?.x.source).toBe('-38 mm')
    expect(r.machine().laser.focusBelowNose?.source).toBe('50 mm')
    // the run ended at the machine's top
    expect(await waitFor(() => t.status().wpos[2] > 59)).toBe(true)
    await r.go([0, 0, 0])
    expect(expectOk(await r.check(GRID, SCRAP))).toMatchObject({ keepClear: { x: [-22, 85] } })
    // the revision read before that is stale now
    expectErrCode(await t.run('run.laser.calibrate', save, ui), 'command.conflict')
  }, 60_000)
})

describe('no trace in the records of the last cut (DF1231)', () => {
  /** A plan's cut on a real connection, stopped by the user: it can be resumed. */
  async function stoppedCut() {
    const k = kept()
    const made = await laserPlan({ marks: false })
    const t = await setup({
      made,
      serial: (settings) => ({ emulator: { settings }, timeScale: 50 }),
      client: {
        ...k.client,
        headRestore: {
          load: () => Promise.resolve([]),
          save: () => Promise.resolve(Ok(undefined)),
          clear: () => Promise.resolve(),
        },
      },
    })
    await connect(t, 'serial')
    const cut = await begin(t, { setupId: made.setupId })
    expect(await moving(t)).toBe(true)
    expectOk(await t.run('job.abort', { jobId: cut.jobId }, ui))
    expectErrCode(await cut.result, 'op.aborted')
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    return { t, k, cut }
  }
  const traces = (t: T) =>
    structuredClone({
      lastRun: t.status().lastRun,
      operationRecord: t.status().operationRecord,
      record: t.client.runRecord(),
    })
  /** The Offset test up to its test fire. */
  async function fired(t: T) {
    const { jobId } = expectOk(
      await t.run('run.laserTest.start', { spec: OFFSET, laserSafety: true }, ui),
    ) as { jobId: string }
    const { result } = t.d.job(jobId).unwrap()
    const stage = (s: string) => waitFor(() => t.status().job?.headChange?.stage === s, 10_000)
    expect(await stage('confirm')).toBe(true)
    expectOk(await t.run('run.job.headChange', { jobId, n: 1, powerOff: true }, ui))
    expect(await stage('laser')).toBe(true)
    // inside the travel: the cross has room
    const z = t.status().mpos[2]
    expectOk(await t.run('run.machine.jog', { by: [-10, -10, -10], feed: 3000 }, ui))
    const there = () => t.status().state === 'Idle' && Math.abs(t.status().mpos[2] - z + 10) < 1e-3
    expect(await waitFor(there)).toBe(true)
    const step = (s: string, over = {}) =>
      t.run('run.job.laser', { jobId, n: 1, step: s, ...over }, ui)
    expectOk(await step('testFire', { fire: { power: 0.6, feed: 600 } }))
    return { jobId, result, stage, step }
  }

  it('a finished and a stopped test leave a stopped cut as it was, its journal and program too', async () => {
    const { t, k, cut } = await stoppedCut()
    const before = traces(t)
    expect(before.lastRun).toMatchObject({ jobId: cut.jobId, outcome: 'stopped' })
    expect(before.operationRecord).toBeDefined()
    const [journal, programs] = [k.journal.length, k.programs.length]
    expect(programs).toBe(1)

    const test = await fired(t)
    expect(traces(t)).toEqual(before)
    expectOk(await test.step('start'))
    expect(await test.stage('power')).toBe(true)
    expectOk(await t.run('run.job.headChange', { jobId: test.jobId, n: 2, powerOff: true }, ui))
    expectOk(await test.result)
    expect(traces(t)).toEqual(before)

    const stopped = await fired(t)
    expectOk(await t.run('job.abort', { jobId: stopped.jobId }, ui))
    expectErrCode(await stopped.result, 'op.aborted')
    expect(traces(t)).toEqual(before)
    expect(k.journal).toHaveLength(journal)
    expect(k.programs).toHaveLength(programs)
    expect(t.client.program(cut.jobId)).toBeDefined()
    expect(t.client.program(stopped.jobId)).toBeUndefined()
    // the computer stayed awake during each of them
    expect(k.awake).toEqual([true, false, true, false, true, false])
    // power lost now is not that cut's
    expectOk(await t.client.markMachinePowerLost())
    expect(t.status().lastRun).toEqual(before.lastRun)
  }, 60_000)

  it('a cable pulled during a test offers nothing to resume but the cut before it', async () => {
    const { t, k } = await stoppedCut()
    const before = traces(t)
    const journal = k.journal.length
    const test = await fired(t)
    t.serial!.opened.at(-1)!.unplug()
    expectErrCode(await test.result, 'machine.connection')
    expect(traces(t)).toEqual(before)
    expect(k.journal).toHaveLength(journal)
  }, 60_000)
})

describe('the session of the Laser tab (DF1230)', () => {
  const start = async (r: Pick<Awaited<ReturnType<typeof rig>>, 'job'>, laserSafety = true) =>
    (await r.job('run.laserTest.start', { spec: FIRE, laserSafety })).result

  it('needs the list, no offset, no place and no work zero; an agent takes no step in it', async () => {
    const r = await rig('serial', { laser: { laser: { offset: undefined } }, zero: false })
    const { t } = r
    expect(ruleOf(await start(r, false))).toBe('laserSafety')
    const { jobId, result } = await r.job('run.laserTest.start', { spec: FIRE, laserSafety: true })
    const stage = (s: string) => waitFor(() => t.status().job?.headChange?.stage === s, 10_000)
    expect(await stage('confirm')).toBe(true)
    const change = { jobId, n: 1, powerOff: true }
    expectErrCode(await t.run('run.job.headChange', change, agent), 'permission.denied')
    expectOk(await t.run('run.job.headChange', change, ui))
    expect(await stage('laser')).toBe(true)
    const shot = { jobId, n: 1, step: 'testFire', fire: { power: 0.6, feed: 600 } }
    expectErrCode(await t.run('run.job.laser', shot, agent), 'permission.denied')
    // a second session or a run beside it
    expectErrCode(await start(r), 'run.busy')
    // the jog pad's moves, dark
    expectOk(await t.run('run.machine.jog', { by: [-10, -10, -10], feed: 3000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[2] < -9.9)).toBe(true)
    expectOk(await t.run('run.job.laser', shot, ui))
    expectOk(await t.run('run.job.laser', { jobId, n: 1, step: 'start' }, ui))
    expect(await stage('power')).toBe(true)
    expectOk(await t.run('run.job.headChange', { jobId, n: 2, powerOff: true }, ui))
    expectOk(await result)
    expect(t.status().lastRun).toBeUndefined()
  }, 60_000)

  it('does not start with the spindle on, in laser mode, unhomed or without a connection', async () => {
    const spindle = { control: 'gcode', minSpeed: '6000', maxSpeed: '24000' }
    const r = await rig('virtual', { laser: { machine: { spindle } }, at: [0, 0, 20] })
    expectOk(await r.t.run('run.machine.spindle', { on: true, rpm: 10000 }, ui))
    expect(await waitFor(() => r.t.status().spindle > 0)).toBe(true)
    expect(ruleOf(await start(r))).toBe('spindleOn')
    expectOk(await r.t.run('run.machine.spindle', { on: false }, ui))
    expect(await waitFor(() => r.t.status().spindle === 0)).toBe(true)
    // another sender left laser mode on
    const mode = (value: number) => r.t.run('run.settings.write', { changes: [{ n: 32, value }] })
    expectOk(await mode(1))
    expect(await waitFor(() => r.t.status().laserMode === true)).toBe(true)
    expect(ruleOf(await start(r))).toBe('laserMode')
    expectOk(await mode(0))
    expect(await waitFor(() => r.t.status().laserMode === undefined)).toBe(true)
    expectOk(await r.t.run('run.connection.close', {}, ui))
    expectErrCode(await start(r), 'run.notConnected')
    // not homed
    const open = { target: 'virtual', machineId: r.made.machineId, timeScale: 'max' }
    expectOk(await r.t.run('run.connection.open', open, ui))
    expectErrCode(await start(r), 'run.state')
    expect(r.t.status().job).toBeUndefined()
  }, 60_000)
})

describe('a preset', () => {
  it('is appended with what the cell had; a name twice is refused', async () => {
    const r = await rig()
    const before = r.machine()
    const preset = {
      name: 'Birch ply',
      materialClass: 'sheetGood',
      power: 0.45,
      speed: 800,
      passes: 2,
      lineInterval: 0.03,
    }
    const save = (revision: number, over = {}) =>
      r.t.run(
        'run.laser.calibrate',
        { machineId: r.made.machineId, revision, preset: { ...preset, ...over } },
        ui,
      )
    expectOk(await save(before.revision))
    const presets = r.machine().laser.presets!
    expect(presets).toHaveLength(before.laser.presets!.length + 1)
    expect(presets.at(-1)).toMatchObject({
      name: 'Birch ply',
      materialClass: 'sheetGood',
      passes: 2,
    })
    expect(ruleOf(await save(before.revision + 1))).toBe('uniqueName')
    expectErrCode(
      await r.t.run(
        'run.laser.calibrate',
        { machineId: r.made.machineId, revision: before.revision + 1 },
        ui,
      ),
      'input.malformed',
    )
  })
})
