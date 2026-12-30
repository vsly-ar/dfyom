// @module-tag heavy
// Run commands on a serial target (the loopback GRBL emulator) and run.settings.write
// (hardening DF233).
// One file of the commands*.test.ts family (split by topic so they spread over the workers,
// proposal-test-tiers TT3; harness commands.fixture.ts).
// Spec: docs/modes/run-v0.1.md#commands-and-queries, #run-job, #testing (Commands)
import { afterEach, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createDispatcher } from '../commands/dispatcher'
import { createInProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeIds } from '../commands/testing'
import { libraryInput, machineValues, rpm } from '../library/library.fixture'
import type { Machine } from '../library/machine'
import { Snapshot } from '../library/snapshot'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import { machinePlanner } from '../toolpath/motion-time'
import { planOperationInputs } from '../plan/inputs'
import type { MachineService } from './service'
import { agent, ui, closeClients, sleep, waitFor, setup } from './commands.fixture'

afterEach(closeClients)

describe('run commands on a serial target (loopback)', () => {
  const PATH = '/dev/cu.usbmodem1101'
  const serialOpen = (t: Awaited<ReturnType<typeof setup>>, over: object = {}, source = ui) =>
    t.run(
      'run.connection.open',
      { target: 'serial', path: PATH, planId: t.planId, ...over },
      source,
    )
  const finalize = async (t: Awaited<ReturnType<typeof setup>>) => {
    for (const status of ['settledDesign', 'finalized'])
      expectOk(await t.run('plan.status.set', { planId: t.planId, status }, ui))
  }

  it('lists ports for anyone; only the UI opens one', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const { ports } = expectOk(await t.run('run.ports.scan', {})) as { ports: { path: string }[] }
    expect(ports[0]?.path).toBe(PATH)
    const denied = await serialOpen(t, {}, agent)
    expectErrCode(denied, 'permission.denied')
    expect(denied.unwrapErr().message).toContain('real machine')
    expect(t.status().connection.state).toBe('closed')
  })

  it('DF1660: what waited behind a jog without an answer is never sent', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    expectOk(await serialOpen(t))
    expectOk(await t.run('run.machine.unlock', {}, ui))
    const port = t.serial!.opened[0]!
    const lines = () => String.fromCharCode(...port.written)
    port.answer = (line) => (line.startsWith('$J=') ? [] : undefined)
    const jog = () => t.run('run.machine.jog', { by: [0, 0, -0.1], feed: 1000 }, ui)
    const zero = () => t.run('run.workZero.set', { axes: ['z'] }, ui)
    const all = await Promise.all([jog(), jog(), jog(), zero(), jog()])
    for (const r of all) {
      expectErrCode(r, 'run.state')
      expect(r.unwrapErr().issues[0]?.rule).toBe('jogUnconfirmed')
    }
    expect(lines().split('$J=')).toHaveLength(2)
    expect(lines()).not.toContain('G10')
    expect(t.status().connection.state).toBe('open')
    // asked after it: as ever
    port.answer = undefined
    expectOk(await zero())
    await sleep(1100)
    expectOk(await jog())
  }, 30_000)

  it('validates the serial arguments', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const noPath = await t.run('run.connection.open', { target: 'serial', planId: t.planId }, ui)
    expectErrCode(noPath, 'input.malformed')
    expect(noPath.unwrapErr().issues[0]?.rule).toBe('required')
    const prepared = await serialOpen(t, { prepare: true })
    expectErrCode(prepared, 'input.malformed')
    expect(prepared.unwrapErr().issues[0]?.rule).toBe('virtualOnly')
  })

  it('DF231: a serial connect keeps the $$ on the library machine when it changed; virtual never', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings } }),
    })
    const item = () => {
      const f = t.s.library.lookup('machine', t.s.machineId)
      if (f.state !== 'found') throw new Error('no machine')
      return f.item
    }
    // the virtual machine never writes the library
    const before = item().revision
    const values = JSON.stringify(item().values.toDTO())
    expectOk(await t.run('run.connection.open', { target: 'virtual', planId: t.planId }))
    expect(item().revision).toBe(before)
    expect(item().controllerSettings.isNone()).toBe(true)
    expectOk(await t.run('run.connection.close', {}))

    const first = expectOk(await serialOpen(t)) as { controllerSettings?: string }
    expect(first.controllerSettings).toBe('saved')
    const snap = item().controllerSettings.unwrap()
    expect(snap).toMatchObject({ source: 'connect', port: PATH })
    expect(snap.settings['110']).toBeGreaterThan(0)
    expect(snap.version).toBeDefined()
    expect(item().revision).toBe(before + 1)
    // the values (and so plan copies and the machine key) are untouched
    expect(JSON.stringify(item().values.toDTO())).toBe(values)
    expectOk(await t.run('run.connection.close', {}, ui))

    // the same $$ again: no write
    const again = expectOk(await serialOpen(t)) as { controllerSettings?: string }
    expect(again.controllerSettings).toBe('unchanged')
    expect(item().revision).toBe(before + 1)
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it.each(['planId', 'machineId'] as const)(
    'DF1682: limits on at the last connection and off now are said, by %s; Turn on writes them',
    async (by) => {
      const emulator: { settings: Record<number, number> } = { settings: {} }
      const t = await setup({
        serial: (settings) => {
          emulator.settings = { ...settings, 20: 1, 21: 1, 22: 1 }
          return { emulator }
        },
      })
      const which = by === 'planId' ? { planId: t.planId } : { machineId: t.s.machineId }
      const open = async () =>
        expectOk(await t.run('run.connection.open', { target: 'serial', path: PATH, ...which }, ui))
      const off = () => t.status().limitsOff?.settings
      await open()
      expect(off()).toBeUndefined()
      expectOk(await t.run('run.connection.close', {}, ui))
      emulator.settings = { ...emulator.settings, 20: 0, 21: 0 }
      await open()
      expect(off()).toEqual({ '20': 1, '21': 1 })
      // nothing to write back: only kept off, or turned on as any setting
      expectErrCode(await t.run('run.workArea.restoreSettings', {}, ui), 'run.state')
      const changes = [
        { n: 20, value: 1 },
        { n: 21, value: 1 },
      ]
      expectOk(await t.run('run.settings.write', { changes }, ui))
      expect(off()).toBeUndefined()
      expectOk(await t.run('run.connection.close', {}, ui))
      await open()
      expect(off()).toEqual({ '20': 1, '21': 1 })
      expectOk(await t.run('run.workArea.restoreSettings', { keep: true }, ui))
      expect(off()).toBeUndefined()
    },
  )

  it("DF1051: a connect keeps [OPT:]'s blocks and RX in the snapshot; a copy taken then times with them", async () => {
    const build = { letters: 'VMZHL', blocks: 35, rx: 254 }
    const t = await setup({ serial: (settings) => ({ emulator: { settings, build } }) })
    const item = () => {
      const f = t.s.library.lookup('machine', t.s.machineId)
      if (f.state !== 'found') throw new Error('no machine')
      return f.item
    }
    const values = JSON.stringify(item().values.toDTO())
    const copy = () => t.d.doc.plans[t.planId]?.snapshots.find((x) => x.kind === 'machine')
    const copyBefore = JSON.stringify(copy())
    expect(expectOk(await serialOpen(t))).toMatchObject({ controllerSettings: 'saved' })
    expect(item().controllerSettings.unwrap().build).toMatchObject({ blocks: 35, rx: 254 })
    // the connect changes neither the values nor the plan's copy
    expect(JSON.stringify(item().values.toDTO())).toBe(values)
    expect(JSON.stringify(copy())).toBe(copyBefore)
    expect(copy()).not.toHaveProperty('controllerBuild')
    expectOk(await t.run('run.connection.close', {}, ui))
    // "Update from library" (or choosing the machine again) takes it: the values are the same,
    // the build is new; the time model reads it
    const snapshotId = copy()!.id
    expect(
      expectOk(await t.run('plan.libraryItem.update', { planId: t.planId, snapshotId }, ui)),
    ).toEqual({ updated: true })
    expect(
      expectOk(await t.run('plan.libraryItem.update', { planId: t.planId, snapshotId }, ui)),
    ).toEqual({ updated: false })
    const machineSet = { planId: t.planId, machineLibraryItemId: t.s.machineId }
    expectOk(await t.run('plan.machine.set', machineSet, ui))
    expect(copy()!.id).toBe(snapshotId)
    const taken = copy()
    expect(taken).toMatchObject({ controllerBuild: { blocks: 35, rxBytes: 254 } })
    expect(JSON.stringify(taken?.values)).toBe(values)
    const machine = expectOk(Snapshot.fromDTO(taken!)).values as Machine
    expect(machinePlanner(machine)).toMatchObject({ blocks: 35, rxBytes: 254 })
    // the toolpath generators plan with them (their stats time the moves with the planner)
    const input = expectOk(planOperationInputs(t.d.doc, t.planId))[0]!
    const request = expectOk(toGeneratorInputs(input))
    if (!('inputs' in request)) throw new Error('a single request')
    expect(request.inputs[0]?.planner).toMatchObject({ blocks: 35, rxBytes: 254 })
  })

  it('a matching controller: settingsCheck matches; agents may only stop', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const info = expectOk(await serialOpen(t)) as {
      target: string
      homed: boolean
      settingsCheck: { matches: boolean; against: string }
    }
    expect(info).toMatchObject({ target: 'serial', homed: false })
    expect(info.settingsCheck).toMatchObject({ matches: true, against: 'plan' })
    expect(t.status().connection).toMatchObject({
      target: 'serial',
      port: { path: PATH, baud: 115_200 },
    })
    // Q50: agents read status and stop; they do not move a real machine
    expectErrCode(await t.run('run.machine.home', {}), 'permission.denied')
    expectErrCode(await t.run('run.machine.unlock', {}), 'permission.denied')
    expectErrCode(await t.run('run.job.start', { planId: t.planId }), 'permission.denied')
    expectErrCode(await t.run('run.connection.close', {}), 'permission.denied')
    expectOk(await t.run('run.machine.jogCancel', {}))
    // probing and overrides move or speed up a real machine: the UI only (M4, M6)
    expectErrCode(await t.run('run.machine.probeZ', { plateThickness: 5 }), 'permission.denied')
    // DF172 R2: the tool setter probe is UI-only, refused for agents on a real machine
    expectErrCode(
      await t.run('run.machine.probeSetter', { step: 'measure', planId: t.planId }),
      'permission.denied',
    )
    expectErrCode(await t.run('run.override.set', { feed: 'reset' }), 'permission.denied')
    expectErrCode(await t.run('run.override.set', { rapid: 100 }), 'permission.denied')
    // the alignment step's moves and ticks are the operator's on a real machine (Q64)
    const setupId = t.s.plan(t.planId).setups[0]!.id
    expectErrCode(
      await t.run('run.align.goto', { planId: t.planId, setupId, to: 'zero' }),
      'permission.denied',
    )
    expectErrCode(await t.run('run.align.tick', { confirm: true }), 'permission.denied')
    expectErrCode(await t.run('run.align.skip', { planId: t.planId, setupId }), 'permission.denied')
    expect(
      expectOk(await t.run('run.override.set', { feed: '-10' }, ui)) as {
        overrides?: { feed: number }
      },
    ).toMatchObject({ overrides: { feed: 90 } })
    // DF85: a target through the loopback serial line, an agent's refused
    expectErrCode(await t.run('run.override.set', { feed: 120 }), 'permission.denied')
    expect(
      expectOk(await t.run('run.override.set', { feed: 153 }, ui)) as {
        overrides?: { feed: number }
      },
    ).toMatchObject({ overrides: { feed: 153 } })
    // a real machine runs finalized plans only
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const draft = await t.d.job(jobId).unwrap().result
    expectErrCode(draft, 'plan.status')
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('RV1: spindle off during a jog over the serial line: 0x85 first, M5 only once Idle; UI only', async () => {
    const t = await setup({
      serial: (settings) => ({
        emulator: { settings: { ...settings, 30: 24000, 31: 6200 }, trace: true },
        timeScale: 4,
      }),
    })
    const { kind: _, ...m } = machineValues()
    const { id } = (await t.s.run('library.machine.add', {
      values: libraryInput({
        ...m,
        name: 'Router',
        spindle: { control: 'gcode', maxSpeed: rpm('24000'), minSpeed: rpm('6200') },
      }),
    })) as { id: string }
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, machineId: id }, ui),
    )
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expect(await waitFor(() => t.status().homed && t.status().state === 'Idle')).toBe(true)
    // Q50: an agent may not start the spindle of a real machine
    expectErrCode(await t.run('run.machine.spindle', { on: true, rpm: 12000 }), 'permission.denied')
    expectOk(await t.run('run.machine.spindle', { on: true, rpm: 12000 }, ui))
    expect(t.status().spindle).toBe(12000)
    expectOk(await t.run('run.machine.jog', { by: [0, 0, -1], feed: 100, continuous: true }, ui))
    expect(await waitFor(() => t.status().state === 'Jog')).toBe(true)
    expectOk(await t.run('run.machine.spindle', { on: false }, ui))
    expect(t.status()).toMatchObject({ state: 'Idle', spindle: 0 })
    const port = t.serial!.opened[0]!
    const m5 = port.emulator.trace.lines.filter((l) => l.text === 'M5')
    // GRBL took it (error:9 in Jog would have failed the command)
    expect(m5.map((l) => l.response)).toEqual(['ok'])
    const text = String.fromCharCode(...port.written)
    expect(text.lastIndexOf('\x85')).toBeLessThan(text.lastIndexOf('M5'))
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  // DF178 (docs/modes/run.md#a-plan-on-the-open-serial-connection-df178)
  it('DF178: a plan with another machine copy runs on the open serial connection; its $$ check stays', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    const base = libraryInput(machineValues()) as { travel: object; name: string }
    const add = async (values: object) =>
      ((await t.s.run('library.machine.add', { values })) as { id: string }).id
    // only the name differs ($$ unchanged); Z travel differs ($132)
    const renamed = await t.s.create({
      machineLibraryItemId: await add({ ...base, name: 'Renamed' }),
    })
    const shorter = await t.s.create({
      machineLibraryItemId: await add({
        ...base,
        name: 'Short',
        travel: { ...base.travel, z: '90' },
      }),
    })
    for (const planId of [renamed, shorter]) {
      // as setup() does for its plan: speeds for the drill
      const ops = t.s.plan(planId).setups.at(-1)!.operations
      for (const op of ops.filter((o) => o.tool === ops[1]!.tool))
        await t.s.run('plan.operation.update', {
          planId,
          planOperationId: op.id,
          passes: [
            { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
          ],
        })
      for (const status of ['settledDesign', 'finalized'])
        await t.s.run('plan.status.set', { planId, status })
    }
    // a dispatcher on the document with the new plans, on the same connection
    const d2 = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc: t.s.d.doc,
      ids: fakeIds(),
      services: {
        workers: createInProcessWorkers(),
        toolpaths: createToolpathCache(),
        library: t.s.library,
        machine: t.client,
      },
    })
    const check = async (planId: string) => {
      const r = await d2.dispatch('run.job.check', { planId }, ui)
      return r.map((x) => x.value)
    }
    expectOk(await serialOpen(t))
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    const adopted = expectOk(await check(renamed)) as {
      machineDiffers?: string[]
    }
    expect(adopted.machineDiffers).toEqual(['name'])
    // the controller is still checked against the plan's own copy
    const refused = expectErrCode(await check(shorter), 'run.state')
    expect(refused.issues[0]?.rule).toBe('settingsMismatch')
    // the plan connected with: nothing differs; still a draft, so the check says that a real
    // machine will not start it as it is (UXR8: every check runs before the plan is finalized)
    const draft = expectOk(await check(t.planId)) as Record<string, unknown>
    expect(draft['mustFinalize']).toBe(true)
    expect(draft).not.toHaveProperty('machineDiffers')
    expect(adopted).not.toHaveProperty('mustFinalize')
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('a differing controller: the connection opens, real runs are refused', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 130: 123 } } }),
    })
    const info = expectOk(await serialOpen(t)) as {
      settingsCheck: { matches: boolean; differences: { setting: string }[] }
    }
    expect(info.settingsCheck.matches).toBe(false)
    expect(info.settingsCheck.differences.map((d) => d.setting)).toEqual(['$130'])
    await finalize(t)
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const r = await t.d.job(jobId).unwrap().result
    expectErrCode(r, 'run.state')
    expect(r.unwrapErr().issues[0]?.rule).toBe('settingsMismatch')
    expect(r.unwrapErr().message).toContain('$130')
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('a differing controller refuses a file run and a quick cut, homed and zeroed (DF425)', async () => {
    const file = '/files/a.nc'
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 130: 123 } } }),
      files: new Map([[file, 'G21 G90\nG0 X1 Y1\nM30\n']]),
    })
    expectOk(await serialOpen(t))
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [100, 100, 30] }, ui))
    expect(t.status()).toMatchObject({ state: 'Idle', homed: true })
    const refusedJob = async (name: string, args: object) => {
      const started = await t.run(name, args, ui)
      const r = started.isOk()
        ? await t.d.job((started.unwrap() as { jobId: string }).jobId).unwrap().result
        : started
      const e = expectErrCode(r, 'run.state')
      expect(e.issues[0]?.rule).toBe('settingsMismatch')
      expect(e.toJSON().frames[0]?.data?.['differences']).toMatchObject([{ setting: '$130' }])
    }
    await refusedJob('run.job.start', { file })
    await refusedJob('run.quickCut.start', {
      cut: {
        kind: 'drill',
        tool: { diameter: 6, name: 'Flat 6' },
        spindleSpeed: 12000,
        feedRate: 1500,
        plungeRate: 400,
        at: [10, 10],
        depth: 2,
        method: 'peck',
        peck: 1,
      },
    })
    expect(t.status().job).toBeUndefined()
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('laser mode refuses every real start: a plan, a calibration cut, a file and a quick cut; $32=0 clears it (DF234)', async () => {
    const file = '/files/a.nc'
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 32: 1 } } }),
      files: new Map([[file, 'G21 G90\nG0 X1 Y1\nM30\n']]),
    })
    const info = expectOk(await serialOpen(t)) as { settingsCheck: object }
    expect(info.settingsCheck).toMatchObject({ mode: 'laser', matches: false, homingEnabled: true })
    await finalize(t)
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    expectOk(await t.run('run.workZero.set', { axes: ['x', 'y', 'z'], values: [100, 100, 30] }, ui))
    expect(t.status()).toMatchObject({ state: 'Idle', homed: true })
    const refusedJob = async (name: string, args: object) => {
      const started = await t.run(name, args, ui)
      const r = started.isOk()
        ? await t.d.job((started.unwrap() as { jobId: string }).jobId).unwrap().result
        : started
      const e = expectErrCode(r, 'run.state')
      expect(e.issues[0]?.rule).toBe('settingsMismatch')
      expect(e.message).toContain('laser mode ($32=1)')
      expect(e.toJSON().frames[0]?.data?.['differences']).toMatchObject([{ setting: '$32' }])
    }
    await refusedJob('run.job.start', { planId: t.planId })
    await refusedJob('run.calibration.start', { planId: t.planId, test: 'dimension', at: [50, 50] })
    await refusedJob('run.job.start', { file })
    await refusedJob('run.quickCut.start', {
      cut: {
        kind: 'drill',
        tool: { diameter: 6, name: 'Flat 6' },
        spindleSpeed: 12000,
        feedRate: 1500,
        plungeRate: 400,
        at: [10, 10],
        depth: 2,
        method: 'peck',
        peck: 1,
      },
    })
    expect(t.status().job).toBeUndefined()
    expectErrCode(await t.run('run.machine.spindle', { on: true, rpm: 10000 }, ui), 'run.state')
    expectOk(await t.run('run.settings.write', { changes: [{ n: 32, value: 0 }] }, ui))
    const { settingsCheck } = expectOk(t.d.query('run.settings.check', { planId: t.planId }, ui))
      .value as { settingsCheck: object }
    expect(settingsCheck).toMatchObject({ mode: 'spindle', matches: true, differences: [] })
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('the settings check is asked again after the library machine changed (DF87)', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings: { ...settings, 110: 1234 } } }),
    })
    const byMachine = { machineId: t.s.machineId }
    // none without a serial connection
    expect(expectOk(t.d.query('run.settings.check', byMachine, ui)).value).toEqual({})
    const info = expectOk(await serialOpen(t, { planId: undefined, ...byMachine })) as {
      settingsCheck: { matches: boolean; against: string }
    }
    expect(info.settingsCheck).toMatchObject({ matches: false, against: 'machine' })
    const before = expectOk(t.d.query('run.settings.check', byMachine, ui)).value as {
      settingsCheck: { matches: boolean; differences: { setting: string }[] }
    }
    expect(before.settingsCheck.differences.map((d) => d.setting)).toEqual(['$110'])
    // v0.5 RV2: the whole $$ comes with it, also without a machine to compare with
    const all = expectOk(t.d.query('run.settings.check', {}, ui)).value as {
      settings: Record<string, number>
      settingsCheck?: unknown
      libraryMachineId?: string
    }
    expect(all.settings['110']).toBe(1234)
    expect(all.libraryMachineId).toBe(t.s.machineId)
    expect(all.settingsCheck).toBeUndefined()
    // the user fixes the library machine (here by importing the controller's $110)
    const found = t.s.library.lookup('machine', t.s.machineId)
    const revision = found.state === 'found' ? found.item.revision : 0
    expectOk(
      await t.run(
        'library.machine.settings.import',
        { id: t.s.machineId, revision, text: '$110=1234', accept: ['$110'] },
        ui,
      ),
    )
    expect(expectOk(t.d.query('run.settings.check', byMachine, ui)).value).toMatchObject({
      settingsCheck: { matches: true, against: 'machine', differences: [] },
    })
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('a real run needs homing in this connection and passes the soft-limit check (M2)', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    expectOk(await serialOpen(t))
    await finalize(t)
    const start = async () => {
      const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
        jobId: string
      }
      return t.d.job(jobId).unwrap().result
    }
    // never assumed homed on connect
    let r = await start()
    expect(expectErrCode(r, 'run.state').toJSON().frames[0]?.data).toMatchObject({ homed: false })
    // unlocking is not homing
    expectOk(await t.run('run.machine.unlock', {}, ui))
    r = await start()
    expect(expectErrCode(r, 'run.state').toJSON().frames[0]?.data).toMatchObject({ homed: false })
    const { jobId } = expectOk(await t.run('run.machine.home', {}, ui)) as { jobId: string }
    expectOk(await t.d.job(jobId).unwrap().result)
    // G54 at the home position: the program leaves the travel, refused before a line is sent
    r = await start()
    expectErrCode(r, 'run.softLimit')
    expect(t.status().job).toBeUndefined()
    expectOk(await t.run('run.connection.close', {}, ui))
  })

  it('homing off on the controller ($22=0) refuses real runs', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings, homing: false } }),
    })
    const info = expectOk(await serialOpen(t)) as {
      settingsCheck: { matches: boolean; homingEnabled: boolean }
    }
    expect(info.settingsCheck).toMatchObject({ matches: false, homingEnabled: false })
    await finalize(t)
    const { jobId } = expectOk(await t.run('run.job.start', { planId: t.planId }, ui)) as {
      jobId: string
    }
    const r = await t.d.job(jobId).unwrap().result
    expect(r.unwrapErr().message).toContain('$22=0')
    expectOk(await t.run('run.connection.close', {}, ui))
  })
})

