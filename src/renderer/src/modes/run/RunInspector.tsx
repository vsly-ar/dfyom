// Run mode inspector (ui.md#app-shell: "In run mode: DRO, run progress, run controls"): the DRO,
// the run's progress (whose run it is (M7), lines done/total, section label, elapsed), "Start run"
// (through the pre-flight dialog) and "Resume from…" after a stopped or failed run (M5), the wait
// the run is at, how the last run ended, the overrides (M6) and "Reset (immediate)".
// Feed hold, resume and Stop live in the main toolbar (MachineToolbar). Without a project (DF80) the
// run section is the "Open a project to run a plan" empty state; the DRO, overrides and Reset stay.
// DF228 RL8: Machine settings moved to the dock's last tab; the inspector holds the position, the
// run and the overrides.
// There, "Run gCode file…" and the recent files open an external gCode file, whose card and
// "Start run" then take the run section (DF93). Run and Overrides are `InspectorGroup`s (the
// inspectors' group header style, DF110 S6); Reset has no title, only the rule above it.
// DF129 RC6: the Position header's menu, "The machine lost power…" while idle (Q171).
// DF133 RW1: under the DRO, one line on the setup's workholding in the view (outlined until homed,
// hidden until the work zero is set; docs/modes/run-workholding.md#trust-what-the-guard-knows);
// RW5: under it the live clearance chip (#live-clearance). DF198 SP4: then the stock corner on the
// machine against the setup's placement (docs/modes/stock-placement.md#ui-sketch).
// DF216: the current tool's line in the Run group and the tool names in bold.
// Hardening DF226 RO2: the program's time left beside the elapsed time. DF228 RL3: the run's
// operations (the current-operation card and the list) moved to the top of the navigator; Start
// run, the progress, Resume from…, the wait line and the recovery stay here.
// DF972: the setup's tools in a closed group under it (RunTools.tsx).
// Doc: docs/modes/run-operations.md#ui-sketch, docs/modes/run-layout.md#what-moves-what-stays
// Doc: docs/modes/run.md#run-without-a-project-df80, #run-an-external-g-code-file-df93, #the-current-tool-in-bold-df216
// Doc: docs/conventions/ui.md#run-mode-safety-ui, #jobs-and-progress,
// docs/conventions/inspector-layout.md#group-header-style
import { notStarted } from '../../../../core/run/not-started'
import { useId, useRef, useState, type ComponentProps } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ProjectDoc } from '../../../../core/project/document'
import { runMessages, runTip, runTips } from '../../messages/run'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Icon,
  IconButton,
  Info,
  InspectorGroup,
  LabelInfo,
  Menu,
  PanelHeader,
  Progress,
  StatusChip,
  Tooltip,
  TruncatedText,
} from '../../ui'
import { useShell } from '../../shell/ShellContext'
import { useHotkey } from '../../shell/app-hotkeys'
import { headOf } from './LaserHead'
import { AirPassChip, AirPassEndNote } from './AirPass'
import { AlignmentPanel } from './AlignmentPanel'
import { ClearanceChip } from './ClearanceChip'
import { Dro } from './Dro'
import { QuickSlots, useZeroHover } from './QuickSlots'
import { OverridesSection, useMachineOverrideLimits } from './OverridesSection'
import { useRunPlan } from './run-plan'
import { canResume, planRunInfo, setupChangeTools } from './plan-info'
import { pauseMessage } from './RunDialogs'
import { CutMarksNote } from './CutMarks'
import { clockTime, RecoveryPanel } from './RecoveryPanel'
import { RunFileSection } from './RunFile'
import { StockCornerLine } from './StockCorner'
import { useZeroAtStockCorner } from './sim-zero'
import {
  planOnBar,
  activeJob,
  goToGate,
  goToOpenGate,
  isConnected,
  positionKnown,
  runGates,
  shortReason,
} from './machine-state'
import { useRun, useRunStore, useRunUnits, waitKey, type RunEnd, type SmallCut } from './run-store'
import { RunTools } from './RunTools'
import { useSettledStatus } from './settled-status'
import { useRunWorkholding } from './useRunWorkholding'
import { WorkPositionDialog } from './WorkPositionDialog'
import { useGoToOptions } from './useJogHotkeys'
import { withToolName } from './ToolName'
import styles from './Run.module.css'

