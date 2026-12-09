// Run mode UI against the fake bridge: a project with a real plan (core plan fixture) and a
// scripted machine that answers the run commands and pushes statuses as main does.
// Doc: docs/conventions/ui.md#run-mode-safety-ui, #testing
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { libraryInput, machineValues } from '../../../../core/library/library.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { RecordEntry } from '../../../../core/run/operation-record'
import { runPlanHash } from '../../../../core/run/plan-hash'
import { resumePoints, resumeProgram, scanProgram } from '../../../../core/run/recovery'
import { prepareGcodeFile } from '../../../../core/run/gcode-file'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { CallReply } from '../../../../shared/preload-api'
import { DEFAULT_SETTINGS, type AppSettings } from '../../../../shared/settings'
import type { RememberedPort } from '../../../../shared/remembered-views'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { runStoreOf } from './run-store'
import { resumePoints as planResumePoints } from './plan-info'
import { setupFindings } from './PlanChecks'
import type { PlanWarning } from '../../../../core/plan/checks'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { Library } from '../../../../core/library/library'
import { createMemoryLibraryStorage } from '../../../../core/library/memory-storage'
import { expectNoAxeViolations, renderUi } from '../../test/render'

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })

/** The program `run.job.check` answers (DF129 RC3): two passes, the second entering on a ramp. */
const TWO_PASSES = [
  '(Pocket 1)',
  '(DFYOM TOOL CHANGE 1: Flat 6)',
  'M0',
  'G90 G94 G17 G21',
  'G54',
  'M3 S18000',
  'G4 P3',
  'G0 Z5',
  'G0 X10 Y10',
  'G1 Z-1 F150',
  'G1 X20 F600',
  'G1 Y20',
  'G0 Z5',
  'G0 X10 Y10',
  'G1 X12 Z-1.5 F300',
  'G1 X14 Z-2',
  'G1 X20',
  'G1 Y20',
  'G0 Z5',
  'M5',
]

interface Machine {
  status: RunStatus
  push(patch: Partial<RunStatus>): void
  progress: { done: number; total: number; label: string }
  outcome: { ok: true; value: unknown } | { ok: false; error: AppErrorData } | undefined
  /** `softLimit` findings `run.job.check` answers (DF46). */
  findings: { rule: string; params: Record<string, number | string> }[]
  /** DF129 RC3: a file's prepared lines, for `run.job.check { file, fromLine }`. */
  fileLines?: readonly string[]
  /** DF248: the plan operations the check's program names, one operation start each (line 10 on). */
  placeOps?: readonly string[]
}

/** Answers the run commands like main and the virtual machine would, and pushes statuses. */
function scriptMachine(bridge: FakeBridge): Machine {
  const m: Machine = {
    status: closedStatus(),
    push(patch) {
      m.status = { ...m.status, ...patch }
      act(() => bridge.emitRunStatus(m.status))
    },
    progress: { done: 0, total: 20, label: 'facing1 · tool 1: Flat 6' },
    outcome: undefined,
    findings: [],
  }
  const job = (phase: NonNullable<RunStatus['job']>['phase'], extra = {}) => ({
    job: {
      jobId: 'run-1',
      phase,
      line: m.progress.done + 1,
      startedAt: '2026-11-20T10:00:00Z',
      elapsedSeconds: 65,
      ...extra,
    },
  })
  bridge.handle('run.status.get', () => ok(m.status))
  bridge.handle('run.connection.open', (a) => {
    const { timeScale } = a as { timeScale: number | 'max' }
    queueMicrotask(() =>
      m.push({ connection: { state: 'open', target: 'virtual', timeScale }, state: 'Alarm' }),
    )
    return ok({})
  })
  bridge.handle('run.connection.close', () => {
    queueMicrotask(() => m.push(closedStatus()))
    return ok({})
  })
  bridge.handle('run.machine.home', () => {
    queueMicrotask(() => m.push({ state: 'Idle', homed: true, mpos: [-1, -1, -1] }))
    return ok({ jobId: 'home-1' })
  })
  bridge.handle('job.wait', () => ok({ state: 'finished', outcome: { ok: true, value: {} } }))
  bridge.handle('run.machine.jog', () => ok({}))
  bridge.handle('run.machine.jogCancel', () => ok({}))
  bridge.handle('run.machine.unlock', () => ok({}))
  bridge.handle('run.workZero.set', () => {
    queueMicrotask(() => m.push({ workZero: m.status.mpos, wpos: [0, 0, 0] }))
    return ok({ workZero: m.status.mpos })
  })
  bridge.handle('run.job.start', () => {
    queueMicrotask(() => m.push({ state: 'Run', ...job('streaming') }))
    return ok({ jobId: 'run-1' })
  })
  bridge.handle('job.get', () =>
    ok(
      m.outcome
        ? { state: 'finished', progress: m.progress, outcome: m.outcome }
        : { state: 'running', progress: m.progress },
    ),
  )
  bridge.handle('job.pause', () => {
    queueMicrotask(() => m.push({ state: 'Hold:0', ...job('held') }))
    return ok({})
  })
  bridge.handle('job.resume', () => {
    queueMicrotask(() => m.push({ state: 'Run', ...job('streaming') }))
    return ok({})
  })
  bridge.handle('job.abort', () => ok({}))
  bridge.handle('run.job.continue', () => ok({}))
  // DF129 RC3: the program and the start's preview, from core on a small two-pass program
  bridge.handle('run.job.check', (a) => {
    const { fromLine, program, file } = a as {
      fromLine?: number
      program?: boolean
      file?: string
    }
    const lines = file !== undefined && m.fileLines !== undefined ? m.fileLines : TWO_PASSES
    const points =
      m.placeOps === undefined
        ? resumePoints(scanProgram(lines))
        : m.placeOps.map((id, i) => ({
            line: 10 + i,
            kind: 'operation' as const,
            label: id,
            planOperationId: id,
          }))
    const resumed =
      fromLine === undefined
        ? undefined
        : resumeProgram({ lines, sections: [] }, fromLine, {
            topZ: -1,
            spinUpSeconds: 3,
            spindleControl: 'gcode',
          }).unwrap()
    return ok({
      setupId: 's',
      findings: m.findings,
      ...(program === true
        ? { program: { lines, sections: [{ fromLine: 1, label: 'Pocket 1' }], points } }
        : {}),
      ...(resumed === undefined
        ? {}
        : {
            resume: {
              fromLine: resumed.fromLine,
              programHash: 'hash-1',
              leadIn: resumed.leadIn,
              findings: resumed.findings,
              before: points.filter((p) => p.line <= resumed.fromLine).at(-1)?.line,
              after: points.find((p) => p.line > resumed.fromLine)?.line,
            },
          }),
    })
  })
  bridge.handle('run.machine.reset', () => ok({}))
  bridge.handle('run.machine.probeZ', () => ok({ jobId: 'probe-1' }))
  bridge.handle('run.override.set', () => ok({}))
  // DF78: the alignment step as main keeps it (the pointer arrives at once)
  bridge.handle('run.align.goto', (a) => {
    const { planId, setupId, to } = a as { planId: string; setupId: string; to: string }
    const step = m.status.alignment ?? {
      planId,
      setupId,
      entries: [
        { id: 'zero', name: 'Work zero', target: [0, 0] as [number, number], ticked: false },
        {
          id: 'al1',
          name: 'Back right',
          target: [80, 50] as [number, number],
          ticked: false,
          // Q108: a side mark's entry checks one axis
          oneAxis: 'y' as const,
        },
      ],
      confirmed: false,
      skipped: [],
      zeroAt: [m.status.workZero[0], m.status.workZero[1]] as [number, number],
    }
    const i = step.entries.findIndex((e) => e.id === step.current)
    const entry =
      to === 'next'
        ? step.entries[(i + 1) % step.entries.length]!
        : step.entries.find((e) => e.id === to)!
    queueMicrotask(() =>
      m.push({
        alignment: { ...step, current: entry.id },
        wpos: [entry.target[0], entry.target[1], 5],
      }),
    )
    return ok({ current: entry.id, target: entry.target })
  })
  bridge.handle('run.align.tick', (a) => {
    const c = a as { entry?: string; ticked?: boolean; confirm?: true; skipUnticked?: true }
    const step = m.status.alignment!
    const entries = step.entries.map((e) =>
      e.id === c.entry ? { ...e, ticked: c.ticked ?? true } : e,
    )
    const next = {
      ...step,
      entries,
      confirmed: c.confirm === true,
      skipped: c.confirm === true ? entries.filter((e) => !e.ticked).map((e) => e.id) : [],
    }
    queueMicrotask(() => m.push({ alignment: next }))
    return ok(next)
  })
  return Object.assign(m, { job })
}

async function renderRun(
  opts: {
    bottom?: boolean
    /** DF208: the bottom setup cut with Flat 4 (the top starts with Flat 6). */
    bottomTool?: boolean
    plate?: string
    /** DF172 TS2: a tool setter spot (machine X/Y) on the library machine, with the plate. */
    toolSetter?: { readonly x: string; readonly y: string }
    /** Hardening DF172: an offset 3D probe on the Z carriage (machine `probe.carriage3d`). */
    carriage3d?: boolean
    points?: boolean
    /** DF135 Q199: every top-level operation marked already cut; the plan in this status. */
    allCut?: 'draft' | 'settledDesign'
    /** DF140: the app settings the window starts with (a restart). */
    settings?: (machineId: string) => Partial<AppSettings>
    /** DF363: the library machine's last serial port (app state, an earlier launch). */
    lastPort?: RememberedPort
  } = {},
) {
  const s = await planSetup()
  // a touch plate on the library machine, copied into the plan (M4)
  if (opts.plate !== undefined)
    await s.run('library.machine.update', {
      id: s.machineId,
      revision: 1,
      values: {
        ...libraryInput(machineValues()),
        probePlateThickness: opts.plate,
        ...(opts.toolSetter === undefined
          ? {}
          : { toolSetter: opts.toolSetter, probePlateSize: '30' }),
        ...(opts.carriage3d === true ? { probe: { kind: 'zPlate', carriage3d: true } } : {}),
      },
    })
  // a bottom facing too: setups Bottom, Top (task E2)
  if (opts.bottom === true)
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  if (opts.allCut !== undefined)
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: s
        .part()
        .operations.filter((o) => o.featureId === undefined)
        .map((o) => o.id),
    })
  const planId = await s.create(
    opts.plate === undefined ? {} : { machineLibraryItemId: s.machineId },
  )
  if (opts.allCut === 'settledDesign')
    await s.run('plan.status.set', { planId, status: 'settledDesign' })
  if (opts.bottomTool === true)
    for (const op of s.plan(planId).setups[0]!.operations)
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: op.id,
        toolLibraryItemId: s.tools.flat4,
      })
  // DF78: an alignment point on the last setup
  if (opts.points === true)
    await s.run('plan.alignment.set', {
      planId,
      setupId: s.plan(planId).setups.at(-1)!.id,
      points: [{ name: 'Back right', source: { corner: 'top back right' } }],
    })
  const bridge = createFakeBridge({ ...DEFAULT_SETTINGS, ...opts.settings?.(s.machineId) })
  bridge.bind(s.d)
  if (opts.lastPort !== undefined) bridge.machinePorts.set(s.machineId, opts.lastPort)
  const machine = scriptMachine(bridge) as Machine & {
    job: (phase: NonNullable<RunStatus['job']>['phase'], extra?: object) => Partial<RunStatus>
  }
  const shell = createShell(bridge)
  shell.ui.getState().setMode('run')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const dock = () => screen.getByRole('region', { name: 'Dock' })
  await within(nav()).findByRole('button', { name: 'Connect' })
  // a serial port is the default (DF101); these tests run the virtual machine unless they choose
  await r.user.click(within(nav()).getByRole('radio', { name: 'Simulation' }))
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  return { ...r, bridge, shell, machine, nav, dock, callsOf, plan: () => s.plan(planId), s }
}

const machineGroup = () => screen.queryByRole('group', { name: 'Machine' })

/** DF228 RL4: the text behind a plain (i) (its description). */
function infoText(info: HTMLElement): string {
  const id = info.getAttribute('aria-describedby') ?? ''
  return document.getElementById(id)?.textContent ?? ''
}

/**
 * DF215: a click on a tab. Radix selects on `mousedown`; in jsdom the panel group's resize-handle
 * hit test (zero-size rects) prevents the `pointerdown`, so user-event sends no `mousedown`.
 */
const selectTab = (tab: HTMLElement) => fireEvent.mouseDown(tab, { button: 0 })

/** DF228 RL8: selects the dock's Machine settings tab; its panel. */
function openSettings(t: Awaited<ReturnType<typeof renderRun>>) {
  selectTab(within(t.dock()).getByRole('tab', { name: 'Machine settings' }))
  return within(within(t.dock()).getByRole('tabpanel', { name: 'Machine settings' }))
}

/**
 * Types into a field in the dock. As for `selectTab`, the hit test prevents user-event's
 * `pointerdown` there, so its click would not move the focus: focus first, then type.
 */
async function typeIn(t: Awaited<ReturnType<typeof renderRun>>, el: HTMLElement, text: string) {
  act(() => el.focus())
  await t.user.type(el, text, { skipClick: true })
}

/** Presses Tab until `target` has the focus (the dialog traps it, so Tab wraps); fails if never. */
async function tabTo(t: Awaited<ReturnType<typeof renderRun>>, target: HTMLElement) {
  // DF228 RL3: the navigator now starts with the plan's operations (more Tab stops before the dialog)
  // DF292: and Start run? lists the plan checks of the setup
  for (let i = 0; i < 160 && document.activeElement !== target; i++) await t.user.tab()
  expect(target).toHaveFocus()
}

async function connectAndHome(t: Awaited<ReturnType<typeof renderRun>>) {
  await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
  await screen.findByRole('group', { name: 'Machine' })
  await t.user.click(within(t.nav()).getByRole('button', { name: 'Home' }))
  await within(machineGroup()!).findByText('Idle')
}

/** DF143: the probe check: the input reads touching, then open (the plate touched to the bit). */
function touchProbe(t: { machine: Machine }) {
  t.machine.push({ pins: 'P' })
  t.machine.push({ pins: '' })
}

