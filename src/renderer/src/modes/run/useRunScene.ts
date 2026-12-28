// The viewport's run scene (`<Viewport run={useRunScene(mode)} />`): the chosen setup's toolpaths
// (`plan.toolpath.get` per plan operation, re-read when a run starts, since the run regenerates
// stale ones), the done part from following `wpos` along them, and the tool marker at `wpos`, all
// placed on the part by the setup's frame (task E2: one program per setup, in its WCS), and the
// machine travel with its home position in work coordinates while connected (DF33). Positions
// are in the setup frame: a work zero set on a tool run's Z reference surface (DF69, the host's
// `zeroLevel`) is added back, and a tool-change wait onto such a surface shows the surface and
// its touch-off spot (docs/modes/z-reference.md#dfyom-run). DF64 L3: the lowered links between
// operations and (DF225) the travel pass's raised runs (`plan.warning.list`) drawn as the program
// moves, so playback follows the tool.
// An external gCode file (DF93) draws its own moves instead (`fileMoves`, work coordinates, no
// setup frame). DF137: an already-cut operation (DF135) is not in the program, so its toolpath is
// not drawn (docs/modes/cut-state.md#run-df137). DF128 GT2: the open Go to dialog's planned steps as a dashed path to a target
// marker (docs/modes/run-goto.md#preview). DF129 RC6: after an interrupted run, a ghost tool at
// its last seen position and the toolpath before it dimmed; after a crash the interrupted plan's
// toolpaths are generated again (docs/modes/run-recovery.md#implementation-rc6). DF133 RW1: the
// setup's workholding, outlined until homed with the work zero set, hidden while G54 was never
// set, and the holder ghost of the tool in the spindle at the tool marker
// (docs/modes/run-workholding.md#implementation-rw1). DF135 C5: the in-process stock, always
// (Run has no switch; docs/modes/cut-state.md#in-process-stock-display-c5). RW5: the items amber while the tool and
// holder are within 2 × margin, red at or within the margin, the holder ghost red with them; the
// interrupted run's ghost tool red when it was inside an item (#implementation-rw5). Hardening
// DF226 RO2: the operation chosen in the Run inspector's list drawn alone, the others faded
// (docs/modes/run-operations.md#implementation-ro2). DF227 SM4b: the simulated stock's box and
// when to frame it (docs/modes/run-simulation.md#implementation-sm4b). SM7: its colour mode and,
// for Deviation, the simulated plan's part on its grid (#implementation-sm7). Hardening DF198
// BH2: the bed's holes in the machine frame (run-bed.ts, docs/modes/bed-hole-pattern.md#2-see-the-bed);
// BH5: the holes carrying a bolt filled (#implementation-notes-bh5). Hardening DF561: the scene
// posed for the run's setup as it sits on the machine, with its chip, as in Plan (DF560,
// docs/modes/plan-v0.2.md#the-setup-as-it-sits-on-the-machine-df560).
// `null` outside run mode. Doc: docs/conventions/ui.md#viewport-task-35 (run scene),
// docs/modes/run.md#run-an-external-g-code-file-df93
import { stockGeometry } from '../../../../core/library/stock'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AppMode } from '../../../../core/modes'
import type { UnitSystem } from '../../../../core/project/document'
import { namedProgram } from '../../../../core/toolpath/links'
import type { Toolpath } from '../../../../core/toolpath/model'
import { usePlanEvaluation, useRegion2d, useReplica, useShell } from '../../shell/ShellContext'
import { homedPosition, travelBox } from '../../../../core/run/grbl/envelope'
import { fileMoves, type FileMoves } from '../../../../core/run/gcode-file'
import { goToLimits, machineTopZ } from '../../../../core/run/goto'
import { AIR_PASS_TOP_MARGIN } from '../../../../core/post/air-pass'
import { lengthSource } from '../../messages/dfm'
import { planMessages } from '../../messages/plan'
import { runMessages } from '../../messages/run'
import {
  SEGMENT,
  advancePlayback,
  toolpathLines,
  type RunEnvelope,
  type GoToOverlay,
  type InfoHighlightOverlay,
  type OutlineOverlay,
  type ScratchOverlay,
  type HoverTargetOverlay,
  type RunScene,
  type ToolpathLines,
  type ToolSetterOverlay,
  type ZRefOverlay,
  type Box,
} from '../../viewport'
import type { SetupLinksView, ZRefRunView } from '../plan/plan-store'
import { useInProcessStock } from '../plan/useInProcessStock'
import { activeJob, isConnected } from './machine-state'
import { isLaserType } from '../../../../core/plan/passes/model'
import { plannedAids } from '../../../../core/plan/aids'
import { setupZero } from '../../../../core/plan/alignment'
import { laserDrawings } from '../plan/laser-scene'
import { designOperations, loadMachiningPlan, loadPlanDTO } from '../../../../core/plan/plan'
import { plannedTabs } from '../../../../core/design/reference-compare-plan'
import { fixtureGlyph } from '../plan/plan-scene-fixture'
import { setupPose } from '../plan/plan-scene-pose'
import { useRunPlan } from './run-plan'
import { machineBedHoles, planRunInfo, setupClearance, setupPlacement } from './plan-info'
import { runBedOverlay } from './run-bed'
import { boltHoles } from '../../../../core/plan/workholding/bed-bolts'
import { useLibraryItems } from '../plan/usePlan'
import { PREVIEW_JOB, useRun, useRunStore, workZStale } from './run-store'
import { workZeroPath } from './work-zero-path'
import { explainMessages } from '../../messages/explain'
import { skippedSegments } from './start-at'
import { useStartPreview } from './StartAt'
import {
  guardEnvelope,
  guardToolLabel,
  runHolderGhost,
  runWorkholdingOverlay,
} from './run-workholding'
import { useSettledStatus } from './settled-status'
import { useLiveClearance } from './useLiveClearance'
import { useWorkOffset } from './useRunCoordinates'
import { useToolSetter } from './ToolSetter'
import { useRunWorkholding } from './useRunWorkholding'
import { toolShapeOf } from '../../../../core/library/tool-shape'
import { itemClearances } from '../../../../core/run/jog-guard'
import { GAP_TOLERANCE } from '../../../../core/plan/workholding/check'
import { useSimStock, useSimStockStore } from './sim-stock-store'
import { simFrameKey } from './sim-zero'
import { simStockBox } from '../../viewport/sim-surface'
import { simDesignTexture } from '../../viewport/sim-colours'
import { toolpathsMade } from '../../state/generation'
import { heldToolpaths } from '../../state/held-toolpaths'