describe('run.settings.write (hardening DF233)', () => {
  const PATH = '/dev/cu.usbmodem1101'
  type Written = {
    results: { n: number; status: string; readBack?: number }[]
    settings?: Record<string, number>
    warnings: { n: number; kind: string }[]
    backup?: { savedAt: string }
    controllerSettings?: string
    positionUnverified?: true
  }
  const libraryItem = (t: Awaited<ReturnType<typeof setup>>) => {
    const f = t.s.library.lookup('machine', t.s.machineId)
    if (f.state !== 'found') throw new Error('no machine')
    return f.item
  }

  it('virtual: an agent writes and reads back; no backup, the library untouched; refusals', async () => {
    const t = await setup()
    const revision = libraryItem(t).revision
    expectOk(await t.open({ prepare: true }))
    const w = expectOk(
      await t.run('run.settings.write', {
        changes: [
          { n: 110, value: 4321 },
          { n: 23, value: 1 },
        ],
      }),
    ) as Written
    expect(w.results.map((r) => [r.n, r.status, r.readBack])).toEqual([
      [23, 'written', 1],
      [110, 'written', 4321],
    ])
    expect(w.warnings).toEqual([{ n: 23, kind: 'homeAgain' }])
    expect(w.backup).toBeUndefined()
    expect(w.positionUnverified).toBe(true)
    expect(libraryItem(t).revision).toBe(revision)
    // the connection follows the read-back: the query, the status's counter and the envelope
    const check = expectOk(t.d.query('run.settings.check', {}, agent)).value as {
      settings: Record<string, number>
    }
    expect(check.settings['110']).toBe(4321)
    expect(t.status()).toMatchObject({ settingsWrites: 1, positionUnverified: true })
    expect(t.status().envelope?.homingMask).toBe(1)
    // refusals before anything is written
    const bad = await t.run('run.settings.write', { changes: [{ n: 10, value: 0 }] })
    expectErrCode(bad, 'input.malformed')
    expect(bad.unwrapErr().issues[0]?.rule).toBe('statusReport')
    const same = await t.run('run.settings.write', { changes: [{ n: 110, value: 4321 }] })
    expect(same.unwrapErr().issues[0]?.rule).toBe('noChanges')
    // not while the machine moves
    expectOk(await t.run('run.machine.jog', { by: [-50, 0, 0], feed: 100 }))
    expect(await waitFor(() => t.status().state === 'Jog')).toBe(true)
    const moving = await t.run('run.settings.write', { changes: [{ n: 111, value: 999 }] })
    expectErrCode(moving, 'run.state')
    expect(moving.unwrapErr().issues[0]?.rule).toBe('notIdle')
    expectOk(await t.run('run.machine.jogCancel', {}))
  })

  it('serial: UI only; the $$ backed up first, the read-back kept as the snapshot; restore', async () => {
    const t = await setup({ serial: (settings) => ({ emulator: { settings } }) })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const before = libraryItem(t).controllerSettings.unwrap().settings
    const args = { changes: [{ n: 110, value: 4000 }] }
    expectErrCode(await t.run('run.settings.write', args), 'permission.denied')
    const w = expectOk(await t.run('run.settings.write', args, ui)) as Written
    expect(w.results).toMatchObject([{ n: 110, status: 'written', readBack: 4000 }])
    expect(w.controllerSettings).toBe('saved')
    const backups = libraryItem(t).controllerSettingsBackups.unwrap()
    expect(backups).toHaveLength(1)
    expect(backups[0]).toMatchObject({ reason: 'edit', port: PATH, savedAt: w.backup?.savedAt })
    expect(backups[0]?.settings).toEqual(before)
    expect(libraryItem(t).controllerSettings.unwrap()).toMatchObject({
      source: 'write',
      port: PATH,
    })
    expect(libraryItem(t).controllerSettings.unwrap().settings['110']).toBe(4000)
    // restore: the backup's value back, itself backed up first (newest first)
    const r = expectOk(
      await t.run(
        'run.settings.write',
        { changes: [{ n: 110, value: before['110']! }], reason: 'restore' },
        ui,
      ),
    ) as Written
    expect(r.results[0]?.status).toBe('written')
    const after = libraryItem(t).controllerSettingsBackups.unwrap()
    expect(after.map((b) => [b.reason, b.settings['110']])).toEqual([
      ['restore', 4000],
      ['edit', before['110']],
    ])
    expect(libraryItem(t).controllerSettings.unwrap().settings).toEqual(before)
  })

  it('serial without a library machine: refused before anything is written', async () => {
    const t = await setup({
      serial: (settings) => ({ emulator: { settings } }),
      // the connection's library machine unknown (a plan copy from no library machine)
      wrap: (c) =>
        new Proxy(c, {
          get: (target, p) => {
            if (p === 'libraryMachineId') return undefined
            const v: unknown = Reflect.get(target, p, target)
            return typeof v === 'function' ? (v as () => unknown).bind(target) : v
          },
        }) as MachineService,
    })
    expectOk(
      await t.run('run.connection.open', { target: 'serial', path: PATH, planId: t.planId }, ui),
    )
    const refused = await t.run('run.settings.write', { changes: [{ n: 110, value: 4000 }] }, ui)
    expectErrCode(refused, 'run.state')
    expect(refused.unwrapErr().issues[0]?.rule).toBe('noBackup')
    const check = expectOk(t.d.query('run.settings.check', {}, agent)).value as {
      settings: Record<string, number>
    }
    expect(check.settings['110']).not.toBe(4000)
  })
})
