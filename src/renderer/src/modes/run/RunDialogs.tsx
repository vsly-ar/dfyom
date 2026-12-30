// Run dialogs, mounted with the machine toolbar so they work in every mode: the pre-flight dialog
// before every run, the tool-change and program-pause dialogs (dismissable to the inspector), the
// setup-change prompt between setups (SetupChangeDialog, task E2), and
// the blocking failure dialog; tool-change waits and alarms are announced assertively. Each
// carries its own Stop (RunDialogFooter), reachable by keyboard and screen readers while modal.
// DF133 RW5: the tool-change dialog says, under its jog pad, which tool the workholding guard checks
// its jogs with (the incoming tool, Q189) and, until Z is set, the Z note (Q190).
// Doc: docs/conventions/ui.md#confirmations, #run-mode-safety-ui,
// docs/modes/run-workholding.md#recovery-and-the-tool-change-dialog
import { onUnsupportedStock } from '../../../../core/plan/stock-gate'
import { OvercutCheck, useOvercutAnswer } from './OvercutCheck'
import { isOvercut } from '../../../../core/plan/checks'
import { sanitizeComment } from '../../../../core/post/grbl/format'
import { memo, useEffect, useId, useMemo, useRef } from 'react'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { FINDING_TITLES, findingText, findingTitle, planMessages } from '../../messages/plan'
import type { PlanWarning } from '../../../../core/plan/checks'
import { runMessages, runTip, topName, topPlaceText } from '../../messages/run'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import {
  Icon,
  Info,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  ErrorMessage,
  focusMinimized,
  LabelInfo,
  Select,
  TruncatedText,
  Tooltip,
} from '../../ui'
import { resumeLineMapping, resumeMapping } from '../../../../core/run/places'
import { placeText } from './start-at'
import { useReplica, useSettings, useShell } from '../../shell/ShellContext'
import type { Interruption } from '../../../../core/run/interruption'
import type { RunStatus } from '../../../../core/run/service'
import { reasonText } from './RecoveryPanel'
import { JogPad, useJogControls } from './JogPad'
import {
  actionText,
  actionTitle,
  activeJob,
  canResetUnlock,
  connectionLost,
  formatLength,
  isConnected,
  isCriticalAlarm,
  runGates,
  shortReason,
  spotText,
  surfaceName,
  topPlace,
  withMinus,
  zeroWarnings,
  zeroWord,
} from './machine-state'
import {
  cutPassMarks,
  canResume,
  pointAt,
  manualSpindle,
  planRunInfo,
  setupInstructions,
  setupPlacement,
  resumeChanges,
  resumePoints,
  withoutIdle,
  setupClearance,
  setupLargestToolDiameter,
  runSetup,
} from './plan-info'
import { setupChangeWords } from './setup-change'
import { usePointToolpaths } from './use-point-toolpaths'
import {
  useRun,
  useRunStore,
  startLineOf,
  waitKey,
  type PreflightCheck,
  type SoftLimitFinding,
} from './run-store'
import { WorkZeroButtons } from './RunNavigator'
import { AlarmPanel, inAlarm } from './AlarmPanel'
import { TouchOffFact } from './TouchOffFact'
import { ProbeZButton, usePlateThickness, useProbeTouch } from './ProbeZButton'
import { useRetractAsk } from './ProbeInput'
import { ToolSetterBlock, useToolSetter } from './ToolSetter'
import { keptOffer, referenceStale } from './tool-setter-ui'
import type { ToolChangeInfo } from '../../../../core/run/grbl/sender'
import { TouchOffButton } from './TouchOffButton'
import { guardActive } from './run-guard'
import { guardToolLabel } from './run-workholding'
import { useFirstTool, useRunWorkholding } from './useRunWorkholding'
import { MinimizedWait, minimizeTo } from './MinimizedWait'
import { RunDialogFooter } from './RunStop'
import { SetupChangeDialog } from './SetupChangeDialog'
import { ChangeLayout, StepCards } from './ChangeLayout'
import { GoToButton } from './GoToButton'
import { ToolChangeTravel, ZeroOffNote } from './ToolChangeTravel'
import { WorkOffsetNotice } from './WorkOffsetNotice'
import { GoToDialog } from './GoToDialog'
import {
  headOf,
  HeadChangeDialog,
  laserGate,
  LaserPowerRow,
  ModuleOffRow,
  LaserSafetyList,
  LaserStepsDialog,
  useLaserSafety,
} from './LaserHead'
import { BeamZeroRow } from './LaserAim'
import { limitsGate } from './LimitsNotice'
import { SetXyZeroDialog } from './SetXyZeroDialog'
import { CheckAlignmentDialog } from './CheckAlignmentDialog'
import { OutlineRow, OutlineTraceDialog } from './OutlineTraceDialog'
import { ScratchOutlineDialog } from './ScratchOutlineDialog'
import { WorkAreaDialog } from './WorkAreaDialog'
import { CalibrationDialog } from './CalibrationDialog'
import { RepeatabilityDialog } from './RepeatabilityDialog'
import { followArg, SurfaceMapDialog, surfaceMapKey } from './SurfaceMapDialog'
import { surfaceRange } from './SurfaceHeatMap'
import { bedFollowArg, useBedMap } from './useBedMap'
import { useRunPlan } from './run-plan'
import { DockTabShown } from '../../shell/dock-tab-shown'
import { StartAtSection, usePreflightStart } from './StartAt'
import { refusalLines, softLimitText } from './soft-limits'
import { PieceChoice, pieceAskOfCheck, pieceGate } from './PieceChoice'
import { AlignmentWait, useAligned } from './AlignmentWait'
import { goesOnWithRun } from '../../../../core/run/alignment'
import { OtherZeroCheck, useOtherZero } from './OtherZero'
import { PreflightZeroMoved } from './ZeroDiffers'
import { AirPassSettings, airPassFailure, CutFindings, RunKindChoice } from './AirPass'
import { FilePreflightDialog } from './RunFile'
import {
  LaterSetupChecks,
  LaterSetupsRow,
  laterSetupErrors,
  isStockChanged,
  PlanChecksList,
  CutPassCheck,
  PlanChecksRow,
  PlanErrorsList,
  setupErrors,
  setupFindings,
  setupNotes,
  surfaceMapCovers,
  StockChangedCheck,
  usePlanCheck,
  usePlanFindings,
  useShowInPlan,
} from './PlanChecks'
import { SimCrashNotice } from './SimFindings'
import { useSetZZero } from './StartZero'
import { notStarted } from '../../../../core/run/not-started'
import { canFinalize, useFinalizeAndStart } from './finalize-start'
import { AllCutOffer, MarkedCutCheck, useMarkedCut, useRunCutMarks } from './CutMarks'
import { useZeroAtStockCorner } from './sim-zero'
import { simulationMessages } from '../../messages/simulation'
import { LaserFireDialog } from './LaserFire'
import { LaserPartDialog } from './LaserPart'
import { LaserTestDialog } from './LaserTestDialog'
import { useStockFollowsZero } from './useStockFollowsZero'
import { findingsGate, PreflightBlocker, startRefusal } from './PreflightBlocker'
import { firstQuestion, startStatus } from './start-status'
import { Asked, StartLabel, StartStatusLine, useStartStatus } from './StartStatus'
import { PreflightPlacementRow } from './StockCorner'
import styles from './Run.module.css'

/**
 * The Start run? dialog, the file's or the plan's. Closed it holds still: a status push neither
 * reaches its `useRun` nor renders it with its parent, so its checks are not worked out (DF906).
 * Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
 */
const Preflight = memo(function Preflight({ doc }: { doc: ProjectDoc | undefined }) {
  const file = useRun((s) => s.file)
  const open = useRun((s) => s.preflightOpen)
  return (
    <DockTabShown value={open}>
      {file?.state === 'ready' ? (
        <FilePreflightDialog file={file} />
      ) : doc ? (
        <PreflightDialog doc={doc} />
      ) : null}
    </DockTabShown>
  )
})

export function RunDialogs(): React.JSX.Element {
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const store = useRunStore()
  const running = useRun((s) => activeJob(s.status) !== undefined)
  // DF93: a window with a file that opens a project shows the project; the file is dropped
  const hasDoc = doc !== undefined
  // DF135 C2: a real run's finished operations marked already cut (cut-state.md#marking)
  useRunCutMarks(doc)
  // DF620: X/Y zero moves the setup's stock placement, then the toolpaths are generated again
  useStockFollowsZero()
  // DF1484: the setup a zero set now is for
  const planId = useRun((s) => s.planId)
  const chosen = useRun((s) => s.setupId)
  const plan = planId === undefined ? undefined : doc?.plans[planId]
  const shown =
    plan === undefined || plan.setups.length === 0 ? undefined : runSetup(plan, chosen).id
  useEffect(
    () => store.getState().setShownSetup({ planId: shown && planId, setupId: shown }),
    [store, planId, shown],
  )
  useEffect(() => {
    if (hasDoc && !running && store.getState().file !== undefined) store.getState().closeFile()
  }, [hasDoc, running, store])
  return (
    <>
      <Preflight doc={doc} />
      {doc ? <SetupChangeDialog doc={doc} /> : null}
      <WaitDialog doc={doc} />
      <GoToDialog doc={doc} />
      <SetXyZeroDialog doc={doc} />
      <CheckAlignmentDialog doc={doc} />
      <OutlineTraceDialog doc={doc} />
      <ScratchOutlineDialog doc={doc} />
      <WorkAreaDialog doc={doc} />
      <RepeatabilityDialog doc={doc} />
      <CalibrationDialog doc={doc} />
      <LaserTestDialog doc={doc} />
      <LaserFireDialog />
      <LaserPartDialog doc={doc} />
      <SurfaceMapDialog doc={doc} />
      <FailureDialog doc={doc} />
      <Announcer doc={doc} />
    </>
  )
}