/** The setup's toolpaths as last read, in machining order. */
interface ReadToolpaths {
  readonly toolpaths: readonly Toolpath[]
  /** The plan operation of each toolpath (DF137: the cut ones are left out after linking). */
  readonly ids: readonly string[]
  readonly current: boolean
  /** An operation that is cut has no toolpath. */
  readonly missing: boolean
}

const sameRead = (a: ReadToolpaths, b: ReadToolpaths): boolean =>
  a.current === b.current &&
  a.missing === b.missing &&
  a.toolpaths.length === b.toolpaths.length &&
  a.toolpaths.every((t, i) => t === b.toolpaths[i] && a.ids[i] === b.ids[i])

export function useRunScene(mode: AppMode): RunScene | null {
  const { bridge, replica: events } = useShell()
  const replica = useReplica()
  const status = useSettledStatus()
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const jobId = useRun((s) => s.jobId)
  const ended = useRun((s) => s.ended)
  const file = useRun((s) => s.file)
  const fileLines = file?.state === 'ready' ? file.prepared.lines : undefined
  // DF93: the file worker computed its moves with the rest of the file's preparation
  const fileMovesReady = file?.state === 'ready' ? file.moves : undefined
  // v0.5 RV9: a checked calibration cut is drawn instead of the plan's program (run-calibration.md)
  const calibration = useRun((s) => s.calibrationPreview)
  // DF219: a checked quick cut is drawn instead of the plan's or the file's (run-quick-cuts.md)
  const quickCut = useRun((s) => s.quickCutPreview)
  const plan = useRunPlan(
    fileLines === undefined && replica.status === 'open' && planId !== undefined
      ? replica.doc.plans[planId]
      : undefined,
  )
  const info = useMemo(() => (plan ? planRunInfo(plan, setupId) : undefined), [plan, setupId])
  const operations = useMemo(() => info?.operations ?? [], [info])
  const runSetupId = info?.setup.id
  const units = replica.status === 'open' ? replica.doc.unitSystem : 'mm'
  const frame = useMemo(
    () => (plan ? setupPlacement(plan, setupId, units)?.frame : undefined),
    [plan, setupId, units],
  )
  const [read, setRead] = useState<ReadToolpaths | null>(null)
  // DF1502: a start reads them again; unchanged ones stay the same objects, and so do their lines
  const toolpathOf = useMemo(() => heldToolpaths(bridge), [bridge])
  // toolpaths generated meanwhile (the recovery's generation below, Plan mode, another window)
  const [generated, setGenerated] = useState(0)
  // DF64 L3 / DF225: the setup's lowered links and raised runs (their edits)
  const [edits, setEdits] = useState<NonNullable<SetupLinksView['links']> | null>(null)
  const active = mode === 'run'

  // the toolpaths, in machining order
  useEffect(() => {
    if (!active || planId === undefined || operations.length === 0) {
      setRead(null)
      return
    }
    let live = true
    void Promise.all(operations.map((id) => toolpathOf(planId, id))).then((replies) => {
      if (!live) return
      const got = replies.flatMap((r, i) => (r === undefined ? [] : [{ id: operations[i]!, ...r }]))
      const drawn = got.flatMap((r) => (r.toolpath === null ? [] : [r]))
      const next: ReadToolpaths = {
        toolpaths: drawn.map((r) => r.toolpath!),
        ids: drawn.map((r) => r.id),
        missing: got.length < operations.length || got.some((r) => r.toolpath === null && r.stale),
        // RE4: a chamfer that is not cut has none, and that is current
        current:
          got.length === operations.length &&
          got.every((r) => r.toolpath !== null || !r.stale) &&
          got.every((r) => !r.stale),
      }
      setRead((last) => (last !== null && sameRead(last, next) ? last : next))
    })
    return () => {
      live = false
    }
  }, [active, toolpathOf, planId, operations, jobId, generated])
  useEffect(
    () =>
      events.onEvent((e) => {
        if (toolpathsMade(e)) setGenerated((n) => n + 1)
      }),
    [events],
  )

  // DF129 RC6: after a crash the toolpath cache went with the app, so the interrupted run's plan
  // has none to draw: generate them once (the run had, and a resume would), then read them again
  const recoveringPlan =
    status.lastRun?.interruption !== undefined && status.lastRun.planId === planId
  const missing = read !== null && read.missing
  const asked = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!active || !recoveringPlan || !missing || planId === undefined) return
    if (asked.current === planId) return
    asked.current = planId
    void bridge.call('plan.toolpath.generate', { planId })
  }, [active, recoveringPlan, missing, planId, bridge])

  // DF64 L3: the lowered links between operations and (DF225) the travel pass's raised runs
  // (`plan.warning.list`), read when the setup is shown, not again when a run starts: the checks
  // are not recomputed while the run streams
  useEffect(() => {
    setEdits(null)
    if (!active || planId === undefined || runSetupId === undefined) return
    let live = true
    void bridge.call('plan.warning.list', { planId }).then((r) => {
      if (!live || !r.ok) return
      const links = (r.value as { links?: SetupLinksView[] }).links
      setEdits(links?.find((l) => l.setupId === runSetupId)?.links ?? null)
    })
    return () => {
      live = false
    }
  }, [active, bridge, planId, runSetupId])

  // the moves the program makes: the links applied when every toolpath of the setup is current
  // (they are computed from exactly those)
  // (over every operation of the setup, as the export links them), then the already-cut ones left
  // out: they are not in the program (DF137, docs/modes/cut-state.md#run-df137)
  const cut = info?.cut
  const lines = useMemo((): ToolpathLines | null => {
    if (quickCut !== undefined) return movesToolpathLines(fileMoves(quickCut))
    if (fileMovesReady !== undefined) return movesToolpathLines(fileMovesReady)
    if (calibration !== undefined) return movesToolpathLines(fileMoves(calibration))
    if (read === null) return null
    const linked =
      read.current && edits !== null
        ? namedProgram(
            read.toolpaths.map((toolpath, i) => ({ id: read.ids[i]!, toolpath })),
            edits.lowered ?? [],
            edits.raisedRuns ?? [],
          )
        : read.toolpaths
    const program = linked.filter((_, i) => cut?.has(read.ids[i]!) !== true)
    return program.length === 0 ? null : toolpathLines(program)
  }, [read, edits, fileMovesReady, calibration, quickCut, cut])
  // an air pass: the lifted path as it runs, the original dimmed under it (run-air-pass.md#ui-ap2)
  const job = activeJob(status)
  const checkedLift = useRun((s) =>
    s.preflightOpen && s.runKind === 'airPass' && s.preflightCheck.state === 'done'
      ? s.preflightCheck.airPass?.lift
      : undefined,
  )
  const lift = job === undefined ? checkedLift : job.airPass?.lift
  const raised = job?.airPass?.raised ?? 0
  // DF69: Z0 on a surface below the stock top: the setup frame is that much lower
  const level = isConnected(status) ? (status.zeroLevel ?? 0) : 0
  const airTop =
    lift === undefined || !isConnected(status)
      ? undefined
      : machineTopZ(goToLimits(status)) - AIR_PASS_TOP_MARGIN - status.workZero[2] + level
  const drawn = useMemo(
    () => (lines === null || lift === undefined ? null : airPassLines(lines, lift, airTop, raised)),
    [lines, lift, airTop, raised],
  )
  // DF226 RO2: the list's chosen operation, by its plan operation, in the program's toolpaths
  const focus = useRun((s) => s.focusedOperation)
  const shownJob = status.job?.jobId ?? status.lastRun?.jobId
  const planLines =
    quickCut === undefined && fileLines === undefined && calibration === undefined && read !== null
  const focusedPath =
    planLines &&
    focus?.id !== undefined &&
    // DF228 RL3: a row of the plan's list before a run names no job
    (focus.jobId === shownJob || focus.jobId === PREVIEW_JOB)
      ? read.ids.filter((id) => cut?.has(id) !== true).indexOf(focus.id)
      : -1
  const focused = focusedPath < 0 ? -1 : focusedPath + (drawn === null ? 0 : drawn.paths)

  // playback: a cursor that only moves forward during one run
  const cursor = useRef({ jobId: undefined as string | undefined, done: 0 })
  // by value: a status that moved nothing (a tool-change wait's elapsed time) redraws nothing (P7,
  // DF906: nor renders the viewport's host)
  const wpos = useRun(useShallow((s) => (isConnected(s.status) ? s.status.wpos : null)))
  const tool = useMemo(
    (): readonly [number, number, number] | null =>
      wpos === null ? null : [wpos[0], wpos[1], wpos[2] + level],
    [wpos, level],
  )
  // DF129 RC3: before a start at a line, the toolpath the run skips is dimmed like the done part
  const start = useStartPreview()
  const startLines = start?.lines
  const startLine = start?.start
  const skipped = useMemo(() => {
    if (lines === null || startLines === undefined || startLine === undefined) return 0
    return drawn === null
      ? skippedSegments(lines, startLines, startLine, level)
      : skippedSegments(drawn.lines, startLines, startLine, level, drawn.from)
  }, [lines, drawn, startLines, startLine, level])
  // RC6: the interrupted run's last seen position (its work coordinates), while no run streams
  const lastSeen = job === undefined ? status.lastRun?.interruption?.lastReport?.wpos : undefined
  const ghost = useMemo(
    (): readonly [number, number, number] | undefined =>
      lastSeen === undefined ? undefined : [lastSeen[0], lastSeen[1], lastSeen[2] + level],
    [lastSeen?.[0], lastSeen?.[1], lastSeen?.[2], level],
  )
  let done = 0
  if (lines !== null) {
    if (job === undefined && start !== undefined) {
      done = Math.max(skipped, drawn?.from ?? 0)
    } else if (job === undefined && drawn !== null) {
      done = drawn.from
    } else if (ghost !== undefined) {
      // the remaining toolpath from where it stopped stays live
      done = advancePlayback(lines, 0, ghost)
    } else if (job !== undefined && tool !== null) {
      // the original's segments come first: all of them dimmed
      const first = drawn?.from ?? 0
      if (cursor.current.jobId !== job.jobId) cursor.current = { jobId: job.jobId, done: first }
      const from = Math.max(first, cursor.current.done)
      cursor.current.done = advancePlayback(drawn?.lines ?? lines, from, tool)
      done = cursor.current.done
    } else if (ended?.airPass === true) {
      done = 0 // nothing was cut
    } else if (ended?.kind === 'done' && ended.jobId === cursor.current.jobId) {
      done = lines.segments
    } else if (ended !== undefined && ended.jobId === cursor.current.jobId) {
      done = cursor.current.done
    }
  }
  const env = isConnected(status) ? status.envelope : undefined
  const wz = status.workZero
  const envelope = useMemo((): RunEnvelope | undefined => {
    if (env === undefined) return undefined
    const w = (v: number, i: number) => v - (wz[i] ?? 0) + (i === 2 ? level : 0)
    const home = homedPosition(env)
    // DF174: the travel where the build puts it ([0, travel] homing to − with a forced origin)
    const box = travelBox(env)
    const a = env.workArea
    return {
      min: [w(box.min[0], 0), w(box.min[1], 1), w(box.min[2], 2)],
      max: [w(box.max[0], 0), w(box.max[1], 1), w(box.max[2], 2)],
      home: [w(home[0], 0), w(home[1], 1), w(home[2], 2)],
      // v0.5 RV7: the work area's bound, dashed inside the travel
      ...(a === undefined
        ? {}
        : {
            workArea: {
              min: [w(a.min[0], 0), w(a.min[1], 1), w(a.min[2], 2)],
              max: [w(a.max[0], 0), w(a.max[1], 1), w(a.max[2], 2)],
            },
          }),
    }
    // workZero values, not the array identity (a new status each report)
  }, [
    env?.travel[0],
    env?.travel[1],
    env?.travel[2],
    env?.homingMask,
    env?.pullOff,
    env?.forcedOrigin,
    JSON.stringify(env?.workArea),
    wz[0],
    wz[1],
    wz[2],
    level,
  ])
  const zRef = useWaitZRef(planId, setupId, units)
  // DF128 GT2: the open Go to dialog's steps, machine → work coordinates (as the tool marker)
  const preview = useRun((s) => s.goToPreview)
  const wco = useWorkOffset()
  // DF228 RL5: the Go to work zero (i)'s `show`: the path the button's move would take (the open
  // dialog's own preview wins)
  const infoShow = useRun((s) => s.infoShow)
  const runStore = useRunStore()
  useEffect(() => {
    if (!active) runStore.getState().clearInfoShow()
  }, [active, runStore])
  const liftTop = useRun((s) => s.goToLiftTop)
  const workZUnset = useRun(workZStale)
  const clearance = plan === undefined ? undefined : setupClearance(plan, setupId)
  // from where the tool is now, so of each report; by value
  const zeroPathKey = useRun((s) =>
    infoShow === 'workZero' && preview === undefined && isConnected(s.status)
      ? JSON.stringify(workZeroPath(s.status, { clearance, liftTop, workZUnset }) ?? null)
      : 'null',
  )
  const zeroPath = useMemo(
    () => JSON.parse(zeroPathKey) as [number, number, number][] | null,
    [zeroPathKey],
  )
  const goTo = useMemo((): GoToOverlay | undefined => {
    if (wco === undefined) return undefined
    const w = (p: readonly [number, number, number]): [number, number, number] => [
      p[0] - wco[0]!,
      p[1] - wco[1]!,
      p[2] - wco[2]! + level,
    ]
    if (preview === undefined)
      return zeroPath === null || zeroPath.length < 2
        ? undefined
        : { points: zeroPath.map(w), label: explainMessages.views.workZeroPath }
    return {
      points: [w(preview.from), ...preview.points.map(w)],
      label: preview.label ?? runMessages.goTo.target,
      // DF133 RW4: red from the workholding guard's first contact on
      ...(preview.hit === undefined
        ? {}
        : { hit: { step: preview.hit.step, at: w(preview.hit.at) } }),
    }
    // the offset by value (a new status each report)
  }, [preview, zeroPath, wco?.[0], wco?.[1], wco?.[2], level])
  // DF172 OT2: the program's outline at the trace height (capped at the machine top, as the trace
  // runs) and on the stock top (scene Z 0), while the pre-flight or the trace dialog is open
  const outlinePreview = useRun((s) => s.outlinePreview)
  const topZ =
    wco === undefined || !isConnected(status)
      ? undefined
      : machineTopZ(goToLimits(status)) - wco[2]! + level
  const outline = useMemo((): OutlineOverlay | undefined => {
    if (outlinePreview === undefined || outlinePreview.points.length < 3) return undefined
    const h = outlinePreview.height
    return {
      points: outlinePreview.points,
      z: topZ === undefined ? h : Math.min(h, topZ),
      top: 0,
    }
  }, [outlinePreview, topZ])
  // SO5: the scratch's groove edges and start on the stock top (scene Z 0: the dialog's top is
  // the live zero's stock top, −zeroLevel in work Z)
  const scratchPreview = useRun((s) => s.scratchPreview)
  const scratch = useMemo(
    (): ScratchOverlay | undefined =>
      scratchPreview === undefined ? undefined : { ...scratchPreview, top: 0 },
    [scratchPreview],
  )
  // DF218: a hovered quick slot's or "→0"'s target, machine → work coordinates (as the Go to path)
  const hovered = useRun((s) => s.hoverTarget)
  const hoverTarget = useMemo((): HoverTargetOverlay | undefined => {
    if (hovered === undefined || wco === undefined) return undefined
    return {
      target: [hovered[0] - wco[0]!, hovered[1] - wco[1]!, hovered[2] - wco[2]! + level],
    }
  }, [hovered, wco?.[0], wco?.[1], wco?.[2], level])
  const workholding = useSceneWorkholding(tool, units, ghost)
  // DF172 TS2: the tool setter on the bed (at the setter height with a reference)
  const setter = useToolSetter(replica.status === 'open' ? replica.doc : undefined)?.setter
  const ref = status.toolSetter
  const thickness = useMemo(
    () => (plan ? setupPlacement(plan, setupId, units)?.orientation.size[2] : undefined),
    [plan, setupId, units],
  )
  const setterZ = ref !== undefined ? ref.height : thickness === undefined ? undefined : -thickness
  const toolSetter = useMemo((): ToolSetterOverlay | undefined => {
    if (setter === undefined || wco === undefined || !status.homed || setterZ === undefined)
      return undefined
    return {
      at: [setter.spot[0] - wco[0]!, setter.spot[1] - wco[1]!, setterZ],
      radius: (setter.plateSize ?? 30) / 2,
      reference: ref !== undefined,
      label: runMessages.toolSetter.disc,
    }
    // the offset by value (a new status each report)
  }, [
    setter?.spot[0],
    setter?.spot[1],
    setter?.plateSize,
    wco?.[0],
    wco?.[1],
    status.homed,
    setterZ,
    ref !== undefined,
  ])
  // DF198 BH2: the bed's holes in the machine frame, on the spoilboard top (the stock's bottom;
  // without a plan the travel's bottom), shown with the travel box
  const machines = useLibraryItems('machine')
  const machineId = useRun((s) => s.machineId)
  const bedHoles = useMemo(
    () => machineBedHoles(plan, machines, machineId),
    [plan, machines, machineId],
  )
  // DF228 RL5: the Homing and Tool setter (i)'s `show` highlights
  const highlight = useMemo((): InfoHighlightOverlay | undefined => {
    if (infoShow === 'homing' && envelope !== undefined)
      return {
        kind: 'homing',
        at: envelope.home,
        // seen with the whole travel framed: 3 % of its larger side
        radius: Math.max(
          9,
          0.03 * Math.max(envelope.max[0] - envelope.min[0], envelope.max[1] - envelope.min[1]),
        ),
        label: explainMessages.views.homingCorner,
        box: { min: envelope.min, max: envelope.max },
      }
    if (infoShow === 'setter' && toolSetter !== undefined)
      return {
        kind: 'setter',
        at: toolSetter.at,
        radius: toolSetter.radius + 4,
        label: explainMessages.views.setterSpot,
      }
    return undefined
  }, [infoShow, envelope, toolSetter])
  // DF135 C5: the material left after the plan's already-cut operations (a file run has no plan)
  const inProcessStock = useInProcessStock(plan, active)
  // SM-10e: a tilted setup's fixture under the stock; DF561: the setup as it sits on the machine
  // (Plan's DF560 pose and chip, plan-scene-pose.ts)
  const { fixture, posed } = useMemo((): {
    fixture?: ReturnType<typeof fixtureGlyph>
    posed?: ReturnType<typeof setupPose>
  } => {
    const setup = plan && runSetupId ? plan.setups.find((s) => s.id === runSetupId) : undefined
    if (plan === undefined || setup === undefined) return {}
    const loaded = loadPlanDTO(plan, units, 'run fixture')
    if (loaded.isErr()) return {}
    const s = loaded.unwrap().stock
    const size = stockGeometry(s)
    return {
      fixture:
        setup.plane === undefined ? undefined : fixtureGlyph(setup, plan.design.part.planes, size),
      posed: setupPose(plan, setup, size),
    }
  }, [plan, runSetupId, units])
  // DF234 LZ4, LZ6: what the setup's laser marks and passes burn, where they burn it
  const region2d = useRegion2d()
  const laserMarks = useMemo(() => {
    const setup = plan && runSetupId ? plan.setups.find((s) => s.id === runSetupId) : undefined
    if (plan === undefined || setup === undefined || !setup.passes.some((p) => isLaserType(p.type)))
      return undefined
    const loaded = loadMachiningPlan(plan, units, 'run laser drawings')
    if (loaded.isErr()) return undefined
    return laserDrawings(loaded.unwrap(), setup.id, setupZero(loaded.unwrap(), setup), region2d)
  }, [plan, runSetupId, units, region2d])
  // DF227 SM4: the simulated stock at its pose and its findings (docs/modes/run-simulation.md#implementation-sm4)
  const simStore = useSimStockStore()
  const simulated = status.simulation
  const simChosen = useSimStock((s) => s.chosen?.index)
  const material = useMemo(
    () => (plan ? setupPlacement(plan, setupId, units)?.material : undefined),
    [plan, setupId, units],
  )
  // DF227 SM4b: the laid stock's box frames the view (Fit, the first view, after zeroing on it)
  const simId = useSimStock((s) => s.id)
  const simHeader = simId === undefined ? undefined : simStore.source.get()?.header
  // DF227 SM7: the colour mode; Deviation maps the simulated plan's part on the stock's grid
  const colourMode = useSimStock((s) => s.colours)
  const simPlanId = simHeader?.planId
  const planPart = usePlanEvaluation(simPlanId)?.mesh
  // DF1608: the plan's tabs and alignment aids are no deviation
  const simPlan =
    replica.status === 'open' && simPlanId !== undefined ? replica.doc.plans[simPlanId] : undefined
  const planned = useMemo(() => {
    if (colourMode !== 'deviation' || simPlan === undefined) return undefined
    const loaded = loadMachiningPlan(simPlan, units, 'run deviation colours')
    if (loaded.isErr()) return undefined
    const p = loaded.unwrap()
    const tabs = plannedTabs(p.operations.flatMap((o) => designOperations(p, o)))
    return { tabHeight: tabs === false ? 0 : tabs.height, aids: plannedAids(p, region2d) }
  }, [colourMode, simPlan, units, region2d])
  const simGrid =
    simHeader === undefined
      ? undefined
      : `${simHeader.nu},${simHeader.nv},${simHeader.cell},${simHeader.stock.length},${simHeader.stock.width},${simHeader.stock.thickness}`
  const design = useMemo(
    () =>
      colourMode !== 'deviation' || planPart == null || simHeader === undefined
        ? undefined
        : simDesignTexture(planPart, simHeader, planned),
    // the header by value (`simGrid`): a new object with every tile message
    [colourMode, planPart, simGrid, planned],
  )
  const simStock = useMemo(
    () =>
      simulated === undefined || wco === undefined
        ? undefined
        : {
            source: simStore.source,
            offset: [-wco[0]!, -wco[1]!, -wco[2]! + level] as const,
            ...(material === undefined ? {} : { material }),
            colours: { mode: colourMode, ...(design === undefined ? {} : { design }) },
          },
    // the offset by value (a new status each report)
    [
      simulated === undefined,
      simStore,
      wco?.[0],
      wco?.[1],
      wco?.[2],
      level,
      material,
      colourMode,
      design,
    ],
  )
  // by value: the header is a new object with every tile message
  const simPlaced =
    simHeader === undefined
      ? undefined
      : `${simHeader.pose.join(',')}|${simHeader.stock.length},${simHeader.stock.width},${simHeader.stock.thickness}`
  const simBox = useMemo(
    () =>
      simStock === undefined || simHeader === undefined
        ? undefined
        : simStockBox(simHeader, simStock.offset),
    // the header by value (`simPlaced`)
    [simStock, simPlaced],
  )
  // DF198 BH2: the bed's Z: under a simulated stock its laid bottom (the virtual bed, whatever
  // G54 Z is); else the stock's bottom with Z zero on its top; without a plan the travel's bottom.
  // A simulated stock is drawn: no pass through it (rings on its top would read as drilled holes)
  const bedZ =
    simBox !== undefined ? simBox.min[2] : thickness === undefined ? envelope?.min[2] : -thickness
  const bedThrough = status.simulation === undefined
  // DF198 BH5: the holes carrying a bolt of the run's setup, filled (by value)
  const runHolding = useRunWorkholding()?.holding
  const boltsKey = runHolding === undefined ? '' : JSON.stringify(boltHoles(runHolding.items))
  const bed = useMemo(
    () =>
      env === undefined || bedZ === undefined
        ? undefined
        : runBedOverlay(
            bedHoles,
            env,
            wz,
            bedZ,
            bedThrough,
            boltsKey === '' ? [] : (JSON.parse(boltsKey) as [number, number][]),
          ),
    // the work zero by value (a new status each report)
    [
      bedHoles,
      env?.travel[0],
      env?.travel[1],
      env?.homingMask,
      env?.forcedOrigin,
      wz[0],
      wz[1],
      bedZ,
      bedThrough,
      boltsKey,
    ],
  )
  const simTarget = simHeader?.workZero
  // DF638: each new G54 frames the stock again (it moved in the work frame)
  const simFrame = simBox === undefined ? undefined : simFrameKey(status.workZero, simTarget)
  const findings = simulated?.findings
  const simFindings = useMemo(
    () =>
      findings === undefined || findings.length === 0
        ? undefined
        : {
            points: findings.map((f) => [f.at[0], f.at[1], f.at[2] + level] as const),
            ...(simChosen === undefined ? {} : { chosen: simChosen }),
          },
    [findings, simChosen, level],
  )
  return useMemo(
    () =>
      active
        ? {
            lines: drawn?.lines ?? lines,
            done,
            tool,
            ...(focused < 0 ? {} : { focused }),
            ...(workholding.overlay === undefined ? {} : { workholding: workholding.overlay }),
            ...(workholding.holder === undefined ? {} : { holder: workholding.holder }),
            ...(workholding.toolShape === undefined ? {} : { toolShape: workholding.toolShape }),
            ...(frame === undefined ? {} : { frame }),
            ...(envelope === undefined ? {} : { envelope }),
            ...(zRef === undefined ? {} : { zRef }),
            ...(goTo === undefined ? {} : { goTo }),
            ...(hoverTarget === undefined ? {} : { hoverTarget }),
            ...(toolSetter === undefined ? {} : { toolSetter }),
            ...(bed === undefined ? {} : { bed }),
            ...(highlight === undefined ? {} : { highlight }),
            ...(outline === undefined ? {} : { outline }),
            ...(scratch === undefined ? {} : { scratch }),
            ...(ghost === undefined ? {} : { ghost }),
            ...(workholding.ghostInside ? { ghostColliding: true } : {}),
            ...(inProcessStock === undefined ? {} : { inProcessStock }),
            ...(fixture === undefined ? {} : { fixture }),
            ...(laserMarks === undefined ? {} : { laserMarks }),
            ...(posed === undefined ? {} : { pose: posed.pose, poseLabel: posed.label }),
            ...(simStock === undefined ? {} : { simStock }),
            ...(simFindings === undefined ? {} : { simFindings }),
            ...(simBox === undefined ? {} : { simBox }),
            ...(simFrame === undefined ? {} : { simFrame }),
          }
        : null,
    [
      active,
      lines,
      drawn,
      done,
      tool,
      focused,
      frame,
      envelope,
      zRef,
      goTo,
      hoverTarget,
      toolSetter,
      bed,
      highlight,
      outline,
      scratch,
      ghost,
      workholding,
      inProcessStock,
      fixture,
      laserMarks,
      posed,
      simStock,
      simFindings,
      simBox,
      simFrame,
    ],
  )
}

