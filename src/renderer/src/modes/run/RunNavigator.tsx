// Run mode navigator (ui.md#app-shell: "Run: connection, homing, jog, probing"): first the
// Operations section (hardening DF228 RL3, docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator):
// the plan to run and, when it has several, the setup (one program per setup, task E2, in the
// section's (i)), then the run's operations (`RunOperations`, the current-operation card and the
// list, DF226; before a run the plan's); then the virtual machine connection and its time scale, homing and unlock (unconfirmed
// since DF173 G9; "Reset and unlock" while a limit alarm waits for its reset, G2; the real-machine
// Home confirmation can be skipped per machine, DF88), the jog pad and probing
// (the per-axis zero buttons are in the inspector's Position table since DF88); since DF215 the
// probing and the spindle are tabs under the jog section (docs/modes/run.md#tool-panels-in-tabs-df215).
// Disabled controls
// say why: once, in one notice above the homing, jog and probing sections (one reason usually
// disables them all), each control described by its line.
// Without a plan ("No plan (manual control)") it connects with a library machine (DF31). Without a
// project (DF80) only the machine select shows: manual control. The
// notice keeps a reserved height and a refused action shows at the end of the panel, so messages
// never move the controls (DF34). Doc: docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run.md#machine-frame-and-manual-control-hardening-df31df35, #run-mode-presentation-df46,
// docs/modes/run-v0.1.md#commands-and-queries; serial port and real-machine confirmations:
// docs/modes/run-machine.md#ports-and-the-port-picker, docs/modes/run.md#3-confirmations-before-motion;
// continuous jog and the alarm panel: docs/modes/run-machine.md#machine-readiness-m3; DF227 SM1:
// Simulate beside Connect, Restart and Stop simulation, a plan change restarting the simulation
// (docs/modes/run-simulation.md#implementation-sm1)
import { useEffect, useId, useRef, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import type { TimeScale } from '../../../../core/run/clock'
import { runMessages } from '../../messages/run'
import { useSettings } from '../../shell/ShellContext'
import {
  Icon,
  IconButton,
  Button,
  Checkbox,
  ConfirmDialog,
  ErrorMessage,
  Info,
  LabelInfo,
  Menu,
  Tooltip,
  Select,
  StatusChip,
  Tabs,
} from '../../ui'
import { AlarmPanel, DoorPanel, LostConnectionWarning, ReconnectStatus } from './AlarmPanel'
import { JogPad, useJogControls, useMachineJog } from './JogPad'
import { planLabel } from '../plan/model'
import { useLibraryItems } from '../plan/usePlan'
import {
  actionText,
  activeJob,
  formatLength,
  goToGate,
  goToOpenGate,
  doorPinOpen,
  homeBlockedBySwitch,
  isConnected,
  isCriticalAlarm,
  isResetAlarm,
  needsHoming,
  runGates,
  shortReason,
  unhomedGoTo,
  type GoToOptions,
} from './machine-state'
import { useGoToOptions } from './useJogHotkeys'
import { firstRunSetup, runnablePlans } from './plan-info'
import { NO_PLAN, useRun, useRunStore, useRunUnits, type Axis } from './run-store'
import { SerialPicker, SettingsWarning } from './SerialPicker'
import { ProbeZButton, usePlateThickness } from './ProbeZButton'
import { ToolSetterRow } from './ToolSetter'
import { useTraceOutline } from './OutlineTraceDialog'
import { ProbeInput } from './ProbeInput'
import { SpindleControl } from './SpindleControl'
import { useRunWorkholding } from './useRunWorkholding'
import { useMachineOverrideLimits } from './OverridesSection'
import { QuickCutsPanel } from './QuickCutsPanel'
import { RunOperations } from './RunOperations'
import { isSimulating } from './Simulation'
import { SimulationPanel } from './SimulationPanel'
import { simulationMessages } from '../../messages/simulation'
import styles from './Run.module.css'

const m = runMessages.navigator

/**
 * DF215: the tool panels' tabs under the jog section, in order; a new panel (the planned "Quick
 * cuts", `QuickCutsPanel`) is one more entry here, with its label and content in `RunNavigator`.
 */
export const RUN_TOOL_TABS = ['probing', 'calibration', 'spindle', 'quickCuts'] as const
export type RunToolTab = (typeof RUN_TOOL_TABS)[number]
/** DF215: the remembered tab's key (app settings, `inspectorTabs`). */
export const RUN_TOOLS_KEY = 'run.tools'

const TIME_SCALES: readonly TimeScale[] = [1, 10, 100, 'max']
const scaleValue = (s: TimeScale) => String(s)
const parseScale = (v: string): TimeScale => (v === 'max' ? 'max' : Number(v))

/**
 * A navigator section. DF228 RL4: every Run section header has one anatomy (docs/modes/run-layout.md#2-homing-in-two-rows):
 * the title, then at its end an optional state chip, the section's plain (i) (a Tab stop, its text
 * also the section's description) and an optional menu.
 */
export function Section({
  title,
  menu,
  chip,
  info,
  children,
  ...rest
}: {
  title: string
  /** A menu button at the title's end (DF128 GT2: the jog section's "Go to…"). */
  menu?: React.ReactNode
  /** DF228 RL4: a state chip in the header ("Homed"). */
  chip?: React.ReactNode
  /** DF228 RL3/RL4: the section's explanation behind its plain (i). */
  info?: React.ReactNode
  children: React.ReactNode
} & { readonly [data: `data-${string}`]: string | undefined }): React.JSX.Element {
  const id = useId()
  const infoId = useId()
  const heading = (
    <h3 id={id} className={styles['sectionTitle']}>
      {title}
    </h3>
  )
  return (
    <section
      {...rest}
      className={styles['section']}
      aria-labelledby={id}
      aria-describedby={info === undefined ? undefined : infoId}
    >
      {menu === undefined && info === undefined && chip === undefined ? (
        heading
      ) : (
        <div className={styles['sectionHead']}>
          {heading}
          <span className={styles['sectionEnd']}>
            {chip}
            {info === undefined ? null : (
              <Info id={infoId} label={runMessages.about(title)} align="end" testId="section-info">
                {info}
              </Info>
            )}
            {menu}
          </span>
        </div>
      )}
      {children}
    </section>
  )
}

/**
 * DF128 GT2 (Q157): the jog section's menu, "Go to…" (`G`) for keyboard users; disabled with the
 * DRO buttons' gate. The dialog opens once the menu has closed (instead of the menu focusing its
 * button, which would take the focus back from the dialog's field); focus returns to the menu
 * button when the dialog closes.
 */
function JogMenu({
  gate,
  onGoTo,
  guard,
}: {
  gate: string | null
  onGoTo: (opener: HTMLElement | null) => void
  /** DF133 RW3 (Q186): the "Workholding guard" switch, while the setup has items to guard. */
  guard?: { readonly on: boolean; toggle(): void }
}) {
  const g = runMessages.goTo
  const trigger = useRef<HTMLButtonElement>(null)
  const chosen = useRef(false)
  return (
    <Menu
      label={g.menu}
      align="end"
      onCloseAutoFocus={(e) => {
        if (!chosen.current) return
        chosen.current = false
        e.preventDefault()
        onGoTo(trigger.current)
      }}
      items={[
        {
          label: g.open,
          shortcut: 'G',
          description: g.openHint,
          disabledReason: gate ?? undefined,
          onSelect: () => {
            chosen.current = true
          },
        },
        ...(guard === undefined
          ? []
          : [
              'separator' as const,
              {
                label: runMessages.guard.switchLabel,
                description: runMessages.guard.switchHint,
                checked: guard.on,
                onSelect: guard.toggle,
              },
            ]),
      ]}
    >
      <IconButton
        ref={trigger}
        label={g.menu}
        icon={<Icon name="more" />}
        className={styles['sectionMenu']}
      />
    </Menu>
  )
}

function Why({ id, reason }: { id: string; reason: string | null }) {
  return reason === null ? null : (
    <p id={id} className={styles['why']}>
      {reason}
    </p>
  )
}

/**
 * DF228 RL4: the reason chip in place of the notice (docs/modes/run-layout.md#43-blocking-reasons-and-errors):
 * one short reason ("Not connected", "Run in progress", … or "Ready") on one reserved line (DF34);
 * its (i) holds the full sentences (or the next step), and each distinct sentence is a hidden
 * element a disabled control names in its `aria-describedby` ("Home, dimmed, Connect to a machine
 * first.").
 */
function ReasonChip({
  reasons,
  next,
}: {
  reasons: readonly { id: string; text: string }[]
  next: string
}) {
  const short = shortReason(reasons[0]?.text ?? null)
  return (
    <div className={styles['reasonRow']} data-run-reason="">
      <span role="status" aria-label={m.status} className={styles['reasonStatus']}>
        <StatusChip tone={short.tone}>{short.label}</StatusChip>
      </span>
      <Info label={runMessages.about(m.status)} align="start" testId="reason-info">
        {reasons.length === 0 ? next : reasons.map((r) => r.text).join(' ')}
      </Info>
      {reasons.map((r) => (
        <span key={r.id} id={r.id} hidden>
          {r.text}
        </span>
      ))}
    </div>
  )
}

/** `doc` undefined: no project (DF80), manual control with a library machine only. */
export function RunNavigator({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const timeScale = useRun((s) => s.timeScale)
  const jog = useJogControls(doc)
  const spindleMachine = useMachineOverrideLimits(doc)
  const guardSetup = useRun((s) => s.guardSetup)
  const guardOff = useRun((s) => s.guardOff)
  const machineKey = useMachineJog(doc).key
  const skipHome = useSettings((s) => s.settings.skipHomeConfirm)
  // DF143: an advanced user homes, unlocks and starts the spindle without confirmations
  const advanced = useSettings((s) => s.settings.advancedUser)
  const goToOptions = useGoToOptions()
  const backOffMm = useSettings((s) => s.settings.limitBackOff)
  const updateSettings = useSettings((s) => s.update)
  const pending = useRun((s) => s.pending)
  const actionError = useRun((s) => s.actionError)
  const zeroUndo = useRun((s) => s.zeroUndo)
  const [homeOpen, setHomeOpen] = useState(false)
  /** DF173 G6: the axis the open Home confirmation is for (undefined: all, `$H`). */
  const [homeAxis, setHomeAxis] = useState<'X' | 'Y' | 'Z' | undefined>(undefined)
  const askHome = (axis?: 'X' | 'Y' | 'Z') => {
    const ask =
      !advanced &&
      serial &&
      !status.homed &&
      (machineKey === undefined || !skipHome.includes(machineKey))
    if (!ask) return void a.home(axis === undefined ? {} : { axis })
    setHomeAxis(axis)
    setDontAsk(false)
    setHomeOpen(true)
  }
  const [dontAsk, setDontAsk] = useState(false)
  /** DF227 SM1: a plan chosen while simulating, waiting for "Restart the simulation with …?". */
  const [simPlan, setSimPlan] = useState<string | undefined>(undefined)
  const connectTo = useRun((s) => s.connectTo)
  const ports = useRun((s) => s.ports)
  const portPath = useRun((s) => s.portPath)
  const baud = useRun((s) => s.baud)
  const settingsCheck = useRun((s) => s.settingsCheck)
  const whyBase = useId()
  const noMachinesId = useId()
  const a = store.getState()

  const machineId = useRun((s) => s.machineId)
  const plate = usePlateThickness(doc)
  const plans = doc === undefined ? [] : runnablePlans(doc)
  // the chosen plan (or manual control), else the first runnable one, else manual control (DF31)
  const chosen =
    planId === NO_PLAN || plans.some((p) => p.id === planId) ? planId : (plans[0]?.id ?? NO_PLAN)
  const manual = chosen === NO_PLAN
  // without a project (DF80) the window's plan choice is left unset, not "manual control", so a
  // project opened later starts at its first runnable plan as usual
  const stored = doc === undefined && planId !== NO_PLAN ? undefined : chosen
  useEffect(() => {
    if (stored !== planId) store.getState().setPlan(stored)
  }, [stored, planId, store])
  const machines = useLibraryItems('machine')
  const machineChosen =
    machines?.some((x) => x.id === machineId) === true ? machineId : machines?.[0]?.id
  useEffect(() => {
    if (manual && machineChosen !== machineId) store.getState().setMachine(machineChosen)
  }, [manual, machineChosen, machineId, store])
  const chosenPlan = chosen === undefined || manual ? undefined : doc?.plans[chosen]
  const setups = chosenPlan?.setups ?? []
  // DF137: by default the first setup with a program (not cut in full)
  const setupChosen = setups.some((x) => x.id === setupId)
    ? setupId
    : chosenPlan === undefined
      ? undefined
      : firstRunSetup(chosenPlan)?.id

  const connected = isConnected(status)
  // the serial port is the default choice (DF101): list the ports once, as choosing it does
  const closed = status.connection.state === 'closed'
  useEffect(() => {
    if (closed && connectTo === 'serial' && ports === undefined) void store.getState().scanPorts()
  }, [closed, connectTo, ports, store])
  const gates = runGates(status, { planChosen: chosen !== undefined && !manual })
  const liveScale = connected ? status.connection.timeScale : timeScale
  // the open connection's target decides, else the choice
  const serial = connected ? status.connection.target === 'serial' : connectTo === 'serial'
  const units = useRunUnits(doc)
  const busy = (name: string) => pending.includes(name)
  // DF227 SM1: simulation mode is the virtual machine (docs/modes/run-simulation.md#ui-sketch)
  const simulating = connected && isSimulating(status)
  const s = m.sim
  const canOpen =
    (manual ? machineChosen !== undefined : chosen !== undefined) &&
    status.connection.state === 'closed' &&
    !busy('run.connection.open')
  // the one primary of the section: Simulate when no serial port was found (SMQ1), else Connect
  const simulatePrimary = connectTo === 'serial' && ports !== undefined && ports.length === 0
  const planName = (id: string): string => {
    if (id === NO_PLAN) return m.noPlan
    const p = doc?.plans[id]
    return p === undefined || doc === undefined ? id : planLabel(doc, p)
  }
  // v0.5 RV5: Set X/Y zero needs the work-zero gate and no program (the routine is a job)
  const xyZeroGate =
    gates.workZero ?? (activeJob(status) !== undefined ? runMessages.xyZero.gate.running : null)
  // v0.5 RV6: Check alignment as Set X/Y zero, once G54 X/Y is set (the stops follow it)
  const checkGate =
    xyZeroGate ??
    (status.workZero[0] === 0 && status.workZero[1] === 0 ? runMessages.checkAlign.zeroFirst : null)
  // one line per distinct reason (home, jog, work zero, disconnect), in that order
  const gated = [gates.home, gates.jog, gates.workZero, connected ? gates.disconnect : null]
  const reasons = [...new Set(gated.filter((r) => r !== null))].map((text, i) => ({
    id: `${whyBase}-${i}`,
    text,
  }))
  const reasonId = (r: string | null) => reasons.find((x) => x.text === r)?.id ?? ''
  const next = manual ? m.info.readyNoPlan : m.info.ready
  const refused = actionError === undefined ? undefined : actionText(actionError, units)
  const ids = {
    home: reasonId(gates.home),
    jog: reasonId(gates.jog),
    zero: reasonId(gates.workZero),
    connect: reasonId(gates.disconnect),
    check: `${whyBase}-check`,
    trace: `${whyBase}-trace`,
    probe: `${whyBase}-probe`,
    simulate: `${whyBase}-simulate`,
    connectHint: `${whyBase}-connect-hint`,
    simulateLost: `${whyBase}-simulate-lost`,
  }
  // DF172 OT2: "Trace outline…" beside Check alignment (RQ9); a reason the notice already says is
  // not repeated under the buttons
  const trace = useTraceOutline(doc)
  const traceSaid = trace.why !== null && reasons.some((r) => r.text === trace.why)
  const checkShown = xyZeroGate === null && checkGate !== null
  const traceShared = traceSaid || (checkShown && trace.why === checkGate)
  const traceWhy =
    trace.why === null ? '' : traceSaid ? reasonId(trace.why) : traceShared ? ids.check : ids.trace

  // DF215: the tool panels' tabs (docs/modes/run.md#tool-panels-in-tabs-df215)
  const expected = useRunWorkholding()?.tool
  const tabLabel: Record<RunToolTab, string> = {
    probing: m.probing,
    calibration: m.calibrationTab,
    spindle: m.spindleTab,
    quickCuts: m.quickCutsTab,
  }
  const tabContent: Record<RunToolTab, () => React.ReactNode> = {
    // DF88: the zero buttons moved to the Position table; Probe Z is what is left
    probing: () => (
      <div className={styles['section']} data-run-tab="probing">
        <ProbeZButton
          doc={doc}
          input={ids.probe}
          thickness={plate}
          gate={gates.workZero}
          reasonId={ids.zero}
          units={units}
          busy={busy('run.machine.probeZ')}
          onProbe={(t) => void a.probeZ(t)}
        />
        {plate === undefined ? (
          // DF228 RL4: a chip, the sentence behind its (i)
          <p className={styles['labelInfo']}>
            <StatusChip tone="warning">{m.noPlateShort}</StatusChip>
            <Info label={runMessages.about(m.noPlateShort)} align="start" testId="no-plate-info">
              {m.info.noPlate}
            </Info>
          </p>
        ) : null}
        {/* DF172 TS2: the tool setter's reference, Measure and Clear (run-tool-setter-outline.md) */}
        <ToolSetterRow doc={doc} gate={gates.workZero} reasonId={ids.zero} />
        {/* v0.5 RV5: Set X/Y zero (run-probing.md#set-xy-zero-rv5) and the undo of its last set */}
        <div className={styles['buttons']}>
          <Button
            disabled={xyZeroGate !== null}
            {...(gates.workZero === null ? {} : { 'aria-describedby': ids.zero })}
            onClick={() => a.setXyZeroOpen(true)}
          >
            {runMessages.xyZero.button}
          </Button>
          {/* v0.5 RV6: Check alignment (alignment.md#check-alignment-rv6), after the X/Y zero */}
          <Button
            disabled={checkGate !== null}
            {...(checkGate === null
              ? {}
              : { 'aria-describedby': xyZeroGate === null ? ids.check : ids.zero })}
            onClick={() => a.setCheckAlignOpen(true)}
          >
            {runMessages.checkAlign.button}
          </Button>
          {/* DF228 RL4: why it waits, behind an (i) beside it (also its description) */}
          {checkShown ? (
            <Info id={ids.check} label={runMessages.aboutButton.checkAlign} align="start">
              {checkGate}
            </Info>
          ) : null}
          {/* DF172 OT2: Trace outline (run-tool-setter-outline.md#ui-sketch-1) */}
          <Button
            disabled={trace.disabled}
            {...(traceWhy === '' ? {} : { 'aria-describedby': traceWhy })}
            onClick={trace.press}
          >
            {runMessages.outlineTrace.button}
          </Button>
          {trace.why !== null && !traceShared ? (
            <Info id={ids.trace} label={runMessages.aboutButton.outlineTrace} align="start">
              {trace.why}
            </Info>
          ) : null}
          {/* v0.5 RV10: Map stock surface (run-surface.md#probing-a-map) */}
          {!manual ? (
            <Button disabled={xyZeroGate !== null} onClick={() => a.setSurfaceMapOpen(true)}>
              {runMessages.surface.button}
            </Button>
          ) : null}
          {zeroUndo === undefined ? null : (
            <Button
              variant="ghost"
              icon={<Icon name="undo" />}
              disabled={gates.workZero !== null}
              title={runMessages.xyZero.undoHint(
                formatLength(zeroUndo.before[0], units),
                formatLength(zeroUndo.before[1], units),
                runMessages.dro.units[units],
              )}
              onClick={() => void a.undoXyZero()}
            >
              {runMessages.xyZero.undo}
            </Button>
          )}
        </div>

        {/* v0.5 RV3 Test probe, DF143 the probe check: the input live from `Pn:P` (run-probing.md) */}
        <ProbeInput doc={doc} id={ids.probe} compact />
      </div>
    ),
    // DF215: the machine's measurements, moved from the Homing section (enabled while connected,
    // outside a run); before connecting they point at the notice's "Connect … first"
    calibration: () => (
      <div className={styles['section']} data-run-tab="calibration">
        <div className={styles['buttons']}>
          {/* v0.5 RV7: the work area, marked after homing (run.md#work-area-rv7) */}
          <Button
            disabled={!connected || activeJob(status) !== undefined}
            {...(connected || ids.home === '' ? {} : { 'aria-describedby': ids.home })}
            onClick={() => a.setWorkAreaOpen(true)}
          >
            {runMessages.workArea.button}
          </Button>
          {/* v0.5 RV8: homing repeatability (run-machine.md#homing-repeatability-rv8) */}
          <Button
            disabled={!connected || activeJob(status) !== undefined}
            {...(connected || ids.home === '' ? {} : { 'aria-describedby': ids.home })}
            onClick={() => a.setRepeatOpen(true)}
          >
            {runMessages.repeat.button}
          </Button>
          {/* v0.5 RV9: calibration cuts on the plan's stock (run-calibration.md) */}
          {!manual ? (
            <Button
              disabled={!connected || activeJob(status) !== undefined}
              {...(connected || ids.home === '' ? {} : { 'aria-describedby': ids.home })}
              onClick={() => a.setCalibrationOpen(true)}
            >
              {runMessages.calibration.button}
            </Button>
          ) : null}
        </div>
      </div>
    ),
    // v0.5 RV1: the spindle panel; DF215/DF216: the expected tool with its planned speed
    spindle: () => (
      <div className={styles['section']} data-run-tab="spindle">
        <SpindleControl
          status={status}
          machine={spindleMachine}
          onSpindle={a.spindle}
          sharedReason={reasonId}
          confirmStart={!advanced}
          tool={
            expected === undefined
              ? undefined
              : { name: expected.tool.name, n: expected.n, rpm: expected.rpm }
          }
        />
      </div>
    ),
    // DF219: quick cuts (docs/modes/run-quick-cuts.md)
    quickCuts: () => (
      <div className={styles['section']} data-run-tab="quickCuts">
        <QuickCutsPanel />
      </div>
    ),
  }

  return (
    <div className={styles['panel']}>
      {doc === undefined ? (
        // no project (DF80): nothing to run, only the machine to control
        <Section
          title={m.machine}
          info={machines !== undefined && machines.length === 0 ? m.info.noMachines : m.machineHint}
        >
          <Select
            aria-label={m.machine}
            placeholder={m.machinePlaceholder}
            disabled={connected}
            options={(machines ?? []).map((x) => ({ value: x.id, label: x.name }))}
            {...(machineChosen === undefined ? {} : { value: machineChosen })}
            onValueChange={(v) => a.setMachine(v)}
          />
          {machines !== undefined && machines.length === 0 ? (
            <p className={styles['labelInfo']}>{m.noMachinesShort}</p>
          ) : null}
        </Section>
      ) : (
        // DF228 RL3: the first section is the plan's operations, with the plan and setup selects
        // (docs/modes/run-layout.md#1-operations-at-the-top-of-the-navigator)
        <Section title={m.operations} info={m.setupHint} data-run-operations="">
          <div className={styles['row']}>
            <span className={styles['rowLabel']} aria-hidden="true">
              {m.plan}
            </span>
            <Select
              aria-label={m.plan}
              placeholder={m.planPlaceholder}
              // DF178: on a real connection another plan may be chosen (its copy is checked against
              // the controller); DF227 SM1: while simulating it restarts the simulation with the
              // plan's copy (after a confirmation); never during a run
              disabled={connected && activeJob(status) !== undefined}
              options={[
                { value: NO_PLAN, label: m.noPlan },
                ...plans.map((p) => ({
                  value: p.id,
                  label: doc === undefined ? p.name : planLabel(doc, p),
                })),
              ]}
              {...(chosen === undefined ? {} : { value: chosen })}
              onValueChange={(v) => {
                if (simulating && v !== chosen) setSimPlan(v)
                else a.setPlan(v)
              }}
            />
          </div>
          <ConfirmDialog
            open={simPlan !== undefined}
            onOpenChange={(o) => {
              if (!o) setSimPlan(undefined)
            }}
            title={s.planTitle(simPlan === undefined ? '' : planName(simPlan))}
            description={s.planDescription}
            confirmLabel={s.planConfirm}
            destructive={false}
            onConfirm={() => {
              if (simPlan === undefined) return
              a.setPlan(simPlan)
              void a.restartSimulation()
            }}
          />
          {setups.length > 1 ? (
            <div className={styles['row']}>
              <span className={styles['rowLabel']} aria-hidden="true">
                {m.setup}
              </span>
              <Select
                aria-label={m.setup}
                options={setups.map((x, i) => ({ value: x.id, label: `${i + 1}. ${x.name}` }))}
                {...(setupChosen === undefined ? {} : { value: setupChosen })}
                onValueChange={(v) => a.setSetup(v)}
              />
            </div>
          ) : null}
          {manual ? (
            <div className={styles['row']}>
              <span className={styles['rowLabel']} aria-hidden="true">
                {m.machine}
              </span>
              <Select
                aria-label={m.machine}
                placeholder={m.machinePlaceholder}
                disabled={connected}
                options={(machines ?? []).map((x) => ({ value: x.id, label: x.name }))}
                {...(machineChosen === undefined ? {} : { value: machineChosen })}
                onValueChange={(v) => a.setMachine(v)}
              />
            </div>
          ) : null}
          {manual && machines !== undefined && machines.length === 0 ? (
            // DF228 RL3: a label, the sentence behind its (i)
            <LabelInfo
              id={noMachinesId}
              label={runMessages.about(m.noMachinesShort)}
              testId="no-machines-info"
              className={styles['labelInfo']}
              info={m.info.noMachines}
            >
              {m.noMachinesShort}
            </LabelInfo>
          ) : null}
          {/* DF226 RO2–RO5, DF228 RL3: the card and the list (before a run: the plan's) */}
          <RunOperations doc={doc} planId={manual ? undefined : chosen} setupId={setupChosen} />
        </Section>
      )}

      {/* DF228 RL4: the connection's explanation is the section's (i); Connect and Simulate keep
          theirs as descriptions (safety: the machine moves only from here; nothing is sent) */}
      <Section
        title={m.connection}
        info={
          simulating
            ? s.hint
            : serial
              ? `${m.connectHintSerial} ${s.hint}`
              : manual
                ? m.connectHintNoPlan
                : m.connectHint
        }
        data-run-connection=""
      >
        {connected ? null : (
          <SerialPicker
            connectTo={connectTo}
            ports={ports}
            portPath={portPath}
            baud={baud}
            scanning={busy('run.ports.scan')}
            disabled={status.connection.state !== 'closed'}
            onConnectTo={a.setConnectTo}
            onPort={a.setPort}
            onBaud={a.setBaud}
            onScan={() => void a.scanPorts()}
          />
        )}
        {simulating ? (
          <p className={styles['simState']}>
            <Icon name="simulate" />
            <span>{s.state}</span>
          </p>
        ) : null}
        {serial ? null : (
          <div className={styles['row']}>
            <span className={styles['rowLabel']} aria-hidden="true">
              {m.timeScale}
            </span>
            <Select
              aria-label={m.timeScale}
              options={TIME_SCALES.map((s) => ({
                value: scaleValue(s),
                label: runMessages.timeScale(s),
              }))}
              value={scaleValue(liveScale)}
              onValueChange={(v) => a.setTimeScale(parseScale(v))}
            />
          </div>
        )}
        {simulating ? (
          // DF227 SM1: "Simulation" and its time scale above, then Restart and Stop simulation
          <>
            <div className={styles['buttons']}>
              <Tooltip content={s.restartHint} side="top">
                <Button
                  icon={<Icon name="refresh" />}
                  disabled={
                    gates.disconnect !== null ||
                    busy('run.connection.close') ||
                    busy('run.connection.open')
                  }
                  {...(gates.disconnect === null ? {} : { 'aria-describedby': ids.connect })}
                  onClick={() => void a.restartSimulation()}
                >
                  {s.restart}
                </Button>
              </Tooltip>
              <Button
                icon={<Icon name="disconnect" />}
                disabled={gates.disconnect !== null || busy('run.connection.close')}
                {...(gates.disconnect === null ? {} : { 'aria-describedby': ids.connect })}
                onClick={() => void a.disconnect()}
              >
                {s.stop}
              </Button>
            </div>
            {/* DF129, Q173: practise a lost connection on the simulated machine, mid-run; DF228
                RL4: its practise text behind the (i) beside it */}
            {/* RL4: always in a simulation (disabled outside a run, saying so), so the
                navigator keeps its height when a run starts and ends */}
            {
              <div className={styles['buttons']}>
                <Button
                  disabled={status.job === undefined}
                  aria-describedby={status.job === undefined ? ids.simulateLost : undefined}
                  onClick={() => void a.reconnect('simulate')}
                >
                  {m.reconnect.simulate}
                </Button>
                <span id={ids.simulateLost} hidden>
                  {m.reconnect.simulateIdleHint}
                </span>
                <Info
                  label={runMessages.aboutButton.simulateLost}
                  align="start"
                  testId="simulate-lost-info"
                >
                  {m.reconnect.simulateHint}
                </Info>
              </div>
            }
          </>
        ) : connected ? (
          <>
            <Button
              size="lg"
              icon={<Icon name="disconnect" />}
              disabled={gates.disconnect !== null || busy('run.connection.close')}
              {...(gates.disconnect === null ? {} : { 'aria-describedby': ids.connect })}
              onClick={() => void a.disconnect()}
            >
              {m.disconnect}
            </Button>
            {serial && settingsCheck !== undefined ? (
              <SettingsWarning check={settingsCheck} machineId={manual ? machineId : undefined} />
            ) : null}
            {/* DF227 SM1: one connection per app instance; a simulation never follows a real one.
                DF228 RL4: why in its description, no visible line */}
            <Button icon={<Icon name="simulate" />} disabled aria-describedby={ids.simulate}>
              {s.simulate}
            </Button>
            <span id={ids.simulate} hidden>
              {s.realOpenHint}
            </span>
          </>
        ) : (
          <>
            <div className={styles['buttons']}>
              <Button
                size="lg"
                {...(simulatePrimary ? {} : { variant: 'primary' as const })}
                className={styles['wrapButton']}
                icon={<Icon name="connect" />}
                disabled={!canOpen || (serial && portPath === undefined)}
                aria-describedby={ids.connectHint}
                onClick={() => void a.connect()}
              >
                {m.connect}
              </Button>
              {/* DF227 SM1 (SMQ1): one click to a simulation, without a port, a cable or a controller */}
              <Button
                size="lg"
                {...(simulatePrimary ? { variant: 'primary' as const } : {})}
                className={styles['wrapButton']}
                icon={<Icon name="simulate" />}
                disabled={!canOpen}
                aria-describedby={ids.simulate}
                onClick={() => void a.simulate()}
              >
                {s.simulate}
              </Button>
            </div>
            <span id={ids.connectHint} hidden>
              {serial ? m.connectHintSerial : manual ? m.connectHintNoPlan : m.connectHint}
            </span>
            <span id={ids.simulate} hidden>
              {s.hint}
            </span>
          </>
        )}
      </Section>

      <ReasonChip reasons={reasons} next={next} />

      {/* DF228 RL4: compact homing (docs/modes/run-layout.md#2-homing-in-two-rows): the homed state
          as the header's chip, one row of 28 px buttons, every explanation behind the (i) */}
      <Section
        title={m.homing}
        chip={
          connected ? (
            <StatusChip
              tone={status.homed && status.positionUnverified !== true ? 'success' : 'warning'}
            >
              {!status.homed
                ? m.notHomed
                : status.positionUnverified === true
                  ? m.unverified
                  : m.homed}
            </StatusChip>
          ) : undefined
        }
        info={
          connected && status.positionUnverified === true
            ? `${m.info.unverified} ${m.info.homing}`
            : connected && status.singleAxisHoming === true
              ? `${m.info.homing} ${m.info.homingAxes}`
              : m.info.homing
        }
        data-run-homing=""
      >
        <div className={styles['buttons']}>
          <Button
            // the next step while GRBL's start-up lock holds (DF46): one primary in the panel
            // DF134: also after a reset from a hard or soft limit (Home recommended over Unlock)
            {...(needsHoming(status) || isResetAlarm(status)
              ? { variant: 'primary' as const }
              : {})}
            icon={<Icon name="home" />}
            disabled={gates.home !== null || busy('run.machine.home')}
            {...(gates.home === null ? {} : { 'aria-describedby': ids.home })}
            // a real machine not yet homed moves to its corner: confirmed once (run.md § Safety 3)
            // DF88: unless "Don't ask again" was checked for this library machine
            onClick={() => askHome()}
          >
            {m.home}
          </Button>
          {/* DF173 G4: an advanced user may home from a pressed switch whose end is not known */}
          {advanced &&
          homeBlockedBySwitch(status) &&
          runGates({ ...status, pins: '' }, { planChosen: false }).home === null ? (
            <Tooltip content={m.homeAnywayHint} side="top">
              <Button
                variant="ghost"
                disabled={busy('run.machine.home')}
                onClick={() => void a.home({ force: true })}
              >
                {m.homeAnyway}
              </Button>
            </Tooltip>
          ) : null}
          {/* DF173 G2/G9: a critical limit alarm's reset and `$X` in one click; Unlock unconfirmed */}
          {isCriticalAlarm(status) ? (
            <Tooltip content={m.resetUnlockHint} side="top">
              <Button
                disabled={
                  activeJob(status) !== undefined ||
                  doorPinOpen(status) ||
                  busy('run.machine.resetUnlock')
                }
                onClick={() => void a.resetUnlock()}
              >
                {m.resetUnlock}
              </Button>
            </Tooltip>
          ) : (
            <Button
              disabled={gates.unlock !== null || !status.state.startsWith('Alarm')}
              onClick={() => void a.unlock()}
            >
              {m.unlock}
            </Button>
          )}
          {/* DF167: the way back to the stored work zero; always in the row, so it never moves
              what lies below (DF34) */}
          <GoToWorkZero
            status={status}
            units={units}
            options={goToOptions}
            onGoTo={() => a.openGoTo({ frame: 'work', axis: 'x', zero: 'xy' })}
          />
        </div>
        {/* DF173 G6: one axis at a time on a controller built with `H` ($HX, $HY, $HZ) */}
        {connected && status.singleAxisHoming === true ? (
          <div className={styles['buttons']} role="group" aria-label={m.homeAxes}>
            {(['X', 'Y', 'Z'] as const).map((axis) => {
              const done = status.homedAxes?.includes(axis) === true
              return (
                <Tooltip key={axis} content={m.homeAxisHint(axis)} side="top">
                  <Button
                    size="sm"
                    icon={<Icon name="home" />}
                    disabled={gates.home !== null || busy('run.machine.home')}
                    {...(gates.home === null ? {} : { 'aria-describedby': ids.home })}
                    data-homed={done ? '' : undefined}
                    onClick={() => askHome(axis)}
                  >
                    {m.homeAxis(axis)}
                  </Button>
                </Tooltip>
              )
            })}
            {status.homedAxes === undefined ? null : (
              <span className={styles['hint']}>{m.homedAxes(status.homedAxes)}</span>
            )}
          </div>
        ) : null}
        {/* DF167: the controller's stored work zero before homing, as a label row */}
        {connected && !status.homed ? <StoredWorkZero status={status} units={units} /> : null}
        <ConfirmDialog
          open={homeOpen}
          onOpenChange={setHomeOpen}
          title={
            homeAxis === undefined
              ? runMessages.homeConfirm.title
              : runMessages.homeConfirm.axisTitle(homeAxis)
          }
          description={
            homeAxis === undefined
              ? runMessages.homeConfirm.description
              : runMessages.homeConfirm.axisDescription(homeAxis)
          }
          {...(machineKey === undefined
            ? {}
            : {
                extra: (
                  <Checkbox
                    label={runMessages.homeConfirm.dontAsk}
                    checked={dontAsk}
                    onCheckedChange={(c) => setDontAsk(c === true)}
                  />
                ),
              })}
          confirmLabel={runMessages.homeConfirm.confirm}
          onConfirm={() => {
            if (dontAsk && machineKey !== undefined && !skipHome.includes(machineKey))
              updateSettings({ skipHomeConfirm: [...skipHome, machineKey] })
            void a.home(homeAxis === undefined ? {} : { axis: homeAxis })
          }}
        />
      </Section>

      <Section
        title={m.jog}
        info={m.jogHint}
        menu={
          <JogMenu
            gate={goToOpenGate(status, goToOptions)}
            onGoTo={(opener) => a.openGoTo({ frame: 'work', axis: 'x', opener })}
            {...(guardSetup === undefined
              ? {}
              : { guard: { on: !guardOff, toggle: () => a.setGuardOff(!guardOff) } })}
          />
        }
      >
        <JogPad
          controls={jog}
          disabledReason={gates.jog}
          reasonId={ids.jog}
          reasonShown={false}
          hintShown={false}
        />
      </Section>

      {/* DF215: the tool panels in tabs under the always-visible jog section; the selected tab is
          remembered (UI state, `run.tools`); a tab is one entry in RUN_TOOL_TABS */}
      <Tabs
        className={styles['toolTabs']}
        label={m.toolTabs}
        rememberKey={RUN_TOOLS_KEY}
        items={[
          // DF227 SM4: the Simulation tab first while a simulation with a stock runs (the strip
          // overflows into "More tabs" in a narrow navigator); a self-contained panel the Run dock
          // takes over in DF228
          ...(simulating && status.simulation !== undefined
            ? [
                {
                  value: 'simulation' as RunToolTab | 'simulation',
                  label: simulationMessages.tab,
                  content: <SimulationPanel />,
                },
              ]
            : []),
          ...RUN_TOOL_TABS.map((t) => ({
            value: t as RunToolTab | 'simulation',
            label: tabLabel[t],
            content: tabContent[t](),
            ...(t === 'spindle' && status.spindle > 0 ? { active: m.spindleOn } : {}),
          })),
        ]}
      />

      {/* at the end: an alarm, a lost connection or a refusal never moves the controls (DF34) */}
      {/* DF173 G2: "Unlock and back off" for every user (DF143 offered it to advanced users) */}
      <AlarmPanel
        status={status}
        backOff={{
          distance: backOffMm,
          units,
          busy: busy('run.machine.backOff'),
          onBackOff: () => void a.backOff(backOffMm),
        }}
      />
      <DoorPanel status={status} />
      <LostConnectionWarning status={status} />
      <ReconnectStatus status={status} onStop={() => void a.reconnect('cancel')} />
      {actionError ? (
        <ErrorMessage
          error={actionError}
          className={styles['banner']}
          {...(refused === undefined ? {} : { message: refused })}
        />
      ) : null}
    </div>
  )
}

/**
 * Hardening DF167: the work zero GRBL keeps in its EEPROM (G54, read on connect; DFYOM never writes
 * it on connect or homing), before homing. DF228 RL4: a label row "Stored zero X … Y … Z …" with
 * the chip "After homing", and once unlocked the warning chip "Lost on homing" (a work zero set now
 * does not survive homing), each sentence behind its (i).
 * Doc: docs/modes/run.md#work-zero-across-sessions-df167, docs/modes/run-layout.md#42-run-inventory
 */
function StoredWorkZero({
  status,
  units,
}: {
  status: RunStatus
  units: UnitSystem
}): React.JSX.Element | null {
  const set = status.workZero.some((v) => v !== 0)
  const unit = runMessages.dro.units[units]
  const [x, y, z] = status.workZero.map((v) => formatLength(v, units))
  const unlocked = !status.state.startsWith('Alarm')
  if (!set && !unlocked) return null
  return (
    <div className={styles['storedZero']}>
      {set ? (
        <p className={styles['labelInfo']} data-stored-work-zero="">
          <span>{m.storedZero}</span>
          <span className={styles['mono']}>{m.storedZeroValue(x!, y!, z!, unit)}</span>
          <StatusChip>{m.afterHoming}</StatusChip>
          <Info label={runMessages.about(m.storedZero)} align="start" testId="stored-zero-info">
            {m.info.storedZero(x!, y!, z!, unit)}
          </Info>
        </p>
      ) : null}
      {unlocked ? (
        <p className={styles['labelInfo']} data-tone="warning" data-unhomed-zero="">
          <StatusChip tone="warning">{m.lostOnHoming}</StatusChip>
          <Info label={runMessages.about(m.lostOnHoming)} align="start" testId="unhomed-zero-info">
            {m.info.unhomedZero}
          </Info>
        </p>
      ) : null}
    </div>
  )
}

/**
 * DF167: "Go to work zero" (X Y through the Go to dialog, the safe height first). DF228 RL4: in
 * the homing row at the default size, always shown; its hint is the tooltip, and why it cannot go
 * is its description (the reason chip says the short word), no reserved line under it.
 */
function GoToWorkZero({
  status,
  units,
  options,
  onGoTo,
}: {
  status: RunStatus
  units: UnitSystem
  /** DF173 G3/DF177: Go to before homing. */
  options: GoToOptions
  onGoTo: () => void
}): React.JSX.Element {
  const whyId = useId()
  const set = status.workZero.some((v) => v !== 0)
  const unit = runMessages.dro.units[units]
  const [x, y] = status.workZero.map((v) => formatLength(v, units))
  const gate = !isConnected(status)
    ? runMessages.why.notConnected
    : !set
      ? runMessages.goTo.noZero
      : !status.homed && !unhomedGoTo(status, options)
        ? runMessages.goTo.unknown
        : goToGate(status, options)
  const hint =
    set && !status.homed && status.workZeroSet !== true
      ? runMessages.goTo.unhomedStored
      : set
        ? m.goToWorkZeroHint(x!, y!, unit)
        : m.goToWorkZeroHintBare
  return (
    <>
      {/* RL4: icon only, so Home, Unlock and it fit one row of the 16 rem navigator; the name is
          the tooltip's first line */}
      <Tooltip
        content={
          <>
            <strong>{m.goToWorkZero}</strong> · {hint}
          </>
        }
        side="top"
      >
        <Button
          icon={<Icon name="work-zero" />}
          className={styles['iconOnly']}
          aria-label={m.goToWorkZero}
          disabled={gate !== null}
          aria-describedby={whyId}
          data-go-zero=""
          onClick={onGoTo}
        />
      </Tooltip>
      <span id={whyId} hidden data-go-zero-why="">
        {gate ?? hint}
      </span>
    </>
  )
}

export function WorkZeroButtons({
  gate,
  reasonId,
  onZero,
  only,
  reasonShown = true,
}: {
  gate: string | null
  /** id of the reason text, for `aria-describedby`. */
  reasonId: string
  /** false: the reason is shown elsewhere (the navigator's notice) under `reasonId`. */
  reasonShown?: boolean
  onZero: (axes: readonly Axis[]) => void
  only?: Axis
}): React.JSX.Element {
  const disabled = gate !== null
  const describe = disabled ? { 'aria-describedby': reasonId } : {}
  const axes: readonly Axis[] = only === undefined ? ['x', 'y', 'z'] : [only]
  return (
    <>
      <div className={styles['buttons']}>
        {axes.map((axis) => (
          <Button
            key={axis}
            size="lg"
            disabled={disabled}
            {...describe}
            onClick={() => onZero([axis])}
          >
            {only === undefined ? m.zeroAxis(axis.toUpperCase()) : runMessages.toolChange.setZ}
          </Button>
        ))}
      </div>
      {reasonShown ? <Why id={reasonId} reason={gate} /> : null}
    </>
  )
}