describe('Run mode', () => {
  it('says once why the disconnected controls are disabled, and each control points at it', async () => {
    const t = await renderRun()
    // DF228 RL4: on screen a short chip; the sentence is the (i)'s and the description
    expect(within(t.nav()).getByRole('status', { name: 'Status' })).toHaveTextContent(
      'Not connected',
    )
    expect(within(t.nav()).getByTestId('reason-info')).toHaveAccessibleDescription(
      'Connect to a machine first.',
    )
    for (const name of ['Home', 'Jog X+']) {
      const button = within(t.nav()).getByRole('button', { name })
      expect(button).toBeDisabled()
      expect(button).toHaveAccessibleDescription(/Connect to a machine first\.$/)
      const ids = button.getAttribute('aria-describedby')!.split(' ')
      // described by the reason chip's hidden sentence
      expect(ids.some((id) => t.nav().querySelector(`[data-run-reason] > [id="${id}"]`))).toBe(true)
    }
    // DF88: no "Zero X Y Z"; the per-axis zero buttons are in the Position table
    expect(within(t.nav()).queryByRole('button', { name: /^Zero / })).toBeNull()
    // DF215: Probing is the tool panels' first tab
    expect(within(t.dock()).getByRole('tab', { name: 'Probing' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('DF228 RL4: compact homing: a header chip and (i), one row of buttons; readiness chips', async () => {
    const t = await renderRun()
    const homing = t.nav().querySelector<HTMLElement>('[data-run-homing]')!
    const h = within(homing)
    // the header: title, chip, (i) (a Tab stop named "About Homing")
    const info = h.getByRole('button', { name: 'About Homing' })
    expect(info).toHaveAttribute('tabindex', '0')
    expect(infoText(info)).toMatch(/^Home \(\$H\) finds machine zero at each limit switch/)
    // one row: Home, Unlock, Go to work zero, each disabled with its reason as the description
    for (const name of ['Home', 'Go to work zero']) {
      expect(h.getByRole('button', { name })).toBeDisabled()
      expect(h.getByRole('button', { name })).toHaveAccessibleDescription(
        /Connect to a machine first\./,
      )
    }
    // no sentence on screen in the section: the go-to hint is a tooltip
    expect(h.queryByText(/Rises to the safe height/)).toBeNull()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    const ready = inspector.getByRole('list', { name: 'Ready to run' })
    expect(
      within(ready)
        .getAllByRole('listitem')
        .map((li) => li.dataset['done']),
    ).toEqual([undefined, undefined, undefined])
    await connectAndHome(t)
    expect(h.getByText('Homed')).toBeVisible()
    expect(
      within(inspector.getByRole('list', { name: 'Ready to run' }))
        .getAllByRole('listitem')
        .map((li) => li.dataset['done']),
    ).toEqual(['true', 'true', undefined])
    await expectNoAxeViolations(t.container)
  })

  it('DF228 RL2: the tool panels are dock tabs (Probing first); the navigator keeps no tab strip; arrow keys, remembered', async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    const dock = within(t.dock())
    // the navigator: no tab strip, no "More tabs"; the jog pad its last control
    expect(nav.queryByRole('tablist')).toBeNull()
    expect(nav.queryByRole('button', { name: 'More tabs' })).toBeNull()
    const jog = nav.getByRole('button', { name: 'Jog X+' })
    const navHtml = t.nav().innerHTML
    const list = dock.getByRole('tablist', { name: 'Dock tabs' })
    expect(
      within(list)
        .getAllByRole('tab')
        .map((x) => x.textContent),
    ).toEqual(['Probing', 'Calibration', 'Spindle', 'Quick cuts', 'gCode', 'Machine settings'])
    // Probing: everything probing; the spindle hidden
    const probing = dock.getByRole('tabpanel', { name: 'Probing' })
    expect(within(probing).getByRole('button', { name: 'Set X/Y zero…' })).toBeInTheDocument()
    expect(within(probing).getByRole('button', { name: 'Map stock surface…' })).toBeInTheDocument()
    expect(dock.queryByRole('button', { name: 'Start spindle' })).toBeNull()
    // arrow keys move between the tabs (a proper tablist)
    dock.getByRole('tab', { name: 'Probing' }).focus()
    await t.user.keyboard('{ArrowRight}')
    // Calibration: the work area, homing repeatability and the calibration cut, disabled until
    // connected, described by the tab's own reason chip ("Connect to a machine first.")
    expect(dock.getByRole('tab', { name: 'Calibration' })).toHaveAttribute('aria-selected', 'true')
    const calibration = within(dock.getByRole('tabpanel', { name: 'Calibration' }))
    for (const name of ['Work area…', 'Test homing repeatability…', 'Calibration cut…']) {
      const button = calibration.getByRole('button', { name })
      expect(button).toBeDisabled()
      expect(button).toHaveAccessibleDescription('Connect to a machine first.')
      const ids = button.getAttribute('aria-describedby')!.split(' ')
      expect(ids.some((id) => t.dock().querySelector(`[data-run-reason] > [id="${id}"]`))).toBe(
        true,
      )
    }
    expect(calibration.getByText('Not connected')).toBeVisible()
    await t.user.keyboard('{ArrowRight}')
    const spindleTab = dock.getByRole('tab', { name: 'Spindle' })
    expect(spindleTab).toHaveFocus()
    expect(spindleTab).toHaveAttribute('aria-selected', 'true')
    const spindle = dock.getByRole('tabpanel', { name: 'Spindle' })
    expect(within(spindle).getByRole('button', { name: 'Start spindle' })).toBeInTheDocument()
    expect(dock.queryByRole('button', { name: 'Set X/Y zero…' })).toBeNull()
    // remembered as UI state in the app settings (the dock's layout), not in the project
    const last = t.bridge.settingsPatches.at(-1) as Pick<AppSettings, 'dockLayouts'>
    expect(last.dockLayouts['run.narrow']?.panes[0]?.selected).toBe('spindle')
    // the jog pad never moves: the navigator is the same while the dock's tab changes
    expect(nav.getByRole('button', { name: 'Jog X+' })).toBe(jog)
    expect(t.nav().innerHTML).toBe(navHtml)
    await t.user.keyboard('{Home}')
    expect(dock.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
    await expectNoAxeViolations()
  })

  it('DF215/DF216: the Spindle tab: the expected tool in bold with its planned speed, presets, the dot while it turns', async () => {
    const t = await renderRun()
    const dock = within(t.dock())
    selectTab(dock.getByRole('tab', { name: 'Spindle' }))
    const panel = within(dock.getByRole('tabpanel', { name: 'Spindle' }))
    // the setup's first tool and its preset's speed (Flat 6, Alu finish 18000 rpm)
    const tool = t.dock().querySelector('[data-planned-tool]')!
    expect(tool).toHaveTextContent('Tool Flat 6 · planned 18000 rpm')
    expect(tool.querySelector('strong')).toHaveTextContent('Flat 6')
    // DF345: the expected tool's planned speed, not the range's middle
    const slider = panel.getByRole('slider', { name: 'Spindle speed' })
    expect(slider).toHaveAttribute('aria-valuetext', '18000 rpm')
    // presets at 25/50/75/100 % of the range's top; the chosen one pressed
    const presets = within(panel.getByRole('group', { name: 'Speed presets' }))
    expect(presets.getAllByRole('button').map((b) => b.textContent)).toEqual([
      '6000',
      '12000',
      '18000',
      '24000',
    ])
    expect(presets.getByRole('button', { name: '18000 rpm' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(panel.getByRole('button', { name: 'Use 18000 rpm' })).toBeDisabled()
    await t.user.click(presets.getByRole('button', { name: '6000 rpm' }))
    expect(slider).toHaveAttribute('aria-valuetext', '6000 rpm')
    // "Use 18000 rpm": the planned speed
    await t.user.click(panel.getByRole('button', { name: 'Use 18000 rpm' }))
    expect(slider).toHaveAttribute('aria-valuetext', '18000 rpm')
    expect(panel.getByRole('button', { name: 'Use 18000 rpm' })).toBeDisabled()
    // off: a preset only chooses the speed Start uses (nothing sent)
    expect(t.callsOf('run.machine.spindle')).toEqual([])
    // the Probing tab shows the spindle turning behind it
    await connectAndHome(t)
    selectTab(dock.getByRole('tab', { name: 'Probing' }))
    t.machine.push({ spindle: 18000, spindleDirection: 'cw' })
    expect(await dock.findByRole('tab', { name: 'Spindle, on' })).toBeInTheDocument()
    t.machine.push({ spindle: 0 })
    expect(await dock.findByRole('tab', { name: 'Spindle' })).toBeInTheDocument()
    // DF216: the Run group names the expected tool in bold
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const line = inspector.querySelector('[data-expected-tool]')!
    expect(line).toHaveTextContent('Expected tool Flat 6 (T1)')
    expect(line.querySelector('strong')).toHaveTextContent('Flat 6')
    await expectNoAxeViolations()
  })

  it('connects to the virtual machine; the badge, chip and Stop then show in every mode', async () => {
    const t = await renderRun()
    expect(machineGroup()).toBeNull()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', planId: expect.any(String), timeScale: 1 },
    ])
    const group = await screen.findByRole('group', { name: 'Machine' })
    // DF46: GRBL's start-up lock is "Needs homing", not a red alarm; Home is the primary action
    expect(within(group).getByText('Needs homing')).toHaveAttribute('data-state', 'needsHoming')
    expect(within(t.nav()).getByRole('button', { name: 'Home' })).toHaveAttribute(
      'data-variant',
      'primary',
    )
    expect(within(group).getByText('Simulation · 1×')).toBeInTheDocument()
    for (const mode of ['Design', 'Plan', 'Run']) {
      await t.user.click(screen.getByRole('radio', { name: mode }))
      expect(within(machineGroup()!).getByRole('button', { name: 'Stop' })).toBeVisible()
    }
    // in Alarm, jog and work zero say why they are disabled
    expect(within(t.nav()).getByRole('button', { name: 'Jog X+' })).toBeDisabled()
    expect(within(t.nav()).getAllByText('Home the machine first.').length).toBeGreaterThan(0)
    // hardening DF244: no probe input group on the Probing tab (the Inputs line shows the pin)
    expect(within(t.dock()).queryByRole('group', { name: 'Probe input' })).toBeNull()
    expect(within(t.dock()).queryByText('Touch plate to bit')).toBeNull()
    await expectNoAxeViolations()
  })

  it('says "Not homed" once, in the Homing header; gated controls give the reason (DF238)', async () => {
    const t = await renderRun({ plate: '10' })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    const homing = t.nav().querySelector<HTMLElement>('[data-run-homing]')!
    const once = () => {
      const all = screen.getAllByText('Not homed', { exact: true })
      expect(all).toHaveLength(1)
      expect(homing).toContainElement(all[0]!)
    }
    for (const state of ['Alarm', 'Idle'] as const) {
      // GRBL's start-up lock, then after Unlock: idle, still not homed
      if (state === 'Idle') t.machine.push({ state: 'Idle', homed: false })
      await waitFor(() => once())
      // DF344: the navigator's reason line says nothing more (the badge and the Homing header
      // say it); the gated controls keep the sentence as their description
      const reason = within(t.nav().querySelector<HTMLElement>('[data-run-reason]')!)
      expect(reason.queryByText('Home first')).toBeNull()
      // DF344: no "Needs homing" panel at the navigator's end either
      expect(within(t.nav()).queryByRole('region', { name: 'Needs homing' })).toBeNull()
      // Position: no chip; its numbers' description says it
      expect(within(inspector).queryByText('Not homed', { exact: true })).toBeNull()
      expect(
        within(inspector).getByRole('table', { name: 'Position' }),
      ).toHaveAccessibleDescription('Not homed: positions count from power-up.')
      // Start run: disabled with the reason as its description; the readiness chips say it
      const start = within(inspector).getByRole('button', { name: 'Start run' })
      expect(start).toBeDisabled()
      expect(start).toHaveAccessibleDescription('Home the machine first.')
      expect(within(inspector).queryByText('Home first')).toBeNull()
    }
    // in the lock, jog and work zero are disabled with the reason
    t.machine.push({ state: 'Alarm', homed: false })
    await waitFor(() =>
      expect(within(t.nav()).getByRole('button', { name: 'Jog X+' })).toBeDisabled(),
    )
    expect(within(t.nav()).getByRole('button', { name: 'Jog X+' })).toHaveAccessibleDescription(
      /Home the machine first\.$/,
    )
    const dro = within(inspector).getByRole('table', { name: 'Position' })
    expect(within(dro).getByRole('button', { name: 'Set X zero' })).toHaveAccessibleDescription(
      'Home the machine first.',
    )
    once()
    // the Machine settings tab's position gates: a neutral hint, the sentence described
    const settings = openSettings(t)
    const use = settings.getByRole('button', { name: 'Use current position' })
    expect(use).toBeDisabled()
    expect(use).toHaveAccessibleDescription(
      'Home the machine first: the tool setter is a machine position.',
    )
    once()
    await expectNoAxeViolations()
  })

  it('the position reads unknown until homed (DF46)', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const dro = within(inspector).getByRole('table', { name: 'Position' })
    const cell = (name: string) => within(dro).getByRole('cell', { name })
    expect(cell('Machine position X')).toHaveTextContent('—')
    expect(dro).toHaveAccessibleDescription('Position unknown until homed.')
    // "Connect … first" is never a visible sentence (DF228 RL4): the navigator's chip says "Not
    // connected" once (and RL2: the dock's tab its own chip); the readiness chips say what a run
    // needs; the idle hint describes Start run
    expect(within(t.nav()).getAllByText('Not connected')).toHaveLength(1)
    const shownChips = within(t.dock())
      .getAllByText('Not connected')
      .filter((e) => e.closest('[role="tabpanel"]')?.hasAttribute('hidden') === false)
    expect(shownChips).toHaveLength(1)
    expect(within(inspector).getByRole('list', { name: 'Ready to run' })).toHaveTextContent(
      /Connected.*to do.*Homed.*to do.*Work zero.*to do/,
    )
    expect(within(dro).getByRole('button', { name: 'Set X zero' })).toHaveAccessibleDescription(
      'Connect to a machine first.',
    )
    expect(
      within(inspector).getByRole('button', { name: 'Start run' }),
    ).toHaveAccessibleDescription(/^No run yet/)
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ mpos: [-400, -400, -50] })
    // DF173 G3: connected and not homed, GRBL's numbers, muted, counted from power-up
    expect(cell('Machine position X')).toHaveTextContent('-400.000')
    expect(dro).toHaveAttribute('data-known', 'false')
    expect(dro).toHaveAccessibleDescription('Not homed: positions count from power-up.')
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    expect(cell('Machine position X')).toHaveTextContent('-1.000')
    expect(dro).not.toHaveAccessibleDescription()
    await expectNoAxeViolations()
  })

  it('homes, jogs by the chosen step and sets the work zero', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    expect(within(t.nav()).getByText('Homed')).toBeInTheDocument()
    await t.user.click(within(t.nav()).getByRole('radio', { name: '100 mm' }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X−' }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog Z+' }))
    // DF88: the jog feed (2000 mm/min) on every axis (a plan without a machine: no Z cap)
    expect(t.callsOf('run.machine.jog')).toEqual([
      { by: [-100, 0, 0], feed: 2000 },
      { by: [0, 0, 100], feed: 2000 },
    ])
    // DF88: the zero buttons in the Position table, one axis each
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const dro = screen.getByRole('table', { name: 'Position' })
    for (const axis of ['X', 'Y', 'Z'])
      await t.user.click(within(dro).getByRole('button', { name: `Set ${axis} zero` }))
    expect(t.callsOf('run.workZero.set')).toEqual([
      { axes: ['x'] },
      { axes: ['y'] },
      { axes: ['z'] },
    ])
    await expectNoAxeViolations()
  })

  it('remembers the jog feed per machine and jogs at it; Z at most its max (DF88)', async () => {
    // the plan's machine comes from the library (machine fixture: X/Y 5000, Z 1000 mm/min)
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    const slider = within(t.nav()).getByRole('slider', { name: 'Jog feed' })
    expect(slider).toHaveAttribute('aria-valuemax', '5000')
    slider.focus()
    await t.user.keyboard('{ArrowRight}{ArrowRight}')
    expect(slider).toHaveAttribute('aria-valuetext', '2200 mm/min')
    const patch = t.bridge.settingsPatches.at(-1) as { jogFeed?: Record<string, number> }
    expect(Object.values(patch.jogFeed ?? {})).toEqual([2200])
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog Y+' }))
    expect(t.callsOf('run.machine.jog').at(-1)).toEqual({ by: [0, 10, 0], feed: 2200 })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog Z−' }))
    expect(t.callsOf('run.machine.jog').at(-1)).toEqual({ by: [0, 0, -10], feed: 1000 })
  })

  it('v0.5 RV1: while the spindle turns the jog uses the cutting jog feed (600 mm/min, remembered); Home waits', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    expect(within(t.nav()).getByRole('slider', { name: 'Jog feed' })).toHaveAttribute(
      'aria-valuetext',
      '2000 mm/min',
    )
    t.machine.push({ spindle: 12000, spindleDirection: 'cw' })
    const cutting = within(t.nav()).getByRole('slider', { name: 'Cutting jog feed' })
    expect(cutting).toHaveAttribute('aria-valuetext', '600 mm/min')
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    expect(t.callsOf('run.machine.jog').at(-1)).toEqual({ by: [10, 0, 0], feed: 600 })
    cutting.focus()
    await t.user.keyboard('{ArrowLeft}')
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ cuttingJogFeed: { [t.s.machineId]: 500 } })
    // the DRO's spindle value in the accent; Home refused with the reason
    expect(within(t.nav()).getByRole('button', { name: 'Home' })).toBeDisabled()
    // off: the jog feed again
    t.machine.push({ spindle: 0 })
    expect(within(t.nav()).getByRole('slider', { name: 'Jog feed' })).toHaveAttribute(
      'aria-valuetext',
      '2000 mm/min',
    )
  })

  it('DF169: Machine settings › Tool change sets the tool-change Z (machine) and saves it', async () => {
    const t = await renderRun({ plate: '10' })
    const inspector = openSettings(t)
    expect(inspector.getByText('Tool change')).toBeInTheDocument()
    const group = inspector
    const z = group.getByRole('combobox', { name: 'Tool-change Z (machine)' })
    expect(z).toHaveValue('')
    expect(group.getByRole('combobox', { name: 'Tool-change X (machine)' })).toBeInTheDocument()
    expect(group.getByRole('combobox', { name: 'Tool-change Y (machine)' })).toBeInTheDocument()
    await typeIn(t, z, '-5{Enter}')
    await t.user.click(inspector.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(t.callsOf('library.machine.update')).toHaveLength(1))
    const update = t.callsOf('library.machine.update')[0] as { values: { toolChange?: object } }
    expect(update.values.toolChange).toEqual({ z: '-5' })
    await expectNoAxeViolations()
  })

  it('v0.5 RV2: Machine settings edits the library machine (Save, Revert) and shows the controller $$', async () => {
    const t = await renderRun({ plate: '10' })
    // DF228 RL8: the dock's last tab, not a group in the inspector
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const side = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(side.queryByRole('region', { name: 'Machine settings' })).toBeNull()
    expect(side.queryByRole('button', { name: 'Machine settings' })).toBeNull()
    expect(within(t.dock()).getAllByRole('tab').at(-1)).toHaveTextContent('Machine settings')
    const inspector = openSettings(t)
    // the bar: the library machine, Revert and Save (disabled without a draft)
    const bar = within(
      screen
        .getByRole('tabpanel', { name: 'Machine settings' })
        .querySelector('[data-settings-bar]')!,
    )
    expect(bar.getByText('Library machine')).toBeInTheDocument()
    expect(bar.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(bar.getByRole('button', { name: 'Revert' })).toBeDisabled()
    // the sub-groups are the tab's own groups (h3), in the doc's order
    expect(inspector.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Probe',
      'Travel',
      // DF198 BH7: the bed's holes after Travel (collapsed, its summary in the heading)
      'Bed holes· None',
      'Homing and limits',
      'Tool change',
      'Tool setter',
      'Max rate',
      'Spindle',
    ])
    const plate = inspector.getByRole('combobox', { name: 'Touch plate thickness' })
    expect(plate).toHaveValue('10')
    // DF228: the label on screen, the plan-copy sentence behind its (i)
    expect(
      inspector.getByRole('button', { name: 'About Library machine' }),
    ).toHaveAccessibleDescription(/plan uses its own copy/)
    // a draft: Unsaved, Revert drops it
    await t.user.clear(plate)
    await typeIn(t, plate, '12{Enter}')
    expect(bar.getByText('Unsaved')).toBeInTheDocument()
    await t.user.click(inspector.getByRole('button', { name: 'Revert' }))
    expect(inspector.getByRole('combobox', { name: 'Touch plate thickness' })).toHaveValue('10')
    expect(inspector.queryByText('Unsaved')).toBeNull()
    // Save: one library.machine.update; Probe Z then uses the library machine's plate
    const again = inspector.getByRole('combobox', { name: 'Touch plate thickness' })
    await t.user.clear(again)
    await typeIn(t, again, '12{Enter}')
    await t.user.click(inspector.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(inspector.queryByText('Unsaved')).toBeNull())
    const update = t.callsOf('library.machine.update').at(-1) as {
      id: string
      values: { probePlateThickness?: string }
    }
    expect(update.id).toBe(t.s.machineId)
    expect(update.values.probePlateThickness).toBe('12')
    // main's library broadcast (the fake bridge does not send it by itself)
    act(() =>
      t.bridge.emitLibraryChange({
        kind: 'machine',
        id: t.s.machineId,
        change: 'updated',
        revision: 3,
      }),
    )
    expect(await within(t.dock()).findByText(/Touch plate 12\.000 mm/)).toBeInTheDocument()
    await expectNoAxeViolations()

    // connected: the controller's $$ read-only, a difference with its line to copy
    t.bridge.handle('run.settings.check', () =>
      ok({
        settings: { '20': 1, '22': 1, '110': 4000, '111': 5000, '999': 3 },
        // DF174: the developer's controller's $I
        controller: {
          version: '1.1f.20250929',
          options: { letters: 'VMZHL', blocks: 35, rx: 254 },
        },
      }),
    )
    await connectAndHome(t)
    const table = within(await inspector.findByRole('table', { name: 'Controller settings' }))
    expect(table.getByRole('rowheader', { name: /\$110 X max rate/ })).toBeInTheDocument()
    // DF229 HL2: each GRBL setting with its name and an (i) holding its help tip (no sentence on
    // screen); a fork's own without
    const row110 = table.getByRole('rowheader', { name: /\$110/ })
    expect(row110).toHaveTextContent(/^\$110.*X max rate$/)
    expect(row110.querySelector('[data-setting-description]')).toBeNull()
    expect(
      within(row110).getByRole('button', { name: 'About $110 X max rate' }),
    ).toHaveAccessibleDescription(/Max X rate, also for G0 rapids\..*GRBL setting 110\./)
    for (const r of table.getAllByRole('rowheader').filter((h) => /\$\d+ \S/.test(h.textContent)))
      expect(within(r).getByRole('button', { name: /^About \$\d+ / })).toBeInTheDocument()
    expect(table.getByRole('rowheader', { name: /\$999/ }).textContent).toBe('$999 ')
    // DF174: the controller info: firmware, build options by name, buffers, the forced origin
    const info = within(inspector.getByRole('region', { name: 'Controller' }))
    expect(info.getByText('Grbl 1.1f.20250929')).toBeInTheDocument()
    expect(info.getByText(/Z Homing force origin/)).toBeInTheDocument()
    expect(info.getByText(/L Homing lock at power-up disabled/)).toBeInTheDocument()
    expect(info.getByText('planner 35 blocks · RX buffer 254 bytes')).toBeInTheDocument()
    expect(info.getByText(/Machine 0 is the homed position/)).toBeInTheDocument()
    const differs = table.getByRole('row', { name: /\$110/ })
    expect(differs).toHaveAttribute('data-differs')
    // DF233: the controller's value is a field (with its unit)
    expect(within(differs).getByRole('textbox', { name: '$110 X max rate' })).toHaveValue('4000')
    expect(differs).toHaveTextContent('mm/min')
    expect(differs).toHaveTextContent('5000 mm/min')
    expect(table.getByRole('row', { name: /\$111/ })).not.toHaveAttribute('data-differs')
    expect(table.getByRole('row', { name: /\$999/ })).toHaveTextContent('—')
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await t.user.click(table.getByRole('button', { name: 'Copy $110=5000' }))
    expect(write).toHaveBeenCalledWith('$110=5000')
    write.mockRestore()
    await expectNoAxeViolations()
  })

  it('DF233: edits controller settings: pending list, invalid labels, confirm old → new, results', async () => {
    const t = await renderRun({ plate: '10' })
    const panel = openSettings(t)
    let settings: Record<string, number> = { '10': 1, '20': 1, '22': 1, '110': 4000, '111': 5000 }
    t.bridge.handle('run.settings.check', () => ok({ settings }))
    t.bridge.handle('run.settings.write', (a) => {
      const { changes } = a as { changes: { n: number; value: number }[] }
      const results = changes.map((c) => ({
        n: c.n,
        from: settings[String(c.n)],
        to: c.value,
        status: c.n === 111 ? 'error' : 'written',
        readBack: c.n === 111 ? settings['111'] : c.value,
        ...(c.n === 111 ? { error: { code: 3, text: 'Bad' } } : {}),
      }))
      settings = {
        ...settings,
        ...Object.fromEntries(changes.filter((c) => c.n !== 111).map((c) => [c.n, c.value])),
      }
      return ok({ results, settings, warnings: [] })
    })
    t.bridge.handle('library.machine.settings.preview', () => ok({ changes: [] }))
    await connectAndHome(t)
    const table = within(await panel.findByRole('table', { name: 'Controller settings' }))
    const x = table.getByRole('textbox', { name: '$110 X max rate' })
    const y = table.getByRole('textbox', { name: '$111 Y max rate' })
    const write = () => panel.getByRole('button', { name: /^Write \d+ setting/ })
    expect(write()).toBeDisabled()
    // a bad value: its short label, Write refused with a chip
    await t.user.clear(x)
    await typeIn(t, x, '0')
    expect(table.getByRole('row', { name: /\$110/ })).toHaveAttribute('data-invalid')
    expect(table.getByText('1–1000000 mm/min')).toBeInTheDocument()
    expect(panel.getByText('Invalid values')).toBeInTheDocument()
    // two good values: pending rows and the list
    await t.user.clear(x)
    await typeIn(t, x, '4500')
    await t.user.clear(y)
    await typeIn(t, y, '5200')
    expect(table.getByRole('row', { name: /\$110/ })).toHaveAttribute('data-pending')
    expect(panel.getByText('2 pending')).toBeInTheDocument()
    const list = within(panel.getByRole('list', { name: 'Pending changes' }))
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '$110 X max rate 4000 → 4500 mm/min',
      '$111 Y max rate 5000 → 5200 mm/min',
    ])
    await expectNoAxeViolations()
    // the confirmation lists old → new; Write sends both
    await t.user.click(write())
    const dialog = within(await screen.findByRole('alertdialog'))
    expect(dialog.getByText('$110 X max rate 4000 → 4500 mm/min')).toBeInTheDocument()
    await expectNoAxeViolations()
    await t.user.click(dialog.getByRole('button', { name: 'Write 2 settings' }))
    await waitFor(() => expect(panel.getByText('1 written · 1 failed')).toBeInTheDocument())
    expect(t.callsOf('run.settings.write').at(-1)).toMatchObject({
      changes: [
        { n: 110, value: 4500 },
        { n: 111, value: 5200 },
      ],
      reason: 'edit',
    })
    const rows = table.getAllByRole('row')
    const x110 = rows.find((r) => r.textContent?.startsWith('$110'))!
    expect(x110.querySelector('[data-setting-result]')).toHaveAttribute(
      'data-setting-result',
      'written',
    )
    const y111 = rows.find((r) => r.textContent?.startsWith('$111'))!
    expect(y111).toHaveTextContent('error:3')
    expect(panel.queryByRole('list', { name: 'Pending changes' })).toBeNull()
  })

  it('remembers the jog step and feed per machine across restarts (DF140)', async () => {
    const t = await renderRun({ plate: '10' })
    await t.user.click(within(t.nav()).getByRole('radio', { name: '50 mm' }))
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ jogStep: { [t.s.machineId]: { step: 50 } } })
    t.unmount()
    // a restart: the window starts from the saved settings
    const r = await renderRun({
      plate: '10',
      settings: (id) => ({
        jogStep: { [id]: { step: 2.5, custom: 2.5 } },
        jogFeed: { [id]: 1500 },
      }),
    })
    const presets = within(r.nav()).getByRole('radiogroup', { name: 'Jog step presets' })
    expect(within(presets).queryByRole('radio', { checked: true })).toBeNull()
    expect(within(r.nav()).getByRole('textbox', { name: 'Custom jog step (mm)' })).toHaveValue(
      '2.5',
    )
    expect(within(r.nav()).getByRole('slider', { name: 'Jog feed' })).toHaveAttribute(
      'aria-valuetext',
      '1500 mm/min',
    )
    await connectAndHome(r)
    await r.user.click(within(r.nav()).getByRole('button', { name: 'Jog X+' }))
    expect(r.callsOf('run.machine.jog').at(-1)).toEqual({ by: [2.5, 0, 0], feed: 1500 })
  })

  it('without a library machine the jog step is remembered app-wide (DF140)', async () => {
    const t = await renderRun()
    await t.user.click(within(t.nav()).getByRole('radio', { name: '5 mm' }))
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ jogStep: { '*': { step: 5 } } })
  })

  // DF173 G9: `$X` moves nothing and the position stays shown: no confirmation
  it('unlock unlocks at once, without a confirmation', async () => {
    const t = await renderRun()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Unlock' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(t.callsOf('run.machine.unlock')).toHaveLength(1)
  })

  // DF173 G6: a controller built with H homes one axis at a time
  // DF262: Home X, Y, Z sit in the menu of Home's caret (a split button)
  it('Home X, Y, Z on a controller with single-axis homing', async () => {
    const t = await renderRun({ settings: () => ({ advancedUser: true }) })
    await connectAndHome(t)
    const nav = within(t.nav())
    expect(nav.queryByRole('button', { name: 'Home one axis' })).toBeNull()
    t.machine.push({ singleAxisHoming: true, homed: false, homedAxes: ['Z'] })
    expect(nav.getByText('Homed: Z')).toBeInTheDocument()
    expect(nav.queryByRole('button', { name: 'Home X' })).toBeNull()
    const caret = nav.getByRole('button', { name: 'Home one axis' })
    expect(caret).toHaveAttribute('aria-haspopup', 'menu')
    caret.focus()
    await t.user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Home one axis' })
    await expectNoAxeViolations()
    await t.user.click(within(menu).getByRole('menuitem', { name: 'Home X' }))
    await waitFor(() => expect(t.callsOf('run.machine.home').at(-1)).toEqual({ axis: 'X' }))
    // the gate of Home holds for the caret too (a pressed switch of unknown end)
    t.machine.push({ state: 'Idle', pins: 'X' })
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    expect(nav.getByRole('button', { name: 'Home one axis' })).toBeDisabled()
  })

  // DF173 G4: a pressed switch of unknown end: Home waits; an advanced user may "Home anyway"
  it('Home anyway with a pressed switch of unknown end, for an advanced user', async () => {
    const t = await renderRun({ settings: () => ({ advancedUser: true }) })
    await connectAndHome(t)
    t.machine.push({ state: 'Idle', pins: 'X' })
    const nav = within(t.nav())
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    await t.user.click(await nav.findByRole('button', { name: 'Home anyway' }))
    await waitFor(() => expect(t.callsOf('run.machine.home').at(-1)).toEqual({ force: true }))
    t.machine.push({ state: 'Idle', pins: 'X', switchEnds: { X: 1 } })
    expect(nav.queryByRole('button', { name: 'Home anyway' })).toBeNull()
    expect(nav.getByRole('button', { name: 'Home' })).toBeEnabled()
  })

  // DF173 G2: a hard limit waiting for its reset: one "Reset and unlock" in place of Unlock
  it('a pending hard limit offers Reset and unlock in one click', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Alarm', alarm: { code: 1, text: 'Hard limit' } })
    const nav = within(t.nav())
    const button = await nav.findByRole('button', { name: 'Reset and unlock' })
    expect(nav.queryByRole('button', { name: 'Unlock' })).toBeNull()
    await t.user.click(button)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(t.callsOf('run.machine.resetUnlock')).toHaveLength(1)
  })

  it('DF227 SM6: in a simulation the pre-flight lays the setup before its check', async () => {
    const t = await renderRun()
    t.bridge.handle('run.simulation.stock', () => ({ ok: true, value: {}, revision: 0 }))
    await connectAndHome(t)
    t.machine.push({ simulation: { cell: 0.5, removedVolume: 0, findings: [], revision: 1 } })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await within(preflight).findByText('Inside the travel at this work zero.')
    // the stock the run will cut, before the soft-limit check and "Zero at stock corner"
    const order = t.bridge.calls
      .map((c) => c.name)
      .filter((n) => n === 'run.simulation.stock' || n === 'run.job.check')
    expect(order).toEqual(['run.simulation.stock', 'run.job.check'])
    const [check] = t.callsOf('run.job.check') as { setupId: string }[]
    expect(t.callsOf('run.simulation.stock')).toEqual([
      { lay: { planId: t.plan().id, setupId: check!.setupId } },
    ])
  })

  it('starts through the pre-flight dialog; progress, Escape = feed hold, resume, stop', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getAllByRole('listitem').length).toBeGreaterThan(0)
    expect(within(preflight).getByText('Simulation at 1×')).toBeInTheDocument()
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    // DF46: the soft-limit result, then Start run is enabled and focused
    await within(preflight).findByText('Inside the travel at this work zero.')
    await waitFor(() => expect(start).toHaveFocus())
    // DF129 RC3: the first check also reads the program for "Start at"
    expect(t.callsOf('run.job.check')).toEqual([
      { planId: t.plan().id, setupId: expect.any(String), program: true },
    ])
    expect(within(preflight).getByRole('combobox', { name: 'Start at' })).toHaveTextContent(
      'Beginning',
    )
    await expectNoAxeViolations()
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toHaveLength(1)

    t.machine.progress = { done: 5, total: 20, label: 'pocket1 · tool 1: Flat 6' }
    await within(inspector).findByText('Line 5 / 20')
    expect(within(inspector).getByText('pocket1 · tool 1: Flat 6')).toBeInTheDocument()
    expect(within(inspector).getByText('01:05')).toBeInTheDocument()
    expect(within(inspector).getByRole('progressbar', { name: 'Run progress' })).toHaveAttribute(
      'aria-valuenow',
      '5',
    )
    const group = machineGroup()!
    expect(within(group).getByText('Running')).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: 'Feed hold' })).toBeInTheDocument()

    // Escape holds the feed wherever the focus is
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('job.pause')).toEqual([{ jobId: 'run-1' }])
    await within(group).findByText('Feed hold', { selector: '[data-state]' })
    // resume only while held; never a single key
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'run-1' }])
    // DF82: while the hold still decelerates (Hold:1) Resume waits, the badge says "Holding…"
    t.machine.push({ state: 'Hold:1', job: { ...t.machine.status.job!, phase: 'held' } })
    await within(group).findByText('Holding…', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Hold:0' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Resume' })).not.toBeDisabled(),
    )
    // stop is never confirmed
    await t.user.click(within(group).getByRole('button', { name: 'Stop' }))
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('pre-flight "Start at": a pass start, the lead-in with its tool wait, a risky line, the start (DF129 RC3)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = within(screen.getByRole('dialog', { name: 'Start run?' }))
    await preflight.findByText('Inside the travel at this work zero.')
    // a pass start from the list, grouped by its operation
    await t.user.click(preflight.getByRole('combobox', { name: 'Start at' }))
    // DF248: each option names its operation too
    expect(
      screen.getByRole('option', { name: 'Pocket 1 · Operation start · line 10' }),
    ).toBeInTheDocument()
    await t.user.click(screen.getByRole('option', { name: /· Pass 2 · line 15$/ }))
    expect(await preflight.findByText('The run first waits at tool 1: Flat 6')).toBeInTheDocument()
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 15 })
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('program')
    expect(
      preflight.getByText('Lines 1–14 are skipped: the machine runs from line 15 on.'),
    ).toBeInTheDocument()
    const leadIn = within(preflight.getByRole('region', { name: 'Lead-in' }))
    expect(leadIn.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Spindle and coolant off, then straight up to the tool-change height.',
      'Waits at tool 1 (the tool-change dialog).',
      'Spindle on at 18,000 rpm, then waits 3 s for it to spin up.',
      'Rapid to X 10 Y 10 mm at the top.',
      'Rapid down to Z 5 mm.',
      'Runs the program from line 15.',
    ])
    // the gCode panel behind the dialog (inert while it is open): lines before the start
    // skipped, the start line marked
    const list = document.querySelector('[data-gcode-panel] [role="list"]')!
    expect(list.querySelector('[aria-current="location"]')).toHaveAttribute('data-line', '15')
    expect(list.querySelector('[data-line="14"]')).toHaveAttribute('data-state', 'skipped')
    const start = preflight.getByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(start).toBeEnabled())
    await expectNoAxeViolations()

    // any line behind "Choose a line…": inside the ramp, in the material
    await t.user.click(preflight.getByRole('combobox', { name: 'Start at' }))
    await t.user.click(screen.getByRole('option', { name: 'Choose a line…' }))
    const field = preflight.getByRole('textbox', { name: 'Line' })
    await t.user.clear(field)
    await t.user.type(field, '16{Enter}')
    expect(
      await preflight.findByText(
        /^This line is part of a ramp; starting here plunges straight down/,
      ),
    ).toBeInTheDocument()
    expect(
      preflight.getByText(/^The line starts in the material at Z -1\.500 mm/),
    ).toBeInTheDocument()
    expect(preflight.getByText(/^Line 16 is not an operation or pass start/)).toBeInTheDocument()
    // allowed after reading; the ramp's first line a click away
    await waitFor(() =>
      expect(preflight.getByRole('button', { name: 'Start at line 16' })).toBeEnabled(),
    )
    await expectNoAxeViolations()
    await t.user.click(preflight.getAllByRole('button', { name: 'Start at line 15' })[0]!)
    expect(preflight.getByRole('combobox', { name: 'Start at' })).toHaveTextContent(
      'Pass 2 · line 15',
    )
    const go = preflight.getByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(go).toBeEnabled())
    await t.user.click(go)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: expect.any(String), fromLine: 15, programHash: 'hash-1' },
    ])
  })

  describe('resume a stopped operation (DF226 RO5)', () => {
    /** Two operations: Pocket 1 (two passes, the second on a ramp), then Pocket 2 with tool 2. */
    const TWO_OPS = [
      ...TWO_PASSES,
      '(Pocket 2)',
      '(DFYOM TOOL CHANGE 2: Flat 3)',
      'M0',
      'M3 S18000',
      'G0 Z5',
      'G0 X30 Y30',
      'G1 Z-1 F150',
      'G1 X40 F600',
      'G0 Z5',
      'M5',
    ]
    /** `run.job.check` on TWO_OPS, the program hash `hash-1` as the scripted machine's. */
    const checkTwoOps = (t: Awaited<ReturnType<typeof renderRun>>) =>
      t.bridge.handle('run.job.check', (a) => {
        const { fromLine, program } = a as { fromLine?: number; program?: boolean }
        const points = resumePoints(scanProgram(TWO_OPS))
        const r =
          fromLine === undefined
            ? undefined
            : resumeProgram({ lines: TWO_OPS, sections: [] }, fromLine, {
                topZ: -1,
                spinUpSeconds: 3,
                spindleControl: 'gcode',
              }).unwrap()
        return ok({
          setupId: 's',
          findings: [],
          ...(program === true ? { program: { lines: TWO_OPS, sections: [], points } } : {}),
          ...(r === undefined
            ? {}
            : {
                resume: {
                  fromLine: r.fromLine,
                  programHash: 'hash-1',
                  leadIn: r.leadIn,
                  findings: r.findings,
                  before: points.filter((p) => p.line <= r.fromLine).at(-1)?.line,
                  after: points.find((p) => p.line > r.fromLine)?.line,
                },
              }),
        })
      })
    const record = (
      t: Awaited<ReturnType<typeof renderRun>>,
      over: { programHash?: string; stopLine?: number; later?: 'done' | 'pending' } = {},
    ) => {
      const plan = t.plan()
      const setupId = plan.setups.at(-1)!.id
      return {
        key: `plan:${plan.id}:${setupId}:h`,
        jobId: 'run-1',
        ...(over.programHash === undefined
          ? { programHash: 'hash-1' }
          : { programHash: over.programHash }),
        operations: [
          {
            index: 0,
            id: 'op-pocket-1',
            label: 'Pocket 1',
            tool: { n: 1, name: 'Flat 6' },
            status: 'stopped' as const,
            progress: 0.62,
            first: 1,
            last: 20,
            ...(over.stopLine === undefined ? { stopLine: 17 } : { stopLine: over.stopLine }),
            stoppedBy: 'user' as const,
            jobId: 'run-1',
          },
          {
            index: 1,
            id: 'op-pocket-2',
            label: 'Pocket 2',
            tool: { n: 2, name: 'Flat 3' },
            status: over.later ?? ('done' as const),
            progress: over.later === 'pending' ? 0 : 1,
            jobId: 'run-1',
          },
        ],
      }
    }

    it('opens the pre-flight at the pass start before the stop line; Stop after starts with untilOperationEnd', async () => {
      const t = await renderRun()
      checkTwoOps(t)
      await connectAndHome(t)
      const operationRecord = record(t)
      t.machine.push({ operationRecord })
      act(() => runStoreOf(t.bridge).getState().openStopResume(operationRecord.operations[0]!))
      const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
      // placed once the program's points are in: pass 2 (line 15), 2 lines before line 17
      expect(
        await preflight.findByText(
          'From the start of pass 2 of Pocket 1 (line 15), 2 lines before where it stopped (line 17).',
        ),
      ).toBeVisible()
      expect(t.callsOf('run.job.check')[0]).toMatchObject({ program: true })
      expect(t.callsOf('run.job.check')[0]).not.toHaveProperty('fromLine')
      await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 15 }))
      // every later operation is done: Stop after by default (OQ9)
      const then = preflight.getByRole('radiogroup', { name: 'Then' })
      expect(within(then).getByRole('radio', { name: 'Stop after Pocket 1' })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      const leadIn = within(await preflight.findByRole('region', { name: 'Lead-in' }))
      const steps = leadIn.getAllByRole('listitem').map((li) => li.textContent)
      expect(steps.slice(-2)).toEqual([
        'Runs the program from line 15 to the end of Pocket 1.',
        'Then straight up to the tool-change height, spindle and coolant off, and the program ends.',
      ])
      await expectNoAxeViolations()
      const start = preflight.getByRole('button', { name: 'Start at line 15' })
      await waitFor(() => expect(start).toBeEnabled())
      await t.user.click(start)
      expect(t.callsOf('run.job.start')).toEqual([
        {
          planId: t.plan().id,
          setupId: expect.any(String),
          fromLine: 15,
          programHash: 'hash-1',
          untilOperationEnd: true,
        },
      ])
    })

    it('Continue by default before pending operations; the stop line itself a click away', async () => {
      const t = await renderRun()
      checkTwoOps(t)
      await connectAndHome(t)
      const operationRecord = record(t, { later: 'pending' })
      t.machine.push({ operationRecord })
      act(() => runStoreOf(t.bridge).getState().openStopResume(operationRecord.operations[0]!))
      const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
      const then = await preflight.findByRole('radiogroup', { name: 'Then' })
      expect(
        within(then).getByRole('radio', { name: 'Continue with the program' }),
      ).toHaveAttribute('aria-checked', 'true')
      await t.user.click(
        preflight.getByRole('button', { name: 'Start at line 17 where it stopped' }),
      )
      await waitFor(() => expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 17 }))
      const start = preflight.getByRole('button', { name: 'Start at line 17' })
      await waitFor(() => expect(start).toBeEnabled())
      await t.user.click(start)
      expect(t.callsOf('run.job.start').at(-1)).not.toHaveProperty('untilOperationEnd')
    })

    it('a changed program offers the operation start (M5); no stop line goes there at once', async () => {
      const t = await renderRun()
      checkTwoOps(t)
      await connectAndHome(t)
      const changed = record(t, { programHash: 'hash-old' })
      t.machine.push({ operationRecord: changed })
      const store = runStoreOf(t.bridge)
      act(() => store.getState().openStopResume(changed.operations[0]!))
      const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
      expect(
        await preflight.findByText(
          'The plan changed since the stop: resume Pocket 1 from its start instead.',
        ),
      ).toBeVisible()
      // the preview is of another program than the record's: nothing starts from the stop line
      expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeDisabled()
      await t.user.click(preflight.getByRole('button', { name: 'Resume Pocket 1 from its start…' }))
      expect(store.getState()).toMatchObject({ resumeFrom: 'op-pocket-1', stopResume: undefined })
      act(() => store.getState().setPreflightOpen(false))
      // M5's gap: a re-entry before any full run keeps no stop line: the operation resume at once
      const { stopLine: _s, ...noLine } = changed.operations[0] as RecordEntry
      act(() => store.getState().openStopResume(noLine))
      expect(store.getState()).toMatchObject({
        preflightOpen: true,
        resumeFrom: 'op-pocket-1',
        stopResume: undefined,
      })
    })
  })

  it('pre-flight: a program outside the travel keeps Start run disabled and says why (DF46)', async () => {
    const t = await renderRun()
    t.machine.findings = [
      { rule: 'softLimit', params: { axis: 'x', min: -812, max: -12, travel: 800 } },
    ]
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await within(preflight).findByText(
      'X leaves the travel: the program spans -812.000 to -12.000 mm, the travel is -800.000 to 0.000 mm.',
    )
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/Move the work zero/)
    expect(within(preflight).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    // a new work zero is checked again
    t.machine.findings = []
    t.machine.push({ workZero: [-400, -300, -60] })
    await within(preflight).findByText('Inside the travel at this work zero.')
    await waitFor(() => expect(start).toBeEnabled())
    expect(t.callsOf('run.job.check')).toHaveLength(2)
    await expectNoAxeViolations()
  })

  // DF259: the refusal is an error (alert, danger tone) naming each axis, its overrun and the
  // zero's move; the explanation under the (i)
  it('pre-flight: the refusal names each axis past the travel and the work zero move (DF259)', async () => {
    const t = await renderRun()
    t.machine.findings = [
      {
        rule: 'softLimit',
        params: {
          ...{ axis: 'x', min: -298.35, max: 0.65, travel: 300 },
          ...{ rangeMin: -300, rangeMax: 0, span: 299, shift: -0.65 },
        },
      },
      {
        rule: 'softLimit',
        params: {
          ...{ axis: 'y', min: -201.15, max: -101.15, travel: 200 },
          ...{ rangeMin: -200, rangeMax: 0, span: 100, shift: 1.15 },
        },
      },
      {
        rule: 'softLimit',
        params: {
          ...{ axis: 'z', min: -90, max: 0, travel: 80 },
          ...{ rangeMin: -80, rangeMax: 0, span: 90 },
        },
      },
    ]
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const refusal = await within(preflight).findByRole('alert')
    expect(refusal).toHaveAttribute('data-tone', 'danger')
    expect(within(refusal).getByText('Program outside the travel')).toBeVisible()
    expect(
      within(refusal)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'X: 0.650 mm past the right end · move zero 0.650 mm left',
      'Y: 1.150 mm past the front end · move zero 1.150 mm to the back',
      'Z: 10.000 mm longer than the travel · no work zero fits',
    ])
    expect(
      within(refusal).getByRole('button', { name: 'About the program outside the travel' }),
    ).toBeVisible()
    // the facts row: the span of the travel, compact
    expect(within(preflight).getByText('X needs 299.000 of 300.000 mm')).toBeVisible()
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/X: 0\.650 mm past the right end/)
    await expectNoAxeViolations()
  })

  it('pre-flight: everything marked already cut offers Clear marks; a draft plan then runs it all (DF135 Q199)', async () => {
    const t = await renderRun({ allCut: 'draft' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = within(screen.getByRole('dialog', { name: 'Start run?' }))
    const offer = within(preflight.getByRole('group', { name: 'Already cut' }))
    expect(
      offer.getByText(/^Everything in .* is marked already cut\. Cutting a new blank\?/),
    ).toBeVisible()
    const start = preflight.getByRole('button', { name: 'Start simulation' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription(/^Nothing to cut in .*: every operation is marked/)
    // no program to check
    expect(t.callsOf('run.job.check')).toEqual([])
    await expectNoAxeViolations()
    await t.user.click(offer.getByRole('button', { name: 'Clear marks' }))
    await waitFor(() => expect(t.plan().design.part.alreadyCut).toBeUndefined())
    expect(t.callsOf('design.part.update').at(-1)).toMatchObject({ alreadyCut: [] })
    expect(t.callsOf('project.apply')).toHaveLength(1)
    await preflight.findByText('Inside the travel at this work zero.')
    await waitFor(() => expect(start).toBeEnabled())
    expect(preflight.queryByRole('group', { name: 'Already cut' })).toBeNull()
  })

  it('pre-flight: a plan that is not a draft keeps its copy of the marks and says so (DF135 Q199)', async () => {
    const t = await renderRun({ allCut: 'settledDesign' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = within(screen.getByRole('dialog', { name: 'Start run?' }))
    const offer = within(preflight.getByRole('group', { name: 'Already cut' }))
    expect(offer.getByText(/\(Settled design\) keeps its own copy of the marks/)).toBeVisible()
    await t.user.click(offer.getByRole('button', { name: 'Clear marks' }))
    await offer.findByText(/^The marks are cleared in Design\./)
    expect(offer.queryByRole('button', { name: 'Clear marks' })).toBeNull()
    expect(t.callsOf('project.apply')).toEqual([])
    expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeDisabled()
    await expectNoAxeViolations()
  })

  it('tool change: dialog with steps, Close to the inspector, Continue names the wait', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    // DF206: the steps as cards, the important part bold; the controls on the left
    const steps = within(dialog).getByRole('list', { name: 'Steps' })
    const cards = within(steps).getAllByRole('listitem')
    expect(cards.map((c) => c.querySelector('strong')?.textContent)).toEqual([
      'Raise the spindle',
      'Change to Drill 6',
      'Touch off the new tool',
      'Continue',
    ])
    expect(cards[1]).toHaveTextContent('Change to Drill 6.')
    expect(cards[3]).toHaveTextContent(/^4Continue once Drill 6 is in and Z is set/)
    // DF216: the description names the tool in bold
    expect(dialog.querySelector('[data-tool-name]')).toHaveTextContent('Drill 6')
    // DF204: Z not set yet: said inside the last card, no dialog on top
    expect(cards[3]).toHaveTextContent('Z is not set for this tool yet')
    const controls = within(dialog).getByRole('region', { name: 'Jog and Z zero' })
    expect(within(controls).getByRole('button', { name: 'Jog Z+' })).toBeEnabled()
    // DF206: Close is an outlined button, not a text link
    expect(within(dialog).getByRole('button', { name: 'Close (stay paused)' })).toHaveAttribute(
      'data-variant',
      'default',
    )
    expect(within(machineGroup()!).getByText('Tool change')).toHaveAttribute('data-state', 'action')
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Close (stay paused)' }))
    expect(screen.queryByRole('dialog', { name: 'Tool change 2' })).toBeNull()
    // DF210: the badge brings it back, switching to Run mode from another mode
    t.shell.ui.getState().setMode('design')
    await t.user.click(
      within(machineGroup()!).getByRole('button', { name: 'Tool change: show the instructions' }),
    )
    expect(t.shell.ui.getState().mode).toBe('run')
    const back = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await t.user.click(within(back).getByRole('button', { name: 'Close (stay paused)' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tool change 2' })).toBeNull())

    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // DF216: the tool's name in bold
    const waiting = within(inspector).getByText(
      (_, el) => el?.tagName === 'SPAN' && el.textContent === 'Waiting for tool change 2: Drill 6',
    )
    expect(waiting.querySelector('strong')).toHaveTextContent('Drill 6')
    await t.user.click(within(inspector).getByRole('button', { name: 'Show instructions' }))
    const again = screen.getByRole('dialog', { name: 'Tool change 2' })
    await t.user.click(within(again).getByRole('button', { name: 'Continue' }))
    // DF149: the wait's line too, so a late second click cannot end a later wait at T2
    expect(t.callsOf('run.job.continue')).toEqual([{ jobId: 'run-1', toolChange: 2, line: 1 }])
  })

  // docs/modes/z-reference.md#dfyom-run (DF69)
  it('tool change on a Z reference other than the top face names the surface and the spot', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const toolChange = {
      n: 2,
      name: 'Flat 4',
      surface: 'Facing 1 floor, 0.50 below the stock top',
      spot: 'X50 Y30',
      level: -0.5,
      at: [50, 30],
    }
    // jogged away from the spot to change the tool, Z above the clearance height
    t.machine.push({
      state: 'Idle',
      workZero: [-400, -300, -60],
      mpos: [-10, -10, -20],
      ...t.machine.job('toolChange', { toolChange }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
      'Touch off the new tool on Facing 1 floor, 0.50 below the stock top at X50 Y30 and set Z zero there.',
    )
    await expectNoAxeViolations()
    // back over the spot: confirmed, X Y at the current (higher) Z, never down
    await t.user.click(within(dialog).getByRole('button', { name: 'Move to touch-off spot' }))
    const confirm = await screen.findByRole('alertdialog', { name: 'Move to the touch-off spot?' })
    expect(within(confirm).getByText(/moves to X50 Y30 over Facing 1 floor\./)).toBeInTheDocument()
    await t.user.click(within(confirm).getByRole('button', { name: 'Move' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog')).toEqual([{ to: [-350, -270, -20], feed: 2000 }]),
    )
    // at the spot: no button
    t.machine.push({ mpos: [-350, -270, -20] })
    await waitFor(() =>
      expect(within(dialog).queryByRole('button', { name: 'Move to touch-off spot' })).toBeNull(),
    )
  })

  // docs/architecture/grbl.md#tool-change-position-hardening-df166
  it('tool change raised to the tool-change height says so; a stock-top spot moves back over it', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const dialogOf = async () => screen.findByRole('dialog', { name: 'Tool change 2' })
    // an external file: not raised by the program
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    expect(
      within(within(await dialogOf()).getByRole('list', { name: 'Steps' })).getAllByRole(
        'listitem',
      )[0],
    ).toHaveTextContent(/^1Raise the spindle clear of the part \(jog Z\+\)\./)
    // DFYOM's program: G53 to the tool-change position, away from the stock-top spot
    t.machine.push({
      state: 'Idle',
      workZero: [-400, -300, -60],
      mpos: [-700, -50, -1],
      ...t.machine.job('toolChange', {
        toolChange: { n: 2, name: 'Drill 6', spot: 'X50 Y30', at: [50, 30], raisedTo: -1 },
      }),
    })
    const dialog = await dialogOf()
    // DF206: raised: no raise card; the last card says where it waits and that Continue goes down
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: 'Steps' })).toHaveTextContent(
        'goes back down from the tool-change height (machine Z -1.000 mm; Machine settings › Tool change sets it).',
      ),
    )
    const steps = within(dialog).getByRole('list', { name: 'Steps' })
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3)
    expect(steps).toHaveTextContent(
      'Touch off the new tool on the stock top at X50 Y30 and set Z zero.',
    )
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Move to touch-off spot' }))
    const confirm = await screen.findByRole('alertdialog', { name: 'Move to the touch-off spot?' })
    expect(within(confirm).getByText(/moves to X50 Y30 over the stock top\./)).toBeInTheDocument()
  })

  // docs/modes/tool-holder.md#run-mode (DF132 H3)
  it('tool change whose stickout a clamp decides shows the reason line', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', {
        toolChange: {
          n: 2,
          name: 'Flat 6, 6 mm flat, min stickout 36 mm',
          stickoutReason: 'Collet nut must clear Toe clamp 1, holder ER11',
        },
      }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(
      within(dialog).getByText(
        'Collet nut must clear Toe clamp 1, holder ER11: chuck the tool with at least the stickout above.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('note')).toHaveTextContent('Collet nut must clear')
    await expectNoAxeViolations()
  })

  it('a failed run opens a blocking dialog with what happened and what to do next', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: {
        code: 'machine.alarm',
        message: 'ALARM:2',
        issues: [],
        frames: [{ where: 'run', data: { code: 2, line: 42 } }],
      },
    }
    t.machine.push({ state: 'Alarm', homed: false, alarm: { code: 2, text: 'Soft limit.' } })
    const dialog = await screen.findByRole('dialog', { name: 'Machine alarm 2' })
    expect(within(dialog).getByText('At line 42.')).toBeInTheDocument()
    expect(within(dialog).getByText(/Home the machine again/)).toBeInTheDocument()
    expect(within(machineGroup()!).getByText('Alarm 2: soft limit')).toBeInTheDocument()
    await t.user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('every run dialog carries its own Stop, reachable by keyboard while the dialog is modal', async () => {
    const t = await renderRun()
    await connectAndHome(t)

    // pre-flight: Stop leads the footer; with a jog under way it cancels the jog
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await waitFor(() =>
      expect(within(preflight).getByRole('button', { name: 'Start simulation' })).toHaveFocus(),
    )
    t.machine.push({ state: 'Jog' })
    await tabTo(t, within(preflight).getByRole('button', { name: 'Stop' }))
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    await expectNoAxeViolations()
    await t.user.click(within(preflight).getByRole('button', { name: 'Cancel' }))
    t.machine.push({ state: 'Idle' })

    // program pause: Close (stay paused) has the first focus (never Stop or Continue); Stop
    // aborts the run. No bare M0 jargon: the badge says "Paused by program" (DF46)
    t.machine.push({ state: 'Hold:0', ...t.machine.job('programPause', { pause: 1 }) })
    const pause = await screen.findByRole('dialog', { name: /Program pause/ })
    expect(within(pause).getByRole('button', { name: 'Close (stay paused)' })).toHaveFocus()
    expect(within(pause).getByText(/^Program pause \(M0\) in the gCode/)).toBeInTheDocument()
    expect(within(machineGroup()!).getByText('Paused by program')).toBeInTheDocument()
    await tabTo(t, within(pause).getByRole('button', { name: 'Stop' }))
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
    await expectNoAxeViolations()

    // tool change: the same Stop, pressed with Space
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const change = await screen.findByRole('dialog', { name: 'Tool change 2' })
    await tabTo(t, within(change).getByRole('button', { name: 'Stop' }))
    await t.user.keyboard(' ')
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }, { jobId: 'run-1' }])
  })

  it('the failure dialog carries Stop too and focuses Close first', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.outcome = {
      ok: false,
      error: { code: 'machine.error', message: 'error:20', issues: [], frames: [] },
    }
    t.machine.push({ state: 'Idle' })
    const dialog = await screen.findByRole('dialog', { name: /stopped with an error/ })
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
    await tabTo(t, within(dialog).getByRole('button', { name: 'Stop' }))
    await expectNoAxeViolations()
  })

  // DF292: docs/modes/run.md#plan-checks-before-a-run-df292
  it('Start run? lists the setup’s open Plan checks; a subject opens Plan on it', async () => {
    const t = await renderRun()
    const [bottom] = t.plan().setups
    // the plan's own findings, as Plan lists them: the setup's errors and warnings
    const all = (
      (await t.bridge.call('plan.warning.list', { planId: t.plan().id })) as {
        ok: true
        value: { warnings: PlanWarning[] }
      }
    ).value.warnings
    const own = setupFindings(all, t.plan(), bottom!.id)
    expect(own.every((w) => w.severity !== 'info')).toBe(true)
    expect(own.length, 'the setup has open checks').toBeGreaterThan(0)
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const row = preflight.querySelector('[data-plan-checks]')!
    await waitFor(() => expect(row).toHaveAttribute('data-plan-checks', String(own.length)))
    expect(within(preflight).getByText('Plan checks')).toBeInTheDocument()
    expect(row).not.toHaveTextContent('None open')
    const list = within(preflight).getByRole('region', { name: 'Plan checks of this setup' })
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0)
    await expectNoAxeViolations()
    // Show in Plan: Plan mode, the setup selected, the dialog closed
    await t.user.click(within(preflight).getByRole('button', { name: 'Show in Plan' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull())
    expect(t.shell.ui.getState().mode).toBe('plan')
    expect(t.shell.ui.getState().selection.plan).toBe(bottom!.id)
  })

  it('several setups: one run per setup, the setup-change prompt between them (E2)', async () => {
    const t = await renderRun({ bottom: true })
    const [bottom, top] = t.plan().setups
    expect([bottom?.name, top?.name]).toEqual(['Bottom', 'Top'])
    await connectAndHome(t)
    expect(within(t.nav()).getByRole('combobox', { name: 'Setup' })).toHaveTextContent('1. Bottom')
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getByText('Bottom (1 of 2)')).toBeInTheDocument()
    await within(preflight).findByText('Inside the travel at this work zero.')
    await t.user.click(within(preflight).getByRole('button', { name: 'Start simulation' }))
    expect(t.callsOf('run.job.start')).toEqual([{ planId: t.plan().id, setupId: bottom!.id }])

    // the bottom setup's run ends: the prompt for the top setup opens, never continuing by itself
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(within(prompt).getByRole('img', { name: /top face up/ })).toBeInTheDocument()
    // DF207: the setup's state to check, not a flip; the cards in the right column
    expect(prompt).toHaveAccessibleDescription(
      'Setup 1 is done. Setup 2 cuts the top face: check the stock, set the work zero, then start.',
    )
    const cards = within(within(prompt).getByRole('list', { name: 'Steps' })).getAllByRole(
      'listitem',
    )
    expect(cards[0]).toHaveTextContent(
      /^1Setup 2 cuts the top face: top face up, as in the picture, clamped/,
    )
    // DF291: the corner and the face as the export's header names them
    expect(cards[1]).toHaveTextContent(
      /^2Set the work zero on the top face: X0 Y0 at its front-left corner \(front left on the machine\), Z0 on its surface\.$/,
    )
    // DF208: the same tool stays in: Start says it cuts at once
    expect(prompt.querySelector('[data-first-tool]')).toHaveTextContent('Flat 6')
    // DF216: the tool names in bold
    expect(prompt.querySelector('[data-first-tool] strong')).toHaveTextContent('Flat 6')
    expect(prompt.querySelector('[data-spindle-tool]')).toHaveTextContent(
      'Flat 6 (last tool of setup 1)',
    )
    expect(prompt.querySelector('[data-spindle-tool] strong')).toHaveTextContent('Flat 6')
    expect(cards[2]).toHaveTextContent(
      /^3Start cutting setup 2 with Flat 6 in the spindle: cutting starts at once, no tool change\./,
    )
    // the zero to set and the part corner it is (M7)
    expect(within(prompt).getByText('Zero to set')).toBeInTheDocument()
    expect(prompt.querySelector('[data-zero-to-set]')).toHaveTextContent(
      'X0 Y0 at the front-left corner of the top face (front left on the machine) · Z0 on the top face',
    )
    expect(within(prompt).getByText('Stock on the machine')).toBeInTheDocument()
    // DF88: "Zero X Y Z" is gone; the per-axis buttons stay in the prompt
    expect(within(prompt).getByRole('button', { name: 'Zero X' })).toBeEnabled()
    expect(within(prompt).queryByRole('button', { name: 'Zero X Y Z' })).toBeNull()
    expect(within(prompt).getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    expect(within(machineGroup()!).getByText('Setup change')).toBeInTheDocument()
    expect(t.callsOf('run.job.start')).toHaveLength(1)
    await expectNoAxeViolations()

    // Later puts it off to the inspector; Show instructions brings it back
    await t.user.click(within(prompt).getByRole('button', { name: 'Close (start later)' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await t.user.click(within(inspector).getByRole('button', { name: 'Show instructions' }))
    const again = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    await t.user.click(within(again).getByRole('button', { name: 'Start cutting setup 2' }))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({ planId: t.plan().id, setupId: top!.id })
  })

  // DF208: docs/modes/run.md#tool-and-setup-change-dialogs-df206
  it('a setup change to another tool names both tools and starts the setup at tool change 1', async () => {
    const t = await renderRun({ bottom: true, bottomTool: true })
    const [bottom, top] = t.plan().setups
    await connectAndHome(t)
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(prompt.querySelector('[data-first-tool]')).toHaveTextContent('Flat 6')
    expect(prompt.querySelector('[data-spindle-tool]')).toHaveTextContent(
      'Flat 4 (last tool of setup 1)',
    )
    const steps = within(prompt).getByRole('list', { name: 'Steps' })
    expect(within(steps).getAllByRole('listitem').at(-1)).toHaveTextContent(
      /Start setup 2 at tool change 1: Flat 6 first, not the Flat 4 in the spindle\. The run waits at the tool-change height for the change and touch-off\./,
    )
    await expectNoAxeViolations()
    await t.user.click(
      within(prompt).getByRole('button', { name: 'Start setup 2 at tool change 1' }),
    )
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: t.plan().id,
      setupId: top!.id,
      toolChangeFirst: true,
    })
  })

  it('the Setup change badge opens the closed prompt again, in Run mode (DF210)', async () => {
    const t = await renderRun({ bottom: true })
    const [bottom, top] = t.plan().setups
    await connectAndHome(t)
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    await t.user.click(within(prompt).getByRole('button', { name: 'Close (start later)' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    t.shell.ui.getState().setMode('plan')
    await t.user.click(
      within(machineGroup()!).getByRole('button', { name: 'Setup change: show the instructions' }),
    )
    expect(t.shell.ui.getState().mode).toBe('run')
    expect(
      await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' }),
    ).toBeInTheDocument()
  })

  // DF78: docs/modes/alignment.md#run-the-alignment-step; Q107 (assumed): the step is docked in
  // the Run inspector, the prompt points to it and keeps its start gate
  it('the alignment step runs in the docked Run panel; the prompt hands over and Start waits', async () => {
    const t = await renderRun({ bottom: true, points: true })
    const [bottom, top] = t.plan().setups
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await within(preflight).findByText('Inside the travel at this work zero.')
    await t.user.click(within(preflight).getByRole('button', { name: 'Start simulation' }))
    t.machine.outcome = {
      ok: true,
      value: {
        lines: 20,
        seconds: 60,
        elapsedSeconds: 65,
        toolChanges: 0,
        pauses: 0,
        warnings: [],
        setupId: bottom!.id,
        next: { setupId: top!.id, name: 'Top', direction: '+z', rotation: 0 },
      },
    }
    t.machine.push({ state: 'Idle', ...t.machine.job('done') })
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    const start = within(prompt).getByRole('button', { name: 'Start cutting setup 2' })
    expect(start).toBeDisabled()
    expect(start).toHaveAccessibleDescription('Confirm the alignment first.')
    // the prompt points to the panel; no step inside it
    const handover = within(prompt).getByRole('region', { name: 'Alignment' })
    expect(within(handover).getByText(/in the Alignment panel beside the DRO/)).toBeInTheDocument()
    expect(within(prompt).queryByRole('button', { name: 'Start alignment' })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(handover).getByRole('button', { name: 'Align in the Run panel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // the panel beside the DRO takes the focus; the DRO stays in view
    const panel = within(inspector).getByRole('region', { name: 'Alignment of Top' })
    await waitFor(() => expect(panel).toHaveFocus())
    expect(within(inspector).getAllByText('Position').length).toBeGreaterThan(0)
    expect(
      within(panel).getByRole('img', { name: /^The stock on the machine/ }),
    ).toBeInTheDocument()
    const step = within(panel).getByRole('region', { name: 'Alignment' })
    expect(within(step).getByText(/the alignment point in turn/)).toBeInTheDocument()

    // Start alignment asks once, then sends the pointer to the work zero
    await t.user.click(within(step).getByRole('button', { name: 'Start alignment' }))
    const ask = screen.getByRole('alertdialog', {
      name: 'Move the spindle over the alignment points?',
    })
    await t.user.click(within(ask).getByRole('button', { name: 'Start alignment' }))
    expect(t.callsOf('run.align.goto')).toEqual([
      { planId: t.plan().id, setupId: top!.id, to: 'zero' },
    ])
    const list = await within(step).findByRole('list', { name: 'Alignment points' })
    const zero = within(list).getByRole('checkbox', { name: 'Work zero lines up' })
    expect(within(list).getByRole('checkbox', { name: 'Back right lines up' })).toBeDisabled()
    // Q108: the side mark's entry names the one axis it checks
    expect(within(list).getByText('Y only')).toBeInTheDocument()
    expect(within(step).getByRole('button', { name: 'Set zero here' })).toBeEnabled()
    await expectNoAxeViolations()
    await t.user.click(zero)
    expect(t.callsOf('run.align.tick')).toEqual([{ entry: 'zero', ticked: true }])

    // Next: the point; the picture and "pointer here" show it once the spindle is there; no
    // "Zero on this point" (DF212)
    await t.user.click(within(step).getByRole('button', { name: 'Next' }))
    expect(t.callsOf('run.align.goto').at(-1)).toMatchObject({ to: 'next' })
    await waitFor(() =>
      expect(within(list).getByRole('checkbox', { name: 'Back right lines up' })).toBeEnabled(),
    )
    expect(within(step).queryByRole('button', { name: 'Zero on this point' })).toBeNull()
    expect(panel.querySelector('[data-align-point][data-current]')).not.toBeNull()
    expect(within(list).getByText('pointer here')).toBeInTheDocument()
    // DF212: jogged off the point: no "pointer here", the picture's highlight goes too
    t.machine.push({ wpos: [80.5, 50, 5] })
    await waitFor(() => expect(within(list).queryByText('pointer here')).toBeNull())
    expect(panel.querySelector('[data-align-point][data-current]')).toBeNull()
    // DF212: a click on a row moves the pointer there; a click on its checkbox only ticks
    const goes = t.callsOf('run.align.goto').length
    await t.user.click(list.querySelector('[data-align-entry="zero"]')!)
    expect(t.callsOf('run.align.goto').at(-1)).toMatchObject({ to: 'zero' })
    await waitFor(() => expect(within(list).getByText('pointer here')).toBeInTheDocument())
    await t.user.click(within(list).getByRole('checkbox', { name: 'Work zero lines up' }))
    expect(t.callsOf('run.align.goto')).toHaveLength(goes + 1)
    expect(t.callsOf('run.align.tick').at(-1)).toEqual({ entry: 'zero', ticked: false })
    // the row's button: the keyboard's way to the same move
    await t.user.click(
      within(list).getByRole('button', { name: /^Move the pointer to Back right/ }),
    )
    expect(t.callsOf('run.align.goto')).toHaveLength(goes + 2)
    expect(t.callsOf('run.align.goto').at(-1)).toMatchObject({ to: 'al1' })
    await waitFor(() => expect(within(list).getByText('pointer here')).toBeInTheDocument())

    // confirming with an unchecked point asks once; then back to the prompt, Start enabled
    await t.user.click(within(step).getByRole('button', { name: 'Confirm alignment' }))
    const skip = screen.getByRole('alertdialog', {
      name: '2 of 2 points not checked. Continue anyway?',
    })
    await t.user.click(within(skip).getByRole('button', { name: 'Continue' }))
    expect(t.callsOf('run.align.tick').at(-1)).toEqual({ confirm: true, skipUnticked: true })
    await within(step).findByText('Alignment confirmed · 2 not checked')
    await t.user.click(
      within(panel).getByRole('button', { name: 'Back to the setup change (start setup 2)' }),
    )
    const again = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(
      within(again).getByText('Alignment confirmed in the Alignment panel.'),
    ).toBeInTheDocument()
    expect(within(again).getByRole('button', { name: 'Start cutting setup 2' })).toBeEnabled()
  })

  it('a run started elsewhere names its plan; once stopped, "Resume from…" restarts at an operation (M5, M7)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ops = setup.operations
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // another window (or an agent) starts a run: the status names its plan
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        jobId: 'other-1',
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
        planOperationId: ops[1]!.id,
      }),
    })
    expect(await within(inspector).findByText(plan.name)).toBeInTheDocument()
    // DF228 RL4: a short phrase, the sentence behind its (i)
    expect(within(inspector).getByText(/Started elsewhere/)).toBeVisible()
    expect(
      within(inspector).getByRole('button', {
        name: 'About Started elsewhere',
        description: 'Started in another window or by an agent.',
      }),
    ).toBeInTheDocument()
    expect(within(inspector).queryByRole('button', { name: 'Resume from…' })).toBeNull()
    // it is stopped in the second operation
    t.machine.outcome = {
      ok: false,
      error: { code: 'op.aborted', message: 'aborted', issues: [], frames: [] },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({
      state: 'Idle',
      lastRun: {
        jobId: 'other-1',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'stopped',
        planOperationId: ops[1]!.id,
      },
    })
    const resume = await within(inspector).findByRole('button', { name: 'Resume from…' })
    await t.user.click(resume)
    const dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    const at = within(dialog).getByRole('combobox', { name: 'Resume at' })
    expect(at).toHaveTextContent(/\(stopped here\)/)
    expect(within(dialog).getByText(/The run waits at the tool first/)).toBeInTheDocument()
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: plan.id, setupId: setup.id, from: ops[1]!.id },
    ])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('"Resume from…" after the plan was edited: the stopped operation by id, the change said (DF85)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ids = setup.operations.map((o) => o.id)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const stopped = (over: object) =>
      t.machine.push({
        state: 'Idle',
        lastRun: {
          jobId: 'run-0',
          planId: plan.id,
          setupId: setup.id,
          outcome: 'stopped',
          planOperationId: ids[1]!,
          ...over,
        },
      })
    t.machine.placeOps = ids
    // the plan as the run had it: no notes
    stopped({ planHash: runPlanHash(plan, setup.id), operations: ids })
    await t.user.click(await within(inspector).findByRole('button', { name: 'Resume from…' }))
    let dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(within(dialog).queryByText(/The plan changed since the stop/)).toBeNull()
    // DF248: where it starts in the program, and how it was found
    const facts = () => dialog.querySelector('[data-resume-start]')!
    await waitFor(() => expect(facts()).toHaveTextContent(/Starts at.* · line \d/))
    expect(facts()).toHaveTextContent('MappedSame program')
    await t.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // edited and in another order since: the stopped operation is still preselected by id
    stopped({ planHash: 'another', operations: [...ids].reverse() })
    await t.user.click(within(inspector).getByRole('button', { name: 'Resume from…' }))
    dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(
      within(dialog).getByText(
        'The plan changed since the stop: the resumed program is exported from the current plan.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'The operations were reordered since the stop. Check where to resume.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'Resume at' })).toHaveTextContent(
      /\(stopped here\)/,
    )
    // DF248: a changed plan maps by operation, at its line in the new program
    await waitFor(() => expect(facts()).toHaveTextContent(/Starts at.* · line \d/))
    expect(facts()).toHaveTextContent('MappedBy operation')
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // the stopped operation was removed: said, and the first one offered
    stopped({ planHash: 'another', operations: ids, planOperationId: 'planOp-gone' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Resume from…' }))
    dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(
      within(dialog).getByText(
        'The operation the run stopped in is no longer in this setup. Choose where to resume.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'Resume at' })).not.toHaveTextContent(
      /stopped here/,
    )
    // DF248: nothing maps: refused until a start is chosen
    expect(facts()).toHaveTextContent('MappedNot mapped')
    expect(within(dialog).getByRole('button', { name: 'Resume run' })).toBeDisabled()
    await t.user.click(within(dialog).getByRole('combobox', { name: 'Resume at' }))
    await t.user.click(screen.getAllByRole('option')[0]!)
    await waitFor(() => expect(facts()).toHaveTextContent('MappedBy operation'))
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Resume run' })).toBeEnabled(),
    )
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: plan.id,
      setupId: setup.id,
      from: ids[0],
    })
  })

  it('"Resume from…" on the duplicate of the plan that ran (an inUse plan is changed in a copy, DF85)', async () => {
    const t = await renderRun()
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ids = setup.operations.map((o) => o.id)
    const { planId: copy } = (await t.s.run('plan.duplicate', { planId: plan.id })) as {
      planId: string
    }
    // the copy is chosen in Run (before connecting: no simulation to restart)
    const choose = within(t.nav()).getByRole('combobox', { name: 'Plan' })
    const pick = async (name: string) => {
      choose.focus()
      await t.user.keyboard('{Enter}')
      const option = await screen.findByRole('option', { name })
      act(() => option.focus())
      await t.user.keyboard('{Enter}')
      await waitFor(() => expect(choose).toHaveTextContent(name))
    }
    await pick(`${plan.name} (copy)`)
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // the run stopped on the plan the copy was made from
    t.machine.push({
      state: 'Idle',
      lastRun: {
        jobId: 'run-0',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'stopped',
        planOperationId: ids[1]!,
        planHash: runPlanHash(plan, setup.id),
        operations: ids,
      },
    })
    // the copy keeps the setup and operation ids: the stopped one preselected
    await t.user.click(await within(inspector).findByRole('button', { name: 'Resume from…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Resume run?' })
    expect(within(dialog).getByRole('combobox', { name: 'Resume at' })).toHaveTextContent(
      /\(stopped here\)/,
    )
    expect(within(dialog).queryByText(/The plan changed since the stop/)).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: copy,
      setupId: setup.id,
      from: ids[1],
    })
  })

  it('the failure dialog offers "Resume from…" after a failed run (M5)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await t.user.click(within(preflight).getByRole('button', { name: 'Start simulation' }))
    await within(machineGroup()!).findByText('Running')
    t.machine.outcome = {
      ok: false,
      error: { code: 'machine.error', message: 'error:20', issues: [], frames: [] },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({
      state: 'Idle',
      lastRun: { jobId: 'run-1', planId: plan.id, setupId: setup.id, outcome: 'failed' },
    })
    const dialog = await screen.findByRole('dialog', { name: /stopped with an error/ })
    await t.user.click(within(dialog).getByRole('button', { name: 'Resume from…' }))
    const resume = await screen.findByRole('dialog', { name: 'Resume run?' })
    // no operation known: the first is offered
    expect(within(resume).getByRole('combobox', { name: 'Resume at' })).not.toHaveTextContent(
      /stopped here/,
    )
    await t.user.click(within(resume).getByRole('button', { name: 'Resume run' }))
    expect(t.callsOf('run.job.start').at(-1)).toEqual({
      planId: plan.id,
      setupId: setup.id,
      from: setup.operations[0]!.id,
    })
  })

  it('without a plan: connects with a library machine; homing, jog and zero work (DF31)', async () => {
    const t = await renderRun()
    // by keyboard: open the plan list, up to the first option (manual control), choose it
    within(t.nav()).getByRole('combobox', { name: 'Plan' }).focus()
    await t.user.keyboard('{Enter}')
    await screen.findByRole('option', { name: 'No plan (manual control)' })
    await t.user.keyboard('{ArrowUp}{Enter}')
    const machine = await screen.findByRole('combobox', { name: 'Machine' })
    await waitFor(() => expect(machine).toHaveTextContent(/.+/))
    await connectAndHome(t)
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', machineId: expect.any(String), timeScale: 1 },
    ])
    // DF227 SM1: while simulating another plan restarts the simulation (after a confirmation)
    expect(within(t.nav()).getByRole('combobox', { name: 'Plan' })).toBeEnabled()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    expect(t.callsOf('run.machine.jog')).toHaveLength(2)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await t.user.click(screen.getByRole('button', { name: 'Set Y zero' }))
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['y'] }])
    await expectNoAxeViolations()
  })

  it('a travel refusal is worded at the end of the panel; the notice keeps its place (DF33, DF34)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const notice = within(t.nav()).getByRole('status', { name: 'Status' })
    expect(notice).toHaveTextContent('Ready')
    expect(infoText(within(t.nav()).getByTestId('reason-info'))).toBe('Ready to jog.')
    // DF88: the live G54 and its hint under the Position table
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    expect(within(inspector).getByText(/The work zero is at machine 0/)).toBeInTheDocument()
    t.bridge.handle('run.machine.jog', () => ({
      ok: false,
      retryable: false,
      error: {
        code: 'run.travel',
        message: 'X would leave the travel: max 0 mm, the jog would end at 1 mm',
        issues: [],
        frames: [{ where: 'machineHost.jog', data: { axis: 'x', target: 1, min: -800, max: 0 } }],
      },
    }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    // DF228 RL10: the banner's title "Past the travel", the sentence in its (i) and alert text
    const alert = await within(t.nav()).findByRole('alert', { name: '' })
    expect(alert).toHaveTextContent(
      'X would leave the travel: max 0.000 mm, the jog would end at 1.000 mm.',
    )
    expect(within(alert).getByText('Past the travel')).toBeVisible()
    // after every control: nothing above it moved
    const panelChildren = [...t.nav().querySelectorAll('section, [role="status"]')]
    for (const el of panelChildren)
      expect(el.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(t.nav()).getByRole('status', { name: 'Status' })).toBe(notice)
    await expectNoAxeViolations()
  })

  it('Stop is disabled with its reason when nothing moves, enabled while jogging (DF35)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const stop = within(machineGroup()!).getByRole('button', { name: 'Stop' })
    expect(stop).toHaveAttribute('aria-disabled', 'true')
    expect(stop).toHaveAccessibleDescription('Nothing to stop: the machine is not moving.')
    await t.user.click(stop)
    expect(t.callsOf('run.machine.reset')).toHaveLength(0)
    t.machine.push({ state: 'Jog' })
    await waitFor(() =>
      expect(within(machineGroup()!).getByRole('button', { name: 'Stop' })).not.toHaveAttribute(
        'aria-disabled',
      ),
    )
    await expectNoAxeViolations()
  })

  it('click = step, hold = continuous jog, cancelled on release, key up and window blur (M3, DF88)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const nav = within(t.nav())
    // no jog mode any more (DF88): the step picker stays
    expect(nav.queryByRole('radio', { name: 'Continuous' })).toBeNull()
    expect(nav.getByRole('radio', { name: '10 mm' })).toBeChecked()
    const xPlus = nav.getByRole('button', { name: 'Jog X+' })
    // a click: one step, never a continuous jog
    await t.user.click(xPlus)
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: 2000 }])
    // a hold past the delay: continuous until released
    await t.user.pointer({ keys: '[MouseLeft>]', target: xPlus })
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog').at(-1)).toEqual({
        by: [1, 0, 0],
        feed: 2000,
        continuous: true,
      }),
    )
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(0)
    await t.user.pointer({ keys: '[/MouseLeft]', target: xPlus })
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1))
    expect(t.callsOf('run.machine.jog')).toHaveLength(2)
    // keyboard: Space held on a focused button, released
    const zMinus = nav.getByRole('button', { name: 'Jog Z−' })
    zMinus.focus()
    await t.user.keyboard('[Space>]')
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog').at(-1)).toEqual({
        by: [0, 0, -1],
        feed: 2000,
        continuous: true,
      }),
    )
    await t.user.keyboard('[/Space]')
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2))
    // the window losing focus ends a hold
    await t.user.pointer({ keys: '[MouseLeft>]', target: xPlus })
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(4))
    act(() => void window.dispatchEvent(new Event('blur')))
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(3))
    await t.user.pointer({ keys: '[/MouseLeft]', target: xPlus })
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(3)
    expect(t.callsOf('run.machine.jog')).toHaveLength(4)
    await expectNoAxeViolations(t.container)
  })

  it('jog hotkeys: WASD taps step, Escape stops; not while typing (DF88)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.keyboard('d')
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: 2000 }])
    // typing in the custom step field never jogs
    const field = within(t.nav()).getByRole('textbox', { name: 'Custom jog step (mm)' })
    // (focus, not a click: in jsdom every rect is 0 × 0, so the panel resize handle takes clicks)
    act(() => field.focus())
    await t.user.keyboard('w')
    expect(field).toHaveValue('w')
    expect(t.callsOf('run.machine.jog')).toHaveLength(1)
    act(() => field.blur())
    t.machine.push({ state: 'Jog' })
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
  })

  it('a hold released before the jog is accepted cancels again once it is (M3)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    let accept: (r: CallReply) => void = () => {}
    t.bridge.handle('run.machine.jog', () => new Promise<CallReply>((r) => (accept = r)))
    const nav = within(t.nav())
    const yPlus = nav.getByRole('button', { name: 'Jog Y+' })
    await t.user.pointer({ keys: '[MouseLeft>]', target: yPlus })
    // held past the delay: the continuous jog is on its way, not yet accepted
    await waitFor(() => expect(t.callsOf('run.machine.jog')).toHaveLength(1))
    await t.user.pointer({ keys: '[/MouseLeft]', target: yPlus })
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1))
    await act(async () => accept(ok({})))
    await waitFor(() => expect(t.callsOf('run.machine.jogCancel')).toHaveLength(2))
  })

  it('in Alarm the panel at the end of the navigator says what happened and what to do (M3)', async () => {
    const t = await renderRun()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    const nav = within(t.nav())
    // locked at start ($22=1), no alarm code: the badge and the Homing header say it, no panel
    // here (DF344)
    await screen.findByRole('group', { name: 'Machine' })
    expect(nav.queryByRole('region', { name: 'Needs homing' })).toBeNull()
    // a hard limit: check the switch, Reset and unlock (DF173 G2), home before the next run
    t.machine.push({
      state: 'Alarm',
      alarm: { code: 1, text: 'Hard limit triggered. Machine position is likely lost.' },
    })
    const panel = nav.getByRole('region', { name: 'Alarm' })
    expect(within(panel).getByRole('heading', { name: 'Alarm 1: hard limit' })).toBeInTheDocument()
    const steps = infoText(within(panel).getByTestId('alarm-info'))
    expect(steps).toContain('Next: Check what tripped it: a crash, chips, a loose wire.')
    expect(steps).toMatch(/Reset and unlock \(nothing moves\)/)
    expect(steps).toMatch(/Home the machine before the next run: a hard stop may lose steps\.$/)
    expect(within(panel).getByText(/Controller: Hard limit triggered/)).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    // reset and homed: the panel goes
    const next = { ...t.machine.status }
    delete next.alarm
    t.machine.status = next
    t.machine.push({ state: 'Idle', homed: true })
    expect(nav.queryByRole('region', { name: 'Alarm' })).toBeNull()
  })

  // DF134 (dogfood): a limit switch hit while cleaning after a run; Reset (immediate) has to lead
  // on to Home or Unlock, and a switch still pressed is named
  it('after Reset (immediate) from a hard limit: Home recommended or Unlock; a pressed switch is named (DF134)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const nav = within(t.nav())
    const text = 'Hard limit triggered. Machine position is likely lost.'
    t.machine.push({ state: 'Alarm', positionUnverified: true, alarm: { code: 1, text } })
    // DF173 G2: before the reset, "Reset and unlock" stands in for Unlock
    expect(nav.getByRole('button', { name: 'Reset and unlock' })).toBeEnabled()
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    // reset done, the switch still pressed: release it first
    t.machine.push({ state: 'Alarm', alarm: { code: 1, text, reset: true }, pins: 'X' })
    let panel = nav.getByRole('region', { name: 'Alarm' })
    expect(
      within(panel).getByRole('heading', { name: 'Alarm 1: reset done, still locked' }),
    ).toBeInTheDocument()
    expect(infoText(within(panel).getByTestId('alarm-info'))).toMatch(
      /Next: The X limit switch is still pressed\. Release it, then home\./,
    )
    expect(within(panel).getByText('Inputs active: X limit switch')).toBeInTheDocument()
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    expect(nav.getByText('Release the X limit switch first.')).toBeInTheDocument()
    expect(nav.getByRole('button', { name: 'Unlock' })).toBeEnabled()
    await expectNoAxeViolations(t.container)
    // released: Home (recommended, the primary) or Unlock, one line why
    const released = { ...t.machine.status }
    delete released.pins
    t.machine.status = released
    t.machine.push({ state: 'Alarm' })
    panel = nav.getByRole('region', { name: 'Alarm' })
    expect(infoText(within(panel).getByTestId('alarm-info'))).toMatch(
      /Next: Home the machine \(recommended\): a hard limit stops the motors at once/,
    )
    expect(within(panel).queryByText(/Inputs active/)).toBeNull()
    expect(nav.getByRole('button', { name: 'Home' })).toBeEnabled()
    expect(nav.getByRole('button', { name: 'Unlock' })).toBeEnabled()
    // DF173 G9: no confirmation
    await t.user.click(nav.getByRole('button', { name: 'Unlock' }))
    await waitFor(() => expect(t.callsOf('run.machine.unlock')).toHaveLength(1))
    await expectNoAxeViolations(t.container)
  })

  it('the safety door outside a run: close it, then Reset (immediate) (DF134)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const nav = within(t.nav())
    t.machine.push({ state: 'Door:1', pins: 'D' })
    let panel = nav.getByRole('region', { name: 'Safety door' })
    expect(within(panel).getByRole('heading', { name: 'Safety door open' })).toBeInTheDocument()
    expect(within(panel).getByText('Inputs active: safety door')).toBeInTheDocument()
    const closed = { ...t.machine.status }
    delete closed.pins
    t.machine.status = closed
    t.machine.push({ state: 'Door:0' })
    panel = nav.getByRole('region', { name: 'Safety door' })
    expect(within(panel).getByText(/^Reset \(immediate\) to continue/)).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    t.machine.push({ state: 'Idle' })
    expect(nav.queryByRole('region', { name: 'Safety door' })).toBeNull()
  })

  it('probes Z with the touch plate after a confirmation (M4)', async () => {
    const none = await renderRun()
    await connectAndHome(none)
    // no plate thickness on the machine: no probe control
    expect(within(none.dock()).queryByRole('button', { name: 'Probe Z' })).toBeNull()
    none.unmount()

    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    expect(within(t.dock()).getByText(/Touch plate 10(\.0+)? mm/)).toBeInTheDocument()
    // hardening DF244: Probe Z does not wait for the session probe check, and the tab has no
    // probe input group; the dialog's touch (DF168) is the check, and the tab's chip says Ready
    const button = within(t.dock()).getByRole('button', { name: 'Probe Z' })
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(within(t.dock()).queryByRole('group', { name: 'Probe input' })).toBeNull()
    expect(within(t.dock()).queryByRole('button', { name: 'Touch probe' })).toBeNull()
    const tab = t.dock().querySelector<HTMLElement>('[data-run-tab="probing"]')!
    expect(within(tab).getByText('Ready')).toBeInTheDocument()
    await expectNoAxeViolations(t.dock())
    touchProbe(t) // a touch before the dialog opened does not count for it
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(within(confirm).getByText(/clip on the bit/)).toBeInTheDocument()
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    // DF168: Probe waits for a touch since the dialog opened (a touch before does not count)
    const probe = within(confirm).getByRole('button', { name: 'Probe' })
    const touchGroup = within(within(confirm).getByRole('group', { name: 'Probe touch' }))
    expect(probe).toBeDisabled()
    expect(
      touchGroup.getByText('Touch the plate to the bit: Probe waits until it sees the touch.'),
    ).toBeInTheDocument()
    expect(touchGroup.getByRole('button', { name: 'Touch probe' })).toBeInTheDocument()
    await expectNoAxeViolations()
    t.machine.push({ pins: 'P' })
    expect(
      touchGroup.getByText('Touching: now let go and put the plate under the bit.'),
    ).toBeInTheDocument()
    expect(probe).toBeDisabled()
    t.machine.push({ pins: '' })
    expect(touchGroup.getByText('Touch seen: the probe works.')).toBeInTheDocument()
    expect(probe).toBeEnabled()
    await t.user.click(probe)
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
    // the next Probe Z asks for a new touch
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const again = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(within(again).getByRole('button', { name: 'Probe' })).toBeDisabled()
  })

  // DF168: docs/modes/run-probing.md#a-touch-before-each-probe-z-df168
  it('an advanced user gets the Probe Z dialog too: Probe waits for the touch', async () => {
    const t = await renderRun({ plate: '10', settings: () => ({ advancedUser: true }) })
    await connectAndHome(t)
    touchProbe(t)
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    expect(within(confirm).getByRole('button', { name: 'Probe' })).toBeDisabled()
    touchProbe(t)
    await t.user.click(within(confirm).getByRole('button', { name: 'Probe' }))
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
  })

  it("the toolbar's Resume resumes this window's held Probe Z job (DF82)", async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    touchProbe(t)
    // the probe runs until the test lets job.wait answer
    let finish: () => void = () => {}
    t.bridge.handle(
      'job.wait',
      () =>
        new Promise((resolve) => {
          finish = () => resolve(ok({ state: 'finished', outcome: { ok: true, value: {} } }))
        }),
    )
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    touchProbe(t) // DF168: a touch in every Probe Z dialog
    await t.user.click(
      within(screen.getByRole('alertdialog', { name: 'Probe Z?' })).getByRole('button', {
        name: 'Probe',
      }),
    )
    const group = machineGroup()!
    // held from elsewhere (the job list, an agent): decelerating, then held
    t.machine.push({ state: 'Hold:1' })
    expect(await within(group).findByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Hold:0' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Resume' })).not.toBeDisabled(),
    )
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'probe-1' }])
    // once the probe ended, a Hold without a run offers no Resume (nothing of this window's to resume)
    finish()
    t.machine.push({ state: 'Idle' })
    await waitFor(() => expect(within(group).queryByRole('button', { name: 'Resume' })).toBeNull())
    t.machine.push({ state: 'Hold:0' })
    expect(within(group).queryByRole('button', { name: 'Resume' })).toBeNull()
  })

  // DF82: a hold DFYOM did not send (the machine's hold button, its safety door) is resumed from
  // the toolbar like the app's own (docs/modes/run.md#external-holds-df82)
  it("the machine's hold button and safety door: the badge says so; Resume resumes the run", async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    await waitFor(() => expect(start).not.toBeDisabled())
    await t.user.click(start)
    const group = machineGroup()!
    await within(group).findByText('Running', { selector: '[data-state]' })
    const held = { ...t.machine.status.job!, phase: 'held' as const }
    // the hold button: decelerating, then held by the machine
    t.machine.push({ state: 'Hold:1', holdBy: 'machine' })
    await within(group).findByText('Holding…', { selector: '[data-state]' })
    t.machine.push({ state: 'Hold:0', holdBy: 'machine', job: held })
    await within(group).findByText('Held (machine button)', { selector: '[data-state]' })
    const resume = within(group).getByRole('button', { name: 'Resume' })
    expect(resume).not.toBeDisabled()
    await t.user.click(resume)
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'run-1' }])
    // the safety door: no Resume while it is open; once closed, Resume continues
    t.machine.push({ state: 'Door:1', job: held })
    await within(group).findByText('Door open', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Door:0', job: held })
    await within(group).findByText('Held (door closed)', { selector: '[data-state]' })
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'run-1' }, { jobId: 'run-1' }])
  })

  // hardening DF243 (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243)
  /** The host cleared `holdSpindle` (the next push sends the status without it). */
  function dropHoldSpindle(t: Awaited<ReturnType<typeof renderRun>>): void {
    const { holdSpindle: _, ...rest } = t.machine.status
    t.machine.status = rest
  }

  async function heldRun(t: Awaited<ReturnType<typeof renderRun>>) {
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    await waitFor(() => expect(start).not.toBeDisabled())
    await t.user.click(start)
    const group = machineGroup()!
    await within(group).findByText('Running', { selector: '[data-state]' })
    return { group, held: { ...t.machine.status.job!, phase: 'held' as const } }
  }

  it('DF243: Spindle off in a feed hold: a toggle, waits for Hold:0, gone in laser mode', async () => {
    const t = await renderRun()
    const { group, held } = await heldRun(t)
    const spindleOff = () => within(group).queryByRole('button', { name: 'Spindle off' })
    // not while the run moves
    t.machine.push({ state: 'Run', spindle: 12000 })
    expect(spindleOff()).toBeNull()
    // decelerating: shown, but it waits for the machine to stand still
    t.machine.push({ state: 'Hold:1', holdBy: 'app', job: held, spindle: 12000 })
    const button = await within(group).findByRole('button', { name: 'Spindle off' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleDescription('Wait until the machine stands still')
    await t.user.click(button)
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([])
    t.machine.push({ state: 'Hold:0', holdBy: 'app', job: held, spindle: 12000 })
    await waitFor(() => expect(spindleOff()).toHaveAttribute('aria-disabled', 'false'))
    expect(spindleOff()).toHaveAttribute('aria-pressed', 'false')
    await expectNoAxeViolations()
    await t.user.click(spindleOff()!)
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([{ stop: true }])
    // stopped by the hold: pressed; a second press starts it again
    t.machine.push({ spindle: 0, holdSpindle: 'stopped' })
    await waitFor(() => expect(spindleOff()).toHaveAttribute('aria-pressed', 'true'))
    await expectNoAxeViolations()
    await t.user.click(spindleOff()!)
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([{ stop: true }, { stop: false }])
    // spinning up: Resume and the toggle wait
    t.machine.push({ spindle: 12000, holdSpindle: 'starting' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled(),
    )
    expect(spindleOff()).toHaveAccessibleDescription('Spindle starting')
    // laser mode: no spindle stop
    dropHoldSpindle(t)
    t.machine.push({ laserMode: true })
    await waitFor(() => expect(spindleOff()).toBeNull())
  })

  it('DF243: "Stop spindle on feed hold" stops it once per hold, never again after a start by hand', async () => {
    const t = await renderRun({ settings: () => ({ holdSpindleStop: true }) })
    const { group, held } = await heldRun(t)
    t.machine.push({ state: 'Hold:1', holdBy: 'app', job: held, spindle: 12000 })
    await within(group).findByRole('button', { name: 'Spindle off' })
    expect(t.callsOf('run.machine.holdSpindle')).toEqual([])
    t.machine.push({ state: 'Hold:0' })
    await waitFor(() => expect(t.callsOf('run.machine.holdSpindle')).toEqual([{ stop: true }]))
    t.machine.push({ spindle: 0, holdSpindle: 'stopped' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Spindle off' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    // started by hand in the same hold: left alone
    dropHoldSpindle(t)
    t.machine.push({ spindle: 12000 })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Spindle off' })).toHaveAttribute(
        'aria-pressed',
        'false',
      ),
    )
    expect(t.callsOf('run.machine.holdSpindle')).toHaveLength(1)
    // the next hold stops it again
    t.machine.push({ state: 'Run', job: { ...held, phase: 'streaming' } })
    t.machine.push({ state: 'Hold:0', job: held })
    await waitFor(() => expect(t.callsOf('run.machine.holdSpindle')).toHaveLength(2))
  })

  it("the machine's hold button during this window's Probe Z: Resume resumes the probe (DF82)", async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    touchProbe(t)
    t.bridge.handle('job.wait', () => new Promise(() => {}))
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    touchProbe(t) // DF168: a touch in every Probe Z dialog
    await t.user.click(
      within(screen.getByRole('alertdialog', { name: 'Probe Z?' })).getByRole('button', {
        name: 'Probe',
      }),
    )
    const group = machineGroup()!
    // the safety door: Resume once it is closed
    t.machine.push({ state: 'Door:1' })
    await within(group).findByText('Door open', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Door:0' })
    await within(group).findByText('Held (door closed)', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).not.toBeDisabled()
    // the hold button
    t.machine.push({ state: 'Hold:0', holdBy: 'machine' })
    await within(group).findByText('Held (machine button)', { selector: '[data-state]' })
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'probe-1' }])
  })

  it('at a tool change: Probe Z in the dialog; a miss shows its alarm and Unlock there (M4)', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    // DF204: the touch inline (one group, no "Probe Z?" on top); Probe Z waits for it
    const probe = within(dialog).getByRole('button', { name: 'Probe Z' })
    expect(probe).toBeDisabled()
    const touch = within(dialog).getByRole('group', { name: 'Probe touch' })
    expect(probe).toHaveAccessibleDescription(
      'Touch the plate to the bit: Probe waits until it sees the touch.',
    )
    expect(within(dialog).queryByRole('group', { name: 'Probe input' })).toBeNull()
    touchProbe(t)
    await waitFor(() => expect(probe).toBeEnabled())
    expect(within(touch).getByText('Touch seen: the probe works.')).toBeInTheDocument()
    await t.user.click(probe)
    expect(screen.queryByRole('alertdialog', { name: 'Probe Z?' })).toBeNull()
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
    // the next Probe Z waits for a new touch
    await waitFor(() => expect(probe).toBeDisabled())
    t.machine.push({
      state: 'Alarm',
      alarm: {
        code: 5,
        text: 'Probe fail. Probe did not contact the workpiece within the programmed travel.',
      },
    })
    const panel = within(dialog).getByRole('region', { name: 'Alarm' })
    expect(infoText(within(panel).getByTestId('alarm-info'))).toContain('Unlock and probe again.')
    expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toBeDisabled()
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Unlock' }))
    expect(t.callsOf('run.machine.unlock')).toHaveLength(1)
  })

  // DF170: docs/modes/run-probing.md#probe-z-from-any-height-df170
  it('at the tool-change height: Probe Z from there, the dialog says it seeks down and probes again slowly', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    // DF169: the wait is at the tool-change height near the top of Z, far above the plate
    t.machine.push({
      state: 'Idle',
      mpos: [-200, -150, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    // DF204: the plate text inline in the dialog's touch group
    const touch = within(dialog).getByRole('group', { name: 'Probe touch' })
    expect(
      within(touch).getByText(
        /moves down from where it is until it touches the plate \(homed: at most to the bottom of the Z travel\), backs off and touches it again slowly/,
      ),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
    touchProbe(t)
    await t.user.click(within(dialog).getByRole('button', { name: 'Probe Z' }))
    // no distance from the UI: the host bounds the seek by the travel and the bed
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
  })

  it('overrides in the inspector: ±10 %, reset, rapids; a changed value is explained (M6)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    const section = within(inspector.getByRole('region', { name: 'Overrides' }))
    // Run and Overrides take the inspectors' group header style (DF110 S6): h3 titles, Reset none;
    // DF228 RL8: Machine settings is a dock tab
    expect(inspector.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Run',
      'Overrides',
    ])
    expect(inspector.getByRole('region', { name: 'Reset (immediate)' })).toBeInTheDocument()
    // DF228 RL4: how long an override lasts is the group's (i), never a line under the sliders
    expect(
      inspector.getByRole('button', {
        name: 'About Overrides',
        description: /until reset or the program ends/,
      }),
    ).toBeInTheDocument()
    t.machine.push({ overrides: { feed: 120, rapid: 100, spindle: 100 } })
    const feed = within(section.getByRole('group', { name: 'Feed' }))
    expect(feed.getByText('120 %')).toHaveAttribute('data-changed')
    await expectNoAxeViolations(t.container)
    await t.user.click(feed.getByRole('button', { name: 'Increase feed override by 10 %' }))
    await t.user.click(feed.getByRole('button', { name: 'Reset feed override to 100 %' }))
    const spindle = within(section.getByRole('group', { name: 'Spindle' }))
    expect(spindle.getByRole('button', { name: 'Reset spindle override to 100 %' })).toBeDisabled()
    await t.user.click(spindle.getByRole('button', { name: 'Decrease spindle override by 10 %' }))
    await t.user.click(section.getByRole('radio', { name: '25 %' }))
    expect(t.callsOf('run.override.set')).toEqual([
      { feed: '+10' },
      { feed: 'reset' },
      { spindle: '-10' },
      { rapid: 25 },
    ])
  })

  it('stop without a run cancels a jog', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Jog' })
    await within(machineGroup()!).findByText('Jogging')
    await t.user.click(within(machineGroup()!).getByRole('button', { name: 'Stop' }))
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
  })
})