/**
 * DF133 RW1: the setup's items as the trust state allows and the holder ghost at the tool marker
 * while the position is known (homed). The tool (Q189): the one of the tool-change wait, else the
 * last wait's tool seen in this connection, else the setup's first.
 */
function useSceneWorkholding(
  tool: readonly [number, number, number] | null,
  units: UnitSystem,
  ghost: readonly [number, number, number] | undefined,
): {
  overlay: RunScene['workholding']
  holder: RunScene['holder']
  toolShape: RunScene['toolShape']
  ghostInside: boolean
} {
  const wh = useRunWorkholding()
  const status = useSettledStatus()
  // RW5: the items' tones while the guard is on (by value: a report that changes no tone keeps
  // the overlay, so the meshes only change colour when a tone does)
  const live = useLiveClearance()
  const tones = live?.on === true ? live.clearance.tones : undefined
  const tonesKey = tones === undefined ? '' : JSON.stringify(tones)
  const base = useMemo(
    () =>
      wh === undefined
        ? undefined
        : runWorkholdingOverlay(wh.holding, wh.setup.id, wh.zero, wh.trust),
    [wh],
  )
  const overlay = useMemo(() => {
    if (base === undefined || tonesKey === '') return base
    const t = JSON.parse(tonesKey) as Record<string, string>
    return {
      ...base,
      solids: base.solids.map((s) =>
        t[s.itemId] === 'inside'
          ? { ...s, colliding: true }
          : t[s.itemId] === 'close'
            ? { ...s, close: true }
            : s,
      ),
    }
  }, [base, tonesKey])
  const holderRed = live?.on === true && live.clearance.nearest.tone === 'inside'
  // the tool the guard assumes (Q189: the store's `spindleTool`, RW3)
  const spindle = wh?.tool
  const known = isConnected(status) && status.homed
  // DF615: the tool marker is the assumed tool's shape (no nut: the holder ghost draws it)
  const toolShape = useMemo(
    () => (spindle === undefined ? undefined : toolShapeOf(spindle.tool, spindle.stickout)),
    [spindle],
  )
  const holder = useMemo(() => {
    const h = runHolderGhost(spindle, known ? tool : null, (g) => guardToolLabel(g, units))
    if (h === undefined) return undefined
    // the shape is the tool: the ghost keeps its nut, body and chip
    const parts = h.parts.filter((p) => p.part !== 'tool')
    return { ...h, parts, ...(holderRed ? { colliding: true } : {}) }
  }, [spindle, known, tool, units, holderRed])
  // RC6 + RW5: the interrupted run's last seen tip inside an item (touching or in): red ghost
  const ghostInside = useMemo(() => {
    if (ghost === undefined || wh === undefined || spindle === undefined) return false
    const at: [number, number, number] = [ghost[0] + wh.zero[0], ghost[1] + wh.zero[1], ghost[2]]
    return itemClearances(at, guardEnvelope(spindle), wh.holding.prisms).some(
      (c) => c.gap <= GAP_TOLERANCE,
    )
  }, [ghost, wh, spindle])
  return useMemo(
    () => ({ overlay, holder, toolShape, ghostInside }),
    [overlay, holder, toolShape, ghostInside],
  )
}

