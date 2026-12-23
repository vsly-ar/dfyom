// @module-tag heavy
// The head switch through the run commands (DF234 LZ3): a gCode file with head changes run by the
// window on a real-type (loopback) connection and by an agent on the virtual machine, who may
// confirm what, laser mode's refusals (DF770), "Switch to spindle mode" and the laser-looking file.
// Spec: docs/modes/run-laser.md#testing
import { afterEach, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { libraryInput, machineValues, num } from '../library/library.fixture'
import { laserHead, laserPlan } from '../plan/laser-marks.fixture'
import { agent, closeClients, setup, ui, waitFor } from './commands.fixture'
import type { SettingChange } from './grbl/settings-write'
import type { LaserPart } from './laser-aim'
import { laserWay, movesOf } from './laser-stretch'

afterEach(closeClients)

const PATH = '/dev/cu.usbmodem1101'
const JOB = '/files/laser.nc'
const FOREIGN = '/files/foreign.nc'
const PLAIN = '/files/plain.nc'
const ENDS_IN_LASER = '/files/ends.nc'
const FILES = new Map([
  [
    ENDS_IN_LASER,
    [
      'G21 G90',
      'G0 X0 Y0 Z5',
      '(DFYOM HEAD CHANGE 1: laser IR 2 W)',
      'M4 S300',
      'G1 X3 F600',
      'G0 X5',
      'G1 X8',
      'G0 X9',
      'G1 X12',
      'M5 S0',
    ].join('\n'),
  ],
  [
    JOB,
    [
      'G21 G90',
      'G0 X0 Y0 Z5',
      'M3 S12000',
      'G1 X1 F1500',
      'M5',
      '(DFYOM HEAD CHANGE 1: laser IR 2 W)',
      'G0 Z5',
      'M4 S300',
      'G0 X2 Y1',
      'G1 X3',
      'M5 S0',
      '(DFYOM HEAD CHANGE 2: spindle)',
      'M3 S12000',
      'G1 X1',
      'M5',
      'M30',
    ].join('\n'),
  ],
  [FOREIGN, 'G21 G90\nM4 S0\nG1 X1 F600 S200\nM5\nM30\n'],
  [PLAIN, 'G21 G90\nM3 S12000\nG1 X1 F600\nM5\nM30\n'],
])
const CUT = {
  kind: 'drill',
  tool: { diameter: 6, name: 'Flat 6' },
  spindleSpeed: 12000,
  feedRate: 1500,
  plungeRate: 400,
  at: [10, 10],
  depth: 2,
  method: 'peck',
  peck: 1,
}

type T = Awaited<ReturnType<typeof setup>>

async function rig(laser = true): Promise<T> {
  const t = await setup({
    files: FILES,
    serial: (settings) => ({
      emulator: { settings: { ...settings, 30: 24000, 31: 6000 } },
      timeScale: 50,
    }),
    client: { headRestore: memory() },
  })
  if (laser)
    await t.s.run('library.machine.update', {
      id: t.s.machineId,
      revision: 1,
      values: {
        ...libraryInput(machineValues()),
        spindle: { control: 'gcode', minSpeed: '6000', maxSpeed: '24000' },
        laser: { name: 'IR 2 W', power: '2 W', wavelength: '1064' },
      },
    })
  return t
}
/** A store that works; what it keeps is head-switch.test.ts's. */
const memory = () => ({
  load: () => Promise.resolve([]),
  save: () => Promise.resolve(Ok(undefined)),
  clear: () => Promise.resolve(),
})

async function connect(t: T, target: 'serial' | 'virtual', what?: object) {
  const source = target === 'serial' ? ui : agent
  expectOk(
    await t.run(
      'run.connection.open',
      {
        target,
        ...(what ?? { machineId: t.s.machineId }),
        ...(target === 'serial' ? { path: PATH } : { timeScale: 'max' }),
      },
      source,
    ),
  )
  const { jobId } = expectOk(await t.run('run.machine.home', {}, source)) as { jobId: string }
  expectOk(await t.d.job(jobId).unwrap().result)
  expectOk(
    await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [100, 100, 30] }, source),
  )
  return source
}
const started = async (t: T, args: object, source = ui, name = 'run.job.start') => {
  const { jobId } = expectOk(await t.run(name, args, source)) as { jobId: string }
  return { jobId, result: t.d.job(jobId).unwrap().result }
}
const atStage = (t: T, stage: string) => waitFor(() => t.status().job?.headChange?.stage === stage)
const ruleOf = (r: { unwrapErr(): { issues: readonly { rule: string }[] } }) =>
  r.unwrapErr().issues[0]?.rule