const m = runMessages.progress

/**
 * DF129 RC6 (Q171): the Position header's menu, "The machine lost power…" while connected, homed
 * and idle: confirmed, then the position counts as lost (home before moving). The dialog opens
 * once the menu has closed, as the jog section's Go to (RunNavigator's JogMenu).
 */
function PositionMenu({
  gate,
  onPowerLost,
}: {
  gate: string | null
  onPowerLost: () => void
}): React.JSX.Element {
  const r = runMessages.recovery
  const chosen = useRef(false)
  const [ask, setAsk] = useState(false)
  return (
    <>
      <Menu
        label={r.positionMenu}
        align="end"
        onCloseAutoFocus={(e) => {
          if (!chosen.current) return
          chosen.current = false
          e.preventDefault()
          setAsk(true)
        }}
        items={[
          {
            label: r.powerLostItem,
            description: r.powerLostItemHint,
            disabledReason: gate ?? undefined,
            onSelect: () => {
              chosen.current = true
            },
          },
        ]}
      >
        <IconButton label={r.positionMenu} icon={<Icon name="more" />} />
      </Menu>
      <ConfirmDialog
        open={ask}
        onOpenChange={setAsk}
        destructive={false}
        title={r.powerLostTitle}
        description={r.powerLostDescription}
        confirmLabel={r.powerLostConfirm}
        onConfirm={onPowerLost}
      />
    </>
  )
}

/**
 * Q171 after a Stop or a failure: the machine's power may have gone unseen. DF228 RL4: a quiet
 * "The machine lost power…" option with the same confirmation as the Position menu's, its
 * explanation in the tooltip and description, never a help block under the end note (after a plain
 * Stop the visible "The machine lost power" with its paragraph read as if the power had gone).
 */
function PowerLostOption({ onPowerLost }: { onPowerLost: () => void }): React.JSX.Element {
  const r = runMessages.recovery
  const why = useId()
  const [ask, setAsk] = useState(false)
  return (
    <div className={styles['powerLost']}>
      <Tooltip content={r.powerLostItem} line={runMessages.controlTips.powerLost} side="top">
        <Button size="sm" variant="ghost" aria-describedby={why} onClick={() => setAsk(true)}>
          {r.powerLostItem}
        </Button>
      </Tooltip>
      <span id={why} hidden>
        {r.powerLostHint}
      </span>
      <ConfirmDialog
        open={ask}
        onOpenChange={setAsk}
        destructive={false}
        title={r.powerLostTitle}
        description={r.powerLostDescription}
        confirmLabel={r.powerLostConfirm}
        onConfirm={onPowerLost}
      />
    </div>
  )
}

/**
 * DF228 RL4: before a run, "Connected · Homed · Work zero" as chips, each an outline with a dashed
 * ring until it is done, then filled and ticked (DF1596), in
 * place of "No run yet. Connect, home, set the work zero, then start the run." (Start run's
 * description now) (docs/modes/run-layout.md#42-run-inventory).
 */
export function Readiness({
  connected,
  homed,
  workZero,
}: {
  connected: boolean
  homed: boolean
  workZero: boolean
}): React.JSX.Element {
  const r = m.ready
  // DF584 (UX audit 3 L16): in a simulation a zero off the laid stock is no tick but a warning,
  // with "Zero at stock corner" beside it (as the Simulation tab and the pre-flight offer it)
  const zero = useZeroAtStockCorner()
  const offStock = workZero && zero.offStock
  const chip = (done: boolean, label: string) => (
    <StatusChip tone={done ? 'success' : 'todo'}>
      {label}
      <span className={styles['srOnly']}>{done ? `: ${r.done}` : `: ${r.todo}`}</span>
    </StatusChip>
  )
  return (
    <ul className={styles['readiness']} aria-label={r.label} data-readiness="">
      <li data-done={connected || undefined}>{chip(connected, r.connected)}</li>
      <li data-done={homed || undefined}>{chip(homed, r.homed)}</li>
      {offStock ? (
        <li data-off-stock="">
          <StatusChip tone="warning">
            {r.workZero}
            <span className={styles['srOnly']}>: {r.offStock}</span>
          </StatusChip>
          <Tooltip
            content={zero.label}
            line={zero.gate ?? runMessages.controlTips.zeroAtCorner}
            side="top"
          >
            <Button
              size="sm"
              icon={<Icon name="work-zero" />}
              onClick={() => void zero.run()}
              disabled={zero.busy || zero.gate !== null}
              data-sim-zero=""
            >
              {zero.label}
            </Button>
          </Tooltip>
        </li>
      ) : (
        <li data-done={workZero || undefined}>{chip(workZero, r.workZero)}</li>
      )}
    </ul>
  )
}