const noDrag = (): void => {}

/**
 * At a tool-change wait with a known spot (DF69, DF978: also the stock top): that tool run's
 * reference surface from `plan.warning.list` (read once per wait) and the wait's spot, not
 * draggable. A tool that comes back has several runs: the one with this wait's place.
 */
function useWaitZRef(
  planId: string | undefined,
  setupId: string | undefined,
  units: UnitSystem,
): ZRefOverlay | undefined {
  const { bridge } = useShell()
  const status = useSettledStatus()
  const job = activeJob(status)
  const tc = job?.phase === 'toolChange' ? job.toolChange : undefined
  const n = tc?.at === undefined ? undefined : tc.n
  const key =
    n === undefined || job === undefined
      ? undefined
      : `${job.jobId}:${n}:${JSON.stringify([tc?.at, tc?.place])}`
  const [run, setRun] = useState<
    { key: string; view: ZRefRunView; at: readonly [number, number] } | undefined
  >(undefined)
  const waitRef = useRef(tc)
  useEffect(() => {
    waitRef.current = tc
  })
  useEffect(() => {
    if (key === undefined || planId === undefined || n === undefined) return
    let live = true
    void bridge.call('plan.warning.list', { planId }).then((r) => {
      if (!live || !r.ok) return
      const views = (r.value as { zRefs?: ZRefRunView[] }).zRefs ?? []
      const own = views.filter(
        (v) => v.toolNumber === n && (setupId === undefined || v.setupId === setupId),
      )
      const at = waitRef.current?.at
      const faced = waitRef.current?.place?.faced?.label
      const near = own.filter((v) => {
        const spot = v.place?.at ?? v.zRef?.at
        return (
          at !== undefined &&
          spot !== undefined &&
          Math.hypot(spot[0] - at[0], spot[1] - at[1]) < 0.01
        )
      })
      const view =
        near.find((v) => v.place?.faced?.label === faced) ??
        near[0] ??
        (own.length === 1 ? own[0] : undefined)
      if (view !== undefined && at !== undefined) setRun({ key, view, at })
    })
    return () => {
      live = false
    }
  }, [bridge, key, planId, setupId, n])
  return useMemo((): ZRefOverlay | undefined => {
    const z = run?.view.zRef
    const outline = run?.view.outline
    if (run === undefined || run.key !== key || z == null || outline == null) return undefined
    return {
      key: run.key,
      patch: outline.patch,
      level: z.level,
      at: run.at,
      clearance: outline.clearance,
      caption: planMessages.toolChanges.zSpotCaption(
        lengthSource(run.at[0], units),
        lengthSource(run.at[1], units),
      ),
      draggable: false,
      dragging: false,
      onDrag: noDrag,
    }
  }, [run, key, units])
}