/**
 * Hardening DF248: the resume dialog's "Starts at" (the pass, operation, copy and line in the
 * program exported now) and "Mapped" (same program, by operation after a plan change, or not
 * mapped), the explanation behind the (i)
 * (docs/modes/run-recovery.md#start-at-and-resume-name-the-place-hardening-df248).
 */
function ResumeStartFacts({
  mapping,
  reading,
  label,
}: {
  mapping: ReturnType<typeof resumeMapping>
  /** The program's points are not in yet. */
  reading: boolean
  /** The chosen start's own label (the operation and pass), without a program point. */
  label: string | undefined
}): React.JSX.Element {
  const m = runMessages.preflight
  const at =
    mapping.kind === 'none'
      ? m.resumeNotMapped
      : mapping.line === undefined
        ? reading
          ? m.resumeStartReading
          : (label ?? m.resumeNotMapped)
        : m.resumeStartsAt(
            placeText(
              mapping.place ?? {},
              mapping.place?.pass === undefined ? (label ?? labelOf(mapping)) : undefined,
            ),
            mapping.line,
          )
  const copyNote =
    mapping.kind === 'operation' && mapping.place?.copy !== undefined ? ` ${m.resumeCopyHint}` : ''
  return (
    <dl className={styles['facts']} data-resume-start="">
      <dt>{m.resumeStartsAtLabel}</dt>
      <dd>
        <TruncatedText>{at}</TruncatedText>
      </dd>
      <dt>{m.resumeMappedLabel}</dt>
      <dd>
        <LabelInfo
          label={runMessages.about(m.resumeMappedLabel)}
          info={runTip('resumeMapped', `${m.resumeMappedHint[mapping.kind]}${copyNote}`)}
        >
          {m.resumeMapped[mapping.kind]}
        </LabelInfo>
      </dd>
    </dl>
  )
}

/** The program point's own label (an operation start's comment) when it has no pass. */
function labelOf(mapping: ReturnType<typeof resumeMapping>): string | undefined {
  if (mapping.kind === 'none') return undefined
  const p = mapping.place as { label?: string } | undefined
  return p?.label
}

/** Whether the setup's program holds a brush pass (docs/modes/surface-finish.md#in-run). */
function brushes(plan: PlanDTO, setupId: string): boolean {
  const setup = plan.setups.find((s) => s.id === setupId)
  return setup?.passes.some((p) => p.type === 'brush' && p.enabled) === true
}