// DF227 SM1: docs/modes/run-simulation.md#enter-simulation, #ui-sketch, #safety
describe('Run mode: simulation (hardening DF227 SM1)', () => {
  it('Simulate beside Connect: the primary without serial ports, one click, no port asked for', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () => ok({ ports: [] }))
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await nav.findByRole('combobox', { name: 'Serial port' })
    expect(nav.getByTestId('no-ports-info')).toHaveAccessibleDescription(
      'No serial ports found. Connect the controller by USB and refresh.',
    )
    const simulate = nav.getByRole('button', { name: 'Simulate' })
    expect(simulate).toHaveAttribute('data-variant', 'primary')
    expect(nav.getByRole('button', { name: 'Connect' })).not.toHaveAttribute(
      'data-variant',
      'primary',
    )
    expect(simulate).toHaveAccessibleDescription(
      'Practise on a simulated machine and stock. Nothing is sent to a machine; no machine needs to be connected.',
    )
    // no banner, no frame, before
    expect(screen.queryByText('nothing is sent to a machine')).toBeNull()
    await expectNoAxeViolations(t.container)
    const scans = t.callsOf('run.ports.scan').length
    await t.user.click(simulate)
    // the virtual machine, whatever "Connect to" says; no port listed for it
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', planId: expect.any(String), timeScale: 1 },
    ])
    expect(t.callsOf('run.ports.scan')).toHaveLength(scans)
    await screen.findByRole('group', { name: 'Machine' })
    expect(within(machineGroup()!).getByText('Simulation · 1×')).toBeInTheDocument()
  })

  it('with a port found Connect stays the primary and Simulate is secondary', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () =>
      ok({ ports: [{ path: '/dev/cu.usbmodem1101', usb: true }] }),
    )
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    expect(nav.getByRole('button', { name: 'Connect' })).toHaveAttribute('data-variant', 'primary')
    expect(nav.getByRole('button', { name: 'Simulate' })).not.toHaveAttribute(
      'data-variant',
      'primary',
    )
  })

  it("the dock (DF228 RL1): Ctrl+J and Ctrl+Shift+J, F6, the bottom inset beside the banner's top", async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    const viewport = screen.getByRole('main', { name: 'Viewport' })
    const dock = within(viewport).getByRole('region', { name: 'Dock' })
    // RL2: Probing is the default tab, never gCode
    expect(within(dock).getByRole('tab', { name: 'Probing' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(viewport.style.getPropertyValue('--viewport-inset-bottom')).toBe('15rem')
    // View › Dock by key: collapsed to its strip, then expanded with the focus on its tab
    await t.user.keyboard('{Control>}j{/Control}')
    expect(within(dock).getByRole('button', { name: 'Dock' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(viewport.style.getPropertyValue('--viewport-inset-bottom')).toBe('2rem')
    await t.user.keyboard('{Control>}j{/Control}')
    expect(within(dock).getByRole('tab', { name: 'Probing' })).toHaveFocus()
    // View › Maximise dock: the 3D view hides under it
    await t.user.keyboard('{Control>}{Shift>}j{/Shift}{/Control}')
    expect(viewport).toHaveAttribute('data-dock', 'maximised')
    await t.user.keyboard('{Control>}{Shift>}J{/Shift}{/Control}')
    expect(viewport).not.toHaveAttribute('data-dock')
    // F6 from the dock goes on to the inspector or the toolbar, not back into the dock
    await t.user.keyboard('{F6}')
    expect(dock).not.toContainElement(document.activeElement as HTMLElement)
    // the simulation banner's top inset and the dock's bottom inset together
    await t.user.click(nav.getByRole('button', { name: 'Simulate' }))
    await screen.findByRole('group', { name: 'Machine' })
    expect(viewport.style.getPropertyValue('--viewport-inset-top')).toBe('2rem')
    expect(viewport.style.getPropertyValue('--viewport-inset-bottom')).toBe('15rem')
    await expectNoAxeViolations(t.container)
  })

  it('the banner, the frame, Restart and Stop simulation, and the "Simulated" tag', async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('button', { name: 'Simulate' }))
    await screen.findByRole('group', { name: 'Machine' })
    // the banner: a labelled status region at the top of the viewport, the 3D view below it
    const banner = screen.getByRole('status', { name: 'Simulation: nothing is sent to a machine' })
    // DF228 RL4: "Simulation · 1×" with an (i); the name keeps "nothing is sent to a machine"
    expect(within(banner).getByText('Simulation')).toBeVisible()
    expect(within(banner).getByTestId('sim-banner-info')).toBeInTheDocument()
    expect(banner.querySelector('[data-sim-frame]')).not.toBeNull()
    const viewport = screen.getByRole('main', { name: 'Viewport' })
    expect(viewport.style.getPropertyValue('--viewport-inset-top')).toBe('2rem')
    // the section reads Simulation; Restart and Stop instead of Disconnect; no Connect
    expect(nav.getByText('Simulation', { selector: 'span' })).toBeInTheDocument()
    expect(nav.queryByRole('button', { name: 'Disconnect' })).toBeNull()
    expect(nav.queryByRole('button', { name: 'Connect' })).toBeNull()
    expect(nav.getByRole('combobox', { name: 'Time scale' })).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    // the run dialogs carry the tag beside the title; the dialog's name stays the title
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getByText('Simulated')).toBeInTheDocument()
    expect(within(preflight).getByText('Simulation at 1×')).toBeInTheDocument()
    expect(within(preflight).getByRole('button', { name: 'Start simulation' })).toBeInTheDocument()
    // the real machine's wording never shows in a simulation
    expect(within(preflight).queryByText(/on the machine/)).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(preflight).getByRole('button', { name: 'Cancel' }))
    // Restart: close, then the same simulation again
    await t.user.click(nav.getByRole('button', { name: 'Restart simulation' }))
    await waitFor(() => expect(t.callsOf('run.connection.open')).toHaveLength(2))
    expect(t.callsOf('run.connection.close')).toHaveLength(1)
    expect(t.callsOf('run.connection.open')[1]).toEqual(t.callsOf('run.connection.open')[0])
    // Stop: the banner, the frame and the tag go
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Stop simulation' }))
    await waitFor(() => expect(screen.queryByText('nothing is sent to a machine')).toBeNull())
    expect(banner.querySelector('[data-sim-frame]')).toBeNull()
    expect(viewport.style.getPropertyValue('--viewport-inset-top')).toBe('')
    expect(await nav.findByRole('button', { name: 'Simulate' })).toBeInTheDocument()
  })

  it('another plan while simulating asks, then restarts the simulation with it', async () => {
    const t = await renderRun()
    const other = await t.s.create({})
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('button', { name: 'Simulate' }))
    await screen.findByRole('group', { name: 'Machine' })
    const plan = nav.getByRole('combobox', { name: 'Plan' })
    expect(plan).toBeEnabled()
    plan.focus()
    await t.user.keyboard('{Enter}')
    fireEvent.keyDown(await screen.findByRole('option', { name: 'Plan 2' }), { key: 'Enter' })
    const ask = await screen.findByRole('alertdialog', {
      name: 'Restart the simulation with Plan 2?',
    })
    expect(within(ask).getByText('Simulated')).toBeInTheDocument()
    await expectNoAxeViolations()
    // Cancel keeps the simulation and the plan
    await t.user.click(within(ask).getByRole('button', { name: 'Cancel' }))
    expect(t.callsOf('run.connection.close')).toHaveLength(0)
    expect(t.callsOf('run.connection.open')).toHaveLength(1)
    plan.focus()
    await t.user.keyboard('{Enter}')
    fireEvent.keyDown(await screen.findByRole('option', { name: 'Plan 2' }), { key: 'Enter' })
    const again = await screen.findByRole('alertdialog', {
      name: 'Restart the simulation with Plan 2?',
    })
    await t.user.click(within(again).getByRole('button', { name: 'Restart simulation' }))
    await waitFor(() => expect(t.callsOf('run.connection.open')).toHaveLength(2))
    expect(t.callsOf('run.connection.close')).toHaveLength(1)
    expect(t.callsOf('run.connection.open')[1]).toEqual({
      target: 'virtual',
      planId: other,
      timeScale: 1,
    })
  })

  it('Simulate is disabled while a real connection is open, and says why', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () =>
      ok({ ports: [{ path: '/dev/cu.usbmodem1101', usb: true }] }),
    )
    t.bridge.handle('run.connection.open', (args) => {
      const { path, baud } = args as { path: string; baud: number }
      queueMicrotask(() =>
        t.machine.push({
          connection: { state: 'open', target: 'serial', timeScale: 1, port: { path, baud } },
          state: 'Alarm',
        }),
      )
      return ok({ settings: {} })
    })
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    const simulate = nav.getByRole('button', { name: 'Simulate' })
    expect(simulate).toBeDisabled()
    expect(simulate).toHaveAccessibleDescription('Disconnect from the machine to simulate.')
    // nothing of the simulation on a real connection
    expect(screen.queryByText('nothing is sent to a machine')).toBeNull()
    expect(screen.queryByText(/^Simulation ·/)).toBeNull()
    expect(nav.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })
})