/**
 * An air pass in the view: `lines` (the first `from` segments, `paths` toolpaths, shown as done)
 * and after them the same raised as the program is: by `lift`, no higher than `top` (scene mm),
 * and by `raised` more where the tool was kept on a higher zero.
 */
export function airPassLines(
  lines: ToolpathLines,
  lift: number,
  top: number = Infinity,
  raised = 0,
): { readonly lines: ToolpathLines; readonly from: number; readonly paths: number } {
  const n = lines.segments
  const positions = new Float32Array(12 * n)
  positions.set(lines.positions.subarray(0, 6 * n))
  for (let i = 0; i < 6 * n; i++) {
    const v = lines.positions[i]!
    positions[6 * n + i] = i % 3 === 2 ? Math.max(v, Math.min(v + lift, top)) + raised : v
  }
  const twice = (a: Uint8Array): Uint8Array => {
    const out = new Uint8Array(2 * n)
    out.set(a.subarray(0, n))
    out.set(a.subarray(0, n), n)
    return out
  }
  return {
    lines: {
      positions,
      kind: twice(lines.kind),
      ...(lines.role === undefined ? {} : { role: twice(lines.role) }),
      segments: 2 * n,
      starts: Uint32Array.from([...lines.starts, ...Array.from(lines.starts, (s) => s + n)]),
    },
    from: n,
    paths: lines.starts.length,
  }
}