function PreflightDialog({ doc }: { doc: ProjectDoc }): React.JSX.Element {
  const store = useRunStore()
  const open = useRun((s) => s.preflightOpen)
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const timeScale = status.connection.timeScale
  const whyId = useId()
  const startId = useId()
  const resumeId = useId()
  const resumeFrom = useRun((s) => s.resumeFrom)
  const m = runMessages.preflight
  const zero = useZeroAtStockCorner()
  const stored = planId === undefined ? undefined : doc.plans[planId]
  const plan = useRunPlan(stored)
  const info = plan ? planRunInfo(plan, setupId) : undefined
  // DF1605: which corner that zero is, as the setup change, Plan and the program's header say it
  const setupHeader = useMemo(
    () =>
      open && plan !== undefined
        ? setupInstructions(plan, setupId, doc.unitSystem)?.header
        : undefined,
    [open, plan, setupId, doc.unitSystem],
  )
  const zeroWhere =
    setupHeader === undefined
      ? undefined
      : runMessages.setupChange.pictureZero(
          setupChangeWords(setupHeader, undefined, doc.unitSystem).zero,
        )
  // RV11: a followed bed map has no setup (run-surface.md#uses); ticking one unticks the other
  const followKind = useRun((s) =>
    s.followSurface === undefined ? '' : 'setupId' in s.followSurface ? 'map' : 'bed',
  )
  const following = followKind === 'map'
  // DF292: the setup's open Plan findings, read while the dialog is open
  const planCheck = usePlanCheck(plan?.id, open)
  const allFindings = planCheck?.warnings
  const findings =
    allFindings === undefined || plan === undefined || info === undefined
      ? undefined
      : setupFindings(allFindings, plan, info.setup.id).filter(
          (w) => !(following && surfaceMapCovers(w)),
        )
  // DF702: counted with the others, listed apart
  // the overcuts are the check's, with Continue anyway (`OvercutCheck`)
  const listed = findings?.filter((w) => !isStockChanged(w) && !isOvercut(w))
  const hardFindings = listed?.some((w) => w.severity === 'error') === true
  // DF550 (UX audit 3 H5): the later setups' errors, known before this setup is cut
  const later =
    allFindings === undefined || plan === undefined || info === undefined
      ? undefined
      : laterSetupErrors(allFindings, plan, info.setup.id)
  const severalSetups = info !== undefined && info.setups.length > 1
  // resume mode (M5): the setup's operation starts, the stopped one preselected
  const allPoints = useMemo(
    () => (plan !== undefined && resumeFrom !== undefined ? resumePoints(plan, setupId) : []),
    [plan, resumeFrom, setupId],
  )
  const asked = pointAt(allPoints, resumeFrom)
  // DF1160: not the passes that cut nothing, which the program leaves out
  const points = withoutIdle(allPoints, usePointToolpaths(plan?.id, allPoints), asked)
  const resume = points.length > 0
  const stoppedIn = pointAt(points, status.lastRun?.passId ?? status.lastRun?.planOperationId)
  const from = asked ?? points[0]
  // DF85: the plan may have been edited (back to Settled design, fixed, finalized) since the stop
  const changes = useMemo(
    () =>
      resume && plan !== undefined && stored !== undefined
        ? resumeChanges(status.lastRun, stored, setupId, plan)
        : undefined,
    [resume, plan, stored, status.lastRun, setupId],
  )
  // DF248: where the resume starts in the program exported now, and how it was found
  const startProgram = useRun((s) => s.startProgram)
  // DF1222: near the stop, or at the start of that pass, instead of an operation's start
  const near = useRun((s) => s.near)
  const startAt = useRun((s) => s.startAt)
  const resumeLine = resume ? startLineOf(startAt) : undefined
  const byOperation = resume && resumeLine === undefined
  const mapping =
    resume && resumeLine !== undefined
      ? resumeLineMapping(resumeLine, startProgram?.points)
      : resume
        ? resumeMapping(from, startProgram?.points, {
            changed: changes?.changed === true || changes?.notCut !== undefined,
            stopGone: changes?.removed === true && asked === undefined,
          })
        : undefined
  const settingsCheck = useRun((s) => s.settingsCheck)
  // a real machine: finalized plans and matching settings only (run-machine.md#pre-flight-on-a-real-machine)
  const serial = status.connection.target === 'serial'
  const simulating = status.connection.target === 'virtual'
  // DF143: a draft or settled plan can be finalized from here, once every check passed (UXR8)
  const mustFinalize = serial && plan !== undefined && canFinalize(plan)
  const realGate =
    !serial || plan === undefined
      ? null
      : settingsCheck !== undefined && !settingsCheck.matches
        ? m.settingsMismatch
        : !mustFinalize && plan.status !== 'finalized' && plan.status !== 'inUse'
          ? m.notFinalized
          : null
  // DF135 Q199: a setup cut in full has no program; the offer to clear the marks shows instead
  const allCut =
    !resume &&
    info !== undefined &&
    info.operations.length > 0 &&
    info.cut.size === info.operations.length
  const machineGate =
    runGates(status, {
      planChosen: plan !== undefined,
      roundBar: stored !== undefined && onUnsupportedStock(stored),
    }).start ??
    limitsGate(status) ??
    laserGate(status) ??
    realGate ??
    (allCut ? m.allCutGate(info.setup.name) : null)
  // DF248: the stopped operation is gone: nothing maps until the user chooses a start
  const unmapped = mapping?.kind === 'none' ? m.resumeNotMapped : null
  const units = doc.unitSystem
  // DF1132: the first tool touches off on an uneven raw top: said before the start
  const firstPlace =
    resume || info === undefined || info.legZero === true || info.cut.size > 0
      ? undefined
      : planCheck?.zRefs.find((r) => r.setupId === info.setup.id)?.place
  const firstTool = useFirstTool(doc, plan, info?.setup.id)
  // DF172 OT1: the trace's default height and the radius it names
  const traceSetup = info?.setup.id
  const clearance = plan === undefined ? undefined : setupClearance(plan, traceSetup)
  const toolDiameter = plan === undefined ? undefined : setupLargestToolDiameter(plan, traceSetup)
  const a = store.getState()
  // the soft-limit result (DF46): checked on open and again when the work zero changes; with a
  // start line (DF129 RC3) over the lead-in and the rest, with the lead-in's preview
  // v0.5 RV10: "Follow the surface map" (off each time the pre-flight opens; run-surface.md)
  const surfaceMaps = useSettings((s) => s.settings.surfaceMaps)
  const maxRange = useSettings((s) => s.settings.surfaceMapMaxRange)
  const compensating = followKind === 'bed'
  const surfaceMap =
    planId === undefined || info === undefined
      ? undefined
      : surfaceMaps[surfaceMapKey(planId, info.setup.id)]
  const bed = useBedMap(doc)
  const bedMap = bed.state?.unusable === undefined ? bed.record : undefined
  // the bed map follows the live G54: moved with it while ticked
  const zeroKey = status.workZero.join(',')
  useEffect(() => {
    if (!compensating) return
    const s = store.getState()
    const next =
      bedMap === undefined ? undefined : bedFollowArg(bedMap, s.status.workZero, maxRange)
    if (JSON.stringify(next) !== JSON.stringify(s.followSurface)) s.setFollowSurface(next)
  }, [compensating, bedMap, zeroKey, maxRange, store])
  // DF639: the placement too ("Use the current zero" checks again)
  const placed = plan?.setups.find((x) => x.id === info?.setup.id)?.placement
  const checkKey = `${planId ?? ''}|${info?.setup.id ?? ''}|${info?.cut.size ?? 0}|${status.workZero.join(',')}|${placed?.x ?? ''},${placed?.y ?? ''}|${followKind === '' ? '' : `${followKind}${maxRange}`}`
  const setupToCheck = info?.setup.id
  const marks = plan === undefined ? 0 : cutPassMarks(plan)
  const canCheck = open && plan !== undefined && machineGate === null && unmapped === null
  // docs/modes/run-air-pass.md#ui: the whole program lifted over the stock instead of a cut
  const runKind = useRun((s) => s.runKind)
  const airLift = useRun((s) => s.airLift)
  const airLowLift = useRun((s) => s.airLowLift)
  const air = runKind === 'airPass' && !resume && !allCut
  const start = usePreflightStart(
    checkKey,
    setupToCheck,
    canCheck,
    byOperation ? from?.from : undefined,
    air ? { lift: airLift } : undefined,
    marks,
  )
  const { current } = start
  const setZ = useSetZZero()
  const safety = useLaserSafety(current, open)
  // UXR2: the operations marked as cut in Design, asked about at every start
  const marked = useMarkedCut(plan, info?.setup.id, !air && !allCut)
  const otherZero = useOtherZero(plan?.id, allCut ? undefined : info?.setup.id, current)
  const overcut = useOvercutAnswer(current, open)
  // DF1669: as the setup change does; going on with a run that stopped only suggests it
  const { points: alignPoints, aligned } = useAligned(plan, info?.setup.id)
  const piece = useRun((s) => s.piece)
  const goesOn =
    plan !== undefined &&
    info !== undefined &&
    goesOnWithRun(status, plan.id, info.setup.id, {
      from: byOperation ? from?.from : undefined,
      fromLine: byOperation ? undefined : start.line,
      piece,
      airPass: air ? {} : undefined,
    })
  const passed = current?.state === 'done' && current.findings.length === 0
  // UXR8: what blocks the start, and what the dialog's own sections still ask
  const blocker = machineGate ?? findingsGate(current, status)
  const question = firstQuestion([
    ['resume', unmapped],
    [resume ? 'resume' : (start.asks?.ask ?? 'line'), start.asks?.text ?? null],
    ['align', aligned || goesOn || allCut ? null : runMessages.setupChange.align.pending],
    [
      'lift',
      air && current?.state === 'done' && current.airPass?.low === true && !airLowLift
        ? runMessages.airPass.lowGate
        : null,
    ],
    [pieceAskOfCheck(current), pieceGate(current)],
    ['zero', otherZero.gate],
    ['marked', marked.gate],
    ['overcut', overcut.gate],
    ['laser', safety.gate],
  ])
  const gate = blocker ?? question
  const startable =
    gate === null &&
    passed &&
    start.ready &&
    // the check is the one of what starts
    (current.airPass !== undefined) === air
  const doStart = () =>
    void (air
      ? a.startRun(info?.setup.id, undefined, start.at, {
          airPass: { lift: airLift, lowLift: airLowLift },
        })
      : a.startRun(
          info?.setup.id,
          byOperation ? from?.from : undefined,
          byOperation ? undefined : start.at,
        ))
  // DF143: a draft or settled plan on a real machine: "Finalize and start" instead of refusing
  const finalize = useFinalizeAndStart({
    open,
    plan,
    startable,
    blocked: gate !== null || current?.state === 'failed',
    start: doStart,
  })
  const shown = useStartStatus(
    startStatus({
      starting: finalize.busy,
      refusal:
        allCut && blocker === m.allCutGate(info.setup.name)
          ? { label: m.reason.allCut, tone: 'neutral' }
          : startRefusal(blocker, current, units),
      question,
      passed: startable,
      checking: air ? m.checksAir : start.line === undefined ? m.checksProgram : m.checksLine,
    }),
    open,
  )
  const canStart = shown.status.kind === 'ready'
  const describedBy = shown.status.kind === 'refusal' ? whyId : startId
  // "Start run" takes the focus once the check passes, unless the user moved it (ui.md)
  const startRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  // DF675: a check again (the work zero or the setup's placement changed after the open) disables
  // Start for a moment: the browser drops its focus and the focus trap puts it on the dialog
  // itself; once the check passes again Start takes it back
  const startLostFocus = useRef(false)
  useEffect(() => {
    if (!canStart) return
    const active = document.activeElement
    const dialog = startRef.current?.closest('[role="dialog"]')
    const lost = startLostFocus.current && (active === document.body || active === dialog)
    startLostFocus.current = false
    if (lost || active === cancelRef.current || active === document.body) startRef.current?.focus()
  }, [canStart])
  return (
    <Dialog
      open={open}
      onOpenChange={a.setPreflightOpen}
      title={resume ? m.resumeTitle : m.title}
      description={resume ? m.resumeDescription : m.description}
      onCloseAutoFocus={setZ.onCloseAutoFocus}
      about={{ label: m.info, more: { article: 'run-mode', anchor: 'the-usual-order' } }}
      footer={
        <RunDialogFooter>
          <StartStatusLine id={startId} shown={shown} refusalId={whyId} />
          <DialogClose>
            <Button ref={cancelRef} {...(canStart ? {} : { autoFocus: true })}>
              {m.cancel}
            </Button>
          </DialogClose>
          {mustFinalize || finalize.busy ? (
            <Button
              variant="primary"
              icon={<Icon name="run" />}
              disabled={!canStart}
              aria-describedby={canStart ? whyId : describedBy}
              onClick={() => void finalize.run()}
            >
              <StartLabel busy={shown.busyShown}>
                {finalize.busy
                  ? m.finalizing
                  : air
                    ? runMessages.airPass.finalizeStart
                    : m.finalizeStart}
              </StartLabel>
            </Button>
          ) : (
            <Button
              ref={startRef}
              variant="primary"
              icon={<Icon name="run" />}
              disabled={!canStart}
              onBlur={(e) => {
                if (e.relatedTarget === null && e.currentTarget.disabled)
                  startLostFocus.current = true
              }}
              {...(canStart ? { autoFocus: true } : { 'aria-describedby': describedBy })}
              onClick={doStart}
            >
              <StartLabel busy={shown.busyShown}>
                {resume
                  ? serial
                    ? m.resumeMachine
                    : m.resume
                  : air
                    ? start.at === undefined
                      ? runMessages.airPass.start
                      : runMessages.airPass.startAtLine(start.at.fromLine)
                    : start.at !== undefined
                      ? serial
                        ? runMessages.startAt.startMachineAtLine(start.at.fromLine)
                        : runMessages.startAt.startAtLine(start.at.fromLine)
                      : serial
                        ? m.startMachine
                        : m.startSimulation}
              </StartLabel>
            </Button>
          )}
        </RunDialogFooter>
      }
    >
      <PreflightBlocker
        id={whyId}
        blocker={blocker}
        check={current}
        status={status}
        units={units}
        onSetZ={setZ.onSetZ}
      >
        {/* DF639: the placement against the zero, with the way out, by the refusal it causes */}
        {blocker === m.softLimitsFix ? (
          <dl className={styles['facts']}>
            <PreflightPlacementRow units={units} />
          </dl>
        ) : null}
        {/* DF227 SM4b: in a simulation the work zero is still where the user left it (often 0):
            the quick way out of the refusal, beside jogging and zeroing by hand */}
        {zero.offered && !zero.done && (blocker === m.softLimitsFix || blocker === m.noWorkZero) ? (
          <div className={styles['notice']} role="group" aria-label={zero.label}>
            <Icon name="work-zero" />
            <div>
              <p className={styles['why']}>{simulationMessages.zeroAtPreflight(zero.on)}</p>
              <Button
                icon={<Icon name="work-zero" />}
                disabled={zero.busy || zero.gate !== null}
                onClick={() => void zero.run()}
                data-preflight-sim-zero=""
              >
                {zero.label}
              </Button>
              {zero.error === undefined ? null : <ErrorMessage error={zero.error} />}
            </div>
          </div>
        ) : null}
      </PreflightBlocker>
      {resume ? (
        <Asked id={startId} ask="resume">
          <div className={styles['row']}>
            <label htmlFor={resumeId} className={styles['rowLabel']}>
              {m.resumeAt}
            </label>
            <Select
              id={resumeId}
              options={[
                ...(near === undefined
                  ? []
                  : [
                      { value: `line:${near.line}`, label: m.resumeNear(near.line) },
                      ...(startProgram?.points.find((x) => x.line === near.pass)?.kind === 'pass'
                        ? [{ value: `line:${near.pass}`, label: m.resumePass(near.pass) }]
                        : []),
                    ]),
                ...points.map((x) => {
                  const label =
                    x.laser === undefined
                      ? m.resumePoint(x.label, x.tool, x.toolName)
                      : m.resumePointLaser(x.label, x.laser)
                  return {
                    value: x.from,
                    label: x === stoppedIn ? m.stoppedHere(label) : label,
                  }
                }),
              ]}
              // DF248: nothing maps to a stop in a removed operation: no start until one is chosen
              {...(mapping?.kind === 'none'
                ? { value: '', placeholder: m.resumeChoose }
                : resumeLine !== undefined
                  ? { value: `line:${resumeLine}` }
                  : from === undefined
                    ? {}
                    : { value: from.from })}
              onValueChange={(v) =>
                v.startsWith('line:') ? a.setResumeLine(Number(v.slice(5))) : a.setResumeFrom(v)
              }
            />
          </div>
          {mapping === undefined ? null : (
            <ResumeStartFacts
              mapping={mapping}
              reading={startProgram === undefined}
              label={from?.label}
            />
          )}
          {changes !== undefined &&
          (changes.changed ||
            changes.removed ||
            changes.reordered ||
            changes.notCut !== undefined) ? (
            <div className={styles['notice']} data-tone="warning" role="note">
              <Icon name="warning" />
              <div>
                {changes.changed ? <p className={styles['why']}>{m.planChanged}</p> : null}
                {changes.stoppedNotCut !== undefined ? (
                  <p className={styles['why']}>{m.stoppedNotCut(changes.stoppedNotCut)}</p>
                ) : changes.removed ? (
                  <p className={styles['why']}>{m.stoppedRemoved}</p>
                ) : changes.notCut !== undefined ? (
                  <p className={styles['why']}>{m.notCutNow(changes.notCut)}</p>
                ) : null}
                {changes.reordered && !changes.removed ? (
                  <p className={styles['why']}>{m.reordered}</p>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className={styles['notice']} role="note">
            <Icon name="info" />
            <div>
              <p className={styles['why']}>{byOperation ? m.resumeNote : m.resumeLineNote}</p>
            </div>
          </div>
        </Asked>
      ) : null}
      {/* DF178: the plan's machine copy is not the one connected with (serial) */}
      {current?.state === 'done' &&
      current.machineDiffers !== undefined &&
      current.machineDiffers.length > 0 ? (
        <div className={styles['notice']} role="note" data-machine-differs="">
          <Icon name="info" />
          <div>
            <p className={styles['why']}>{m.machineDiffers(current.machineDiffers)}</p>
          </div>
        </div>
      ) : null}
      {/* DF1238: pass marks have their own Clear marks (CutPassCheck) */}
      {allCut && plan !== undefined && cutPassMarks(plan, info.setup.id) === 0 ? (
        <AllCutOffer doc={doc} plan={plan} setupName={info.setup.name} />
      ) : null}
      {resume || allCut || runKind === undefined ? null : <RunKindChoice />}
      {air ? (
        <Asked id={startId} ask="lift">
          <AirPassSettings
            check={current}
            units={units}
            manualSpindle={plan !== undefined && manualSpindle(plan)}
          />
        </Asked>
      ) : null}
      {resume || allCut ? null : (
        <Asked id={startId} ask="line">
          <StartAtSection current={current} units={units} />
        </Asked>
      )}
      <Asked id={startId} ask="zero">
        <OtherZeroCheck
          other={otherZero}
          {...(plan !== undefined &&
          info !== undefined &&
          info.setups[0]?.id !== info.setup.id &&
          !resume &&
          !air
            ? {
                onSetupChange: () => {
                  a.setPreflightOpen(false)
                  a.openSetupChange(plan.id, info.setup.id)
                },
              }
            : {})}
        />
      </Asked>
      {plan === undefined || info === undefined || allCut ? null : (
        <Asked id={startId} ask="align">
          <AlignmentWait
            planId={plan.id}
            setupId={info.setup.id}
            points={alignPoints}
            zeroPoint={setupPlacement(plan, info.setup.id, units)?.zeroPoint}
            suggested={goesOn}
            reasonId={whyId}
            onAlign={() => {
              a.setPreflightOpen(false)
              a.showAlignPanel()
            }}
          />
        </Asked>
      )}
      <Asked id={startId} ask="piece">
        <PieceChoice units={units} startIn={info?.setup.id} />
      </Asked>
      {plan === undefined ? null : (
        <Asked id={startId} ask="marked">
          <MarkedCutCheck marked={marked} doc={doc} plan={plan} />
        </Asked>
      )}
      <PreflightZeroMoved check={current} now={status.workZero} units={units} />
      {resume || allCut || surfaceMap === undefined || surfaceMap === null ? null : (
        <div className={styles['notice']} role="group" aria-label={runMessages.surface.follow}>
          <div>
            <Checkbox
              label={runMessages.surface.follow}
              checked={following}
              onCheckedChange={(c) =>
                a.setFollowSurface(c === true ? followArg(surfaceMap, maxRange) : undefined)
              }
            />
            <p className={styles['why']}>
              {runMessages.surface.followHint(
                new Date(surfaceMap.date).toLocaleDateString(),
                formatLength(surfaceRange(surfaceMap.z), units),
                runMessages.dro.units[units],
                surfaceMap.z.filter((v) => v !== null).length,
              )}
            </p>
            {following && current?.state === 'done' && current.surface !== undefined ? (
              <p className={styles['why']} data-followed="">
                {runMessages.surface.followed(
                  formatLength(current.surface.maxDz, units),
                  runMessages.dro.units[units],
                )}
              </p>
            ) : null}
          </div>
        </div>
      )}
      {resume || allCut || bedMap === undefined ? null : (
        <div
          className={styles['notice']}
          role="group"
          aria-label={runMessages.surface.bed.compensate}
        >
          <div>
            <Checkbox
              label={runMessages.surface.bed.compensate}
              checked={compensating}
              onCheckedChange={(c) =>
                a.setFollowSurface(
                  c === true ? bedFollowArg(bedMap, status.workZero, maxRange) : undefined,
                )
              }
            />
            <p className={styles['why']}>
              {runMessages.surface.bed.compensateHint(
                new Date(bedMap.date).toLocaleDateString(),
                formatLength(surfaceRange(bedMap.z), units),
                runMessages.dro.units[units],
              )}
            </p>
            {bed.state?.old === true ? (
              <p className={styles['why']}>{runMessages.surface.bed.old(bed.state.ageDays)}</p>
            ) : null}
            {compensating && current?.state === 'done' && current.surface !== undefined ? (
              <p className={styles['why']} data-followed="">
                {runMessages.surface.followed(
                  formatLength(current.surface.maxDz, units),
                  runMessages.dro.units[units],
                )}
              </p>
            ) : null}
          </div>
        </div>
      )}
      <Asked id={startId} ask="laser">
        <LaserSafetyList safety={safety} />
      </Asked>
      {/* DF1360: a wire brush throws bristles, also with the spindle off */}
      {plan !== undefined && info !== undefined && brushes(plan, info.setup.id) ? (
        <div className={styles['notice']} data-tone="warning" role="note" data-brush-eyes="">
          <Icon name="warning" />
          <span>{m.brushEyes}</span>
        </div>
      ) : null}
      {/* DF702: the plan cuts another stock than the design has, both sizes visible */}
      {plan !== undefined && info !== undefined ? (
        <StockChangedCheck plan={plan} setupId={info.setup.id} findings={findings} units={units} />
      ) : null}
      {plan === undefined ? null : (
        <Asked id={startId} ask="overcut">
          <OvercutCheck answer={overcut} plan={plan} units={units} />
        </Asked>
      )}
      {/* DF1187: what the program leaves out on the user's word, at every start */}
      {plan !== undefined && info !== undefined ? (
        <CutPassCheck plan={plan} setupId={info.setup.id} units={units} />
      ) : null}
      {/* DF292: errors first, above the facts */}
      {hardFindings && plan !== undefined ? (
        <PlanChecksList plan={plan} findings={listed!} units={units} />
      ) : null}
      {/* DF550: errors that will refuse a later setup, above the facts too */}
      {later !== undefined && plan !== undefined ? (
        <LaterSetupChecks plan={plan} groups={later} units={units} />
      ) : null}
      <dl className={styles['facts']}>
        <dt>{m.plan}</dt>
        <dd>{info?.name ?? '–'}</dd>
        {serial && plan !== undefined ? (
          <>
            <dt>{m.planStatus}</dt>
            <dd>{planMessages.statuses[plan.status]}</dd>
          </>
        ) : null}
        {info !== undefined && info.setups.length > 1 ? (
          <>
            <dt>{m.setup}</dt>
            <dd>
              {m.setupOf(
                info.setup.name,
                info.setups.findIndex((x) => x.id === info.setup.id) + 1,
                info.setups.length,
              )}
            </dd>
          </>
        ) : null}
        <dt>{m.machine}</dt>
        <dd>{info?.machine ?? '–'}</dd>
        <dt>{m.target}</dt>
        <dd>
          {status.connection.target === 'serial' && status.connection.port !== undefined
            ? m.serialTarget(status.connection.port.path, status.connection.port.baud)
            : m.virtualTarget(runMessages.timeScale(timeScale))}
        </dd>
        <dt>{m.workZero}</dt>
        <dd className={styles['mono']}>
          {status.workZero.map((v) => formatLength(v, units)).join(' · ')}{' '}
          {runMessages.dro.units[units]}
        </dd>
        {zeroWhere === undefined ? null : (
          <>
            <dt>{m.zeroWhere}</dt>
            <dd data-zero-where="">{zeroWhere}</dd>
          </>
        )}
        {firstPlace?.raw === undefined ? null : (
          <TouchOffFact
            top={topPlace(firstPlace, units)}
            spot={firstPlace.at === undefined ? undefined : spotText(firstPlace.at, units)}
          />
        )}
        <dt>{m.tools}</dt>
        <dd>
          {info?.legZero === true ? (
            <LabelInfo
              as="span"
              label={runMessages.about(m.legZero)}
              info={runTip('laser', m.legZeroHint)}
            >
              <span data-leg-zero="">{m.legZero}</span>
            </LabelInfo>
          ) : info === undefined || info.tools.length === 0 ? (
            m.noTools
          ) : (
            <ol className={styles['tools']}>
              {info.tools.map((t, i) => (
                <li key={`${i}-${t}`}>
                  {t}
                  {/* DF945: what to set the first tool to before Start */}
                  {i === 0 && firstTool?.stickout !== undefined ? (
                    <span data-first-stickout="">
                      {stickoutMessages.after(
                        stickoutValue(firstTool.stickout, units),
                        firstTool.exact,
                      )}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
          {/* DF712: not known to be in the spindle: the run waits at its first tool */}
          {current?.state === 'done' &&
          current.waitsForTool !== undefined &&
          !resume &&
          start.at === undefined ? (
            <LabelInfo
              as="span"
              label={runMessages.about(m.waitsForTool)}
              info={runTip('toolChange', m.waitsForToolHint)}
              data-preflight-waits-tool=""
            >
              {m.waitsForTool}
            </LabelInfo>
          ) : null}
        </dd>
        <LaserPowerRow status={status} />
        <ModuleOffRow plan={plan} setupId={info?.setup.id} />
        <BeamZeroRow
          plan={plan}
          setupId={info?.setup.id}
          laser={current?.state === 'done' && current.laser !== undefined}
        />
        {plan === undefined || info === undefined ? null : (
          <PlanChecksRow
            plan={plan}
            setupId={info.setup.id}
            findings={findings}
            notes={setupNotes(allFindings ?? [], plan, info.setup.id)}
          />
        )}
        {plan === undefined || !severalSetups ? null : (
          <LaterSetupsRow plan={plan} groups={later} />
        )}
        <HoldingRows check={current} units={units} />
        {/* DF639: the placement against the zero; by the refusal while it blocks, not beside a
            zero that is not set */}
        {allCut || blocker === m.softLimitsFix || blocker === m.noWorkZero ? null : (
          <PreflightPlacementRow units={units} />
        )}
        <dt>{m.softLimits}</dt>
        <dd aria-live="polite">
          {allCut ? (
            '–'
          ) : (
            <SoftLimitsRow
              check={current}
              units={units}
              waits={!canCheck || blocker === m.noWorkZero}
            />
          )}
          {air ? <CutFindings check={current} units={units} /> : null}
        </dd>
        {allCut ? null : (
          <OutlineRow
            check={current}
            gate={machineGate}
            clearance={clearance}
            toolDiameter={toolDiameter}
            units={units}
          />
        )}
      </dl>
      {/* DF341: the simulation's latest crash, with Reset stock (never a gate) */}
      {simulating ? <SimCrashNotice units={units} /> : null}
      {!hardFindings && plan !== undefined && listed !== undefined ? (
        <PlanChecksList plan={plan} findings={listed} units={units} />
      ) : null}
      {mustFinalize && gate === null && current?.state !== 'failed' ? (
        <p id={whyId} className={styles['why']}>
          {m.finalizeOffer}
        </p>
      ) : null}
      {finalize.error === undefined ? null : (
        <ErrorMessage error={finalize.error} message={m.finalizeFailed} />
      )}
    </Dialog>
  )
}

/**
 * DF259: one `softLimit` finding: the program's span of the travel, compact; where the program
 * and the travel lie (machine coordinates) under its (i).
 */
function softLimitLine(f: SoftLimitFinding, units: ProjectDoc['unitSystem']): React.JSX.Element {
  const m = runMessages.preflight
  const len = (v: number | string | undefined) => formatLength(Number(v), units)
  const unit = runMessages.dro.units[units]
  const axis = String(f.params['axis'] ?? '').toUpperCase()
  const travel = Number(f.params['travel'])
  const min = f.params['rangeMin'] ?? -travel
  const max = f.params['rangeMax'] ?? 0
  const details = softLimitText(f, units)
  if (f.params['span'] === undefined) return <>{details}</>
  return (
    <LabelInfo as="span" label={m.softLimitsDetails(axis)} info={runTip('workZero', details)}>
      {m.softLimitsNeed(axis, len(f.params['span']), len(Number(max) - Number(min)), unit)}
    </LabelInfo>
  )
}

/**
 * DF259: the run refused at this work zero, in the error tone of Run's notice (an alert): per
 * axis the overrun and the zero's move; the explanation under the (i). Without numbers (an older
 * finding, a work-area finding) the plain sentence.
 */
export function SoftLimitRefusal({
  check,
  units,
  id,
}: {
  check: PreflightCheck | undefined
  units: ProjectDoc['unitSystem']
  id: string
}): React.JSX.Element {
  const m = runMessages.preflight
  const lines = check?.state === 'done' ? refusalLines(check.findings, units) : []
  return (
    <div
      id={id}
      role="alert"
      className={styles['notice']}
      data-tone="danger"
      data-preflight-refusal=""
    >
      <Icon name="error" />
      <div>
        <LabelInfo
          className={styles['why']}
          label={m.refusal.about}
          info={runTip('workZero', m.refusal.help)}
        >
          <strong>{m.refusal.title}</strong>
        </LabelInfo>
        {lines.length === 0 ? (
          <p className={styles['why']}>{m.softLimitsFix}</p>
        ) : (
          <ul className={styles['refusalAxes']}>
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/**
 * Hardening DF639 (UX audit 2026-12-12 M2): a refused check's own cause, the first issue a plan
 * finding title names (the X reach, the travel), as a title and its sentence; undefined: none
 * (the error's own title and text).
 */
export function checkFailure(
  error: AppErrorData,
  units: UnitSystem,
): { readonly title: string; readonly message: string } | undefined {
  const generic = FINDING_TITLES['plan.machine'].default
  if (error.code === 'run.airPass') return airPassFailure(error, units)
  for (const i of error.issues) {
    // DF694: refused for an operation not known to be finished (`after`: which): the sentence with
    // the way out ("start at Facing 1, …"), not the issue's short one
    if (i.rule === 'earlierUnfinished' || typeof i.params?.['after'] === 'string')
      return {
        title: FINDING_TITLES['plan.check'].rules?.['earlierUnfinished'] ?? generic,
        message: error.message,
      }
    // DF1238: with the button that clears them, not the agent's command
    if (i.rule === 'cutPassNewPiece')
      return {
        title: FINDING_TITLES['plan.check'].rules?.[i.rule] ?? generic,
        message: runMessages.preflight.cutPassNewPiece(String(i.params?.['passes'] ?? '')),
      }
    const params = Object.fromEntries(
      Object.entries(i.params ?? {}).filter(
        (e): e is [string, number | string] => typeof e[1] === 'number' || typeof e[1] === 'string',
      ),
    )
    const w: PlanWarning = {
      code: 'plan.machine',
      severity: 'error',
      message: i.message,
      rule: i.rule,
      params,
    }
    const title = findingTitle(w)
    if (title !== generic) return { title, message: findingText(w, units) }
  }
  return undefined
}

/**
 * Alpha SF8, SF9: what the plan does not know about the holding, as plain facts: no clamps are
 * declared (the program travels at the clearance height), and the cuts go below a stock with no
 * base declared under it. Undeclared stays air: nothing here blocks.
 * Doc: docs/modes/run.md#plan-checks-before-a-run-df292
 */
function HoldingRows({
  check,
  units,
}: {
  check: Exclude<PreflightCheck, { state: 'idle' }> | undefined
  units: UnitSystem
}): React.JSX.Element | null {
  const holding = useRunWorkholding()?.holding
  const m = runMessages.preflight
  const unit = runMessages.dro.units[units]
  if (holding === undefined) return null
  const below =
    check?.state === 'done' && !holding.items.some((i) => i.kind === 'base')
      ? check.belowStock
      : undefined
  return (
    <>
      {holding.items.some((i) => i.kind !== 'base') ? null : (
        <>
          <dt>{m.clamps}</dt>
          <dd data-holding="" data-preflight-clamps="">
            <LabelInfo
              as="span"
              label={runMessages.about(m.clamps)}
              info={runTip('workholding', m.clampsNoneHint)}
            >
              {m.clampsNone(formatLength(holding.clearance, units), unit)}
            </LabelInfo>
          </dd>
        </>
      )}
      {below === undefined ? null : (
        <>
          <dt>{m.belowStock}</dt>
          <dd data-holding="" data-preflight-below="">
            <LabelInfo
              as="span"
              label={runMessages.about(m.belowStock)}
              info={runTip('workholding', m.belowStockHint)}
            >
              {m.belowStockValue(formatLength(below, units), unit)}
            </LabelInfo>
          </dd>
        </>
      )}
    </>
  )
}

/**
 * The start dialogs' soft-limit row: `SoftLimitResult`, but a check that waits or failed is only
 * "Not checked" here: why is the dialog's first section (alpha UXR8, `PreflightBlocker`).
 */
export function SoftLimitsRow({
  check,
  units,
  waits,
}: {
  check: Exclude<PreflightCheck, { state: 'idle' }> | undefined
  units: ProjectDoc['unitSystem']
  /** Something else blocks the start: no check runs, or its result says nothing yet. */
  waits: boolean
}): React.JSX.Element {
  return waits || check?.state === 'failed' ? (
    <span className={styles['hint']}>{runMessages.preflight.softLimitsNotChecked}</span>
  ) : (
    <SoftLimitResult check={check} units={units} />
  )
}

/**
 * DF1587: the later tools that leave the Z travel by the plan's stickouts, a warning: each is
 * touched off after its change, where the zero itself is checked.
 * Doc: docs/architecture/grbl.md#every-tools-z-travel-df1587
 */
export function LaterTools({
  check,
  units,
}: {
  check: PreflightCheck | undefined
  units: ProjectDoc['unitSystem']
}): React.JSX.Element | null {
  const later = check?.state === 'done' ? (check.laterTools ?? []) : []
  if (later.length === 0) return null
  const m = runMessages.preflight
  return (
    <ul className={styles['laterTools']} data-preflight-later-tools="">
      {later.map((w, i) => (
        <li key={i}>
          <Icon name="warning" />
          <LabelInfo
            as="span"
            label={runMessages.about(FINDING_TITLES['plan.machine'].rules!['laterToolTravel']!)}
            info={runTip('workZero', findingText(w, units))}
          >
            {m.laterTool(
              Number(w.params['toolNumber']),
              String(w.params['tool']),
              formatLength(Number(w.params['by']), units),
              runMessages.dro.units[units],
              w.params['end'] as 'low' | 'high' | 'both',
            )}
          </LabelInfo>
        </li>
      ))}
    </ul>
  )
}

/** The pre-flight's soft-limit row: checking, inside the travel, the findings, or the failure. */
export function SoftLimitResult({
  check,
  units,
}: {
  check: Exclude<PreflightCheck, { state: 'idle' }> | undefined
  units: ProjectDoc['unitSystem']
}): React.JSX.Element {
  const m = runMessages.preflight
  if (check === undefined || check.state === 'checking')
    return <span className={styles['hint']}>{m.softLimitsChecking}</span>
  if (check.state === 'failed') {
    // DF639: the cause by title (the sentence under its (i)), not the error code's generic text
    const cause = checkFailure(check.error, units)
    return cause === undefined ? (
      <ErrorMessage error={check.error} sentence="info" />
    ) : (
      <ErrorMessage
        error={check.error}
        title={cause.title}
        message={cause.message}
        sentence="info"
      />
    )
  }
  if (check.findings.length === 0) {
    if ((check.laterTools ?? []).length === 0) return <>{m.softLimitsOk}</>
    return (
      <>
        {m.softLimitsFirstTool}
        <LaterTools check={check} units={units} />
      </>
    )
  }
  const len = (v: number | string | undefined) => formatLength(Number(v), units)
  return (
    <ul className={styles['findings']}>
      {check.findings.map((f, i) => (
        <li key={i}>
          {f.rule === 'softLimit' ? softLimitLine(f, units) : softLimitText(f, units)}
          {f.rule === 'softLimit' && f.params['operationSize'] !== undefined
            ? ' ' +
              m.softLimitsTooLong(
                String(f.params['operation'] ?? ''),
                len(f.params['operationSize']),
                len(f.params['excess']),
                runMessages.dro.units[units],
                f.params['overshoot'] === undefined
                  ? undefined
                  : {
                      overshoot: len(f.params['overshoot']),
                      ...(f.params['overshootFits'] === undefined
                        ? {}
                        : { fits: len(f.params['overshootFits']) }),
                    },
              )
            : null}
        </li>
      ))}
    </ul>
  )
}

/**
 * DF945: how far the new tool sticks out, the largest figure on its card, as the program says it;
 * the plan's reason behind the (i) while the plan still gives that number.
 * Doc: docs/modes/tool-holder.md#run-mode
 */
/**
 * The new tool's card: its diameter (DF1204, from the run's plan; a file names its tools only) and
 * its stickout (DF945, as the program says it).
 */
function ToolFacts({
  tc,
  units,
}: {
  tc: ToolChangeInfo
  units: UnitSystem
}): React.JSX.Element | null {
  const holding = useRunWorkholding()
  const ofPlan = useRun((s) => activeJob(s.status)?.plan?.planId) === holding?.plan.dto.id
  const planned = holding?.tool
  // the program's tool, not one of a plan changed since: its number and its name's start
  const diameter =
    ofPlan &&
    planned?.n === tc.n &&
    tc.name.startsWith(sanitizeComment(planned.tool.name).slice(0, 20))
      ? runMessages.toolList.diameter(planned.tool.diameter.canonical, units)
      : undefined
  if (tc.stickout === undefined)
    return diameter === undefined ? null : (
      <p className={styles['toolStickout']} data-tool-diameter="">
        {diameter}
      </p>
    )
  const same =
    planned !== undefined &&
    planned.n === tc.n &&
    stickoutValue(planned.stickout, units) === stickoutValue(tc.stickout, units)
  const why = same ? planned.stickoutInfo : tc.exact === true ? stickoutMessages.exact : undefined
  return (
    <p className={styles['toolStickout']} data-tool-stickout="">
      {diameter === undefined ? null : <span data-tool-diameter="">{diameter} · </span>}
      <span>{stickoutMessages.text(stickoutValue(tc.stickout, units), tc.exact)}</span>{' '}
      <Info label={runMessages.about(stickoutMessages.label)} align="start">
        {runTip(
          'stickout',
          why === undefined ? stickoutMessages.what : `${stickoutMessages.what} ${why}`,
        )}
      </Info>
    </p>
  )
}

/** Tool change or program pause: instructions, jog and Z zero inside; Continue is the primary. */
function WaitDialog({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element | null {
  const units = doc?.unitSystem ?? 'mm'
  const plate = usePlateThickness(doc)
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const dismissed = useRun((s) => s.dismissedWait)
  const jog = useJogControls(doc)
  const pending = useRun((s) => s.pending)
  const refused = useRun((s) => s.actionError)
  const progress = useRun((s) => s.progress)
  // DF129 RC3: this window's run started at a line: its lead-in's tool wait
  const leadIn = useRun((s) => s.startedLeadIn)
  const ids = { jog: useId(), zero: useId(), travel: useId(), offset: useId(), start: useId() }
  const setter = useToolSetter(doc)
  // DF674 (amends DF660): the dialog opens focused on itself, never on the jog step (DF660), so
  // Space jogs Z+ (DF673) and Enter presses Continue, armed a moment after it opened by itself;
  // while Z is not set for this tool no key continues (heights may be off by the tool length)
  const zUnset = useRun((s) => s.zUnset)
  const wrongZ = useId()
  const going = useRun((s) => s.goTo !== undefined)
  const ownSession = useRun((s) => s.laserSession)
  const key = waitKey(status)
  const job = activeJob(status)
  const a = store.getState()
  if (key === undefined || job === undefined) return null
  const session = ownSession?.jobId === job.jobId ? ownSession : undefined
  const put = dismissed === key
  // DF1199: Go to takes the dialog's place, so the view with its path stays free
  const open = !put && !going
  const later = () => a.dismissWait(key)
  const reopen = () => a.dismissWait(undefined)
  const continuing = pending.includes('run.job.continue')
  const gates = runGates(status, { planChosen: true })
  const air = job.airPass !== undefined

  if (job.phase === 'toolChange' && job.toolChange) {
    // DF172 TS2: the cards follow the setter: re-zero on it with a valid reference, else measure;
    // TS3: a kept reference on offer (the resume after a broken bit) leads to the re-zero too
    const ref = status.toolSetter ?? keptOffer(status)
    const setterCard =
      setter === undefined
        ? undefined
        : ref !== undefined && referenceStale({ ...status, toolSetter: ref }) === undefined
          ? { mode: 'rezero' as const, since: hhmmOf(ref.measuredAt) }
          : ref === undefined
            ? { mode: 'measure' as const }
            : undefined
    const tc = job.toolChange
    const m = runMessages.toolChange
    const raisedTo =
      tc.raisedTo === undefined
        ? undefined
        : `${withMinus(formatLength(tc.raisedTo, units))} ${runMessages.dro.units[units]}`
    const title = air ? runMessages.airPass.toolChange(tc.n) : m.title(tc.n)
    // DF1216: the zero set for this tool leaves the program outside the travel. Before it is set
    // the live zero is the last tool's: only a refused Continue says so then. An air pass has its
    // own refusal at the top (`airPassFailure`).
    const misses =
      zUnset && refused?.code !== 'run.softLimit'
        ? []
        : (job.zeroMisses ?? []).filter((x) => !(air && x.axis === 'z' && x.end !== 'low'))
    // DF1570, DF1628: a zero on another surface than this tool needs, or of another tool
    const zWord = zUnset ? zeroWord(job) : undefined
    const offset = status.workOffset !== undefined
    const refusedBy = offset ? ids.offset : misses.length > 0 ? ids.travel : wrongZ
    const toolStatus = startStatus({
      starting: continuing,
      refusal: offset
        ? shortReason(runMessages.why.workOffset)
        : misses.length > 0
          ? shortReason(runMessages.preflight.softLimitsFix)
          : zWord?.refused === true
            ? shortReason(runMessages.preflight.zeroOther)
            : null,
      // the button is this question's answer: it stays on (UXR4)
      question: zUnset ? { ask: 'z', text: zWord?.label ?? m.zIsRight } : null,
      passed: true,
      checking: '',
    })
    // DF635 (UX audit 2026-12-12 L2): the description behind the title's (i); the cards say it
    const dialog = (
      <Dialog
        open={open}
        minimize={minimizeTo(later)}
        onCloseAutoFocus={focusMinimized}
        size="xl"
        primaryKey={zUnset ? false : 'armed'}
        opensItself
        initialFocus="dialog"
        onOpenChange={(o) => (o ? reopen() : later())}
        title={title}
        description={m.description(tc.name)}
        about={{ label: m.info, more: { article: 'tool-change' } }}
        footer={
          <RunDialogFooter>
            <StartStatusLine
              id={ids.start}
              shown={{ status: toolStatus, busyShown: false }}
              refusalId={refusedBy}
              questionId={wrongZ}
            />
            {/* docs/modes/run-air-pass.md#keep-this-tool-ap2 */}
            {job.mayKeepTool === true ? (
              <Tooltip content={runMessages.airPass.keepToolHint}>
                <Button
                  disabled={continuing || status.workOffset !== undefined}
                  onClick={() => void a.continueWait({ keepTool: true })}
                >
                  {runMessages.airPass.keepTool}
                </Button>
              </Tooltip>
            ) : null}
            {/* UXR4: no plain Continue while Z is another tool's */}
            <Button
              variant={zUnset ? 'default' : 'primary'}
              icon={<Icon name="run" />}
              disabled={
                continuing ||
                misses.length > 0 ||
                status.workOffset !== undefined ||
                zWord?.refused === true
              }
              aria-describedby={
                status.workOffset !== undefined
                  ? ids.offset
                  : misses.length > 0
                    ? ids.travel
                    : zWord !== undefined
                      ? wrongZ
                      : undefined
              }
              onClick={() => void a.continueWait(zWord?.args ?? (zUnset ? { zIsRight: true } : {}))}
            >
              {zWord?.label ?? (zUnset ? m.zIsRight : m.continue)}
            </Button>
          </RunDialogFooter>
        }
      >
        <ChangeLayout
          controlsLabel={m.controls}
          controls={
            <>
              {/* DF635: "Click to jog one step; …" stays the pad's description, off screen */}
              <JogPad
                controls={jog}
                disabledReason={gates.jog}
                reasonId={ids.jog}
                hintShown={false}
              />
              <GoToButton reasonId={ids.jog} />
              <ToolChangeGuardLine units={units} />
              <ChangeZero
                doc={doc}
                tc={tc}
                plate={plate}
                gates={gates}
                ids={ids}
                units={units}
                probing={pending.includes('run.machine.probeZ')}
                onZero={(axes) => void a.setWorkZero(axes)}
                onProbe={(t) => void a.probeZ(t)}
              />
              {/* a probe that missed: the alarm and its unlock right here (the navigator is behind) */}
              {inAlarm(status) ? (
                <>
                  <AlarmPanel status={status} />
                  {status.alarm?.code === 4 || status.alarm?.code === 5 ? (
                    <div className={styles['buttons']}>
                      <Button size="lg" onClick={() => void a.unlock()}>
                        {runMessages.navigator.unlock}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : null}
            </>
          }
        >
          <WorkOffsetNotice
            id={ids.offset}
            status={status}
            units={units}
            busy={pending.includes('run.workOffset.clear')}
            onClear={() => void a.clearWorkOffset()}
          />
          {misses.length > 0 ? (
            <ToolChangeTravel misses={misses} units={units} id={ids.travel} />
          ) : null}
          {job.zeroOff === undefined ? null : <ZeroOffNote off={job.zeroOff} units={units} />}
          {/* Continue refused: the lifted moves do not fit under the Z top at this tool's zero */}
          {air && refused?.code === 'run.airPass' ? (
            <ErrorMessage error={refused} {...airPassFailure(refused, units)} sentence="info" />
          ) : null}
          {/* DF129 RC3 (Q167): the tool wait of a start at a line's lead-in */}
          {leadIn?.jobId === job.jobId && job.line <= leadIn.lines ? (
            <div className={styles['notice']} role="note">
              <Icon name="info" />
              <div>
                <p className={styles['why']}>{runMessages.startAt.waitNote}</p>
              </div>
            </div>
          ) : null}
          <StepCards
            label={m.steps}
            cards={m
              .cards(
                tc.name,
                tc.surface,
                tc.spot,
                raisedTo,
                setterCard,
                air,
                tc.place === undefined ? undefined : topPlace(tc.place, units),
              )
              .map((c) =>
                c.tool === true ? { ...c, extra: <ToolFacts tc={tc} units={units} /> } : c,
              )}
            last={<ZUnsetLine id={wrongZ} units={units} />}
            note={status.connection.target === 'serial' ? runMessages.savedHere : undefined}
          />
        </ChangeLayout>
      </Dialog>
    )
    return (
      <>
        {put && !going ? <MinimizedWait title={title} detail={tc.name} onOpen={reopen} /> : null}
        {dialog}
      </>
    )
  }

  if (job.phase === 'headChange' && job.headChange?.stage === 'laser')
    return (
      <LaserStepsDialog
        key={key}
        change={job.headChange}
        open={open}
        jog={jog}
        gates={gates}
        units={units}
        onLater={later}
        onOpen={reopen}
      />
    )
  // DF1230: the session's first dialog has its tick and answers for it
  if (job.phase === 'headChange' && session?.switching === true) return null
  if (job.phase === 'headChange' && job.headChange)
    return (
      <HeadChangeDialog
        session={session !== undefined}
        // a tick belongs to one change
        key={key}
        change={job.headChange}
        open={open}
        busy={pending.includes('run.job.headChange')}
        units={units}
        error={refused}
        onLater={later}
        onOpen={reopen}
        onConfirm={(powerOff) => void a.changeHead(powerOff)}
      />
    )

  const m = runMessages.pause
  const message = pauseMessage(progress?.label)
  const title = m.title(job.pause ?? 0)
  const dialog = (
    <Dialog
      minimize={minimizeTo(later)}
      onCloseAutoFocus={focusMinimized}
      // DF674: Enter continues, armed a moment after the pause opened it by itself
      primaryKey="armed"
      initialFocus="dialog"
      open={open}
      onOpenChange={(o) => (o ? reopen() : later())}
      title={title}
      description={m.description(message)}
      footer={
        <RunDialogFooter>
          <Button
            variant="primary"
            icon={<Icon name="run" />}
            disabled={continuing}
            onClick={() => void a.continueWait()}
          >
            {m.continue}
          </Button>
        </RunDialogFooter>
      }
    >
      {/* the gCode term, for who wants it (DF46) */}
      <p className={styles['hint']}>{m.details}</p>
    </Dialog>
  )
  return (
    <>
      {open ? null : <MinimizedWait title={title} detail={message} onOpen={reopen} />}
      {dialog}
    </>
  )
}

/**
 * The tool-change dialog's Z zero controls: with a tool setter spot its block leads (DF172 TS2,
 * RQ3 (a)) and shares the DF168 touch with Probe Z; today's surface touch-off stays below it as
 * the fallback ("Move to touch-off spot", Set Z zero, Probe Z). Mounted with the dialog's content,
 * so the touch counts from the dialog's opening.
 */
function ChangeZero({
  doc,
  tc,
  plate,
  gates,
  ids,
  units,
  probing,
  onZero,
  onProbe,
}: {
  doc: ProjectDoc | undefined
  tc: ToolChangeInfo
  plate: number | undefined
  gates: ReturnType<typeof runGates>
  ids: { readonly jog: string; readonly zero: string }
  units: UnitSystem
  probing: boolean
  onZero: (axes: readonly ('x' | 'y' | 'z')[]) => void
  onProbe: (thickness: number) => void
}): React.JSX.Element {
  const setter = useToolSetter(doc)
  // hardening DF172: with a 3D probe on the carriage the shared touch asks it retracted
  const touch = useProbeTouch(useRetractAsk(doc))
  const top = tc.place === undefined ? undefined : topPlace(tc.place, units)
  const surface =
    tc.surface === undefined
      ? top === undefined
        ? undefined
        : topName(top)
      : surfaceName(tc.surface)
  // DF978: the plate goes on the named spot, not on the faced surface beside it
  const plateOn =
    tc.surface !== undefined || top === undefined ? surface : topPlaceText(top, tc.spot)
  return (
    <div className={styles['changeZero']}>
      {setter === undefined ? null : (
        <>
          <ToolSetterBlock
            doc={doc}
            gate={gates.jog}
            reasonId={ids.jog}
            touch={touch}
            {...(surface === undefined ? {} : { surface })}
          />
          <p className={styles['sectionLabel']}>{runMessages.toolSetter.fallback}</p>
        </>
      )}
      {/* DF69: back over the surface's touch-off spot after jogging away */}
      <TouchOffButton doc={doc} toolChange={tc} gate={gates.jog} reasonId={ids.jog} />
      <WorkZeroButtons only="z" gate={gates.workZero} reasonId={ids.zero} onZero={onZero} />
      {/* DF204: the touch inline, no "Probe Z?" on top of this dialog */}
      <ProbeZButton
        doc={doc}
        thickness={plate}
        gate={gates.workZero}
        reasonId={ids.zero}
        units={units}
        busy={probing}
        hint={false}
        inline
        {...(plateOn === undefined ? {} : { surface: plateOn })}
        {...(setter === undefined ? {} : { touch })}
        onProbe={onProbe}
      />
    </div>
  )
}

const hhmmOf = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The M0 message: the progress label while the run waits (docs/modes/run-v0.1.md#progress). */
export function pauseMessage(label: string | undefined): string {
  return label === undefined || label === '' ? runMessages.state.paused : label
}

/** Data of a `machine.*` failure: GRBL's code, the 1-based line and GRBL's message. */
function failureData(error: AppErrorData): { code?: number; line?: number; text?: string } {
  for (const f of error.frames) {
    const d = f.data as { code?: unknown; line?: unknown; text?: unknown } | undefined
    if (d && (typeof d.code === 'number' || typeof d.line === 'number'))
      return {
        ...(typeof d.code === 'number' ? { code: d.code } : {}),
        ...(typeof d.line === 'number' ? { line: d.line } : {}),
        ...(typeof d.text === 'string' ? { text: d.text } : {}),
      }
  }
  return {}
}

/** Blocking dialog for a failed run (ui.md#errors: `machine.*` during a run). */
function FailureDialog({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element | null {
  const store = useRunStore()
  const ended = useRun((s) => s.ended)
  const open = useRun((s) => s.failureOpen)
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const resetting = useRun((s) => s.pending.includes('run.machine.resetUnlock'))
  if (ended?.kind !== 'failed') return null
  // DF129 RC5: an interrupted run gets the short sheet pointing to the recovery panel
  const interruption =
    status.lastRun?.jobId === ended.jobId ? status.lastRun.interruption : undefined
  if (interruption !== undefined)
    return (
      <InterruptedSheet
        open={open}
        onClose={() => store.getState().closeFailure()}
        interruption={interruption}
        status={status}
      />
    )
  const plan = planId === undefined ? undefined : doc?.plans[planId]
  // M5: resume after the cause is fixed (the pre-flight gates still apply)
  // (an air pass and a small cut have none: the last run's is another run's)
  const air = ended.airPass === true
  const { smallCut } = ended
  const resumable = !air && smallCut === undefined && canResume(status.lastRun, plan, setupId)
  const m = runMessages.failure
  const { error } = ended
  const data = failureData(error)
  const alarm = error.code === 'machine.alarm'
  // a real connection lost mid-run: the machine may still move (run-machine.md#lost-connection-m2)
  const lost = error.code === 'machine.connection' && status.connection.lost?.target === 'serial'
  // alpha UXR6: the controller stopped by itself; a limit alarm then waits for a reset
  const stopped = alarm ? (runMessages.alarm.codes[data.code ?? 0]?.what ?? '') : ''
  const critical = alarm && isConnected(status) && isCriticalAlarm(status)
  // a soft limit keeps the position (docs/modes/run-machine.md#after-a-hard-limit-df134)
  const lostPosition = (alarm && data.code !== 2) || !status.homed
  // DF550 (UX audit 3 H5): refused for a plan error: nothing moved, the setup's errors named
  const planError = error.code.startsWith('plan.') && plan !== undefined && doc !== undefined
  // DF1558: refused for the surface Z0 is on: nothing moved, both surfaces named
  const zeroRefused =
    error.code === 'run.state' && /^zeroLevel(Other|Unknown)$/.test(error.issues[0]?.rule ?? '')
  // DF1572: refused for anything else before the machine got a line
  const refused = zeroRefused || (!alarm && !lost && notStarted(error))
  const failedSetup = setupId ?? plan?.setups[0]?.id
  const setupNo =
    plan !== undefined && plan.setups.length > 1
      ? plan.setups.findIndex((s) => s.id === failedSetup) + 1 || undefined
      : undefined
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) store.getState().closeFailure()
      }}
      title={
        alarm
          ? m.alarmTitle(data.code)
          : lost
            ? m.lostTitle
            : planError
              ? m.planTitle(setupNo)
              : refused
                ? m.planTitle(undefined)
                : air
                  ? runMessages.airPass.failed
                  : ended.laserSession === true
                    ? runMessages.laserTab.failed
                    : smallCut !== undefined
                      ? runMessages.progress.smallCut.failed(
                          runMessages.progress.smallCut.name[smallCut],
                        )
                      : m.title
      }
      footer={
        <RunDialogFooter>
          {planError && failedSetup !== undefined ? (
            <ShowInPlanButton planId={plan.id} id={failedSetup} />
          ) : null}
          {/* alpha UXR6: after a limit alarm the controller takes nothing before its reset */}
          {critical ? (
            <Button
              variant="primary"
              icon={<Icon name="refresh" />}
              disabled={!canResetUnlock(status) || resetting}
              onClick={() => void store.getState().resetUnlock()}
            >
              {runMessages.navigator.resetUnlock}
            </Button>
          ) : resumable ? (
            <Button
              onClick={() => {
                store.getState().closeFailure()
                store.getState().openResume()
              }}
            >
              {runMessages.progress.resumeFrom}
            </Button>
          ) : null}
          <DialogClose>
            <Button autoFocus>{m.close}</Button>
          </DialogClose>
        </RunDialogFooter>
      }
    >
      <div role="alert" className={styles['failure']}>
        {lost ? <p>{m.lostText}</p> : null}
        {data.text ? <p>{data.text}</p> : null}
        {planError && failedSetup !== undefined ? (
          <PlanFailure
            open={open}
            plan={plan}
            setupId={failedSetup}
            error={error}
            units={doc.unitSystem}
          />
        ) : (
          <ErrorMessage
            error={error}
            {...(error.code === 'run.airPass'
              ? airPassFailure(error, doc?.unitSystem ?? 'mm')
              : // DF1230: a session's refusals, and the watch in any run, in words
                ended.laserSession === true || zeroRefused || error.issues[0]?.rule === 'laserWatch'
                ? {
                    title: actionTitle(error),
                    message: actionText(error, doc?.unitSystem ?? 'mm'),
                  }
                : {})}
          />
        )}
        {data.line === undefined ? null : <p>{m.line(data.line)}</p>}
        {error.code === 'machine.error' ? <p>{m.didHold}</p> : null}
        {stopped === '' ? null : <p>{stopped}</p>}
        {critical ? <p>{m.mustReset}</p> : null}
        <p>
          {lost
            ? m.lostNext
            : planError
              ? m.nextPlan
              : zeroRefused
                ? m.nextZero
                : refused
                  ? m.nextNotStarted
                  : ended.laserSession === true
                    ? m.nextLaser
                    : lostPosition
                      ? m.nextHome
                      : m.nextCheck}
        </p>
      </div>
    </Dialog>
  )
}

/** DF550: "Show in Plan" with the setup (or operation) `id` selected; the failure closes. */
function ShowInPlanButton({ planId, id }: { planId: string; id: string }): React.JSX.Element {
  const show = useShowInPlan(planId)
  return (
    <Button icon={<Icon name="arrow-right" />} onClick={() => show(id)}>
      {runMessages.failure.showInPlan}
    </Button>
  )
}

/**
 * DF550 (UX audit 3 H5): a run refused for a plan error (`plan.check`, `plan.order`, …) lists the
 * setup's open errors by operation and title, as Plan does (the error's own sentence was generic
 * and named no operation); with none open (the plan was fixed meanwhile, or the cause is not a
 * finding) the error itself, with its Details.
 */
function PlanFailure({
  open,
  plan,
  setupId,
  error,
  units,
}: {
  open: boolean
  plan: PlanDTO
  setupId: string
  error: AppErrorData
  units: UnitSystem
}): React.JSX.Element {
  const all = usePlanFindings(plan.id, open)
  const errors = all === undefined ? [] : setupErrors(all, plan, setupId)
  if (errors.length === 0) return <ErrorMessage error={error} />
  return (
    <PlanErrorsList
      plan={plan}
      findings={errors}
      units={units}
      label={runMessages.failure.planErrorsList}
    />
  )
}

/**
 * DF129 RC5: replaces the failure dialog of an interrupted run: what happened in one line and
 * "Show the steps" (Run mode, where the recovery panel is). Calm, but while the machine may still
 * be moving its headline is the emergency-stop advice (alpha UXR5).
 */
function InterruptedSheet({
  open,
  onClose,
  interruption,
  status,
}: {
  open: boolean
  onClose: () => void
  interruption: Interruption
  status: RunStatus
}): React.JSX.Element {
  const { ui } = useShell()
  const m = runMessages.recovery
  // alpha UXR5: the advice first; the virtual machine shows the same and says it is practice
  const mayMove = connectionLost(status)
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={mayMove ? runMessages.failure.lostTitle : m.title}
      {...(mayMove ? {} : { description: m.sheetDescription })}
      footer={
        <RunDialogFooter>
          <DialogClose>
            <Button variant="ghost">{m.later}</Button>
          </DialogClose>
          <Button
            variant="primary"
            icon={<Icon name="arrow-right" />}
            autoFocus
            onClick={() => {
              ui.getState().setMode('run')
              onClose()
            }}
          >
            {m.showSteps}
          </Button>
        </RunDialogFooter>
      }
    >
      {mayMove ? (
        <div className={styles['notice']} data-tone="danger" role="alert">
          <Icon name="warning" />
          <div>
            <p className={styles['why']}>{runMessages.failure.lostText}</p>
          </div>
        </div>
      ) : interruption.reason === 'connectionLost' || interruption.reason === 'hostExit' ? (
        // connected again: the reset does not stop a router switched by hand
        <p>{m.safe.handSpindle}</p>
      ) : null}
      <p className={styles['why']}>
        {reasonText(interruption)}
        {status.connection.lost?.target === 'virtual' ? ` ${m.practiceHint}` : null}
      </p>
    </Dialog>
  )
}

/** Assertive announcements: tool-change and pause waits, alarms (ui.md#accessibility). */
function Announcer({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const status = useRun((s) => s.status)
  const progress = useRun((s) => s.progress)
  const setupChange = useRun((s) => s.setupChange)
  const planId = useRun((s) => s.planId)
  const job = activeJob(status)
  const plan = planId === undefined ? undefined : doc?.plans[planId]
  const next = setupChange !== undefined && plan ? planRunInfo(plan, setupChange) : undefined
  const text =
    job?.phase === 'toolChange' && job.toolChange
      ? runMessages.toolChange.announce(job.toolChange.n, job.toolChange.name)
      : job?.phase === 'headChange' && job.headChange
        ? runMessages.laser.announce(job.headChange.n, headOf(job.headChange))
        : job?.phase === 'programPause'
          ? runMessages.pause.announce(pauseMessage(progress?.label))
          : status.alarm
            ? // DF228 RL4: the panel shows the headline, the announcement reads what happened
              [
                `${runMessages.state.alarm(status.alarm.code)}.`,
                runMessages.alarm.codes[status.alarm.code]?.what ?? '',
                status.alarm.text,
              ]
                .filter((t) => t !== '')
                .join(' ')
            : next !== undefined && job === undefined
              ? runMessages.setupChange.announce(
                  next.setups.findIndex((x) => x.id === next.setup.id) + 1,
                  next.setup.name,
                )
              : ''
  return (
    <div aria-live="assertive" className={styles['srOnly']}>
      {text}
    </div>
  )
}

/**
 * DF204: Continue before Z was set for this tool: a warning inside the last card (never a dialog
 * on top); continuing stays the operator's deliberate click.
 */
function ZUnsetLine({ id, units }: { id: string; units: UnitSystem }): React.JSX.Element | null {
  const job = useRun((s) => (s.zUnset ? activeJob(s.status) : undefined))
  if (job?.zUnset === undefined) return null
  const wrong = zeroWarnings(job, units)
  return (
    <div id={id} data-z-unset={job.zUnset}>
      {(wrong.length === 0 ? [runMessages.toolChange.zUnset[job.zUnset]] : wrong).map((text) => (
        <p key={text} className={styles['hint']} data-tone="warning">
          {text}
        </p>
      ))}
    </div>
  )
}

/**
 * DF133 RW5 (Q189, Q190): while the workholding guard is on, the tool-change dialog's line under
 * its jog pad: the tool the guard checks the jogs with (the incoming one), and the Z note until
 * Probe Z or Set Z zero.
 */
function ToolChangeGuardLine({ units }: { units: UnitSystem }): React.JSX.Element | null {
  const on = useRun((s) => guardActive(s.status, s.guardSetup, s.guardOff))
  const zUnset = useRun((s) => s.zUnset)
  const tool = useRunWorkholding()?.tool
  if (!on || tool === undefined) return null
  const g = runMessages.guard
  return (
    <p className={styles['hint']} data-guard-tool="">
      {g.toolChangeChecks(guardToolLabel(tool, units))}
      {zUnset ? ` ${g.zUnset}` : ''}
    </p>
  )
}