describe('Run mode: serial port (docs/modes/run-machine.md#ports-and-the-port-picker)', () => {
  const PORT = '/dev/cu.usbmodem1101'
  function scriptSerial(t: Awaited<ReturnType<typeof renderRun>>, matches: boolean) {
    t.bridge.handle('run.ports.scan', () =>
      ok({
        ports: [
          { path: PORT, manufacturer: 'Arduino (www.arduino.cc)', vendorId: '2341', usb: true },
          { path: '/dev/tty.Bluetooth-Incoming-Port', usb: false },
        ],
      }),
    )
    t.bridge.handle('run.connection.open', (args) => {
      const { path, baud } = args as { path: string; baud: number }
      queueMicrotask(() =>
        t.machine.push({
          connection: { state: 'open', target: 'serial', timeScale: 1, port: { path, baud } },
          state: 'Alarm',
        }),
      )
      return ok({
        target: 'serial',
        settingsCheck: {
          against: 'plan',
          matches,
          homingEnabled: true,
          notInMachine: [],
          differences: matches
            ? []
            : [{ setting: '$130', field: 'travel.x', controller: '400 mm', machine: '300 mm' }],
        },
      })
    })
  }

  it('DF264: offers to update the library machine when the controller’s $$ differs from it', async () => {
    const t = await renderRun({ plate: '10' })
    scriptSerial(t, true)
    // the user's controller after a work area calibration (soft and hard limits off)
    t.bridge.handle('run.settings.check', () =>
      ok({ settings: { '20': 0, '21': 0, '22': 1, '130': 304.3, '131': 201.741, '132': 100 } }),
    )
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    const notice = await waitFor(() => {
      const n = t.nav().querySelector('[data-library-differs]')
      expect(n).not.toBeNull()
      return within(n as HTMLElement)
    })
    expect(notice.getByText('Travel X ($130): 800 mm → 304.3 mm')).toBeInTheDocument()
    expect(notice.getByText('Travel Y ($131): 800 mm → 201.741 mm')).toBeInTheDocument()
    expect(notice.getByText('Soft limits ($20): not set (on) → off')).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    await t.user.click(notice.getByRole('button', { name: 'Update library machine' }))
    await waitFor(() => expect(t.callsOf('library.machine.settings.import')).toHaveLength(1))
    expect(t.callsOf('library.machine.settings.import')[0]).toMatchObject({
      accept: ['$130', '$131', '$20'],
    })
    // the machine now matches: the notice goes
    await waitFor(() => expect(t.nav().querySelector('[data-library-differs]')).toBeNull())
  })

  it('DF363: preselects the machine’s last port and baud when present; a connect remembers them', async () => {
    const other = '/dev/tty.Bluetooth-Incoming-Port'
    const t = await renderRun({ plate: '10', lastPort: { path: other, baud: 57_600 } })
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent(other),
    )
    expect(nav.getByRole('combobox', { name: 'Baud' })).toHaveTextContent('57600')
    // the USB port chosen here is the one remembered after the connect
    const select = nav.getByRole('combobox', { name: 'Serial port' })
    select.focus()
    await t.user.keyboard('{Enter}')
    const option = await screen.findByRole('option', { name: new RegExp(`^${PORT} · Arduino`) })
    act(() => option.focus())
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(select).toHaveTextContent(PORT))
    await t.user.click(await nav.findByRole('button', { name: 'Connect' }))
    await waitFor(() =>
      expect(t.bridge.machinePorts.get(t.s.machineId)).toEqual({
        path: PORT,
        baud: 57_600,
        vendorId: '2341',
      }),
    )
  })

  it('picks a USB port, connects, warns about differing settings and confirms the first Home', async () => {
    const t = await renderRun()
    scriptSerial(t, false)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    // the USB port is chosen; the time scale is the virtual machine's only
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent(
        `${PORT} · Arduino`,
      ),
    )
    expect(nav.queryByRole('combobox', { name: 'Time scale' })).toBeNull()
    expect(nav.getByRole('combobox', { name: 'Baud' })).toHaveTextContent('115200')
    await expectNoAxeViolations(t.container)
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    expect(t.callsOf('run.connection.open').at(-1)).toMatchObject({
      target: 'serial',
      path: PORT,
      baud: 115_200,
    })
    const group = await screen.findByRole('group', { name: 'Machine' })
    expect(within(group).getByText(`Serial · usbmodem1101`)).toBeInTheDocument()
    const alert = await nav.findByRole('alert')
    expect(alert).toHaveTextContent('$130 travel.x is 400 mm on the controller, 300 mm in the plan')
    expect(within(alert).getByRole('button', { name: 'Review' })).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    // Home on a real machine that is not homed asks first
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Home the machine?' })
    expect(t.callsOf('run.machine.home')).toHaveLength(0)
    await t.user.click(within(dialog).getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(1))
  })

  // DF262: an axis chosen in Home's menu asks the same way; the confirmation keeps the focus
  it('Home Y from the Home menu asks first on a real machine', async () => {
    const t = await renderRun({ plate: '10' })
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ singleAxisHoming: true })
    nav.getByRole('button', { name: 'Home one axis' }).focus()
    await t.user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Home one axis' })
    await t.user.click(within(menu).getByRole('menuitem', { name: 'Home Y' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Home the Y axis?' })
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
    expect(t.callsOf('run.machine.home')).toHaveLength(0)
    await t.user.click(within(dialog).getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home').at(-1)).toEqual({ axis: 'Y' }))
  })

  it('"Don\'t ask again" skips the Home confirmation for this machine; Settings asks again (DF88)', async () => {
    // a library machine in the plan: the key the choice is stored under
    const t = await renderRun({ plate: '10' })
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Home the machine?' })
    const dontAsk = within(dialog).getByRole('checkbox', {
      name: 'Don’t ask again for this machine',
    })
    expect(dontAsk).not.toBeChecked()
    await expectNoAxeViolations()
    await t.user.click(dontAsk)
    await t.user.click(within(dialog).getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(1))
    const patch = t.bridge.settingsPatches.at(-1) as { skipHomeConfirm?: string[] }
    expect(patch.skipHomeConfirm).toHaveLength(1)
    // locked again (not homed): Home again, no question
    t.machine.push({ state: 'Alarm', homed: false })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(2))
    expect(screen.queryByRole('alertdialog', { name: 'Home the machine?' })).toBeNull()
    // Settings → Homing confirmation → "Ask again for every machine"
    act(() => t.shell.ui.getState().setSettingsOpen(true))
    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    await t.user.click(
      within(settings).getByRole('button', { name: 'Ask again for every machine' }),
    )
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ skipHomeConfirm: [] })
    expect(
      within(settings).getByRole('button', { name: 'Ask again for every machine' }),
    ).toBeDisabled()
    act(() => t.shell.ui.getState().setSettingsOpen(false))
    t.machine.push({ state: 'Alarm', homed: false })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await screen.findByRole('alertdialog', { name: 'Home the machine?' })
    expect(t.callsOf('run.machine.home')).toHaveLength(2)
  })

  it('the settings warning is checked again after a library change (DF87)', async () => {
    const t = await renderRun()
    scriptSerial(t, false)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await nav.findByRole('alert')
    // the user fixed the machine in the Library: the warning goes without reconnecting
    t.bridge.handle('run.settings.check', () =>
      ok({
        settingsCheck: {
          against: 'plan',
          matches: true,
          homingEnabled: true,
          notInMachine: [],
          differences: [],
        },
      }),
    )
    t.bridge.emitLibraryChange({ kind: 'machine', id: 'm', change: 'updated', revision: 2 })
    await waitFor(() => expect(nav.queryByRole('alert')).toBeNull())
    expect(t.callsOf('run.settings.check').at(-1)).toMatchObject({ planId: expect.any(String) })
  })

  it('DF178: another plan may be chosen on the open serial connection; its copy is checked', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    const other = await t.s.create({})
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    const plan = nav.getByRole('combobox', { name: 'Plan' })
    expect(plan).toBeEnabled()
    t.bridge.handle('run.settings.check', () =>
      ok({
        settingsCheck: {
          against: 'plan',
          matches: false,
          homingEnabled: true,
          notInMachine: [],
          differences: [
            { setting: '$132', field: 'travel.z', controller: '100 mm', machine: '90 mm' },
          ],
        },
      }),
    )
    plan.focus()
    await t.user.keyboard('{Enter}')
    await screen.findByRole('option', { name: 'Plan 2' })
    await t.user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(t.callsOf('run.settings.check').at(-1)).toEqual({ planId: other }))
    expect(await nav.findByRole('alert')).toHaveTextContent('$132 travel.z')
    await expectNoAxeViolations(t.container)
  })

  it('DF178: the pre-flight names a differing machine copy (the simulation keeps its plan until restarted)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.bridge.handle('run.job.check', () =>
      ok({ findings: [], machineDiffers: ['name', 'spindle.maxRpm'] }),
    )
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(
      await within(preflight).findByText(
        /differs from the one you connected with \(name, spindle\.maxRpm\)/,
      ),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('the real-machine pre-flight: plan status, air-cut hint, "Start on the machine" (M2)', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ state: 'Idle', homed: true })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getByText(`Serial port ${PORT} at 115200 baud`)).toBeInTheDocument()
    expect(within(preflight).getByText(/Run it in the air: spindle off/)).toBeInTheDocument()
    expect(within(preflight).getByText('Plan status')).toBeInTheDocument()
    expect(within(preflight).getByText('Draft')).toBeInTheDocument()
    // a draft plan does not run on a real machine as it is (said before the click); DF143:
    // "Finalize and start" finalizes it (draft → settled → finalized), then the checks continue
    expect(within(preflight).queryByRole('button', { name: 'Start on the machine' })).toBeNull()
    const finalize = within(preflight).getByRole('button', { name: 'Finalize and start' })
    const why = within(preflight).getByText(/A real machine runs only finalized plans/)
    expect(finalize.getAttribute('aria-describedby')).toBe(why.id)
    await expectNoAxeViolations(t.container)
    await t.user.click(finalize)
    await waitFor(() =>
      expect(t.callsOf('plan.status.set')).toEqual([
        { planId: expect.any(String), status: 'settledDesign' },
        { planId: expect.any(String), status: 'finalized' },
      ]),
    )
    // once the replica shows it finalized and the checks pass, it starts on the machine
    await waitFor(() => expect(t.callsOf('run.job.start')).toHaveLength(1))
    expect(within(preflight).queryByText('Draft')).toBeNull()
  })

  it('a lost real connection says the machine may still move, in the navigator and the failure dialog (M2)', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ state: 'Idle', homed: true })
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    // the run fails with machine.connection and the connection closes as lost
    t.machine.outcome = {
      ok: false,
      error: {
        code: 'machine.connection',
        message: 'port closed',
        issues: [],
        frames: [{ where: 'GrblSender', data: { reason: 'device disconnected' } }],
      },
    }
    const closed = closedStatus()
    t.machine.push({
      ...closed,
      connection: {
        ...closed.connection,
        lost: { target: 'serial', port: { path: PORT, baud: 115_200 } },
      },
    })
    const dialog = await screen.findByRole('dialog', { name: 'Connection to the machine lost' })
    expect(within(dialog).getByText(/use the emergency stop/)).toBeInTheDocument()
    expect(within(dialog).getByText(/connect again and home the machine/)).toBeInTheDocument()
    await t.user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // the navigator keeps the warning until the next connect
    expect(within(t.nav()).getByRole('alert')).toHaveTextContent(
      'Connection to the machine lost. It may still be moving',
    )
    await expectNoAxeViolations(t.container)
  })

  it('chooses a serial port by default, listed first, and lists the ports at once (DF101)', async () => {
    const bridge = createFakeBridge()
    const s = await planSetup()
    await s.create()
    bridge.bind(s.d)
    scriptMachine(bridge)
    bridge.handle('run.ports.scan', () =>
      ok({ ports: [{ path: PORT, manufacturer: 'Arduino (www.arduino.cc)', usb: true }] }),
    )
    const shell = createShell(bridge)
    shell.ui.getState().setMode('run')
    renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    const nav = within(screen.getByRole('navigation', { name: 'Navigator' }))
    const choice = await nav.findByRole('radiogroup', { name: 'Connect to' })
    const radios = within(choice).getAllByRole('radio')
    expect(radios.map((r) => r.textContent)).toEqual(['Serial port', 'Simulation'])
    expect(radios[0]).toBeChecked()
    // the ports are listed without choosing Serial port first; the USB one is chosen
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent(
        `${PORT} · Arduino`,
      ),
    )
    expect(bridge.calls.filter((c) => c.name === 'run.ports.scan')).toHaveLength(1)
    expect(nav.queryByRole('combobox', { name: 'Time scale' })).toBeNull()
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
  })

  it('says when no port is found', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () => ok({ ports: [] }))
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    // DF228: the select says it; what to do is behind the (i)
    expect(await nav.findByTestId('no-ports-info')).toHaveAccessibleDescription(
      'No serial ports found. Connect the controller by USB and refresh.',
    )
    expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent('No serial ports')
    expect(nav.getByRole('button', { name: 'Connect' })).toBeDisabled()
    await expectNoAxeViolations(t.container)
  })
})