/** DF93: a file's moves as viewport lines (rapids, feeds, plunges: a feed straight down). */
function movesToolpathLines(moves: FileMoves): ToolpathLines {
  const kind = new Uint8Array(moves.segments)
  const p = moves.positions
  for (let i = 0; i < moves.segments; i++) {
    const o = i * 6
    const down = p[o + 3] === p[o] && p[o + 4] === p[o + 1] && (p[o + 5] ?? 0) < (p[o + 2] ?? 0)
    kind[i] = moves.rapid[i] === 1 ? SEGMENT.rapid : down ? SEGMENT.plunge : SEGMENT.feed
  }
  return {
    positions: p.subarray(0, moves.segments * 6),
    kind,
    segments: moves.segments,
    starts: new Uint32Array([0]),
  }
}

/** Half the side of the box a chosen finding is framed with (mm). */
export const FINDING_FOCUS_MM = 8

/** The work-frame box `min`–`max` as a part-frame box through the setup's frame. */
function partBox(
  frame: RunScene['frame'],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): Box {
  const p = (x: number, y: number, z: number): [number, number, number] =>
    frame === undefined
      ? [x, y, z]
      : ([0, 1, 2].map(
          (i) => frame.origin[i]! + frame.u[i]! * x + frame.v[i]! * y + frame.n[i]! * z,
        ) as [number, number, number])
  const a = p(min[0], min[1], min[2])
  const b = p(max[0], max[1], max[2])
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  }
}