/** The DRO at the last push (DF906): it renders with each, the inspector around it does not. */
function LiveDro(props: Omit<ComponentProps<typeof Dro>, 'status'>): React.JSX.Element {
  return <Dro status={useRun((s) => s.status)} {...props} />
}

/** The run's lines, section, elapsed time and time left as they change (DF906). */
function LiveProgress(): React.JSX.Element {
  const progress = useRun((s) => s.progress)
  const elapsed = useRun(
    (s) =>
      activeJob(s.status)?.elapsedSeconds ??
      (s.ended?.kind === 'done' ? s.ended.summary.elapsedSeconds : undefined),
  )
  const left = useRun((s) => activeJob(s.status)?.secondsLeft)
  return (
    <RunProgressView
      done={progress?.done ?? 0}
      total={progress?.total}
      label={progress?.label}
      elapsed={elapsed}
      left={left}
    />
  )
}

/** The overrides beside the programmed feed and speed, which change with the lines (DF906). */
function LiveOverrides(
  props: Omit<ComponentProps<typeof OverridesSection>, 'status'>,
): React.JSX.Element {
  const settled = useSettledStatus()
  const programmed = useRun(useShallow((s) => s.status.job?.programmed))
  const { job, ...rest } = settled
  return (
    <OverridesSection
      status={
        job === undefined || programmed === undefined
          ? settled
          : { ...rest, job: { ...job, programmed } }
      }
      {...props}
    />
  )
}