/**
 * Run without a project (DF80): no project bound, the app-scope dispatcher answers the library
 * (a machine with a touch plate), the scripted machine the run commands.
 */
async function renderNoProject(mode: 'run' | 'design' = 'run') {
  const library = (await Library.open(createMemoryLibraryStorage())).unwrap()
  const d = await designDispatcher('App', 'mm', { library })
  const add = await d.dispatch(
    'library.machine.add',
    { values: { ...libraryInput(machineValues()), name: 'Router', probePlateThickness: '10' } },
    { kind: 'ui', id: 'test' },
  )
  const machineId = (add.unwrap().value as { id: string }).id
  const bridge = createFakeBridge()
  bridge.appScope(d, library)
  const machine = scriptMachine(bridge) as Machine & {
    job: (phase: NonNullable<RunStatus['job']>['phase'], extra?: object) => Partial<RunStatus>
  }
  const shell = createShell(bridge)
  shell.ui.getState().setMode(mode)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  // the virtual machine, not the default serial port (DF101)
  if (mode === 'run')
    await r.user.click(await within(nav()).findByRole('radio', { name: 'Simulation' }))
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const dock = () => screen.getByRole('region', { name: 'Dock' })
  return { ...r, bridge, machine, nav, dock, callsOf, machineId, shell }
}