/** DF228 RL5: what a `show` highlight is framed with: the travel box, or the ring and work zero. */
function highlightBox(run: RunScene): Box | undefined {
  const h = run.highlight
  if (h === undefined) return undefined
  if (h.box !== undefined) return partBox(run.frame, h.box.min, h.box.max)
  const r = h.radius * 2
  return partBox(
    run.frame,
    [Math.min(h.at[0] - r, 0), Math.min(h.at[1] - r, 0), Math.min(h.at[2], 0)],
    [Math.max(h.at[0] + r, 0), Math.max(h.at[1] + r, 0), Math.max(h.at[2], 0)],
  )
}

/**
 * DF227 SM4: the finding chosen in the Simulation tab framed in the 3D view (the viewport's
 * `focus`, part frame): a box around its marker through the setup's frame; again on every choice.
 * DF228 RL5: an active (i)'s `show` highlight is framed once when it turns on (the homing corner
 * and the setter are often outside the stock's view); the camera is the user's after that.
 */
export function useRunFocus(
  run: RunScene | null,
): { focus: { readonly box: Box; readonly seq: number } } | Record<string, never> {
  const chosen = useSimStock((s) => s.chosen)
  const at = chosen === undefined ? undefined : run?.simFindings?.points[chosen.index]
  const frame = run?.frame
  const seq = chosen?.seq
  // the highlight's framing, taken when its kind changes (not on every status report)
  const kind = run?.highlight?.kind
  const [shown, setShown] = useState<{
    kind: string | undefined
    focus: { readonly box: Box; readonly seq: number } | undefined
  }>({ kind: undefined, focus: undefined })
  if (shown.kind !== kind) {
    const box = run === null ? undefined : highlightBox(run)
    setShown({ kind, focus: box === undefined ? undefined : { box, seq: -1 } })
  }
  const finding = useMemo(() => {
    if (at === undefined || seq === undefined) return undefined
    const r = FINDING_FOCUS_MM
    return {
      box: partBox(frame, [at[0] - r, at[1] - r, at[2] - r], [at[0] + r, at[1] + r, at[2] + r]),
      seq,
    }
    // the point by value
  }, [at?.[0], at?.[1], at?.[2], frame, seq])
  const focus = finding ?? shown.focus
  return focus === undefined ? {} : { focus }
}
