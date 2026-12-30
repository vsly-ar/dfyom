// Test-only: the Run mode UI harness shared by the RunMode*.test.tsx files (split by topic so
// they run in parallel, hardening DF434): the fake bridge with a project holding a real plan
// (core plan fixture) and a scripted machine that answers the run commands and pushes statuses
// as main does. Not app code. Doc: docs/conventions/ui.md#run-mode-safety-ui, #testing
import type { StartZero } from '../../../../core/run/zero-level'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { expect, onTestFinished, vi } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { libraryInput, machineValues } from '../../../../core/library/library.fixture'
import { cutPassNewPiece } from '../../../../core/plan/passes/cut-pass'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import type { ZeroMoved } from '../../../../core/run/zero-moved'
import { resumePoints, resumeProgram, scanProgram } from '../../../../core/run/recovery'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { CallReply } from '../../../../shared/preload-api'
import { DEFAULT_SETTINGS, type AppSettings } from '../../../../shared/settings'
import type { RememberedPort } from '../../../../shared/remembered-views'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, type FakeBridge } from '../../test/bridge'
import { renderUi } from '../../test/render'
import type { AirPassView } from './run-store'

export const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })

/** The program `run.job.check` answers (DF129 RC3): two passes, the second entering on a ramp. */
export const TWO_PASSES = [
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

/** DF694: core's refusals of a start that counts on the last run (src/core/run/piece.ts). */
const PIECE_UNKNOWN: AppErrorData = {
  code: 'run.state',
  message: 'this start counts on the last run',
  issues: [
    {
      path: ['piece'],
      rule: 'pieceUnknown',
      message: 'this start counts on the last run',
      params: {
        finished: 'Facing 1',
        stopped: '',
        at: new Date(2026, 10, 20, 15, 2).toISOString(),
      },
    },
  ],
  frames: [],
}
const pieceUnknown = (ended: true | undefined): AppErrorData =>
  ended === undefined
    ? PIECE_UNKNOWN
    : {
        ...PIECE_UNKNOWN,
        issues: PIECE_UNKNOWN.issues.map((i) => ({ ...i, params: { ...i.params, ended } })),
      }
const ADVICE: AppErrorData = {
  code: 'plan.check',
  message:
    'Facing 1 is not known to be cut on this piece, at this X/Y zero: start at Facing 1, or tick “Everything before this start is cut”',
  issues: [{ path: ['from'], rule: 'earlierUnfinished', message: 'Pocket 1 counts on Facing 1' }],
  frames: [],
}

export interface Machine {
  status: RunStatus
  push(patch: Partial<RunStatus>): void
  progress: { done: number; total: number; label: string }
  outcome: { ok: true; value: unknown } | { ok: false; error: AppErrorData } | undefined
  /** The command of the job `job.get` answers for. */
  jobName: string
  /** `softLimit` findings `run.job.check` answers (DF46). */
  findings: { rule: string; params: Record<string, number | string> }[]
  /** `run.job.check { airPass }`'s answer for a lift (undefined: the default one), or a refusal. */
  air: (lift: number | undefined) => AirPassView | AppErrorData
  /** DF712: the first tool `run.job.check` says the run waits at. */
  waitsForTool?: { n: number; name: string }
  /** DF1572: the surface the check says Z0 has to be on. */
  zeroNeeded?: StartZero
  /** Alpha SF8: how far the cuts go below the stock (mm). */
  belowStock?: number
  /** DF1587: later tools past the Z travel, `run.job.check`'s warnings. */
  laterTools?: readonly PlanWarning[]
  /** DF1234: how far the work zero moved since the stop, on a start that goes on (not a new piece). */
  zeroMoved?: ZeroMoved
  /** DF1121: an operation before the start that an earlier version of the app cut by another path. */
  cutChanged?: string
  /** DF695: an earlier operation not known to be finished; the start is allowed. */
  unfinished?: string
  /** DF1629: a finished operation the plan cuts otherwise now, by id. */
  edited?: { id: string; label: string; setupId: string }
  /** SF6: the cuts before a start line `run.job.check` does not know to be made. */
  uncut?: { operation: string; from: number; to: number; z?: number; since?: string }
  /** DF129 RC3: a file's prepared lines, for `run.job.check { file, fromLine }`. */
  fileLines?: readonly string[]
  /** The plan's program instead of `TWO_PASSES`. */
  planLines?: readonly string[]
  /** DF248: the plan operations the check's program names, one operation start each (line 10 on). */
  placeOps?: readonly string[]
  /**
   * DF694: the starts (by `from` or `fromLine`, '' the beginning) that count on the last run's
   * record: refused without `piece`, and with a new one ("start at Facing 1").
   */
  pieceStarts?: readonly (string | number)[]
  /** DF1692: maybe another piece now (`PieceFacts.ended`). */
  pieceEnded?: true
  /** DF1222: the point near the last run's stop the check's program names. */
  near?: { line: number; pass: number; programHash: string }
  /** DF1238: the plan as it is now, for its pass marks on a new piece. */
  plan?: () => PlanDTO
}

/** Answers the run commands like main and the virtual machine would, and pushes statuses. */
export function scriptMachine(bridge: FakeBridge): Machine {
  const m: Machine = {
    status: closedStatus(),
    push(patch) {
      const z = m.status.workZero[2]
      m.status = { ...m.status, ...patch }
      // UXR4: a Z zero set again ends the wait's `zUnset`, as the host has it
      if (patch.job === undefined && patch.workZero !== undefined && patch.workZero[2] !== z)
        touchedOff()
      act(() => bridge.emitRunStatus(m.status))
    },
    progress: { done: 0, total: 20, label: 'facing1 · tool 1: Flat 6' },
    outcome: undefined,
    jobName: 'run.job.start',
    findings: [],
    air: (lift) => ({
      lift: lift ?? 20.5,
      defaultLift: 20.5,
      gap: (lift ?? 20.5) - 18.5,
      low: (lift ?? 20.5) < 20.5,
      lowered: 0,
      // of a file that is no tilted setup's
      stockTop: 0,
      cut: [],
    }),
  }
  const touchedOff = () => {
    const { job: j } = m.status
    if (j?.zUnset === undefined) return
    const { zUnset: _, ...rest } = j
    m.status = { ...m.status, job: rest }
  }
  const job = (phase: NonNullable<RunStatus['job']>['phase'], extra = {}) => ({
    job: {
      jobId: 'run-1',
      phase,
      line: m.progress.done + 1,
      startedAt: '2026-11-20T10:00:00Z',
      elapsedSeconds: 65,
      ...(phase === 'toolChange' ? { zUnset: 'tool' as const } : {}),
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
    queueMicrotask(() => {
      touchedOff()
      m.push({ workZero: m.status.mpos, wpos: [0, 0, 0] })
    })
    return ok({ workZero: m.status.mpos })
  })
  bridge.handle('run.job.start', () => {
    queueMicrotask(() => m.push({ state: 'Run', ...job('streaming') }))
    return ok({ jobId: 'run-1' })
  })
  bridge.handle('job.get', () =>
    ok(
      m.outcome
        ? { name: m.jobName, state: 'finished', progress: m.progress, outcome: m.outcome }
        : { name: m.jobName, state: 'running', progress: m.progress },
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
    const { setupId, fromLine, program, file, from, piece, airPass } = a as {
      setupId?: string
      airPass?: { lift?: number }
      fromLine?: number
      program?: boolean
      file?: string
      from?: string
      piece?: 'same' | 'new' | 'cut'
    }
    // DF1238: core's own refusal of the plan as it is now
    const plan = m.plan?.()
    if (piece === 'new' && airPass === undefined && plan !== undefined) {
      const whole = cutPassNewPiece(plan, setupId ?? plan.setups[0]!.id, 'run.job.check')
      if (whole.isErr()) return { ok: false, error: whole.unwrapErr().toJSON(), retryable: false }
    }
    const air = airPass === undefined ? undefined : m.air(airPass.lift)
    if (air !== undefined && 'code' in air) return { ok: false, error: air, retryable: false }
    if (
      airPass === undefined &&
      piece !== 'same' &&
      piece !== 'cut' &&
      m.pieceStarts?.includes(from ?? fromLine ?? '') === true
    )
      return {
        ok: false,
        error: piece === 'new' ? ADVICE : pieceUnknown(m.pieceEnded),
        retryable: false,
      }
    const lines = (file === undefined ? m.planLines : m.fileLines) ?? TWO_PASSES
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
      ...(air === undefined ? {} : { airPass: air }),
      ...(m.waitsForTool === undefined ? {} : { waitsForTool: m.waitsForTool }),
      ...(m.zeroNeeded === undefined ? {} : { zeroNeeded: m.zeroNeeded }),
      ...(m.belowStock === undefined ? {} : { belowStock: m.belowStock }),
      ...(m.laterTools === undefined ? {} : { warnings: m.laterTools }),
      ...(m.zeroMoved === undefined || piece === 'new' || (from ?? fromLine) === undefined
        ? {}
        : { zeroMoved: m.zeroMoved }),
      ...(m.cutChanged === undefined || piece !== 'same'
        ? {}
        : { warnings: [{ rule: 'cutChanged', params: { label: m.cutChanged } }] }),
      ...(m.uncut === undefined || piece === 'cut' || fromLine === undefined || air !== undefined
        ? {}
        : { uncut: m.uncut }),
      ...(m.unfinished === undefined || piece === 'cut'
        ? {}
        : { warnings: [{ rule: 'earlierUnfinished', params: { after: m.unfinished } }] }),
      ...(m.edited === undefined || piece !== 'same' || from === m.edited.id
        ? {}
        : {
            warnings: [
              { rule: 'earlierUnfinished', params: { after: m.unfinished ?? '' } },
              {
                rule: 'cutEdited',
                planOperationId: m.edited.id,
                params: { label: m.edited.label, setupId: m.edited.setupId },
              },
            ],
          }),
      ...(program === true
        ? {
            program: {
              lines,
              sections: [{ fromLine: 1, label: 'Pocket 1' }],
              points,
              ...(m.near === undefined || from !== undefined ? {} : { near: m.near }),
            },
          }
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
  // DF1656: a step not started is made and confirmed, nothing moves
  bridge.handle('run.align.skip', (a) => {
    const { planId, setupId } = a as { planId: string; setupId: string }
    const next = {
      planId,
      setupId,
      entries: [
        { id: 'zero', name: 'Work zero', target: [0, 0] as [number, number], ticked: false },
        { id: 'al1', name: 'Back right', target: [80, 50] as [number, number], ticked: false },
      ],
      confirmed: true,
      skipped: ['zero', 'al1'],
      zeroAt: [m.status.workZero[0], m.status.workZero[1]] as [number, number],
    }
    queueMicrotask(() => m.push({ alignment: next }))
    return ok(next)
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

export async function renderRun(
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
    /** UXR2: these design operations marked already cut; the plan stays a draft. */
    cut?: readonly string[]
    /** DF140: the app settings the window starts with (a restart). */
    settings?: (machineId: string) => Partial<AppSettings>
    /** DF363: the library machine's last serial port (app state, an earlier launch). */
    lastPort?: RememberedPort
    /** DF1509: the plan's machine is only its own copy: the library no longer has it. */
    ownMachine?: boolean
    /** DF655: the first setup's operations at 50000 rpm, above the machine's spindle. */
    spindleOver?: boolean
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
  if (opts.cut !== undefined)
    await s.run('design.part.update', { partId: s.partId, alreadyCut: [...opts.cut] })
  const planId = await s.create(
    opts.plate === undefined && opts.spindleOver !== true && opts.ownMachine !== true
      ? {}
      : { machineLibraryItemId: s.machineId },
  )
  if (opts.ownMachine === true)
    await s.run('library.machine.remove', { id: s.machineId, confirm: true, revision: 1 })
  if (opts.allCut === 'settledDesign')
    await s.run('plan.status.set', { planId, status: 'settledDesign' })
  if (opts.bottomTool === true)
    for (const op of s.plan(planId).setups[0]!.operations)
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: op.id,
        toolLibraryItemId: s.tools.flat4,
      })
  // DF655: every operation of the first setup above the machine's spindle (one cause)
  if (opts.spindleOver === true)
    for (const op of s.plan(planId).setups[0]!.operations)
      if (op.tool !== undefined)
        await s.run('plan.operation.update', {
          planId,
          planOperationId: op.id,
          passes: [{ feeds: { overrides: { spindleSpeed: '50000' } } }],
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
  machine.plan = () => s.plan(planId)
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

export const machineGroup = () => screen.queryByRole('group', { name: 'Machine' })

/** DF228 RL4: the text behind a plain (i) (its description). */
export function infoText(info: HTMLElement): string {
  const id = info.getAttribute('aria-describedby') ?? ''
  return document.getElementById(id)?.textContent ?? ''
}

/**
 * DF215: a click on a tab. Radix selects on `mousedown`; in jsdom the panel group's resize-handle
 * hit test (zero-size rects) prevents the `pointerdown`, so user-event sends no `mousedown`.
 */
export const selectTab = (tab: HTMLElement) => fireEvent.mouseDown(tab, { button: 0 })

/** DF228 RL8: selects the dock's Machine settings tab; its panel. */
export function openSettings(t: Awaited<ReturnType<typeof renderRun>>) {
  selectTab(within(t.dock()).getByRole('tab', { name: 'Machine settings' }))
  return within(within(t.dock()).getByRole('tabpanel', { name: 'Machine settings' }))
}

/**
 * Types into a field in the dock. As for `selectTab`, the hit test prevents user-event's
 * `pointerdown` there, so its click would not move the focus: focus first, then type.
 */
export async function typeIn(
  t: Awaited<ReturnType<typeof renderRun>>,
  el: HTMLElement,
  text: string,
) {
  act(() => el.focus())
  await t.user.type(el, text, { skipClick: true })
}

/** Presses Tab until `target` has the focus (the dialog traps it, so Tab wraps); fails if never. */
export async function tabTo(t: Awaited<ReturnType<typeof renderRun>>, target: HTMLElement) {
  // DF228 RL3: the navigator now starts with the plan's operations (more Tab stops before the dialog)
  // DF292: and Start run? lists the plan checks of the setup
  for (let i = 0; i < 160 && document.activeElement !== target; i++) await t.user.tab()
  expect(target).toHaveFocus()
}

export async function connectAndHome(t: Awaited<ReturnType<typeof renderRun>>) {
  await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
  await screen.findByRole('group', { name: 'Machine' })
  await t.user.click(within(t.nav()).getByRole('button', { name: 'Home' }))
  await within(machineGroup()!).findByText('Idle')
}

/** DF143: the probe check: the input reads touching, then open (the plate touched to the bit). */
/**
 * `performance.now()` stands still for the rest of the test, but for `pass`: a dialog's first moment
 * (`PRIMARY_KEY_ARM_MS`) then lasts as long as the test says, however busy the computer is.
 */
export function holdClock(): { pass: (ms: number) => void } {
  let at = performance.now()
  const now = vi.spyOn(performance, 'now').mockImplementation(() => at)
  onTestFinished(() => now.mockRestore())
  return { pass: (ms) => void (at += ms) }
}

export function touchProbe(t: { machine: Machine }) {
  t.machine.push({ pins: 'P' })
  t.machine.push({ pins: '' })
}