describe('Run mode without a project (DF80)', () => {
  it('controls the machine: library machine, connect, home, jog, zero, probe, overrides, disconnect', async () => {
    const t = await renderNoProject()
    const nav = within(t.nav())
    // no plan to choose: the machine select, with the library's machine chosen
    const connect = await nav.findByRole('button', { name: 'Connect' })
    expect(nav.queryByRole('combobox', { name: 'Plan' })).toBeNull()
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Machine' })).toHaveTextContent('Router'),
    )
    expect(
      nav.getByText(/^The Library machine Run drives: it sets the travel, the soft limits/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'No project open' })).toBeNull()
    // the inspector: the DRO, and the run part as an empty state with Open project
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(inspector.getByRole('table', { name: 'Position' })).toBeInTheDocument()
    expect(
      inspector.getByRole('heading', { name: 'Open a project to run a plan' }),
    ).toBeInTheDocument()
    expect(inspector.getByRole('button', { name: 'Open project' })).toBeEnabled()
    expect(inspector.queryByRole('button', { name: 'Start run' })).toBeNull()
    await expectNoAxeViolations(t.container)

    await waitFor(() => expect(connect).toBeEnabled())
    await t.user.click(connect)
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', machineId: t.machineId, timeScale: 1 },
    ])
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    await t.user.click(nav.getByRole('button', { name: 'Jog X+' }))
    expect(t.callsOf('run.machine.jog')).toEqual([{ by: [10, 0, 0], feed: expect.any(Number) }])
    await t.user.click(inspector.getByRole('button', { name: 'Set Z zero' }))
    expect(t.callsOf('run.workZero.set')).toEqual([{ axes: ['z'] }])
    // the plate thickness comes from the machine profile
    expect(within(t.dock()).getByText(/Touch plate 10(\.0+)? mm/)).toBeInTheDocument()
    touchProbe(t)
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    touchProbe(t)
    await t.user.click(
      within(screen.getByRole('alertdialog', { name: 'Probe Z?' })).getByRole('button', {
        name: 'Probe',
      }),
    )
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])
    const overrides = within(inspector.getByRole('region', { name: 'Overrides' }))
    await t.user.click(
      within(overrides.getByRole('group', { name: 'Feed' })).getByRole('button', {
        name: 'Increase feed override by 10 %',
      }),
    )
    expect(t.callsOf('run.override.set')).toEqual([{ feed: '+10' }])
    await expectNoAxeViolations(t.container)
    await t.user.click(nav.getByRole('button', { name: 'Stop simulation' }))
    await waitFor(() => expect(machineGroup()).toBeNull())
    expect(t.callsOf('run.job.start')).toEqual([])
  })

  it('a run started elsewhere shows from the status; no Start run here (M7)', async () => {
    const t = await renderNoProject()
    await within(t.nav()).findByRole('button', { name: 'Connect' })
    t.machine.push({
      connection: { state: 'open', target: 'virtual', timeScale: 1 },
      state: 'Run',
      homed: true,
      ...t.machine.job('streaming', {
        plan: {
          planId: 'p1',
          planName: 'Plan 1',
          setupId: 's1',
          setupName: 'Top',
          setup: 1,
          setups: 1,
        },
      }),
    })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(await inspector.findByText(/Plan 1/)).toBeInTheDocument()
    expect(inspector.getByText('Started in another window or by an agent.')).toBeInTheDocument()
    expect(inspector.queryByRole('heading', { name: 'Open a project to run a plan' })).toBeNull()
    expect(within(machineGroup()!).getByRole('button', { name: 'Stop' })).toBeEnabled()
  })

  it('the start panel goes to Run without creating a project', async () => {
    const t = await renderNoProject('design')
    const nav = within(t.nav())
    await nav.findByRole('heading', { name: 'No project open' })
    await t.user.click(nav.getByRole('button', { name: 'Go to Run' }))
    expect(screen.getByRole('radio', { name: 'Run' })).toBeChecked()
    expect(await within(t.nav()).findByRole('combobox', { name: 'Machine' })).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
  })
})

const FUSION = [
  '%',
  '(T1 D=6 CR=0 - flat end mill)',
  '(T2 D=3 CR=0 - flat end mill)',
  'G90 G94 G17',
  'G21',
  'T1 M6',
  'S12000 M3',
  'G0 X5 Y5 Z15',
  'G1 Z-1 F300',
  'G1 X40 F800',
  'G0 Z15',
  'T2 M6',
  'S16000 M3',
  'G1 Z-2 F200',
  'G0 Z15',
  'M30',
  '%',
].join('\n')

