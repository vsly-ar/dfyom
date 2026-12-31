// @module-tag heavy
// Run commands: fault injection on a real run (loopback, M8).
// One file of the commands*.test.ts family (split by topic so they spread over the workers,
// proposal-test-tiers TT3; harness commands.fixture.ts).
// Spec: docs/modes/run-v0.1.md#commands-and-queries, #run-job, #testing (Commands)
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { type AppResult } from '../../shared/result'
import { prepareWorkZero } from './commands'
import { goToMoves, goToSafeZ, machineTopZ } from './goto'
import { runCutMarks } from './cut-marks'
import { topLevelUnits, unitOfOperation } from '../design/disabled'
import { type LoopbackOptions } from './grbl/loopback.fixture'
import { ui, closeClients, sleep, waitFor, setup } from './commands.fixture'

afterEach(closeClients)

// M8: the failure paths of a real run, end to end (commands → host → loopback controller), with
// the controller's clock at max. Spec: docs/modes/run-machine.md#fault-injection-m8
describe('fault injection on a real run (loopback, M8)', () => {
  const PATH = '/dev/cu.usbmodem1101'

  /** Opens the loopback port (UI), finalizes the plan, homes, places G54 and starts the run. */
  async function realRun(emulator: LoopbackOptions['emulator'] = {}) {
    const t = await setup({
      serial: (settings) => ({
        emulator: { ...emulator, settings: { ...settings, ...emulator.settings } },
        timeScale: 'max',
      }),
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    const wz = expectOk(prepareWorkZero(t.s.d.doc, t.planId, 'test'))
    const m = t.status().mpos
    const values = [m[0] - wz[0], m[1] - wz[1], m[2] - wz[2]]
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values }, ui))
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const result = t.d.job(jobId).unwrap().result
    let settled: AppResult<unknown> | undefined
    void result.then((r) => (settled = r))
    const port = () => t.serial!.opened[0]!
    /** Continues every operator wait (manual spindle prompts, tool changes) until `until`. */
    const advance = async (until: () => boolean) => {
      for (;;) {
        const reached = await waitFor(() => {
          const p = t.status().job?.phase
          return until() || settled !== undefined || p === 'toolChange' || p === 'programPause'
        })
        expect(reached).toBe(true)
        if (until() || settled !== undefined) return
        const job = t.status().job!
        const which =
          job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
        expectOk(await t.run('run.job.continue', { ...which, zIsRight: true }, ui))
        await waitFor(() => settled !== undefined || t.status().job?.phase === 'streaming')
      }
    }
    /** Mid-run: right after the first operator wait is continued, the program streams again. */
    const streaming = async () => {
      const waits = () => {
        const p = t.status().job?.phase
        return p === 'toolChange' || p === 'programPause'
      }
      expect(await waitFor(() => settled !== undefined || waits())).toBe(true)
      expect(settled).toBeUndefined()
      const job = t.status().job!
      const which =
        job.phase === 'toolChange' ? { toolChange: job.toolChange!.n } : { pause: job.pause! }
      expectOk(await t.run('run.job.continue', { ...which, zIsRight: true }, ui))
      expect(settled).toBeUndefined()
    }
    return { t, jobId, result, port, done: () => settled !== undefined, streaming, advance }
  }

  // DF135 C2 (docs/modes/cut-state.md#marking): what a real run finished, and Run's marks
  const unitsOf = (t: Awaited<ReturnType<typeof setup>>, planOps: readonly string[]) => {
    const plan = t.s.plan(t.planId)
    const part = plan.design.part
    const ids = new Set(
      plan.setups
        .flatMap((s) => s.operations)
        .filter((o) => planOps.includes(o.id))
        .flatMap((o) => o.designOperationIds.map((d) => unitOfOperation(part, d))),
    )
    return topLevelUnits(part).filter((u) => ids.has(u))
  }
  /** Runs on until the wait at a tool change of an operation after the first. */
  const toSecondTool = (r: Awaited<ReturnType<typeof realRun>>, first: string) =>
    r.advance(() => {
      const j = r.t.status().job
      return j?.phase === 'toolChange' && j.planOperationId !== first
    })

  it('DF135 C2: a real run to the end finished every operation; Run marks them, by run', async () => {
    const r = await realRun()
    const { t } = r
    await r.advance(() => false)
    expectOk(await r.result)
    const plan = t.s.plan(t.planId)
    const ops = plan.setups[0]!.operations.map((o) => o.id)
    const last = t.status().lastRun!
    expect(last).toMatchObject({ outcome: 'done', real: true, finished: ops })
    const part = () => t.d.doc.parts[t.s.partId]!
    const marks = runCutMarks(last, plan, part())
    expect(marks).toEqual({ kind: 'mark', planId: t.planId, units: unitsOf(t, ops) })
    if (marks.kind !== 'mark') return
    expectOk(
      await t.run(
        'design.part.update',
        { partId: t.s.partId, alreadyCut: marks.units, cutByRun: t.planId },
        ui,
      ),
    )
    expect(part().alreadyCut).toEqual(marks.units)
    for (const u of marks.units)
      expect(part().alreadyCutMarks?.[u]).toMatchObject({
        by: 'run',
        fingerprint: expect.any(String),
      })
    // marked already: nothing more to mark
    expect(runCutMarks(last, plan, part())).toEqual({ kind: 'none', reason: 'nothing' })
  })

  it('DF135 C2: a stopped real run offers only the finished operations, not the one in progress', async () => {
    const r = await realRun()
    const { t } = r
    const ops = t.s.plan(t.planId).setups[0]!.operations.map((o) => o.id)
    await toSecondTool(r, ops[0]!)
    expectOk(await t.run('job.abort', { jobId: r.jobId }, ui))
    expectErrCode(await r.result, 'op.aborted')
    expect(await waitFor(() => t.status().lastRun?.jobId === r.jobId)).toBe(true)
    const last = t.status().lastRun!
    const stoppedIn = ops.indexOf(last.planOperationId!)
    expect(stoppedIn).toBeGreaterThan(0)
    expect(last).toMatchObject({
      outcome: 'stopped',
      real: true,
      finished: ops.slice(0, stoppedIn),
    })
    const marks = runCutMarks(last, t.s.plan(t.planId), t.s.d.doc.parts[t.s.partId]!)
    expect(marks.kind).toBe('offer')
    if (marks.kind !== 'offer') return
    expect(marks.units.length).toBeGreaterThan(0)
    // a unit the stopped operation machines is not offered (Q197: it stays not cut)
    for (const u of unitsOf(t, [ops[stoppedIn]!])) expect(marks.units).not.toContain(u)
  })

  it('DF135 C2: an interrupted real run offers nothing while a resume is pending, then its finished operations', async () => {
    const r = await realRun()
    const { t } = r
    const ops = t.s.plan(t.planId).setups[0]!.operations.map((o) => o.id)
    // streaming in the third operation: the first is certainly finished
    await r.advance(() => {
      const j = t.status().job
      return j?.phase === 'streaming' && ops.indexOf(j.planOperationId ?? '') >= 2
    })
    r.port().unplug()
    expectErrCode(await r.result, 'machine.connection')
    expect(await waitFor(() => t.status().lastRun?.interruption !== undefined)).toBe(true)
    const plan = t.s.plan(t.planId)
    const part = t.s.d.doc.parts[t.s.partId]!
    expect(runCutMarks(t.status().lastRun, plan, part)).toEqual({
      kind: 'none',
      reason: 'resumePending',
    })
    t.client.dismissInterruption()
    const last = t.status().lastRun!
    const stoppedIn = ops.indexOf(last.planOperationId!)
    expect(stoppedIn).toBeGreaterThan(0)
    expect(last.finished).toEqual(ops.slice(0, stoppedIn))
    expect(runCutMarks(last, plan, part).kind).toBe('offer')
  })

  it('a pulled cable mid-run fails the job (machine.connection) and closes the connection', async () => {
    const r = await realRun()
    await r.streaming()
    r.port().unplug()
    expectErrCode(await r.result, 'machine.connection')
    expect(await waitFor(() => r.t.status().connection.state === 'closed')).toBe(true)
  })

  it('a controller that stops answering mid-run trips the watchdog', async () => {
    const r = await realRun()
    await r.streaming()
    r.port().emulator.setSilent(true)
    expectErrCode(await r.result, 'machine.connection')
    expect(await waitFor(() => r.t.status().connection.state === 'closed')).toBe(true)
  })

  it('a hard limit mid-run: ALARM:1 fails the job, the position counts as unverified (DF173 G2)', async () => {
    const r = await realRun()
    await r.streaming()
    r.port().emulator.triggerHardLimit()
    const e = expectErrCode(await r.result, 'machine.alarm')
    expect(e.message).toContain('ALARM:1')
    expect(r.t.status()).toMatchObject({
      homed: true,
      positionUnverified: true,
      alarm: { code: 1 },
    })
    expect(r.t.status().job).toBeUndefined()
    // a real run is refused until the controller is reset and homed again
    const { jobId } = expectOk(await r.t.run('run.job.start', { planId: r.t.planId }, ui)) as {
      jobId: string
    }
    expectErrCode(await r.t.d.job(jobId).unwrap().result, 'run.state')
  })

  // DF134 (dogfood): a limit switch hit while cleaning after a completed run; Reset (immediate)
  // did nothing visible and Unlock stayed disabled until a reconnect
  it('a hard limit after a completed run: reset clears the critical alarm, unlock or home, G54 kept, the record stays done', async () => {
    const r = await realRun({ settings: { 21: 1 } })
    const { t } = r
    await r.advance(() => false)
    expectOk(await r.result)
    expect(t.client.runRecord()?.state).toBe('done')
    const workZero = t.status().workZero
    // the switch pressed and let go while idle: ALARM:1, critical (GRBL answers nothing)
    r.port().limitPin('x', true)
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    // DF173 G2: homed stays, unverified (a hard stop may lose steps)
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true, alarm: { code: 1 } })
    expect(t.status().alarm?.reset).toBeUndefined()
    expectErrCode(await t.run('run.machine.unlock', {}, ui), 'run.state')
    r.port().limitPin('x', false)
    // Reset (immediate): GRBL restarts locked ('$H'|'$X' to unlock); the alarm is no longer critical
    expectOk(await t.run('run.machine.reset', {}, ui))
    expect(await waitFor(() => t.status().alarm?.reset === true)).toBe(true)
    expect(await waitFor(() => t.status().state === 'Alarm')).toBe(true)
    expect(t.status()).toMatchObject({ homed: true, alarm: { code: 1, reset: true } })
    expect(t.status().pins).toBeUndefined()
    // overrides are no longer refused, unlock works and keeps the work zero
    expectOk(await t.run('run.override.set', { feed: 'reset' }, ui))
    expectOk(await t.run('run.machine.unlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status().alarm).toBeUndefined()
    expect(t.status().workZero).toEqual(workZero)
    // homing (recommended) keeps it too
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    expect(t.status()).toMatchObject({ homed: true, workZero })
    expect(t.status().positionUnverified).toBeUndefined()
    // the completed run's record is not an interruption
    expect(t.client.runRecord()?.state).toBe('done')
    expect(t.status().lastRun?.interruption).toBeUndefined()
  })

  it('DF173 G2: Reset and unlock in one click after a hard limit: Idle, homed but unverified, G54 kept; refused in a run', async () => {
    const r = await realRun({ settings: { 21: 1 } })
    const { t } = r
    await r.advance(() => false)
    expectOk(await r.result)
    const workZero = t.status().workZero
    r.port().limitPin('x', true)
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    r.port().limitPin('x', false)
    // one action: the reset GRBL needs, then $X; nothing moves
    const before = t.status().mpos
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true, workZero })
    expect(t.status().alarm).toBeUndefined()
    expect(t.status().mpos).toEqual(before)
    // without a pending alarm it is a plain unlock
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    // a run waits for homing: the pre-flight's check says so
    const refused = expectErrCode(
      await t.run('run.job.check', { planId: t.planId }, ui),
      'run.state',
    )
    expect(refused.issues[0]?.rule).toBe('positionUnverified')
  })

  it('a hard limit with the switch still pressed after the reset: Pn shows it, homing waits for its release', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 21: 1 } }, timeScale: 'max' }),
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    // away from both ends (DF173 G4: near the home end the switch would count as the home switch)
    expectOk(await t.run('run.machine.jog', { by: [0, -100, 0], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[1] < -90)).toBe(true)
    await sleep(600)
    const port = t.serial!.opened[0]!
    port.limitPin('y', true)
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.reset', {}, ui))
    // GRBL checks the limits at init: locked, `[MSG:Check Limits]`, the pin in every report
    expect(await waitFor(() => t.status().pins === 'Y')).toBe(true)
    expect(t.status()).toMatchObject({ state: 'Alarm', alarm: { code: 1, reset: true } })
    // homing on a pressed switch could take the wrong switch for home: refused with the switch named
    const blocked = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    const refused = expectErrCode(await t.d.job(blocked.jobId).unwrap().result, 'run.state')
    expect(refused.message).toContain('the Y limit switch is still pressed')
    expect(refused.issues[0]?.rule).toBe('limitPressed')
    port.limitPin('y', false)
    expect(await waitFor(() => t.status().pins === undefined)).toBe(true)
    const again = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(again.jobId).unwrap().result)
    expect(t.status()).toMatchObject({ homed: true, state: 'Idle' })
    expect(t.status().alarm).toBeUndefined()
  })

  // DF173 G3: Go to before homing needs a work zero set in this connection
  it('DF173 G3: a work zero set before homing is marked until homing or a lost position', async () => {
    const t = await setup()
    expectOk(await t.open())
    expect(t.status()).toMatchObject({ homed: false })
    expectOk(await t.run('run.machine.unlock', {}, ui))
    expect(t.status().workZeroSet).toBeUndefined()
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'] }, ui))
    expect(t.status().workZeroSet).toBe(true)
    // a hard limit before homing: the position may be off, the mark goes
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().workZeroSet).toBeUndefined()
    expectOk(await t.client.simulateInput('x', false))
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.run('run.workZero.set', { axes: ['z'] }, ui))
    expect(t.status().workZeroSet).toBe(true)
    // homing ends it (and the position is known again)
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expect(t.status().workZeroSet).toBeUndefined()
    expectOk(await t.run('run.workZero.set', { axes: ['z'] }, ui))
    expect(t.status().workZeroSet).toBeUndefined()
  })

  // DF173 G6: single-axis homing on a build with H (the developer's VMZHL)
  it('DF173 G6: $HX, $HY, $HZ one at a time; homed once all three are; refused without H', async () => {
    const plain = await setup()
    expectOk(await plain.open())
    expect(plain.status().singleAxisHoming).toBeUndefined()
    const { jobId: j0 } = expectOk(await plain.run('run.machine.home', { axis: 'X' }, ui)) as {
      jobId: string
    }
    const refused = expectErrCode(await plain.d.job(j0).unwrap().result, 'run.state')
    expect(refused.issues[0]?.rule).toBe('singleAxisHoming')

    const t = await setup({ virtualBuild: { letters: 'VMZHL', blocks: 35, rx: 254 } })
    expectOk(await t.open())
    // L: boots unlocked, not homed
    expect(t.status()).toMatchObject({ state: 'Idle', homed: false, singleAxisHoming: true })
    const home = async (axis: string) => {
      const { jobId } = expectOk(await t.run('run.machine.home', { axis }, ui)) as {
        jobId: string
      }
      return t.d.job(jobId).unwrap().result
    }
    const before = t.status().mpos
    expectOk(await home('Z'))
    // forced origin: Z at 0, X and Y where they were
    expect(t.status().mpos[2]).toBeCloseTo(0, 3)
    expect(t.status().mpos[0]).toBeCloseTo(before[0], 3)
    expect(t.status()).toMatchObject({ homed: false, homedAxes: ['Z'] })
    expectOk(await home('X'))
    expect(t.status()).toMatchObject({ homed: false, homedAxes: ['X', 'Z'] })
    expectOk(await home('Y'))
    expect(t.status()).toMatchObject({ homed: true })
    expect(t.status().homedAxes).toBeUndefined()
    // a hard limit: unverified until all three are homed again
    expectOk(await t.run('run.machine.jog', { by: [-20, 0, 0], feed: 3000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.client.simulateInput('x', false))
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true })
    expectOk(await home('X'))
    expect(t.status()).toMatchObject({ positionUnverified: true, homedAxes: ['X'] })
    expectOk(await home('Y'))
    expectOk(await home('Z'))
    expect(t.status().positionUnverified).toBeUndefined()
    expect(t.status().homedAxes).toBeUndefined()
  })

  // DF173 G4/G8: the developer's machine has switches at both ends of every axis (one pin each)
  it('DF173 G4/G8: a switch hit jogging toward the home end allows Home and refuses jogs further in; the far end refuses Home', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const job = async (name: string, args: object = {}) => {
      const { jobId } = expectOk(await t.run(name, args, ui)) as { jobId: string }
      return t.d.job(jobId).unwrap().result
    }
    // X homes to + (back right): a jog X+ runs onto the home-end switch (from 20 mm inside: no
    // position evidence, the jog's direction decides)
    expectOk(await t.run('run.machine.jog', { by: [-20, 0, 0], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.run('run.machine.jog', { by: [5, 0, 0], feed: 1000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expect(t.status()).toMatchObject({ pins: 'X', switchEnds: { X: 1 } })
    // further in is refused in words; the other way is free
    const into = expectErrCode(
      await t.run('run.machine.jog', { by: [1, 0, 0], feed: 1000 }, ui),
      'run.state',
    )
    expect(into.issues[0]?.rule).toBe('limitPressedJog')
    expect(into.message).toContain('the X limit switch is pressed at X+')
    expectErrCode(
      await t.run('run.machine.jog', { by: [1, 0, 0], feed: 1000, continuous: true }, ui),
      'run.state',
    )
    // Home from the home switch: GRBL ends the approach at once, pulls off and locates
    expectOk(await job('run.machine.home'))
    expect(t.status()).toMatchObject({ homed: true, state: 'Idle' })
    expect(t.status().positionUnverified).toBeUndefined()
    expectOk(await t.client.simulateInput('x', false))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().pins === undefined)).toBe(
      true,
    )
    expect(t.status().switchEnds).toBeUndefined()
    // a jog X− far from both ends onto a switch: the far end; Home is refused, a jog X− too
    expectOk(await t.run('run.machine.jog', { by: [-150, 0, 0], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.run('run.machine.jog', { by: [-5, 0, 0], feed: 1000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.run('run.machine.resetUnlock', {}, ui))
    expect(await waitFor(() => t.status().switchEnds?.X === -1)).toBe(true)
    const refused = expectErrCode(await job('run.machine.home'), 'run.state')
    expect(refused.issues[0]?.rule).toBe('limitPressed')
    expect(refused.message).toContain('pressed at the far end')
    expectErrCode(await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 1000 }, ui), 'run.state')
    // the advanced user's "Home anyway"
    expectOk(await job('run.machine.home', { force: true }))
  })

  it('the virtual machine simulates a limit switch and the door (DF134); a real one refuses', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings }, timeScale: 'max' }) })
    expectOk(await t.open())
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    // the virtual machine has hard limits on ($21=1)
    expectOk(await t.client.simulateInput('z', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expectOk(await t.client.simulateInput('z', false))
    expectOk(await t.run('run.machine.reset', {}, ui))
    expect(await waitFor(() => t.status().alarm?.reset === true)).toBe(true)
    expectOk(await t.run('run.machine.unlock', {}, ui))
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    expectOk(await t.client.simulateInput('door', true))
    expect(await waitFor(() => t.status().state === 'Door:1' && t.status().pins === 'D')).toBe(true)
    expectOk(await t.client.simulateInput('door', false))
    expect(await waitFor(() => t.status().state === 'Door:0')).toBe(true)
    // DF143: the probe input, for the probe check ("Touch probe")
    expectOk(await t.client.simulateInput('probe', true))
    expect(await waitFor(() => t.status().pins?.includes('P') === true)).toBe(true)
    expectOk(await t.client.simulateInput('probe', false))
    expect(await waitFor(() => t.status().pins?.includes('P') !== true)).toBe(true)
    expectOk(await t.run('run.connection.close', {}, ui))
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    expectErrCode(await t.client.simulateInput('x', true), 'run.state')
  })

  it('a hard limit from a jog: Unlock and back off, homed but unverified, a run waits for $H (DF143)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const before = t.status().mpos
    // a jog toward X− runs onto the X switch: ALARM:1 with the jog's direction
    expectOk(await t.run('run.machine.jog', { by: [-5, 0, 0], feed: 1000 }, ui))
    expectOk(await t.client.simulateInput('x', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().alarm).toMatchObject({ code: 1, jog: [-1, 0, 0] })
    // DF173 G2: homed stays, unverified
    expect(t.status()).toMatchObject({ homed: true, positionUnverified: true })
    const backed = expectOk(await t.run('run.machine.backOff', { distance: 3 }, ui)) as {
      jobId: string
    }
    // the virtual switch releases as the axis leaves it (a second ALARM:1 on GRBL without its
    // state check): reset, unlock and back off once more
    expect(expectOk(await t.d.job(backed.jobId).unwrap().result)).toEqual({
      positionUnverified: true,
    })
    const st = t.status()
    expect(st).toMatchObject({ state: 'Idle', homed: true, positionUnverified: true })
    expect(st.alarm).toBeUndefined()
    expect(st.pins).toBeUndefined()
    // moved off toward X+ (against the jog), never further than the jog plus twice the back-off
    expect(st.mpos[0]).toBeGreaterThan(before[0] - 5)
    expect(st.mpos[0]).toBeLessThanOrEqual(before[0] + 6 + 1e-3)
    // jogs wait for the quiet time, then work
    const early = await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 1000 }, ui)
    if (early.isErr()) expect(early.unwrapErr().issues[0]?.rule).toBe('backingOff')
    let jogged = false
    for (const end = Date.now() + 5000; !jogged && Date.now() < end;) {
      jogged = (await t.run('run.machine.jog', { by: [-1, 0, 0], feed: 1000 }, ui)).isOk()
      if (!jogged) await sleep(100)
    }
    expect(jogged).toBe(true)
    expect(await waitFor(() => t.status().state === 'Idle')).toBe(true)
    // a run waits until homed again
    const start = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const refused = expectErrCode(await t.d.job(start.jobId).unwrap().result, 'run.state')
    expect(refused.issues[0]?.rule).toBe('positionUnverified')
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    expect(t.status().positionUnverified).toBeUndefined()
  })

  it('DF214: Go to with the top only 3 mm above the stock (a long tool) never passes the top', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    const env = t.status().envelope!
    const top = machineTopZ(env)
    const stockTop = top - 3
    const m0 = t.status().mpos
    // G54 Z on a stock top 3 mm under the machine top; the setup's clearance (10 mm) cannot fit
    expectOk(await t.run('run.workZero.set', { axes: ['z'], values: [0, 0, m0[2] - stockTop] }, ui))
    let highest = -Infinity
    const settle = (end: readonly number[]) =>
      waitFor(() => {
        const s = t.status()
        highest = Math.max(highest, s.mpos[2])
        return s.state === 'Idle' && s.mpos.every((v, i) => Math.abs(v - end[i]!) < 1e-3)
      })
    const send = async (steps: readonly { to: readonly number[] }[]) => {
      for (const st of steps)
        expectOk(await t.run('run.machine.jog', { to: [...st.to], feed: 5000 }, ui))
      expect(await settle(steps[steps.length - 1]!.to)).toBe(true)
    }
    for (const [i, lift] of (['top', 'safe', 'none'] as const).entries()) {
      // start 1 mm inside the stock, then go 40 mm across to 1 mm above it
      const s0 = t.status()
      await send([{ to: [s0.mpos[0], s0.mpos[1], stockTop - 1] }])
      const s = t.status()
      const wco = [0, 1, 2].map((k) => s.mpos[k]! - s.wpos[k]!) as [number, number, number]
      const safeZ = goToSafeZ({ wcoZ: wco[2], clearance: 10, envelope: env })
      expect(safeZ).toBe(top)
      const steps = expectOk(
        goToMoves({
          from: s.mpos,
          wco,
          target: [s.wpos[0] + (i % 2 === 0 ? -40 : 40), s.wpos[1], 1],
          frame: 'work',
          mode: 'absolute',
          safeZ,
          lift,
          top,
          envelope: env,
        }),
      )
      expect(Math.max(...steps.map((st) => st.to[2]))).toBeLessThanOrEqual(top)
      highest = -Infinity
      await send(steps)
      expect(highest).toBeLessThanOrEqual(top + 1e-3)
      expect(t.status().alarm).toBeUndefined()
      expect(t.status().wpos[2]).toBeCloseTo(1, 3)
    }
    // a typed target above the top is refused, nothing to send
    const s = t.status()
    const wco = [0, 1, 2].map((k) => s.mpos[k]! - s.wpos[k]!) as [number, number, number]
    expectErrCode(
      goToMoves({
        from: s.mpos,
        wco,
        target: [0, 0, 3.5],
        frame: 'work',
        mode: 'absolute',
        safeZ: top,
        lift: 'top',
        top,
        envelope: env,
      }),
      'run.travel',
    )
  })

  it('DF214: a Go to’s Z lift into the top switch backs off Z−, not along the X/Y queued after it', async () => {
    const t = await setup()
    // real time: the lift is still under way when the switch closes
    expectOk(await t.open({ prepare: true, timeScale: 1 }))
    const top = machineTopZ(t.status().envelope!)
    const [x, y] = t.status().mpos
    expectOk(await t.run('run.machine.jog', { to: [x, y, top - 20], feed: 5000 }, ui))
    expect(await waitFor(() => t.status().state === 'Idle' && t.status().mpos[2] < top - 19)).toBe(
      true,
    )
    // the Go to's steps, queued at once: up slowly, across, down
    for (const [to, feed] of [
      [[x, y, top], 300],
      [[x - 30, y - 20, top], 5000],
      [[x - 30, y - 20, top - 10], 5000],
    ] as const)
      expectOk(await t.run('run.machine.jog', { to: [...to], feed }, ui))
    expect(await waitFor(() => t.status().state.startsWith('Jog'))).toBe(true)
    await sleep(400)
    // the Z switch closes on the way up
    expectOk(await t.client.simulateInput('z', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().alarm?.jog).toEqual([0, 0, 1])
    const zAt = t.status().mpos[2]
    const backed = expectOk(await t.run('run.machine.backOff', { distance: 3 }, ui)) as {
      jobId: string
    }
    expectOk(await t.d.job(backed.jobId).unwrap().result)
    const st = t.status()
    expect(st.state).toBe('Idle')
    // down off the switch, X and Y where the lift was
    expect(st.mpos[2]).toBeLessThan(zAt - 1)
    expect(st.mpos[0]).toBeCloseTo(x, 3)
    expect(st.mpos[1]).toBeCloseTo(y, 3)
  })

  it('a hard limit outside a jog has no direction: back off is refused (DF143)', async () => {
    const t = await setup()
    expectOk(await t.open({ prepare: true }))
    await sleep(600)
    expectOk(await t.client.simulateInput('y', true))
    expect(await waitFor(() => t.status().alarm?.code === 1)).toBe(true)
    expect(t.status().alarm?.jog).toBeUndefined()
    const backed = expectOk(await t.run('run.machine.backOff', {}, ui)) as { jobId: string }
    const refused = expectErrCode(await t.d.job(backed.jobId).unwrap().result, 'run.state')
    expect(refused.issues[0]?.rule).toBe('notJogLimit')
  })

  it('a hard limit during a run has no jog direction (DF143: never unlocked in a run)', async () => {
    const r = await realRun({ settings: { 21: 1 } })
    await r.streaming()
    r.port().limitPin('x', true)
    expect(await waitFor(() => r.t.status().alarm?.code === 1)).toBe(true)
    expect(r.t.status().alarm?.jog).toBeUndefined()
  })

  it('a probe miss at a tool change keeps the run waiting: unlock, probe again, continue', async () => {
    const r = await realRun()
    const { t } = r
    await r.advance(() => t.status().job?.phase === 'toolChange')
    expect(r.done()).toBe(false)
    const n = t.status().job!.toolChange!.n
    // no plate under the tool: ALARM:5
    const probe = (args: object) =>
      t.run('run.machine.probeZ', args, ui).then(async (started) => {
        if (started.isErr()) return started
        const { jobId } = started.unwrap() as { jobId: string }
        return t.d.job(jobId).unwrap().result
      })
    // DF1692: not a new piece's run: it asks first, and the run goes on waiting
    const asked = await probe({ plateThickness: 5, maxTravel: 2 })
    expect(expectErrCode(asked, 'run.state').message).toMatch(/overSurface/)
    expect(t.status().job).toMatchObject({ phase: 'toolChange' })
    const miss = await probe({ plateThickness: 5, maxTravel: 2, overSurface: true })
    expect(expectErrCode(miss, 'machine.alarm').message).toContain('ALARM:5')
    expect(t.status()).toMatchObject({ homed: true, alarm: { code: 5 } })
    expect(t.status().job).toMatchObject({ phase: 'toolChange' })
    expectErrCode(await t.run('run.job.continue', { toolChange: n }, ui), 'run.state')
    expectOk(await t.run('run.machine.unlock', {}, ui))
    // the plate laid 3 mm below the tool
    const z = t.status().mpos[2]
    const before = t.status().workZero
    r.port().emulator.setProbePlate(z - 3)
    const probed = expectOk(await probe({ plateThickness: 5, feed: 500, overSurface: true })) as {
      workZero: number[]
    }
    expect(probed.workZero[2]).toBeCloseTo(z - 8, 3)
    expect(probed.workZero[0]).toBe(before[0])
    // continue every remaining wait: the run completes
    expectOk(await t.run('run.job.continue', { toolChange: n }, ui))
    await r.advance(() => false)
    expectOk(await r.result)
  })

  // DF82: holds DFYOM did not send, from the controller side (its hold and cycle-start buttons,
  // its safety door). Spec: docs/modes/run.md#external-holds-df82
  /** Mid-run with the controller at real time, the machine moving (`Run`). */
  async function moving(r: Awaited<ReturnType<typeof realRun>>) {
    await r.streaming()
    r.port().setTimeScale(1)
    await r.advance(() => r.port().emulator.status().state === 'Run')
    expect(r.done()).toBe(false)
    return r.t.d.job(r.jobId).unwrap()
  }

  it("the machine's hold button pauses the run job at Hold:0; job.resume (UI) resumes it", async () => {
    const r = await realRun()
    const { t, jobId } = r
    const handle = await moving(r)
    r.port().press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    expect(r.port().emulator.status().state).toBe('Hold:0')
    expect(await waitFor(() => t.status().holdBy === 'machine')).toBe(true)
    expect(t.status()).toMatchObject({ state: 'Hold:0', job: { phase: 'held' } })
    // agents may not resume a real run (Q50); the UI may
    expectErrCode(await t.run('job.resume', { jobId }), 'permission.denied')
    expect(expectOk(await t.run('job.resume', { jobId }, ui))).toEqual({ state: 'running' })
    expect(handle.state).toBe('running')
    expect(await waitFor(() => r.port().emulator.status().state === 'Run')).toBe(true)
    // our own pause, ended by the machine's cycle-start button: the job runs again
    expect(expectOk(await t.run('job.pause', { jobId }, ui))).toEqual({ state: 'paused' })
    expect(await waitFor(() => t.status().holdBy === 'app')).toBe(true)
    r.port().press('cycleStart')
    expect(await waitFor(() => handle.state === 'running')).toBe(true)
    expect(await waitFor(() => t.status().job?.phase === 'streaming')).toBe(true)
    // and the machine's hold, ended by its cycle-start button
    await r.advance(() => r.port().emulator.status().state === 'Run')
    r.port().press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    r.port().press('cycleStart')
    expect(await waitFor(() => handle.state === 'running')).toBe(true)
    r.port().setTimeScale('max')
    await r.advance(() => false)
    expectOk(await r.result)
  })

  // Spec: docs/modes/run.md#a-pause-that-meets-a-program-pause-df683
  it('DF683: job.pause just as the machine reached an M0 ends at its prompt; continue alone goes on', async () => {
    const r = await realRun()
    const { t, jobId } = r
    const handle = t.d.job(jobId).unwrap()
    const port = r.port()
    const { emulator } = port
    // once an M0 is on its way its arrival stays unreported, so only the pause finds it
    let lost = false
    const write = port.write.bind(port)
    port.write = (bytes) => {
      if (!lost && /^M0\b/.test(String.fromCharCode(...bytes))) {
        lost = true
        emulator.loseStatusReplies(1000)
      }
      return write(bytes)
    }
    await r.advance(() => lost && emulator.status().state === 'Hold:0')
    expect(r.done()).toBe(false)
    expect(t.status().job?.phase).toBe('streaming')
    emulator.loseStatusReplies(0)
    const cycleStarts = () => r.port().written.filter((b) => b === 0x7e).length
    const before = cycleStarts()
    expect(expectOk(await t.run('job.pause', { jobId }, ui))).toEqual({ state: 'paused' })
    expect(await waitFor(() => t.status().job?.phase === 'programPause')).toBe(true)
    expect(expectOk(await t.run('job.resume', { jobId }, ui))).toEqual({ state: 'running' })
    expect(t.status().job?.phase).toBe('programPause')
    expect(cycleStarts()).toBe(before)
    expectOk(await t.run('run.job.continue', { pause: t.status().job!.pause! }, ui))
    expect(await waitFor(() => cycleStarts() > before)).toBe(true)
    expect(handle.state).toBe('running')
    await r.advance(() => false)
    expectOk(await r.result)
  })

  it('the safety door pauses the run job; job.resume is refused until the door is closed', async () => {
    const r = await realRun()
    const { t, jobId } = r
    const handle = await moving(r)
    r.port().door(true)
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    expect(r.port().emulator.status().state).toBe('Door:1')
    const e = expectErrCode(await t.run('job.resume', { jobId }, ui), 'run.state')
    expect(e.message).toContain('the safety door is open: close it, then resume')
    expect(handle.state).toBe('paused')
    // closing the door does not resume by itself (GRBL waits for the cycle start)
    r.port().door(false)
    expect(await waitFor(() => t.status().state === 'Door:0')).toBe(true)
    expect(handle.state).toBe('paused')
    expect(expectOk(await t.run('job.resume', { jobId }, ui))).toEqual({ state: 'running' })
    r.port().setTimeScale('max')
    await r.advance(() => false)
    expectOk(await r.result)
  })

  it("the machine's hold button pauses a Probe Z job at Hold:0; job.resume finishes the probe", async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings }, timeScale: 'max' }),
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const home = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(home.jobId).unwrap().result)
    const port = t.serial!.opened[0]!
    port.emulator.setProbePlate(t.status().mpos[2] - 20)
    port.setTimeScale(1)
    const { jobId } = expectOk(
      await t.run('run.machine.probeZ', { plateThickness: 5, feed: 300 }, ui),
    ) as { jobId: string }
    const handle = t.d.job(jobId).unwrap()
    expect(await waitFor(() => port.emulator.status().state === 'Run')).toBe(true)
    port.press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    expect(port.emulator.status().state).toBe('Hold:0')
    expect(await waitFor(() => t.status().holdBy === 'machine')).toBe(true)
    expect(expectOk(await t.run('job.resume', { jobId }, ui))).toEqual({ state: 'running' })
    // the machine's own cycle start after its hold resumes the job too (once DFYOM saw it move)
    expect(await waitFor(() => t.status().state === 'Run')).toBe(true)
    port.press('feedHold')
    expect(await waitFor(() => handle.state === 'paused')).toBe(true)
    port.press('cycleStart')
    expect(await waitFor(() => handle.state === 'running')).toBe(true)
    port.setTimeScale('max')
    const probed = expectOk(await handle.result) as { contact: number[] }
    expect(probed.contact[2]).toBeLessThan(0)
  })
})