describe('a program with head changes', () => {
  it('on a real connection: the window confirms, not run.job.continue, and no agent', async () => {
    const t = await rig()
    await connect(t, 'serial')
    expect(t.status().laser).toEqual({ name: 'IR 2 W', powerCheck: true })
    // the safety list, ticked for this run; an agent starts nothing here, ticked or not
    const unticked = await started(t, { file: JOB })
    expect(ruleOf(await unticked.result)).toBe('laserSafety')
    expectErrCode(
      await t.run('run.job.start', { file: JOB, laserSafety: true }, agent),
      'permission.denied',
    )
    expect(t.status().job).toBeUndefined()
    const job = await started(t, { file: JOB, laserSafety: true })
    expect(await atStage(t, 'confirm')).toBe(true)
    const { jobId } = job
    const wait = { jobId, n: 1, line: t.status().job!.line }
    expect(ruleOf(await t.run('run.job.continue', { jobId }, ui))).toBe('headChange')
    expectErrCode(
      await t.run('run.job.headChange', { ...wait, powerOff: true }, agent),
      'permission.denied',
    )
    expect(ruleOf(await t.run('run.job.headChange', wait, ui))).toBe('powerOff')
    expectOk(await t.run('run.job.headChange', { ...wait, powerOff: true }, ui))
    expect(await atStage(t, 'laser')).toBe(true)
    // the steps and Start laser are a person's in the window
    for (const step of ['frame', 'focus', 'focusHere', 'testFire', 'start'])
      expectErrCode(await t.run('run.job.laser', { jobId, n: 1, step }, agent), 'permission.denied')
    expect(ruleOf(await t.run('run.job.continue', { jobId }, ui))).toBe('headChange')
    expectErrCode(await t.run('run.job.continue', { jobId }, agent), 'permission.denied')
    expectOk(await t.run('run.job.laser', { jobId, n: 1, step: 'testFire' }, ui))
    expect(t.status().job?.headChange?.stage).toBe('laser')
    expectOk(await t.run('run.job.laser', { jobId, n: 1, step: 'start' }, ui))
    expect(await atStage(t, 'power')).toBe(true)
    // a late click on the first dialog ends nothing
    expectErrCode(await t.run('run.job.headChange', { ...wait, powerOff: true }, ui), 'run.state')
    expectOk(await t.run('run.job.headChange', { jobId, n: 2, powerOff: true }, ui))
    expectOk(await job.result)
    expect(t.status().laserMode).toBeUndefined()
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('on the virtual machine an agent goes on with run.job.continue: no supply to switch off', async () => {
    const t = await rig()
    await connect(t, 'virtual')
    const job = await started(t, { file: JOB }, agent)
    expect(await atStage(t, 'confirm')).toBe(true)
    expect(expectOk(await t.run('run.job.continue', { jobId: job.jobId }))).toMatchObject({
      headChange: 1,
    })
    expect(await atStage(t, 'power')).toBe(true)
    expectOk(await t.run('run.job.continue', { jobId: job.jobId }))
    expectOk(await job.result)
  })

  it('is refused on a machine without a laser, from a line in the laser stretch, as an air pass', async () => {
    const bare = await rig(false)
    await connect(bare, 'virtual')
    expect(ruleOf(await bare.run('run.job.check', { file: JOB }))).toBe('noLaser')
    const t = await rig()
    await connect(t, 'virtual')
    expectOk(await t.run('run.job.check', { file: JOB }))
    // in the laser stretch, also in a program with no marker after it; at and after a marker
    const from = async (file: string, fromLine: number) =>
      t.run('run.job.check', { file, fromLine })
    for (const line of [7, 10]) expect(ruleOf(await from(JOB, line)), `${line}`).toBe('headOrder')
    expect(ruleOf(await from(ENDS_IN_LASER, 9))).toBe('headOrder')
    expectOk(await from(JOB, 6))
    expectOk(await from(JOB, 13))
    expectErrCode(
      await t.run('run.job.check', { file: JOB, airPass: { stockTop: 0 } }),
      'run.airPass',
    )
  })
})

/** The edits of the connection's library machine that reach it (DF1229). */
describe('the library machine edited while connected (DF1229)', () => {
  const LASER = { name: 'IR 2 W', power: '2 W', wavelength: '1064' }
  const edit = (t: T, over: object) => {
    const f = t.s.library.lookup('machine', t.s.machineId)
    if (f.state !== 'found') throw new Error('no machine')
    return t.s.run('library.machine.update', {
      id: t.s.machineId,
      revision: f.item.revision,
      values: { ...libraryInput(machineValues()), ...over },
    })
  }

  it.each(['machineId', 'planId'] as const)(
    'a laser added after a serial connect by %s: checked and started, nothing written',
    async (by) => {
      const t = await rig(false)
      await connect(t, 'serial', by === 'planId' ? { planId: t.planId } : undefined)
      expectErrCode(await t.run('run.job.check', { file: JOB }, ui), 'run.noLaser')
      const port = t.serial!.opened.at(-1)!
      const from = port.written.length
      await edit(t, { laser: LASER })
      expect(t.status().laser).toEqual({ name: 'IR 2 W', powerCheck: true })
      expectOk(await t.run('run.job.check', { file: JOB }, ui))
      // status queries at most: no line goes to the controller
      expect(port.written.slice(from).filter((b) => b !== 0x3f)).toEqual([])
      const job = await started(t, { file: JOB, laserSafety: true })
      expect(await atStage(t, 'confirm')).toBe(true)
      expectOk(await t.run('job.abort', { jobId: job.jobId }, ui))
      await job.result
      // and removed again
      await edit(t, {})
      expect(t.status().laser).toBeUndefined()
      expectErrCode(await t.run('run.job.check', { file: JOB }, ui), 'run.noLaser')
    },
  )

  it('the offset follows, and the beam goes over the spindle’s place by it (DF1230)', async () => {
    const t = await rig()
    await connect(t, 'virtual')
    expect(t.status().laser).toEqual({ name: 'IR 2 W', powerCheck: true })
    await edit(t, { laser: { ...LASER, offset: { x: '0', y: '42.5' } } })
    expect(t.status().laser?.offset).toEqual([0, 42.5])
    const from = t.status().mpos
    const to = [from[0], from[1] - 42.5, from[2]]
    const args = { from, steps: [{ to, feed: 1000 }] }
    const { at } = expectOk(await t.run('run.laser.move', args, ui)) as { at: number[] }
    expect(at[1]).toBeCloseTo(to[1]!, 2)
    expect(t.status().laserMode).toBeUndefined()
    // it has moved since
    const again = await t.run('run.laser.move', args, ui)
    expect(ruleOf(again)).toBe('positionChanged')
  })

  it('an edit during a run waits for its end', async () => {
    const t = await rig()
    await connect(t, 'serial')
    const job = await started(t, { file: JOB, laserSafety: true })
    expect(await atStage(t, 'confirm')).toBe(true)
    await edit(t, {
      spindle: { control: 'gcode', minSpeed: '9000', maxSpeed: '24000' },
      workArea: { x: { min: '-250 mm' } },
    })
    expect(t.status().laser).toBeDefined()
    expect(t.client.spindleMinSpeed).toBe(6000)
    expect(t.status().envelope?.workArea).toBeUndefined()
    expectOk(await t.run('job.abort', { jobId: job.jobId }, ui))
    await job.result
    expect(await waitFor(() => t.status().laser === undefined)).toBe(true)
    expect(t.client.spindleMinSpeed).toBe(9000)
    expect(await waitFor(() => t.status().envelope?.workArea !== undefined)).toBe(true)
  })

  it('a connection lost in the run comes back with the machine as edited', async () => {
    const t = await rig()
    await connect(t, 'serial')
    const job = await started(t, { file: JOB, laserSafety: true })
    expect(await atStage(t, 'confirm')).toBe(true)
    const name = (n: string) => edit(t, { laser: { ...LASER, name: n } })
    await name('During the run')
    expect(t.status().laser?.name).toBe('IR 2 W')
    const port = t.serial!.opened.at(-1)!
    port.unplug()
    expectErrCode(await job.result, 'machine.connection')
    await name('While it was lost')
    port.replug()
    expect(await waitFor(() => t.status().connection.state === 'open')).toBe(true)
    expect(t.status().laser?.name).toBe('While it was lost')
    expect(await waitFor(() => t.status().connection.reconnect?.phase === 'reconnected')).toBe(true)
    await name('After it')
    expect(t.status().laser?.name).toBe('After it')
  })

  it('a machine it was not connected with changes nothing', async () => {
    const t = await rig()
    await connect(t, 'serial')
    const before = t.client.connectedMachine
    await t.s.run('library.machine.add', {
      values: { ...libraryInput(machineValues()), name: 'Another' },
    })
    expect(t.client.connectedMachine).toBe(before)
  })
})

describe('a plan with laser marks (LZ4)', () => {
  const planned = async (
    target: 'serial' | 'virtual',
    differs: false | 'before' | 'after' = false,
    by: 'machineId' | 'planId' = 'machineId',
  ) => {
    const made = await laserPlan()
    const t = await setup({
      made,
      serial: (settings) => ({ emulator: { settings }, timeScale: 50 }),
      client: { headRestore: memory() },
    })
    // its power range changed after the plan copied it
    const change = async () => {
      const { kind: _, ...values } = machineValues()
      // a serial connect stores the `$$`: another revision
      const { revision } = made.s.query('library.machine.get', { id: made.machineId }) as {
        revision: number
      }
      await made.s.run('library.machine.update', {
        id: made.machineId,
        revision,
        values: libraryInput({
          ...values,
          name: 'Laser router',
          laser: laserHead({ control: { maxS: num('255'), minS: num('0') } }),
        }),
      })
    }
    if (differs === 'before') await change()
    const source = target === 'serial' ? ui : agent
    if (target === 'serial')
      for (const status of ['settledDesign', 'finalized'])
        expectOk(await t.run('plan.status.set', { planId: made.planId, status }, ui))
    expectOk(
      await t.run(
        'run.connection.open',
        {
          target,
          ...(by === 'planId' ? { planId: made.planId } : { machineId: made.machineId }),
          ...(target === 'serial' ? { path: PATH } : { timeScale: 'max' }),
        },
        source,
      ),
    )
    const home = expectOk(await t.run('run.machine.home', {}, source)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    expectOk(
      await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [200, 150, 60] }, source),
    )
    if (differs === 'after') await change()
    return { t, source, args: { planId: made.planId, setupId: made.setupId } }
  }

  it('the check names the laser for the safety list', async () => {
    const { t, args } = await planned('virtual')
    expect(expectOk(await t.run('run.job.check', args))).toMatchObject({
      laser: { name: 'IR 2 W', wavelength: 1064, air: false },
    })
  })

  it('Frame before a run: the marks’ corners, read again by main; the tool rule (LS3)', async () => {
    const { t, args } = await planned('virtual')
    const checked = expectOk(await t.run('run.job.check', args, ui)) as { laserPart?: LaserPart }
    const part = checked.laserPart!
    expect(part).toMatchObject({ zeroLevel: 0, out: false })
    expect(part.rect).toHaveLength(4)
    expect(part.travelZ).toBeGreaterThan(part.focusZ)
    const move = (step: 'frame' | 'focus', over: object = {}) => {
      const { mpos, workZero } = t.status()
      const steps = movesOf(laserWay(step, part, mpos, workZero)!, mpos)
      return {
        from: mpos,
        steps: steps.map((to) => ({ to, feed: 3000 })),
        part: { ...args, step, noTool: false, stops: part.stops },
        ...over,
      }
    }
    const refused = async (a: object, rule: string) => {
      const { mpos } = t.status()
      expect(ruleOf(await t.run('run.laser.move', a, ui))).toBe(rule)
      expect(t.status().mpos).toEqual(mpos)
    }
    const refusedByStop = async () => {
      const { mpos } = t.status()
      const going = t.run('run.laser.move', move('frame'), ui)
      const stop = t.run('run.machine.jogCancel', {}, ui)
      expectErrCode(await going, 'op.aborted')
      expectOk(await stop)
      expect(t.status().mpos).toEqual(mpos)
    }
    // the window's steps are not the program's way: one corner off, or one left out
    const { steps, ...rest } = move('frame')
    const off = steps.map((s, i) => (i === 2 ? { ...s, to: [s.to[0] + 1, s.to[1], s.to[2]] } : s))
    await refused({ ...rest, steps: off }, 'partChanged')
    await refused({ ...rest, steps: steps.slice(0, -1) }, 'partChanged')
    // Focus check's descent sent as Frame
    await refused(
      { ...move('focus'), part: { ...args, step: 'frame', noTool: false, stops: part.stops } },
      'partChanged',
    )

    expect(expectOk(await t.run('run.laser.move', move('frame'), ui))).toMatchObject({
      arrived: true,
    })
    const { workZero } = t.status()
    expect(t.status().mpos[2]).toBeCloseTo(workZero[2] + part.travelZ, 2)
    expectOk(await t.run('run.laser.move', move('focus'), ui))
    const at = t.status().mpos.map((v, i) => v - workZero[i]!)
    expect(at[0]).toBeCloseTo(part.first![0], 2)
    expect(at[1]).toBeCloseTo(part.first![1], 2)
    expect(at[2]).toBeCloseTo(part.focusZ, 2)
    // stopped while main still reads the program: nothing moves
    await refusedByStop()
    // no run was started, and the controller is in spindle mode
    expect(t.status().job).toBeUndefined()
    expect(t.status().laserMode).toBeUndefined()
  })

  it('Frame on a real machine: an unknown tool is refused (LS3)', async () => {
    const { t, args } = await planned('serial')
    const { laserPart: part } = expectOk(await t.run('run.job.check', args, ui)) as {
      laserPart: LaserPart
    }
    const { mpos, workZero, toolInSpindle } = t.status()
    expect(toolInSpindle).toEqual({})
    const steps = movesOf(laserWay('frame', part, mpos, workZero)!, mpos)
    const r = await t.run(
      'run.laser.move',
      {
        from: mpos,
        steps: steps.map((to) => ({ to, feed: 3000 })),
        part: { ...args, step: 'frame', noTool: false, stops: part.stops },
      },
      ui,
    )
    expect(ruleOf(r)).toBe('toolInTheWay')
    expect(t.status().mpos).toEqual(mpos)
  })

  it('a real run needs the list ticked', async () => {
    const { t, args } = await planned('serial')
    const job = await started(t, args)
    const refused = (await job.result).unwrapErr()
    // main's own refusal (`path`), before the host's
    expect(refused.issues[0]).toMatchObject({ rule: 'laserSafety', path: ['laserSafety'] })
  })

  it.each([
    ['before', 'machineId'],
    ['before', 'planId'],
    ['after', 'machineId'],
    ['after', 'planId'],
  ] as const)(
    'a connected laser whose S range changed %s a connect by %s is refused: the power was computed for the plan’s',
    async (when, by) => {
      const { t, args } = await planned('serial', when, by)
      const job = await started(t, { ...args, laserSafety: true })
      expect(expectErrCode(await job.result, 'run.laserDiffers').issues[0]?.rule).toBe(
        'laserDiffers',
      )
      expectErrCode(await t.run('run.job.check', args, ui), 'run.laserDiffers')
    },
  )

  it('an agent mills, marks and goes on with the spindle on the virtual machine', async () => {
    const { t, args } = await planned('virtual')
    const job = await started(t, args, agent)
    const { jobId } = job
    const seen: string[] = []
    let over = false
    void job.result.then(() => (over = true))
    for (let i = 0; i < 12 && !over; i++) {
      const waits = () => {
        const j = t.status().job
        return (
          over ||
          ['toolChange', 'programPause'].includes(j?.phase ?? '') ||
          ['confirm', 'laser', 'power'].includes(j?.headChange?.stage ?? '')
        )
      }
      expect(await waitFor(waits)).toBe(true)
      if (over) break
      const r = expectOk(await t.run('run.job.continue', { jobId })) as object
      seen.push(Object.keys(r).find((k) => k !== 'jobId' && k !== 'line') ?? '')
    }
    expectOk(await job.result)
    expect(seen.filter((k) => k === 'headChange')).toHaveLength(2)
  })
})

describe('laser mode (DF770)', () => {
  it('the virtual machine refuses a plan, a calibration cut, a file and a quick cut as a real one', async () => {
    const t = await rig(false)
    expectOk(await t.open({ prepare: true }))
    expectOk(await t.run('run.settings.write', { changes: [{ n: 32, value: 1 }] }))
    expect(await waitFor(() => t.status().laserMode === true)).toBe(true)
    const refused = async (name: string, args: object) => {
      const r = await t.run(name, args)
      const end = r.isOk()
        ? await t.d.job((r.unwrap() as { jobId: string }).jobId).unwrap().result
        : r
      expect(ruleOf(end), name).toBe('laserMode')
    }
    await refused('run.job.start', { planId: t.planId })
    await refused('run.job.check', { planId: t.planId })
    await refused('run.calibration.start', { planId: t.planId, test: 'dimension', at: [50, 50] })
    await refused('run.job.start', { file: PLAIN })
    await refused('run.quickCut.start', { cut: CUT })
    expectOk(await t.run('run.settings.write', { changes: [{ n: 32, value: 0 }] }))
    expect(await waitFor(() => t.status().laserMode === undefined)).toBe(true)
    expectOk(await t.run('run.job.check', { file: PLAIN }))
  })

  it('"Switch to spindle mode" writes the machine’s spindle range and $32=0', async () => {
    const t = await rig()
    await connect(t, 'virtual')
    const check = () =>
      expectOk(t.d.query('run.settings.check', {}, ui)).value as { spindleMode?: SettingChange[] }
    expect(check().spindleMode).toBeUndefined()
    const laser = [
      { n: 32, value: 1 },
      { n: 30, value: 1000 },
      { n: 31, value: 0 },
    ]
    expectOk(await t.run('run.settings.write', { changes: laser }))
    expect(check().spindleMode).toEqual([
      { n: 30, value: 24000 },
      { n: 31, value: 6000 },
      { n: 32, value: 0 },
    ])
    expectOk(await t.run('run.settings.write', { changes: check().spindleMode }, ui))
    expect(check().spindleMode).toBeUndefined()
  })
})

describe('external files', () => {
  it('a laser-looking file is told in spindle mode; a spindle file and a DFYOM program are not', async () => {
    const t = await rig()
    await connect(t, 'virtual')
    const check = async (file: string) =>
      expectOk(await t.run('run.job.check', { file })) as { laserFile?: true }
    expect((await check(FOREIGN)).laserFile).toBe(true)
    expect((await check(PLAIN)).laserFile).toBeUndefined()
    expect((await check(JOB)).laserFile).toBeUndefined()
  })
})

describe('the pending restore', () => {
  it('is not an agent’s on a real machine, and says when there is none', async () => {
    const t = await rig()
    await connect(t, 'serial')
    expectErrCode(await t.run('run.head.restore', {}, agent), 'permission.denied')
    expectErrCode(await t.run('run.head.restore', {}, ui), 'run.state')
    expectOk(await t.run('run.connection.close', {}, ui))
  })
})