// Hardening DF293: docs/modes/run.md#no-machine-yet-df293
describe('Run with no machine in the library (DF293)', () => {
  it('New machine… adds one and Run chooses it: no dead end', async () => {
    const library = (await Library.open(createMemoryLibraryStorage())).unwrap()
    const d = await designDispatcher('App', 'mm', { library })
    const bridge = createFakeBridge()
    bridge.appScope(d, library)
    scriptMachine(bridge)
    const shell = createShell(bridge)
    shell.ui.getState().setMode('run')
    const r = renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    const nav = within(screen.getByRole('navigation', { name: 'Navigator' }))
    expect(await nav.findByText('No machines')).toBeInTheDocument()
    await r.user.click(nav.getByRole('button', { name: 'New machine…' }))
    const dialog = await screen.findByRole('dialog', { name: 'New machine' })
    await expectNoAxeViolations()
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await r.user.clear(name)
    await r.user.type(name, 'Router')
    await r.user.click(within(dialog).getByRole('button', { name: 'Add machine' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New machine' })).toBeNull())
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Machine' })).toHaveTextContent('Router'),
    )
    expect(nav.queryByText('No machines')).toBeNull()
  })
})

describe('an external gCode file without a project (DF93)', () => {
  it('main hands the window a file: Run mode, its card and lines, pre-flight, run, status', async () => {
    const t = await renderNoProject('design')
    t.bridge.setRunFile('/cam/fusion.nc', FUSION)
    act(() => t.bridge.emitShowRunFile('/cam/fusion.nc'))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Run' })).toBeChecked())
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(await inspector.findByText('File fusion.nc')).toBeInTheDocument()
    expect(inspector.getByText('1: D=6 CR=0 - flat end mill')).toBeInTheDocument()
    expect(inspector.getByText('2: D=3 CR=0 - flat end mill')).toBeInTheDocument()
    expect(inspector.getByText('X 5.000 to 40.000 mm')).toBeInTheDocument()
    expect(inspector.queryByRole('heading', { name: 'Open a project to run a plan' })).toBeNull()
    // the dock's gCode tab shows the prepared program before the run: M6 became the marker and M0
    const panel = within(screen.getByRole('tabpanel', { name: 'gCode' }))
    expect(
      await panel.findByText('(DFYOM TOOL CHANGE 1: D=6 CR=0 - flat end mill)'),
    ).toBeInTheDocument()
    await expectNoAxeViolations(t.container)

    // connect (the virtual machine, not the default serial port, DF101), home: Start run opens the
    // file's pre-flight
    const nav = within(t.nav())
    await t.user.click(await nav.findByRole('radio', { name: 'Simulation' }))
    const connect = await nav.findByRole('button', { name: 'Connect' })
    await waitFor(() => expect(connect).toBeEnabled())
    await t.user.click(connect)
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    await t.user.click(inspector.getByRole('button', { name: 'Start run' }))
    const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
    expect(preflight.getByText('fusion.nc')).toBeInTheDocument()
    expect(await preflight.findByText('Inside the travel at this work zero.')).toBeInTheDocument()
    expect(t.callsOf('run.job.check')).toEqual([{ file: '/cam/fusion.nc' }])
    await expectNoAxeViolations(t.container)
    await t.user.click(preflight.getByRole('button', { name: 'Start simulation' }))
    expect(t.callsOf('run.job.start')).toEqual([{ file: '/cam/fusion.nc' }])
    // the status names the file (M7 for files)
    t.machine.push(
      t.machine.job('streaming', { file: { name: 'fusion.nc', path: '/cam/fusion.nc' } }),
    )
    expect(await inspector.findByText('File fusion.nc')).toBeInTheDocument()
    expect(inspector.getByRole('progressbar', { name: 'Run progress' })).toBeInTheDocument()
  })

  it('refused lines keep Start disabled; the open button and the recent files ask main', async () => {
    const t = await renderNoProject()
    t.bridge.setRunFile('/cam/g28.nc', 'G21 G90\nG28 G91 Z0\nG0 X1\n')
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    t.bridge.setRunFileChoice('/cam/g28.nc')
    await t.user.click(await inspector.findByRole('button', { name: 'Run gCode file…' }))
    expect(t.bridge.runFileOpens).toEqual([undefined])
    expect(await inspector.findByText('1 line cannot run')).toBeInTheDocument()
    expect(inspector.getByText(/^Line 2: G28/)).toBeInTheDocument()
    expect(inspector.getByRole('button', { name: 'Start run' })).toBeDisabled()
    // close it: the recent files offer it again
    await t.user.click(inspector.getByRole('button', { name: 'Close file' }))
    const recent = within(await inspector.findByRole('navigation', { name: 'Recent files' }))
    await t.user.click(recent.getByRole('button', { name: 'g28.nc' }))
    expect(t.bridge.runFileOpens).toEqual([undefined, '/cam/g28.nc'])
    await inspector.findByText('1 line cannot run')
    await expectNoAxeViolations(t.container)
  })

  it('"Start from here…" on a file\'s line opens the pre-flight at the resume point before it (DF129 RC3)', async () => {
    const t = await renderNoProject()
    const lines = prepareGcodeFile(FUSION).lines
    t.machine.fileLines = lines
    t.bridge.setRunFile('/cam/fusion.nc', FUSION)
    act(() => t.bridge.emitShowRunFile('/cam/fusion.nc'))
    const nav = within(t.nav())
    const connect = await nav.findByRole('button', { name: 'Connect' })
    await waitFor(() => expect(connect).toBeEnabled())
    await t.user.click(connect)
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    const asked = lines.indexOf('G1 X40 F800') + 1
    const point = resumePoints(scanProgram(lines))
      .filter((p) => p.line < asked)
      .at(-1)!.line
    const panel = screen.getByRole('tabpanel', { name: 'gCode' })
    const row = await waitFor(() => panel.querySelector(`[data-line="${asked}"]`)!)
    fireEvent.contextMenu(row)
    await t.user.click(await screen.findByRole('menuitem', { name: 'Start from here…' }))
    const preflight = within(await screen.findByRole('dialog', { name: 'Start run?' }))
    expect(
      preflight.getByText(
        `Line ${asked} is not a resume point: the run starts at the pass start on line ${point} before it.`,
      ),
    ).toBeInTheDocument()
    expect(
      await preflight.findByText(/^The run first waits at tool 1: D=6 CR=0 - flat end mill$/),
    ).toBeInTheDocument()
    expect(t.callsOf('run.job.check').at(-1)).toEqual({ file: '/cam/fusion.nc', fromLine: point })
    // the asked line anyway: inside the cut
    await t.user.click(preflight.getByRole('button', { name: `Start at line ${asked} anyway` }))
    expect(await preflight.findByText(/^The line starts in the material/)).toBeInTheDocument()
    const start = preflight.getByRole('button', { name: `Start at line ${asked}` })
    await waitFor(() => expect(start).toBeEnabled())
    await expectNoAxeViolations(t.container)
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toEqual([
      { file: '/cam/fusion.nc', fromLine: asked, programHash: 'hash-1' },
    ])
  })

  it('a file that cannot be read says so', async () => {
    const t = await renderNoProject()
    t.bridge.setRunFile('/cam/gone.nc', null)
    act(() => t.bridge.emitShowRunFile('/cam/gone.nc'))
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(await inspector.findByText('Cannot read gone.nc')).toBeInTheDocument()
    // DF228: one banner titled by the file, its reason behind the (i); no box inside a box
    expect(inspector.getAllByRole('alert')).toHaveLength(1)
    expect(inspector.getByRole('alert')).toHaveTextContent(/^Cannot read gone\.nc/)
    expect(inspector.getByRole('button', { name: 'About Cannot read gone.nc' })).toBeInTheDocument()
    expect(inspector.getByRole('button', { name: 'Details' })).toBeInTheDocument()
    expect(inspector.queryByText('File gone.nc')).toBeNull()
    expect(inspector.getByRole('button', { name: 'Close file' })).toBeEnabled()
    await expectNoAxeViolations(t.container)
  })
})

// DF129 RC5: the recovery panel (docs/modes/run-recovery.md#implementation-rc5)
describe('Recovery panel (DF129 RC5)', () => {
  /** A plan run streaming, then lost: the status main pushes with the interruption. */
  async function interrupted(
    t: Awaited<ReturnType<typeof renderRun>>,
    patch: { programHash?: string; reason?: 'connectionLost' | 'controllerReset' } = {},
  ) {
    const plan = t.plan()
    const setup = plan.setups[0]!
    const ops = setup.operations
    if (t.machine.status.job === undefined) await streaming(t)
    t.machine.outcome = {
      ok: false,
      error: { code: 'machine.connection', message: 'connection lost', issues: [], frames: [] },
    }
    const lost = patch.reason !== 'controllerReset'
    t.machine.status = {
      ...closedStatus(),
      connection: {
        state: lost ? 'closed' : 'open',
        timeScale: 1,
        ...(lost
          ? {
              lost: { target: 'virtual' as const },
              reconnect: { phase: 'waiting' as const, attempt: 1, nextAt: Date.now() + 4000 },
            }
          : { target: 'virtual' as const }),
      },
      ...(lost ? {} : { state: 'Alarm', homed: false }),
    }
    t.machine.push({
      lastRun: {
        jobId: 'run-1',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'failed',
        operations: ops.map((o) => o.id),
        interruption: {
          reason: patch.reason ?? 'connectionLost',
          at: '2026-11-27T14:32:07Z',
          startedAt: '2026-11-27T14:09:07Z',
          lines: 20,
          sent: 19,
          acknowledged: 17,
          executing: 16,
          executingFrom: 'estimate',
          lastReport: {
            at: '2026-11-27T14:32:06.800Z',
            state: 'Run',
            mpos: [-290, -190, -51],
            wpos: [12, 10, -1.5],
            feed: 600,
            spindle: 18000,
          },
          workZero: { start: [0, 0, 0], last: [0, 0, 0] },
          tool: { n: 1, name: 'Flat 6' },
          operation: { planOperationId: ops[0]!.id, label: 'Pocket 1' },
          spindle: { dir: 'cw', rpm: 18000 },
          programHash: patch.programHash ?? 'hash-1',
          suggestion: { line: 15, kind: 'pass' },
          safest: { line: 10, kind: 'operation', label: 'Pocket 1 · tool 1: Flat 6' },
        },
      },
    })
  }

  async function streaming(t: Awaited<ReturnType<typeof renderRun>>) {
    const plan = t.plan()
    const setup = plan.setups[0]!
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
      }),
    })
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await within(inspector).findByText(plan.name)
  }

  it('the sheet, then one step at a time: reconnect, check, home, the work zero, resume near where it stopped', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t)
    // the failure dialog is the short, calm sheet
    const sheet = await screen.findByRole('dialog', { name: 'Run interrupted' })
    expect(within(sheet).getByText(/23 min into the run/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /stopped with an error/ })).toBeNull()
    await t.user.click(within(sheet).getByRole('button', { name: 'Show the steps' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = within(inspector).getByRole('region', { name: 'Run interrupted' })
    // no "Start run" while the panel shows, nor "No run yet…" (RC6 screenshots)
    expect(within(inspector).queryByRole('button', { name: 'Start run' })).toBeNull()
    expect(within(inspector).queryByText(/^No run yet/)).toBeNull()
    // the run scene asks once for the plan's missing toolpaths, to draw them with the ghost (RC6)
    await waitFor(() =>
      expect(t.callsOf('plan.toolpath.generate')).toEqual([{ planId: t.plan().id }]),
    )
    // where the job was, each with its source
    expect(panel).toHaveTextContent('Pocket 1 (operation 1 of')
    expect(panel).toHaveTextContent('Tool 1: Flat 6')
    expect(panel).toHaveTextContent('X 12.000 Y 10.000 Z -1.500')
    expect(panel).toHaveTextContent('0.2 s before the run ended')
    expect(panel).toHaveTextContent('Around lines 16–17 · up to 19 sent')
    expect(panel).toHaveTextContent('may have continued up to line 19')
    expect(panel).toHaveTextContent('Estimated from the last status report.')
    // step 1: the safety line and the live reconnect state
    const steps = within(panel).getByRole('list', { name: 'Steps' })
    expect(within(steps).getByRole('button', { name: /Make it safe/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(panel).toHaveTextContent('May still be moving · spindle may be on')
    expect(panel).toHaveTextContent(/Reconnecting… attempt 1 failed, next in [1-4] s/)
    await expectNoAxeViolations()
    await t.user.click(within(panel).getByRole('button', { name: 'Reconnect now' }))
    expect(t.bridge.recoveries).toEqual(['reconnectNow'])
    // reconnected: locked, not homed; step 1 ticks itself, step 2 opens
    t.machine.push({
      connection: {
        state: 'open',
        target: 'virtual',
        timeScale: 1,
        reconnect: { phase: 'reconnected', attempt: 2 },
      },
      state: 'Alarm',
      homed: false,
    })
    expect(await within(steps).findByRole('button', { name: /Check the machine/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(panel).toHaveTextContent('Reconnected · spindle output off')
    await t.user.click(within(panel).getByRole('checkbox', { name: 'Bit intact and tight' }))
    await t.user.click(within(panel).getByRole('checkbox', { name: 'Chips cleared' }))
    await t.user.click(within(panel).getByRole('button', { name: 'Checked' }))
    expect(panel).toHaveTextContent('2 of 3 checked')
    // step 3: home (the virtual machine: no confirmation)
    await t.user.click(await within(panel).findByRole('button', { name: 'Home the machine' }))
    expect(t.callsOf('run.machine.home').length).toBeGreaterThanOrEqual(2)
    // step 4: the work zero as during the run; the stock was not ticked: re-zero X/Y
    expect(await within(panel).findByText(/^Same as the run · X /)).toBeVisible()
    expect(panel).toHaveTextContent('Stock moved · set X and Y zero')
    // Go to the last position: GoTo's safe order, confirmed first
    await t.user.click(within(panel).getByRole('button', { name: 'Go to the last position' }))
    const go = await screen.findByRole('dialog', { name: 'Go to the last position?' })
    // DF214: homed at the top (no envelope: GRBL's default pull-off, Z −1): no lift to MPos 0,
    // the Z switch, as before; across at the top
    expect(within(go).getByRole('list')).toHaveTextContent(/Across to X/)
    expect(within(go).getByRole('list')).not.toHaveTextContent('Up to Z')
    await t.user.click(within(go).getByRole('button', { name: 'Move' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.jog').map((a) => (a as { to?: number[] }).to?.[0])).toContain(
        -290,
      ),
    )
    await t.user.click(within(panel).getByRole('button', { name: 'The work zero is right' }))
    // step 5: the options, the suggestion first and marked
    const near = await within(panel).findByRole('button', { name: /Resume near where it stopped/ })
    expect(near).toHaveTextContent('Recommended')
    expect(near).toHaveTextContent('line 15')
    expect(
      within(panel).getByRole('button', { name: /Resume from the operation’s start/ }),
    ).toHaveTextContent('line 10')
    await expectNoAxeViolations()
    await t.user.click(near)
    // the RC3 pre-flight at the suggested line, bound to the run's program
    const preflight = await screen.findByRole('dialog', { name: 'Start run?' })
    const start = await within(preflight).findByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(start).toBeEnabled())
    await t.user.click(start)
    expect(t.callsOf('run.job.start').at(-1)).toMatchObject({
      planId: t.plan().id,
      fromLine: 15,
      programHash: 'hash-1',
    })
  })

  it('a program changed since the run: the pre-flight says so and does not start at the line', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await interrupted(t, { programHash: 'another', reason: 'controllerReset' })
    await t.user.click(await screen.findByRole('button', { name: 'Later' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = within(inspector).getByRole('region', { name: 'Run interrupted' })
    // a controller reset: no "Make it safe" step (the reset stopped it)
    expect(within(panel).queryByRole('button', { name: /Make it safe/ })).toBeNull()
    expect(panel).toHaveTextContent('The controller restarted by itself')
    t.machine.push({ state: 'Idle', homed: true })
    await t.user.click(within(panel).getByRole('button', { name: /Choose how to continue/ }))
    await t.user.click(within(panel).getByRole('button', { name: /Resume near where it stopped/ }))
    const preflight = await screen.findByRole('dialog', { name: 'Start run?' })
    expect(
      await within(preflight).findByText(
        'The plan changed since the run: resume from an operation instead.',
      ),
    ).toBeVisible()
    expect(within(preflight).getByRole('button', { name: /Start/ })).toBeDisabled()
  })

  it('"The machine lost power" after a Stop; "Dismiss…" asks once (Q171)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await streaming(t)
    t.machine.outcome = {
      ok: false,
      error: { code: 'op.aborted', message: 'aborted', issues: [], frames: [] },
    }
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Idle' })
    // DF228 RL4: a quiet option with a confirmation, no "The machine lost power" help block
    const power = await within(inspector).findByRole('button', { name: 'The machine lost power…' })
    expect(power).toHaveAccessibleDescription(/marks the position lost/)
    await t.user.click(power)
    expect(t.bridge.recoveries).toEqual([])
    const ask = screen.getByRole('alertdialog', { name: 'The machine lost power?' })
    await t.user.click(within(ask).getByRole('button', { name: 'Mark the position lost' }))
    expect(t.bridge.recoveries).toEqual(['powerLost'])
    // main answers with the record: the panel takes the run section
    await interrupted(t, { reason: 'controllerReset' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    await t.user.click(within(panel).getByRole('button', { name: 'Dismiss…' }))
    expect(panel).toHaveTextContent('Forget where the job stopped?')
    await t.user.click(within(panel).getByRole('button', { name: 'Forget it' }))
    expect(t.bridge.recoveries).toEqual(['powerLost', 'dismiss'])
  })
})

describe('After a crash (DF129 RC6)', () => {
  const lines = ['G21 G90', 'G0 Z5', 'G0 X0 Y0', 'G1 Z-1 F300', 'G1 X10 F600', 'G1 X20', 'G1 X30']
  /** The record main restores at launch from a leftover journal: a file run on `machine`. */
  function launched(
    t: Awaited<ReturnType<typeof renderRun>>,
    machine: { target: 'virtual' | 'serial'; port?: { path: string; baud: number } },
    file: 'same' | 'changed' | 'missing' = 'same',
  ) {
    t.machine.push({
      lastRun: {
        jobId: 'run-9',
        file: { name: 'lid.nc', path: '/w/lid.nc' },
        outcome: 'failed',
        interruption: {
          reason: 'appCrashed',
          at: '2026-11-27T14:32:07Z',
          startedAt: '2026-11-27T14:09:07Z',
          lines: lines.length,
          sent: 7,
          acknowledged: 6,
          executing: 5,
          executingFrom: 'estimate',
          lastReport: {
            at: '2026-11-27T14:32:06.800Z',
            state: 'Run',
            mpos: [-290.123456, -190.654321, -51.5],
            wpos: [-1234.567, -2345.678, -101.5],
            feed: 600,
            spindle: 18000,
          },
          workZero: { start: [0, 0, 0], last: [0, 0, 0] },
          spindle: { dir: 'cw', rpm: 18000 },
          programHash: 'hash-9',
          suggestion: { line: 4, kind: 'pass' },
          launch: { machine, file, program: true },
        },
      },
    })
  }

  it('offered at launch: Run mode, open the file, connect to the virtual machine; axe-clean', async () => {
    const t = await renderRun()
    t.bridge.setRunFile('/w/lid.nc', lines.join('\n'))
    t.shell.ui.getState().setMode('design')
    launched(t, { target: 'virtual' })
    // main asks the first window to show the panel: Run mode
    t.bridge.emitShowRecovery()
    await waitFor(() => expect(t.shell.ui.getState().mode).toBe('run'))
    await t.user.click(await screen.findByRole('button', { name: 'Inspector' }))
    const inspector = await screen.findByRole('complementary', { name: 'Inspector' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    expect(panel).toHaveTextContent('DFYOM was closed unexpectedly while the run was streaming')
    expect(panel).toHaveTextContent('File lid.nc')
    // the long coordinates: each axis one unbreakable piece
    expect(within(panel).getAllByText(/^(X -1234\.567|Y -2345\.678)$/)).toHaveLength(2)
    // the virtual machine: no "Make it safe" step (nothing ran on after the app went)
    expect(within(panel).queryByRole('button', { name: /Make it safe/ })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(panel).getByRole('button', { name: 'Open file' }))
    await waitFor(() =>
      expect(within(panel).queryByRole('button', { name: 'Open file' })).toBeNull(),
    )
    // the file is ready, but an interrupted run is not "No run yet…"
    expect(within(inspector).queryByText(/^No run yet/)).toBeNull()
    // the checklist, then connect: never by itself after a restart (Q158)
    await t.user.click(within(panel).getByRole('button', { name: 'Checked' }))
    // DF228 RL10: a label; the reason is its (i)
    expect(await within(panel).findByText('Only on your click')).toBeVisible()
    expect(within(panel).getByRole('button', { name: 'Why by hand' })).toHaveAccessibleDescription(
      /DFYOM does not connect by itself after a restart/,
    )
    expect(t.callsOf('run.connection.open')).toHaveLength(0)
    await t.user.click(within(panel).getByRole('button', { name: 'Start the simulation' }))
    await waitFor(() => expect(t.callsOf('run.connection.open')).toHaveLength(1))
    expect(t.callsOf('run.connection.open')[0]).toMatchObject({ target: 'virtual' })
  })

  it('a serial machine: Make it safe first; a port that is not listed says so; a changed file', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    launched(
      t,
      { target: 'serial', port: { path: '/dev/cu.usbmodem1101', baud: 115_200 } },
      'changed',
    )
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    expect(within(panel).getByRole('button', { name: /Make it safe/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(panel).toHaveTextContent('the spindle may still be on')
    expect(panel).toHaveTextContent('The file changed since the run')
    expect(within(panel).getByRole('button', { name: 'Locate file…' })).toBeVisible()
    await t.user.click(
      within(panel).getByRole('button', { name: 'Connect to /dev/cu.usbmodem1101' }),
    )
    expect(await within(panel).findByText('/dev/cu.usbmodem1101 not listed')).toBeVisible()
    expect(within(panel).getByRole('status')).toHaveTextContent(
      '/dev/cu.usbmodem1101 is not listed: plug the machine in, then connect.',
    )
    expect(t.callsOf('run.connection.open')).toHaveLength(0)
    await expectNoAxeViolations()
  })

  it('the Position menu: "The machine lost power…" while idle, confirmed (Q171)', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const openMenu = async () => {
      within(inspector).getByRole('button', { name: 'Position options' }).focus()
      await t.user.keyboard('{Enter}')
      return screen.findByRole('menuitem', { name: /The machine lost power/ })
    }
    // not connected: the entry says when it is offered
    const off = await openMenu()
    expect(off).toHaveAttribute('aria-disabled', 'true')
    expect(off).toHaveTextContent('Only while the machine is connected, homed and idle.')
    await t.user.keyboard('{Escape}')
    await connectAndHome(t)
    await t.user.click(await openMenu())
    const ask = await screen.findByRole('alertdialog', { name: 'The machine lost power?' })
    await expectNoAxeViolations()
    await t.user.click(within(ask).getByRole('button', { name: 'Mark the position lost' }))
    expect(t.bridge.recoveries).toEqual(['powerLost'])
  })
})

describe('Saved at a change, reopened at launch (DF203, DF209)', () => {
  it('closed while it waited at a tool change: the wait, not "cutting", and the change suggested', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const plan = t.plan()
    const setup = plan.setups[0]!
    t.machine.push({
      lastRun: {
        jobId: 'run-7',
        planId: plan.id,
        setupId: setup.id,
        outcome: 'failed',
        operations: setup.operations.map((o) => o.id),
        interruption: {
          reason: 'appClosed',
          at: '2026-12-01T14:32:07Z',
          startedAt: '2026-12-01T13:09:07Z',
          lines: 4780,
          sent: 4154,
          acknowledged: 4154,
          executing: 4151,
          executingFrom: 'estimate',
          lastReport: {
            at: '2026-12-01T14:32:06.800Z',
            state: 'Hold:0',
            mpos: [-290, -190, -1],
            wpos: [12, 10, 40],
            feed: 0,
            spindle: 0,
          },
          workZero: { start: [0, 0, 0], last: [0, 0, 0] },
          tool: { n: 1, name: 'V 60' },
          operation: { planOperationId: setup.operations[0]!.id, label: 'Chamfer 1' },
          waiting: { kind: 'toolChange', tool: { n: 2, name: '3 mm flat' } },
          spindle: { dir: 'off', rpm: 0 },
          programHash: 'hash-7',
          suggestion: { line: 4160, kind: 'operation', label: 'Pocket 2 · tool 2: 3 mm flat' },
          safest: { line: 4160, kind: 'operation', label: 'Pocket 2 · tool 2: 3 mm flat' },
          launch: {
            machine: { target: 'serial', port: { path: '/dev/cu.usbmodem1101', baud: 115_200 } },
            program: true,
          },
        },
      },
    })
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const panel = await within(inspector).findByRole('region', { name: 'Run interrupted' })
    expect(panel).toHaveTextContent(
      /DFYOM was closed at \d\d:\d\d:\d\d while the run waited at the tool change to tool 2: 3 mm flat\./,
    )
    expect(panel).toHaveTextContent(
      'It was waiting at the tool change to tool 2: 3 mm flat. Nothing was cutting: the lines before it (up to 4154) were done.',
    )
    expect(panel).toHaveTextContent('Tool 2: 3 mm flat (tool 1 done)')
    expect(panel).not.toHaveTextContent('cutting around')
    expect(panel).not.toHaveTextContent('into the program')
    expect(panel).not.toHaveTextContent('Chamfer 1')
    // quitting stopped the machine under control: no "Make it safe"
    expect(within(panel).queryByRole('button', { name: /Make it safe/ })).toBeNull()
    await t.user.click(within(panel).getByRole('button', { name: /Choose how to continue/ }))
    const card = within(panel).getByRole('button', { name: /Resume at the change it waited at/ })
    expect(card).toHaveTextContent('From line 4160')
    // the option's sentence (and the reason it waits) is the card's description
    expect(card).toHaveAccessibleDescription(
      /^From line 4160: the run waits for tool 2 first, as it did\. Nothing is cut again\./,
    )
    await expectNoAxeViolations()
  })

  it('the run the last session finished: said, and the next setup’s change once connected; the dialog says it is saved', async () => {
    const t = await renderRun({ bottom: true })
    const [bottom] = t.plan().setups
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    t.machine.push({
      lastRun: {
        jobId: 'run-8',
        planId: t.plan().id,
        setupId: bottom!.id,
        outcome: 'done',
        operations: bottom!.operations.map((o) => o.id),
        completed: {
          at: '2026-12-01T14:32:07Z',
          plan: { planName: t.plan().name, setupName: 'Bottom', setup: 1, setups: 2 },
        },
      },
    })
    const note = await within(inspector).findByText(/^Finished /)
    expect(note).toHaveTextContent(`${t.plan().name}, setup 1 of 2 (Bottom) · Next: setup 2 (Top)`)
    expect(within(inspector).queryByRole('list', { name: 'Ready to run' })).toBeNull()
    const go = within(inspector).getByRole('button', { name: 'Continue with setup 2' })
    expect(go).toBeDisabled()
    expect(go).toHaveAccessibleDescription('Connect the machine to continue.')
    await expectNoAxeViolations()
    await connectAndHome(t)
    // a real connection: the setup-change dialog says the run is saved there
    t.machine.push({
      connection: {
        state: 'open',
        target: 'serial',
        port: { path: '/dev/cu.usbmodem1101', baud: 115_200 },
        timeScale: 1,
      },
    })
    await t.user.click(within(inspector).getByRole('button', { name: 'Continue with setup 2' }))
    const prompt = await screen.findByRole('dialog', { name: 'Setup change: setup 2, Top' })
    expect(
      within(prompt).getByText(
        'DFYOM saved the run here. If the app closes, it reopens at this change.',
      ),
    ).toBeVisible()
  })
})

// docs/modes/run-tool-setter-outline.md#ui-sketch (DF172 TS2)
describe('tool setter (DF172 TS2)', () => {
  const SPOT = { x: '-700', y: '-20' }
  /** The scripted machine moves where it is jogged and answers the setter probe. */
  function scriptSetter(
    t: Awaited<ReturnType<typeof renderRun>>,
    outcome: (step: string) => { ok: true; value: unknown } | { ok: false; error: AppErrorData },
  ) {
    t.bridge.handle('run.machine.jog', (a) => {
      const { to } = a as { to: [number, number, number] }
      setTimeout(() => t.machine.push({ state: 'Idle', mpos: to, wpos: to }), 0)
      return ok({})
    })
    let step = ''
    t.bridge.handle('run.machine.probeSetter', (a) => {
      step = (a as { step: string }).step
      return ok({ jobId: `setter-${step}` })
    })
    t.bridge.handle('job.wait', (a) => {
      const { jobId } = a as { jobId: string }
      if (!jobId.startsWith('setter-'))
        return ok({ state: 'finished', outcome: { ok: true, value: {} } })
      return ok({ state: 'finished', outcome: outcome(step) })
    })
  }

  it('Machine settings › Tool setter: Use current position, Wait here too, the Z work-area warning', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({ mpos: [-512.5, -18.25, -1] })
    const inspector = openSettings(t)
    // DF228 copy sweep: the group's explanation is its (i), not a sentence under the title
    const setter = within(inspector.getByRole('region', { name: 'Tool setter' }))
    expect(infoText(setter.getByRole('button', { name: 'About Tool setter' }))).toMatch(
      /^Where the plate lies as a tool setter/,
    )
    expect(setter.queryByText(/Where the plate lies/, { ignore: '[hidden]' })).toBeNull()
    const x = inspector.getByRole('combobox', { name: 'Setter X (machine)' })
    expect(x).toHaveValue('')
    const use = inspector.getByRole('button', { name: 'Use current position' })
    await t.user.click(use)
    await waitFor(() => expect(x).toHaveValue('-512.5'))
    expect(inspector.getByRole('combobox', { name: 'Setter Y (machine)' })).toHaveValue('-18.25')
    // no Z far side marked: a missed probe could reach the Z bottom switch
    expect(setter.getByText('Z work area not marked')).toBeInTheDocument()
    expect(infoText(setter.getByRole('button', { name: 'About Z work area not marked' }))).toMatch(
      /^Calibrate the Z work area first/,
    )
    // the wait right above the setter (the tool-change X/Y unset)
    await t.user.click(inspector.getByRole('button', { name: 'Wait for tool changes here too' }))
    expect(inspector.getByRole('combobox', { name: 'Tool-change X (machine)' })).toHaveValue(
      '-512.5',
    )
    await t.user.click(inspector.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(t.callsOf('library.machine.update')).toHaveLength(1))
    const update = t.callsOf('library.machine.update')[0] as {
      values: { toolSetter?: object; toolChange?: object }
    }
    expect(update.values.toolSetter).toEqual({ x: '-512.5', y: '-18.25' })
    expect(update.values.toolChange).toEqual({ x: '-512.5', y: '-18.25' })
    await expectNoAxeViolations()
  })

  it('Use current position is refused before homing', async () => {
    const t = await renderRun({ plate: '10' })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    const inspector = openSettings(t)
    const use = inspector.getByRole('button', { name: 'Use current position' })
    expect(use).toBeDisabled()
    // DF228 copy sweep: a chip, the sentence in its (i) and the button's description
    const setter = within(inspector.getByRole('region', { name: 'Tool setter' }))
    expect(setter.getByText('Home first')).toBeInTheDocument()
    expect(infoText(setter.getByRole('button', { name: 'About Home first' }))).toBe(
      'Home the machine first: the tool setter is a machine position.',
    )
    expect(use).toHaveAccessibleDescription(
      'Home the machine first: the tool setter is a machine position.',
    )
    expect(
      setter.queryByText('Home the machine first: the tool setter is a machine position.', {
        ignore: '[hidden]',
      }),
    ).toBeNull()
    await expectNoAxeViolations()
  })

  it('tool change without a reference: Measure first, its steps, the DF168 touch, then back', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: { contact: -58, height: -8 } }))
    t.machine.push({
      state: 'Idle',
      mpos: [-100, -100, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const cards = within(
      within(dialog).getAllByRole('list', { name: 'Steps' }).at(-1)!,
    ).getAllByRole('listitem')
    expect(cards[0]).toHaveTextContent(
      'Measure the tool in the spindle on the tool setter before you take it out',
    )
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(within(block).getByText('No setter reference')).toBeInTheDocument()
    // the setter block leads; today's surface touch-off stays below it
    const probeZ = within(dialog).getByRole('button', { name: 'Probe Z' })
    expect(block.compareDocumentPosition(probeZ) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(dialog).getByText('Or touch off on the surface')).toBeInTheDocument()
    // the steps before the press (machine coordinates, the setter at the tool-change height)
    const steps = within(block).getByRole('list', { name: 'Steps' })
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '1 · To the setter X -700.000 Y -20.000',
      '2 · Probe down, at most to the bottom of the Z travel',
      '3 · Back to where the move started',
    ])
    const measure = within(block).getByRole('button', { name: 'Measure on the setter' })
    expect(measure).toBeDisabled()
    // no Re-zero or Check without a reference
    expect(within(block).queryByRole('button', { name: 'Re-zero on the setter' })).toBeNull()
    await expectNoAxeViolations()
    // DF168: a touch of the plate to the bit since the dialog opened (DF244: the only check)
    touchProbe(t)
    await waitFor(() => expect(measure).toBeEnabled())
    await t.user.click(measure)
    await waitFor(() =>
      expect(within(block).getByText(/Setter reference measured: 8.000 mm below/)).toBeVisible(),
    )
    expect(t.callsOf('run.machine.probeSetter')).toEqual([{ step: 'measure', planId: t.plan().id }])
    // to the setter at the height it was at, then back to where the move started (RQ6)
    expect(t.callsOf('run.machine.jog')).toEqual([
      { to: [-700, -20, -1], feed: 2000 },
      { to: [-100, -100, -1], feed: 2000 },
    ])
  })

  // hardening DF172: the offset 3D probe hangs below most bits (run-tool-setter-outline.md#safety)
  it('a 3D probe on the carriage: Probe Z and the setter wait for "3D probe retracted or removed"', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT, carriage3d: true })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: { contact: -58, height: -8 } }))
    touchProbe(t)
    // the navigator's Probe Z: the confirmation asks after the touch
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    const probe = within(confirm).getByRole('button', { name: 'Probe' })
    const retract = within(confirm).getByRole('checkbox', { name: '3D probe retracted or removed' })
    expect(retract).not.toBeChecked()
    touchProbe(t)
    expect(
      within(confirm).getByText(/The 3D probe on the Z carriage may hang below the bit/),
    ).toBeInTheDocument()
    expect(probe).toBeDisabled()
    await t.user.click(retract)
    expect(within(confirm).getByText('Touch seen: the probe works.')).toBeInTheDocument()
    expect(probe).toBeEnabled()
    await expectNoAxeViolations()
    await t.user.click(probe)
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10 }])

    // the tool-change dialog: the setter block and the inline Probe Z share the tick
    t.machine.push({
      state: 'Idle',
      mpos: [-100, -100, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    const measure = within(block).getByRole('button', { name: 'Measure on the setter' })
    touchProbe(t)
    await waitFor(() =>
      expect(within(block).getByText(/may hang below the bit/)).toBeInTheDocument(),
    )
    expect(measure).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toBeDisabled()
    await t.user.click(
      within(block).getByRole('checkbox', { name: '3D probe retracted or removed' }),
    )
    await waitFor(() => expect(measure).toBeEnabled())
    expect(within(dialog).getByRole('button', { name: 'Probe Z' })).toBeEnabled()
    await t.user.click(measure)
    await waitFor(() => expect(t.callsOf('run.machine.probeSetter')).toHaveLength(1))
  })

  it('without a 3D probe on the carriage nothing more is asked', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    touchProbe(t)
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Probe Z' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Probe Z?' })
    expect(within(confirm).queryByRole('checkbox')).toBeNull()
  })

  it('tool change with a reference: Check and Re-zero, the bound, the card; stale says why', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({
      ok: true,
      value: { contact: -61, height: -8, workZero: [-400, -300, -53] },
    }))
    const measuredAt = new Date(2026, 11, 5, 14, 2).getTime()
    t.machine.push({
      state: 'Idle',
      mpos: [-700, -20, -1],
      envelope: { travel: [800, 800, 100], homingMask: 0, pullOff: 1, softLimits: true },
      toolSetter: { height: -8, measuredAt, lowestContact: -58 },
      ...t.machine.job('toolChange', {
        toolChange: { n: 2, name: 'Drill 6', surface: 'Facing 1 floor, 0.50 below the stock top' },
      }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(within(dialog).getAllByRole('list', { name: 'Steps' }).at(-1)).toHaveTextContent(
      'Re-zero the new tool on the tool setter: DFYOM moves to it, probes and sets Z for Facing 1 floor, 0.50 below the stock top. The plate must not have moved since 14:02.',
    )
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(within(block).getByText('Setter: 8.000 mm below the stock top · 14:02')).toBeVisible()
    expect(within(block).getByRole('button', { name: 'Check on the setter' })).toBeInTheDocument()
    const rezero = within(block).getByRole('button', { name: 'Re-zero on the setter' })
    // at the spot already: the probe only, 30 mm below the lowest contact
    expect(within(block).getByRole('list', { name: 'Steps' })).toHaveTextContent(
      '2 · Probe down at most to Z -88.000',
    )
    expect(
      within(block).getByText(
        'The bit moves down at most to machine Z -88.000, 30.000 mm below the lowest contact on the setter.',
      ),
    ).toBeVisible()
    touchProbe(t)
    await waitFor(() => expect(rezero).toBeEnabled())
    await expectNoAxeViolations()
    await t.user.click(rezero)
    await waitFor(() =>
      expect(within(block).getByText('Z set on the setter for Facing 1 floor.')).toBeVisible(),
    )
    expect(t.callsOf('run.machine.probeSetter')).toEqual([{ step: 'rezero', planId: t.plan().id }])
    // stale: G54 Z written otherwise; Measure again with the reason
    t.machine.push({ toolSetter: { height: -8, measuredAt, stale: 'zeroChanged' } })
    await waitFor(() => expect(within(block).getByText('Measure again')).toBeVisible())
    expect(dialog.querySelector('[data-setter-stale]')).toHaveTextContent(
      'Z zero changed after the setter reference was measured: measure the reference again.',
    )
    expect(within(block).queryByRole('button', { name: 'Re-zero on the setter' })).toBeNull()
    expect(within(block).getByRole('button', { name: 'Measure on the setter' })).toBeInTheDocument()
  })

  it('a missed probe says where the plate should be; nothing more moves', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => {
      t.machine.push({ state: 'Alarm', alarm: { code: 5, text: 'Probe fail.' } })
      const error: AppErrorData = { code: 'run.state', message: 'ALARM:5', issues: [], frames: [] }
      return { ok: false, error }
    })
    t.machine.push({
      state: 'Idle',
      mpos: [-700, -20, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    touchProbe(t)
    const measure = within(block).getByRole('button', { name: 'Measure on the setter' })
    await waitFor(() => expect(measure).toBeEnabled())
    await t.user.click(measure)
    expect(
      await within(block).findByText(
        'No contact on the tool setter (Alarm 5): is the plate at machine X -700.000 Y -20.000 and the clip on the bit? Unlock, then try again.',
      ),
    ).toBeVisible()
    expect(t.callsOf('run.machine.jog')).toEqual([])
  })

  it('the Probing tab: reference line, Measure with its confirmation, Clear', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: {} }))
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    expect(probing.getByText('No setter reference')).toBeInTheDocument()
    // hardening DF244: Measure does not wait for the session probe check (its confirmation does)
    const measure = probing.getByRole('button', { name: 'Measure on the tool setter' })
    expect(measure).toBeEnabled()
    await t.user.click(measure)
    const confirm = await screen.findByRole('alertdialog', { name: 'Measure on the tool setter?' })
    expect(within(confirm).getByRole('list', { name: 'Steps' })).toHaveTextContent(
      'To the setter X -700.000 Y -20.000',
    )
    // DF168: Measure waits for a touch since the confirmation opened
    expect(within(confirm).getByRole('button', { name: 'Measure on the setter' })).toBeDisabled()
    await expectNoAxeViolations()
    await t.user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    t.machine.push({ toolSetter: { height: -8, measuredAt: Date.now() } })
    await t.user.click(await probing.findByRole('button', { name: 'Clear' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.probeSetter')).toEqual([
        { step: 'clear', planId: t.plan().id },
      ]),
    )
  })

  // Hardening DF172 TS3: docs/modes/run-tool-setter-outline.md#implementation-notes-ts3
  it('TS3: a kept reference is offered after a reconnect and at the resume’s tool wait; Use, then Re-zero', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    scriptSetter(t, () => ({ ok: true, value: { height: -8 } }))
    const measuredAt = new Date(2026, 11, 5, 14, 2).getTime()
    const kept = { height: -8, measuredAt, lowestContact: -58, workZeroZ: -50 }
    // reconnected: the host has none, main offers the one it kept
    t.machine.push({ keptToolSetter: kept })
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    expect(
      await probing.findByText('Setter: 8.000 mm below the stock top · 14:02'),
    ).toBeInTheDocument()
    expect(probing.getByText('Kept')).toBeInTheDocument()
    expect(probing.getByRole('button', { name: 'Use kept reference' })).toBeEnabled()
    await expectNoAxeViolations()

    // the resume's tool wait: the card leads to the re-zero, the block offers Use (no touch needed)
    t.machine.push({
      state: 'Idle',
      mpos: [-700, -20, -1],
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(within(dialog).getAllByRole('list', { name: 'Steps' }).at(-1)).toHaveTextContent(
      'The plate must not have moved since 14:02.',
    )
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(block.querySelector('[data-setter-reference="kept"]')).toHaveTextContent(
      'Setter: 8.000 mm below the stock top · 14:02',
    )
    expect(block.querySelector('[data-setter-kept]')).toHaveTextContent(
      'Use the setter reference from 14:02? The plate must not have moved, and Z zero is unchanged since.',
    )
    // never used by itself: no Re-zero until Use
    expect(within(block).queryByRole('button', { name: 'Re-zero on the setter' })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(block).getByRole('button', { name: 'Use kept reference' }))
    await waitFor(() =>
      expect(t.callsOf('run.machine.probeSetter')).toEqual([
        { step: 'restore', planId: t.plan().id },
      ]),
    )
    // nothing moved; the host has it now: Check and Re-zero as with any reference
    expect(t.callsOf('run.machine.jog')).toEqual([])
    const { keptToolSetter: _used, ...rest } = t.machine.status
    t.machine.status = rest
    t.machine.push({ toolSetter: { height: -8, measuredAt, lowestContact: -58 } })
    await waitFor(() =>
      expect(within(block).queryByRole('button', { name: 'Use kept reference' })).toBeNull(),
    )
    expect(within(block).getByRole('button', { name: 'Re-zero on the setter' })).toBeInTheDocument()
  })

  it('TS3: a kept reference of another setup is not offered during its run', async () => {
    const t = await renderRun({ plate: '10', toolSetter: SPOT })
    await connectAndHome(t)
    t.machine.push({
      state: 'Idle',
      keptToolSetter: { height: -8, setupId: 'other-setup', measuredAt: 0, workZeroZ: -50 },
      ...t.machine.job('toolChange', {
        toolChange: { n: 2, name: 'Drill 6' },
        plan: {
          planId: t.plan().id,
          planName: t.plan().name,
          setupId: t.plan().setups[0]!.id,
          setupName: 'Setup 1',
          setup: 1,
          setups: t.plan().setups.length,
        },
      }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    const block = within(dialog).getByRole('region', { name: 'Tool setter' })
    expect(within(block).getByText('No setter reference')).toBeInTheDocument()
    expect(within(block).queryByRole('button', { name: 'Use kept reference' })).toBeNull()
  })
})

// Hardening DF228 RL3: the Operations section first in the navigator (the plan and setup selects,
// the setup's operations from the plan before a run, the card and list of a run), nothing of it in
// the inspector's Run group (docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator)
describe('Run mode: operations at the top of the navigator (DF228 RL3)', () => {
  it('opens with Operations: the plan select, the setup’s operations from the plan, no card', async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    expect(nav.getAllByRole('heading', { level: 3 })[0]).toHaveTextContent('Passes')
    const section = nav.getByRole('region', { name: 'Passes' })
    // the setup hint behind the section's (i), the section's description
    expect(section).toHaveAccessibleDescription(/^One program per setup, run in this order;/)
    expect(within(section).getByTestId('section-info')).toBeInTheDocument()
    expect(within(section).getByRole('combobox', { name: 'Plan' })).toBeInTheDocument()
    // before a run: the plan's passes (PW7) in machining order, all pending, no card
    const list = within(section).getByRole('list', { name: 'Passes' })
    const expected = planResumePoints(t.plan(), undefined)
    const rows = within(list).getAllByRole('button')
    expect(rows).toHaveLength(expected.length)
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(expected.map(() => 'pending'))
    expect(rows[0]).toHaveAccessibleName(
      `${expected[0]!.label}, Pending, Tool ${expected[0]!.tool}: ${expected[0]!.toolName}`,
    )
    expect(screen.queryByRole('region', { name: 'Current operation' })).toBeNull()
    // more than five: a viewport with Show all
    expect(list).toHaveAttribute('data-viewport')
    expect(
      within(section).getByRole('button', { name: `Show all ${expected.length}` }),
    ).toBeVisible()
    // a row shows its toolpath alone in the 3D view (no job yet); again: back to all
    await t.user.click(rows[1]!)
    expect(rows[1]).toHaveAttribute('aria-pressed', 'true')
    expect(runStoreOf(t.bridge).getState().focusedOperation).toEqual({
      jobId: '',
      index: -1,
      id: expected[1]!.planOperationId,
    })
    await t.user.click(rows[1]!)
    expect(runStoreOf(t.bridge).getState().focusedOperation).toBeUndefined()
    // the Run group in the inspector keeps Start run, not the operations
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    expect(within(inspector).queryByRole('list', { name: 'Operations' })).toBeNull()
    expect(within(inspector).getByRole('button', { name: 'Start run' })).toBeInTheDocument()
    await expectNoAxeViolations(t.nav())
  })

  it('the setup select joins the plan select; no plan: the machine select and no list', async () => {
    const t = await renderRun({ bottom: true })
    const section = within(t.nav()).getByRole('region', { name: 'Passes' })
    expect(within(section).getByRole('combobox', { name: 'Setup' })).toHaveTextContent('1. Bottom')
    within(section).getByRole('combobox', { name: 'Plan' }).focus()
    await t.user.keyboard('{Enter}')
    await screen.findByRole('option', { name: 'No plan (manual control)' })
    await t.user.keyboard('{ArrowUp}{Enter}')
    expect(await within(section).findByRole('combobox', { name: 'Machine' })).toBeInTheDocument()
    expect(within(section).queryByRole('list', { name: 'Operations' })).toBeNull()
    expect(within(section).queryByRole('combobox', { name: 'Setup' })).toBeNull()
  })

  it('a run keeps the card’s box from its start; the list stays the plan’s until main times it', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    const setup = plan.setups[0]!
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
      }),
    })
    const section = within(t.nav()).getByRole('region', { name: 'Passes' })
    const card = await within(section).findByRole('region', { name: 'Current operation' })
    expect(card).toHaveTextContent('Up next')
    expect(card).toHaveTextContent(planResumePoints(plan, undefined)[0]!.label)
    // "Stop and start next" keeps its place, hidden, until the program is timed
    expect(within(card).queryByRole('button', { name: 'Stop and start next' })).toBeNull()
    expect(card.querySelector('[data-reserved]')).not.toBeNull()
    expect(within(section).getAllByRole('button', { name: /, Pending/ }).length).toBeGreaterThan(1)
    // DF247: once the executing line is known the card never says "Up next": it names the plan
    // operation at that line from the program's first lines
    const points = planResumePoints(plan, undefined)
    const second = points.find((p) => p.planOperationId !== points[0]!.planOperationId)!
    t.bridge.setRunProgram({
      jobId: 'run-1',
      lines: Array.from({ length: 40 }, () => 'G1 X1'),
      sections: [],
      operations: [
        { planOperationId: points[0]!.planOperationId, fromLine: 2 },
        { planOperationId: second.planOperationId, fromLine: 20 },
      ],
    })
    t.machine.push({
      state: 'Run',
      ...t.machine.job('streaming', {
        executing: 25,
        plan: {
          planId: plan.id,
          planName: plan.name,
          setupId: setup.id,
          setupName: setup.name,
          setup: 1,
          setups: 1,
        },
      }),
    })
    await waitFor(() => expect(card).toHaveTextContent('Running'))
    expect(card).not.toHaveTextContent('Up next')
    const name = second.pass === undefined ? second.label : second.label.split(' · ')[0]!
    expect(card).toHaveTextContent(name)
  })
})