/** `doc` undefined: no project (DF80). */
export function RunInspector({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const { files } = useShell()
  const store = useRunStore()
  const status = useSettledStatus()
  const planId = useRun((s) => s.planId)
  // the line, the times and the position change with every push: LiveProgress and LiveDro read them
  const hasProgress = useRun((s) => s.progress !== undefined)
  const progressLabel = useRun((s) => s.progress?.label)
  const ended = useRun((s) => s.ended)
  const jobId = useRun((s) => s.jobId)
  const pending = useRun((s) => s.pending)
  const setupChange = useRun((s) => s.setupChange)
  const setupId = useRun((s) => s.setupId)
  const startedHere = useRun((s) => s.startedHere)
  const file = useRun((s) => s.file)
  const startKey = useHotkey('start')
  const startWhy = useId()
  const idleId = useId()
  const resetWhy = useId()
  const a = store.getState()

  const job = activeJob(status)
  // DF93: a loaded gCode file is what Start runs
  const fileReady = file?.state === 'ready' && file.prepared.refusalCount === 0
  const gates = runGates(status, {
    planChosen:
      file !== undefined
        ? fileReady
        : doc !== undefined && planId !== undefined && planId in doc.plans,
    roundBar: file === undefined && planOnBar(doc, planId),
  })
  const wait = waitKey(status)
  const repeatsConnect = gates.start === runMessages.why.notConnected
  // DF1572: refused before the machine got anything: no lines, no section, no power question
  const refused = ended?.kind === 'failed' && notStarted(ended.error)
  const showProgress = job !== undefined || (jobId !== undefined && hasProgress && !refused)
  const plan = planId === undefined || doc === undefined ? undefined : doc.plans[planId]
  const units = useRunUnits(doc)
  const overrideMachine = useMachineOverrideLimits(doc)
  const resumable =
    file === undefined &&
    setupChange === undefined &&
    // after an air pass it would read as "resume the air pass", and cut
    ended?.airPass !== true &&
    canResume(status.lastRun, plan, setupId)
  // DF129 RC5: an interrupted run's record replaces "Start run" with the recovery panel
  const recovering = status.lastRun?.interruption !== undefined && job === undefined
  const readinessShown =
    job === undefined &&
    !ended &&
    !recovering &&
    status.lastRun?.completed === undefined &&
    (doc !== undefined || fileReady)
  // DF238: "Home first" under Start would repeat the readiness chips' unticked "Homed"; the
  // sentence stays the buttons' description
  const homingSaid = readinessShown && gates.start === runMessages.why.homeFirst
  const startable = !recovering && job === undefined && (file !== undefined || doc !== undefined)
  // DF1232: a small cut's end is said beside the interrupted run's panel: it is not that run's
  const endShown = !recovering || ended?.smallCut !== undefined
  const powerLostOffered =
    endShown &&
    !refused &&
    job === undefined &&
    (ended?.kind === 'stopped' || ended?.kind === 'failed') &&
    isConnected(status)
  // an air pass of the chosen plan and setup, or of the file, ran to its end: the cut is next
  const cutAfter =
    ended?.kind === 'done' &&
    ended.airPass === true &&
    (file !== undefined
      ? ended.summary.file === file.path
      : setupChange === undefined &&
        ended.summary.planId === planId &&
        (setupId === undefined || ended.summary.setupId === setupId))
      ? ended.summary
      : undefined
  const workholding = useRunWorkholding()
  // DF1607: while the setup change waits, what is in the spindle, not what goes in next
  const changing =
    workholding !== undefined && setupChange === workholding.setup.id
      ? setupChangeTools(workholding.plan.dto, workholding.setup.id, status.toolInSpindle)
      : undefined
  const waitsForTool = changing?.change === true
  const toolOut = useRun((s) => s.toolOut)
  const laser = status.laser?.name ?? ''
  const goToOptions = useGoToOptions()
  const zeroHover = useZeroHover(doc)
  const [workPosition, setWorkPosition] = useState(false)
  // DF1477
  const workPositionKey = useHotkey('workPosition')
  const feedDownKey = useHotkey('feedDown')

  return (
    <>
      <PanelHeader
        title={runMessages.dro.title}
        actions={
          <>
            {/* DF238: no "Not homed" chip here (the Homing section's header says it once); the
                muted numbers show it, the sentence is the (i) */}
            <Info
              label={runMessages.about(runMessages.dro.title)}
              align="end"
              testId="position-info"
            >
              {isConnected(status) && !positionKnown(status)
                ? { ...runTips.position, why: runMessages.dro.unhomedHint }
                : !isConnected(status)
                  ? { ...runTips.position, why: runMessages.dro.unknownHint }
                  : runTips.position}
            </Info>
            <PositionMenu
              gate={
                isConnected(status) && status.homed && job === undefined && status.state === 'Idle'
                  ? null
                  : runMessages.recovery.powerLostNotNowHint
              }
              onPowerLost={() => void a.recovery('powerLost')}
            />
          </>
        }
      />
      <div className={styles['panel']}>
        <LiveDro
          units={units}
          zero={{
            gate: gates.workZero,
            onZero: (axis) => void a.setWorkZero([axis]),
            onSet: () => setWorkPosition(true),
            setKey: workPositionKey,
          }}
          goTo={{ gate: goToOpenGate(status, goToOptions), onGoTo: a.openGoTo }}
          goZero={{
            gate: goToGate(status, goToOptions),
            onGoZero: (axis) => a.openGoTo({ frame: 'work', axis, zero: true }),
            onHover: zeroHover,
          }}
        />
        {workPosition ? (
          <WorkPositionDialog units={units} onClose={() => setWorkPosition(false)} />
        ) : null}
        <QuickSlots doc={doc} />
        {/* DF228 RL4: the workholding state as a label, its sentence behind the (i) */}
        {workholding?.line === undefined ? null : workholding.warn === true ? (
          // DF213: the guard switched off by the user: the warning line offers it back
          <div className={styles['guardRow']}>
            <p
              className={styles['labelInfo']}
              data-workholding-trust={workholding.trust}
              data-tone="warning"
            >
              <StatusChip tone="warning">{workholding.short ?? workholding.line}</StatusChip>
              <Info label={runMessages.about(runMessages.guard.short.label)} align="start">
                {runTip('guard', workholding.line)}
              </Info>
            </p>
            <Button size="sm" onClick={() => a.setGuardOff(false)}>
              {runMessages.guard.turnOn}
            </Button>
          </div>
        ) : (
          <p className={styles['labelInfo']} data-workholding-trust={workholding.trust}>
            <span>{workholding.short ?? workholding.line}</span>
            <Info
              label={runMessages.about(runMessages.guard.short.label)}
              align="start"
              testId="workholding-info"
            >
              {runTip('workholding', workholding.line)}
            </Info>
          </p>
        )}
        <ClearanceChip units={units} />
        {/* DF198 SP4: the stock corner on the machine against the setup's placement */}
        {doc === undefined ? null : <StockCornerLine units={units} />}
        {/* DF78 (Q107): the alignment step docked beside the DRO */}
        {doc === undefined ? null : <AlignmentPanel doc={doc} />}

        <InspectorGroup title={m.title}>
          {job?.airPass === undefined ? null : (
            <AirPassChip lift={job.airPass.lift} units={units} />
          )}
          {job?.plan ? (
            <p className={styles['runOf']}>
              {m.runOf(job.plan.planName, job.plan.setup, job.plan.setups, job.plan.setupName)}
              {startedHere === job.jobId ? null : (
                <>
                  <span className={styles['hint']}> · {m.startedElsewhereShort} </span>
                  <Info label={runMessages.about(m.startedElsewhereShort)} align="start">
                    {runTip('run', m.startedElsewhereHint)}
                  </Info>
                </>
              )}
            </p>
          ) : null}
          {/* the loaded file's card names it already */}
          {job?.file && job.file.path !== file?.path ? (
            <p className={styles['runOf']}>
              {/* the file's name, its path in the shared Tooltip (DF229 HLQ8) */}
              <TruncatedText className="" full={job.file.path}>
                {runMessages.file.runOf(job.file.name)}
              </TruncatedText>
              {startedHere === job.jobId ? null : (
                <>
                  <span className={styles['hint']}> · {m.startedElsewhereShort} </span>
                  <Info label={runMessages.about(m.startedElsewhereShort)} align="start">
                    {runTip('run', m.startedElsewhereHint)}
                  </Info>
                </>
              )}
            </p>
          ) : null}
          {/* DF216: the tool in the spindle (the guard's, Q189), its name in bold; DF785: the
              laser while the tool is out for it */}
          {workholding?.tool === undefined || !isConnected(status) ? null : toolOut ? (
            <p className={styles['currentTool']} data-current-tool="">
              {withToolName(m.currentLaser(runMessages.operations.laser(laser)), laser)}
            </p>
          ) : waitsForTool ? (
            changing?.inSpindle === undefined ? null : (
              <p className={styles['currentTool']} data-current-tool="">
                {withToolName(m.currentLaser(changing.inSpindle.name), changing.inSpindle.name)}
              </p>
            )
          ) : (
            <p className={styles['currentTool']} data-current-tool="">
              {withToolName(
                m.currentTool(workholding.tool.tool.name, workholding.tool.n),
                workholding.tool.tool.name,
              )}
              {workholding.tool.stickout > 0
                ? stickoutMessages.after(
                    stickoutValue(workholding.tool.stickout, units),
                    workholding.tool.exact,
                  )
                : null}
            </p>
          )}
          {showProgress ? <LiveProgress /> : null}
          {/* DF1668: no lock on sleep keys and menus for this real run (Linux) */}
          {job?.canSleep === true ? (
            <div role="status" data-can-sleep="">
              <LabelInfo label={m.canSleep.info} info={runTip('lost', m.canSleep.hint)}>
                <StatusChip tone="warning">{m.canSleep.label}</StatusChip>
              </LabelInfo>
            </div>
          ) : null}
          {job === undefined && ended && endShown ? <EndNote ended={ended} /> : null}
          {/* DF209: the run the last session finished, read at launch */}
          {job === undefined && !ended && !recovering && status.lastRun?.completed ? (
            <CompletedNote doc={doc} />
          ) : null}
          {/* DF135 C2: the run's finished operations marked or offered as already cut */}
          {job === undefined && !recovering ? <CutMarksNote doc={doc} /> : null}
          {/* DF129 RC5: the recovery panel in place of "Start run" after an interrupted run */}
          {recovering ? <RecoveryPanel doc={doc} /> : null}
          {/* Q171: after a Stop or a failure, the machine's power may have gone unseen */}
          {powerLostOffered ? (
            <PowerLostOption onPowerLost={() => void a.recovery('powerLost')} />
          ) : null}
          {job === undefined && doc === undefined && file === undefined ? (
            <EmptyState
              icon={<Icon name="program" />}
              title={m.noProject.title}
              description={m.noProject.description}
              headingLevel={4}
              action={{
                label: m.noProject.action,
                icon: <Icon name="open" />,
                onClick: () => void files.getState().open(),
              }}
            />
          ) : null}
          {doc === undefined ? <RunFileSection idle={job === undefined} /> : null}
          {/* RC6: never under the recovery panel (an interrupted run is not "no run yet") */}
          {readinessShown ? (
            <>
              <Readiness
                connected={isConnected(status)}
                homed={isConnected(status) && status.homed}
                workZero={isConnected(status) && status.workZero.some((v) => v !== 0)}
              />
              <span id={idleId} hidden>
                {m.idleHint}
              </span>
            </>
          ) : null}

          {wait !== undefined && job ? (
            <div className={styles['wait']} data-kind={job.phase}>
              <span>
                {job.phase === 'toolChange' && job.toolChange
                  ? withToolName(
                      m.waitingToolChange(job.toolChange.n, job.toolChange.name),
                      job.toolChange.name,
                    )
                  : job.phase === 'headChange' && job.headChange
                    ? runMessages.laser.waiting(job.headChange.n, headOf(job.headChange))
                    : m.waitingPause(pauseMessage(progressLabel))}
              </span>
              <Button size="sm" onClick={() => a.dismissWait(undefined)}>
                {m.openWait}
              </Button>
            </div>
          ) : null}

          {file === undefined &&
          job === undefined &&
          setupChange !== undefined &&
          planId !== undefined &&
          doc ? (
            <SetupChangeNote doc={doc} planId={planId} setupId={setupChange} />
          ) : null}

          {startable ? (
            <>
              <Tooltip
                content={cutAfter === undefined ? m.startRun : runMessages.airPass.startCut}
                shortcut={startKey.shortcut}
                side="top"
              >
                <Button
                  size="lg"
                  variant="primary"
                  icon={<Icon name="run" />}
                  disabled={gates.start !== null || pending.includes('run.job.start')}
                  {...(gates.start === null
                    ? {}
                    : { 'aria-describedby': repeatsConnect && !ended ? idleId : startWhy })}
                  // DF677: Cmd/Ctrl+Enter presses it in Run while nothing waits to apply; it opens
                  // Start run? (or the setup change), never starts by itself (HKQ2)
                  {...startKey.attrs}
                  onClick={() =>
                    // between setups, Start goes through the setup-change prompt (task E2)
                    cutAfter !== undefined
                      ? a.openCut(cutAfter.planId, cutAfter.setupId)
                      : setupChange === undefined || file !== undefined
                        ? a.setPreflightOpen(true)
                        : a.setSetupChangeOpen(true)
                  }
                >
                  {cutAfter === undefined ? m.startRun : runMessages.airPass.startCut}
                </Button>
              </Tooltip>
              {resumable ? (
                <Button
                  size="lg"
                  icon={<Icon name="run" />}
                  disabled={gates.start !== null || pending.includes('run.job.start')}
                  {...(gates.start === null
                    ? {}
                    : { 'aria-describedby': repeatsConnect && !ended ? idleId : startWhy })}
                  onClick={() => a.openResume()}
                >
                  {m.resumeFrom}
                </Button>
              ) : null}
              {/* "Connect … first" shows once, in the navigator; the readiness chips say it here
                  (DF46). DF228 RL4: any other reason as a short chip, the sentence as the
                  buttons' description */}
              {gates.start === null || (repeatsConnect && !ended) ? null : homingSaid ? (
                <span id={startWhy} hidden>
                  {gates.start}
                </span>
              ) : (
                <p className={styles['labelInfo']} data-start-why="">
                  <StatusChip tone={shortReason(gates.start).tone}>
                    {shortReason(gates.start).label}
                  </StatusChip>
                  <span id={startWhy} hidden>
                    {gates.start}
                  </span>
                </p>
              )}
            </>
          ) : null}
        </InspectorGroup>

        {/* DF972: the tools of the chosen plan's setup (a program file has no plan: none) */}
        {workholding === undefined ? null : (
          <RunTools
            plan={workholding.plan}
            setup={workholding.setup}
            status={status}
            units={units}
          />
        )}

        {isConnected(status) ? (
          <LiveOverrides
            onChange={(c) => a.override(c)}
            machine={overrideMachine}
            units={units}
            feedDownKey={feedDownKey}
          />
        ) : null}

        {/* DF228 RL8: v0.5 RV2's Machine settings is the dock's last tab (RunDock) */}

        {isConnected(status) ? (
          // no title: the button names it; the rule of a following group (DF110)
          <section className={styles['resetSection']} aria-label={runMessages.controls.reset}>
            {/* DF228 RL4: what Reset does is its tooltip and description, no line under it */}
            <Tooltip
              content={runMessages.controls.reset}
              line={runMessages.controlTips.reset}
              side="top"
            >
              <Button
                size="lg"
                variant="danger"
                icon={<Icon name="rotate-ccw" />}
                aria-describedby={resetWhy}
                onClick={() => void a.reset()}
              >
                {runMessages.controls.reset}
              </Button>
            </Tooltip>
            <span id={resetWhy} hidden>
              {runMessages.controls.resetHint}
            </span>
          </section>
        ) : null}
      </div>
    </>
  )
}

/** Lines done/total, the section label and the elapsed time (ui.md#run-mode-safety-ui). */
export function RunProgressView({
  done,
  total,
  label,
  elapsed,
  left,
}: {
  done: number
  total: number | undefined
  label: string | undefined
  elapsed: number | undefined
  /** DF226 RO2: the program's estimated seconds left at the run's pace (`job.secondsLeft`). */
  left?: number | undefined
}): React.JSX.Element {
  const text = total === undefined ? undefined : m.linesText(done, total)
  return (
    <div className={styles['progress']}>
      <Progress
        label={m.label}
        value={total === undefined ? null : done}
        max={total ?? 100}
        {...(text === undefined ? {} : { valueText: text })}
      />
      <div className={styles['progressLine']}>
        <span className={styles['mono']}>{total === undefined ? '' : m.lines(done, total)}</span>
        {elapsed === undefined ? null : (
          <span className={styles['mono']}>
            <span className={styles['srOnly']}>{m.elapsedLabel} </span>
            {m.elapsed(elapsed)}
            {left === undefined ? null : ` · ${runMessages.operations.left(left)}`}
          </span>
        )}
      </div>
      {label ? <p className={styles['sectionLabel']}>{label}</p> : null}
    </div>
  )
}

/** The setup change the run waits for between setups, with "Show instructions" (task E2). */
function SetupChangeNote({
  doc,
  planId,
  setupId,
}: {
  doc: ProjectDoc
  planId: string
  setupId: string
}): React.JSX.Element | null {
  const store = useRunStore()
  const plan = useRunPlan(doc.plans[planId])
  if (plan === undefined) return null
  const info = planRunInfo(plan, setupId)
  const n = info.setups.findIndex((x) => x.id === info.setup.id) + 1
  return (
    <div className={styles['wait']} data-kind="setupChange">
      <span className={styles['labelInfo']}>
        <span>{m.waitingSetupChange(n, info.setup.name)}</span>
        <Info label={runMessages.about(m.waitingSetupChange(n, info.setup.name))} align="start">
          {runTip('change', m.waitingSetupChangeHint)}
        </Info>
      </span>
      <Button size="sm" onClick={() => store.getState().setSetupChangeOpen(true)}>
        {m.openWait}
      </Button>
    </div>
  )
}

/**
 * DF209: the plan run the last session finished (its journal read at launch): when, and the next
 * setup's change, opened once connected
 * (docs/modes/run-recovery.md#the-run-reopens-where-it-was-saved-hardening-df209).
 */
function CompletedNote({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element | null {
  const store = useRunStore()
  const status = useSettledStatus()
  const setupChange = useRun((s) => s.setupChange)
  const why = useId()
  const last = status.lastRun
  const done = last?.completed
  if (last === undefined || done === undefined) return null
  const c = runMessages.completed
  const p = done.plan
  const plan = last.planId === undefined ? undefined : doc?.plans[last.planId]
  const at = plan?.setups.findIndex((x) => x.id === last.setupId) ?? -1
  const next = at < 0 ? undefined : plan?.setups[at + 1]
  const connected = isConnected(status)
  return (
    <div className={styles['endNote']} data-kind="done" role="status">
      {/* DF228 RL4: labels, what the note is behind its (i) */}
      <p className={styles['labelInfo']}>
        <span>
          {c.note(clockTime(done.at), p.planName, p.setup, p.setups, p.setupName)}
          {p.setup >= p.setups
            ? ` · ${c.allDone}`
            : next === undefined
              ? null
              : ` · ${c.next(at + 2, next.name)}`}
        </span>
        <Info label={runMessages.about(m.title)} align="end">
          {runTip('resume', c.noteHint)}
        </Info>
      </p>
      {next === undefined || plan === undefined || setupChange !== undefined ? null : (
        <>
          <Button
            size="sm"
            variant="default"
            disabled={!connected}
            {...(connected ? {} : { 'aria-describedby': why })}
            onClick={() => store.getState().openSetupChange(plan.id, next.id)}
          >
            {c.continue(at + 2)}
          </Button>
          {connected ? null : (
            <span id={why} hidden>
              {c.connectFirstHint}
            </span>
          )}
        </>
      )}
    </div>
  )
}

/** DF1232: a quick or calibration cut's end, by its name. */
function SmallCutEndNote({ ended, cut }: { ended: RunEnd; cut: SmallCut }): React.JSX.Element {
  const c = m.smallCut
  const name = c.name[cut]
  const text =
    ended.kind === 'done'
      ? c.done(name, m.elapsed(ended.summary.elapsedSeconds))
      : ended.kind === 'stopped'
        ? c.stopped(name)
        : notStarted(ended.error)
          ? c.notStarted(name)
          : c.failed(name)
  return (
    <p className={styles['endNote']} data-kind={ended.kind} role="status">
      <span>{text}</span>
      {ended.kind === 'stopped' ? (
        <Info label={runMessages.about(text)} align="end" testId="end-info">
          {runTip(cut === 'quickCut' ? 'quickCuts' : 'calibration', c.stoppedHint)}
        </Info>
      ) : null}
    </p>
  )
}

function EndNote({ ended }: { ended: RunEnd }): React.JSX.Element {
  // DF1632: the simulation writes no run journal
  const simulated = useRun((s) => s.status.connection.target === 'virtual')
  if (ended.airPass === true) return <AirPassEndNote ended={ended} />
  if (ended.smallCut !== undefined) return <SmallCutEndNote ended={ended} cut={ended.smallCut} />
  // DF563: a completed plan run's time beside the plan's estimate
  const planned = ended.kind === 'done' ? ended.summary.estimatedSeconds : undefined
  const text =
    ended.kind === 'done'
      ? m.done(
          ended.summary.lines,
          m.elapsed(ended.summary.elapsedSeconds),
          planned === undefined ? undefined : m.elapsed(planned),
        )
      : ended.kind === 'stopped'
        ? m.stopped
        : notStarted(ended.error)
          ? m.notStarted
          : m.failed
  // DF228 RL4: a status phrase; after a Stop, what it means behind the (i)
  return (
    <p className={styles['endNote']} data-kind={ended.kind} role="status">
      <span>{text}</span>
      {ended.kind === 'stopped' ? (
        <Info label={runMessages.about(text)} align="end" testId="end-info">
          {runTip('resume', simulated ? m.stoppedHintSimulated : m.stoppedHint)}
        </Info>
      ) : ended.kind === 'done' && planned !== undefined ? (
        <Info label={runMessages.about(text)} align="end" testId="end-info">
          {runTip('estimate', m.doneHint(m.elapsed(ended.summary.seconds)))}
        </Info>
      ) : null}
    </p>
  )
}