// Hardening DF228 RL5: the first active (i) of Run (docs/conventions/info-tips.md#adoption):
// Homing, Go to work zero, Probe Z, the tool setter; each opens its views inline under its row,
// a `show` toggles the run scene's highlight through the run store.
describe('Run mode: active (i) (DF228 RL5)', () => {
  const ENVELOPE = { travel: [800, 800, 100], homingMask: 0, pullOff: 1, softLimits: true } as const

  it('Homing: the cycle inline; the corner in the 3D view from the views menu, remembered', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({ envelope: ENVELOPE })
    const section = within(t.nav()).getByRole('region', { name: 'Homing' })
    const info = within(section).getByRole('button', { name: 'About Homing' })
    expect(info).toHaveAttribute('data-info-id', 'run.homing')
    expect(info).toHaveAttribute('aria-haspopup', 'menu')
    await t.user.click(info)
    const view = within(section).getByRole('group', { name: 'Homing cycle' })
    expect(within(view).getAllByRole('img')[0]!.getAttribute('aria-label')).toMatch(/back right/i)
    await expectNoAxeViolations(t.nav())
    await t.user.keyboard('{Escape}')
    info.focus()
    await t.user.keyboard('{Shift>}{F10}{/Shift}')
    await t.user.click(await screen.findByRole('menuitemradio', { name: 'Homing corner' }))
    expect(runStoreOf(t.bridge).getState().infoShow).toBe('homing')
    expect(info).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(t.bridge.settingsPatches).toContainEqual({
        infoChoices: { 'run.homing': 'show' },
      }),
    )
    await t.user.click(info)
    expect(runStoreOf(t.bridge).getState().infoShow).toBeUndefined()
  })

  it('Go to work zero: an (i) that shows the path while the move can go', async () => {
    const t = await renderRun({ plate: '10' })
    const section = () => within(t.nav()).getByRole('region', { name: 'Homing' })
    expect(within(section()).queryByTestId('go-zero-info')).toBeNull()
    await connectAndHome(t)
    t.machine.push({ envelope: ENVELOPE, workZero: [-400, -300, -50], wpos: [399, 299, 49] })
    const info = await within(section()).findByTestId('go-zero-info')
    expect(info).toHaveAttribute('aria-pressed', 'false')
    await t.user.click(info)
    expect(runStoreOf(t.bridge).getState().infoShow).toBe('workZero')
    expect(info).toHaveAttribute('aria-pressed', 'true')
  })

  it('Probe Z and the tool setter: the plate sketch, the cycle and the setter height inline', async () => {
    const t = await renderRun({ plate: '10', toolSetter: { x: '-700', y: '-20' } })
    await connectAndHome(t)
    const probing = within(within(t.dock()).getByRole('tabpanel', { name: 'Probing' }))
    await t.user.click(probing.getByTestId('probe-z-info'))
    const plate = probing.getByRole('group', { name: 'Plate and Z0' })
    expect(within(plate).getByRole('img').getAttribute('aria-label')).toMatch(/10/)
    await expectNoAxeViolations()
    within(plate).getByRole('button', { name: 'Other views' }).focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('menuitemradio', { name: 'Probe cycle' }))
    expect(probing.getByRole('group', { name: 'Probe cycle' })).toBeInTheDocument()

    t.machine.push({ toolSetter: { height: -8, measuredAt: Date.now() } })
    const setter = probing.getByTestId('setter-info')
    await t.user.click(setter)
    const sketch = probing.getByRole('group', { name: 'Setter height' })
    expect(within(sketch).getByRole('img').getAttribute('aria-label')).toMatch(/8/)
    await expectNoAxeViolations()
    fireEvent.contextMenu(setter)
    await t.user.click(await screen.findByRole('menuitemradio', { name: 'Setter spot' }))
    expect(runStoreOf(t.bridge).getState().infoShow).toBe('setter')
  })
})

// DF229 HL4 (docs/plans/proposal-help-tips.md#4-slices): Run's control tooltips are the shared
// Tooltip with the control's name, its shortcut and one short line (HLQ3); every (i) is a compact
// help tip whose More › opens its article in the Help window.
describe('Run mode: help tips and control tooltips (DF229 HL4)', () => {
  /** The tooltip a control's hover opens; closed again after. */
  async function tooltipOf(t: Awaited<ReturnType<typeof renderRun>>, el: HTMLElement) {
    await t.user.hover(el)
    const tip = await screen.findByRole('tooltip')
    const text = tip.textContent ?? ''
    await t.user.unhover(el)
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    return text
  }

  it('every (i) in the navigator, the dock and the inspector is a help tip with More ›', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    // a section's tip is its description, in standard terms with typical values
    expect(within(t.nav()).getByRole('region', { name: 'Homing' })).toHaveAccessibleDescription(
      /^Home \(\$H\) finds machine zero at each limit switch/,
    )
    expect(within(t.nav()).getByRole('region', { name: 'Jog' })).toHaveAccessibleDescription(
      /Click jogs one step.*Typical: Step 0\.1–1 mm/,
    )
    const infos = [t.nav(), t.dock(), inspector].flatMap((root) =>
      within(root)
        .queryAllByRole('button', { name: /^About / })
        .filter((b) => b.closest('[hidden]') === null),
    )
    expect(infos.length).toBeGreaterThanOrEqual(6)
    // each (i) names the article its More › (and F1 on it) opens
    const missing = infos
      .filter((i) => !i.hasAttribute('data-help-article'))
      .map((i) => i.getAttribute('aria-label'))
    expect(missing).toEqual([])
    // Homing's tip open: More › opens its article; axe with it open
    const homing = within(t.nav()).getByRole('button', { name: 'About Homing' })
    await t.user.hover(homing)
    const tip = await screen.findByRole('tooltip')
    await expectNoAxeViolations()
    await t.user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(t.bridge.helpOpens.at(-1)).toBe('homing#in-run')
  })

  it('control tooltips: the name, the shortcut and one short line, never a sentence', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const dro = within(inspector).getByRole('table', { name: 'Position' })
    const nav = within(t.nav())
    const reset = within(inspector).getByRole('button', { name: 'Reset (immediate)' })
    const tips = {
      setZero: await tooltipOf(t, within(dro).getByRole('button', { name: 'Set X zero' })),
      goZero: await tooltipOf(t, within(dro).getByRole('button', { name: 'Go to work Z zero' })),
      jog: await tooltipOf(t, nav.getByRole('button', { name: 'Jog X+' })),
      goToWorkZero: await tooltipOf(t, nav.getByRole('button', { name: 'Go to work zero' })),
      reset: await tooltipOf(t, reset),
    }
    expect(tips.setZero).toBe('Set X zeroWork X 0 here (G54) · nothing moves')
    expect(tips.goZero).toBe('Go to work Z zeroMoves Z only')
    expect(tips.jog).toMatch(/^Jog X\+/)
    expect(tips.goToWorkZero).toMatch(/^Go to work zeroSafe height, then/)
    expect(tips.reset).toBe('Reset (immediate)Alarm 3 if moving · home again')
    for (const text of Object.values(tips)) expect(text).not.toMatch(/\.$/)
    // the explanation stays the control's description
    expect(reset).toHaveAccessibleDescription(/Resets the controller at once/)
  })
})
