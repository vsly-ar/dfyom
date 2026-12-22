// Run's tool panels as dock tabs (hardening DF228 RL2, moved from the navigator's tab strip of
// DF215): Probing (Probe Z, the tool setter, Set X/Y zero…, Check alignment…, Trace outline…, Map
// stock surface…, Undo zero change; DF244: no probe input), Calibration (Work area…, Test homing
// repeatability…, Calibration cut…), Spindle and Quick cuts. Each reads the run store itself (no
// navigator props), so the dock mounts it once and moves it between panes. A tab with gated
// controls shows a reason chip at its top with its own controls' reasons (the navigator's chip
// need not be in view), and those controls name its hidden sentences in `aria-describedby`.
// Doc: docs/modes/run-layout.md#32-what-goes-into-the-dock, #43-blocking-reasons-and-errors,
// docs/modes/run.md#tool-panels-in-tabs-df215
import { useId } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import { runMessages, runTip } from '../../messages/run'
import { useSettings } from '../../shell/ShellContext'
import { Button, Icon, Info, StatusChip, Tooltip } from '../../ui'
import {
  activeJob,
  formatLength,
  hhmm,
  isConnected,
  runGates,
  spindleStartGate,
  spindleStopGate,
} from './machine-state'
import { useTraceOutline } from './OutlineTraceDialog'
import { PlanChecksList, setupFindings, usePlanFindings } from './PlanChecks'
import { useMachineOverrideLimits } from './OverridesSection'
import { runnablePlans } from './plan-info'
import { ProbeZButton, usePlateThickness } from './ProbeZButton'
import { QuickCutsPanel } from './QuickCutsPanel'
import { ReasonChip, useReasons } from './ReasonChip'
import { NO_PLAN, useRun, useRunStore, useRunUnits } from './run-store'
import { SpindleControl } from './SpindleControl'
import { ToolSetterRow } from './ToolSetter'
import { useRunWorkholding } from './useRunWorkholding'
import styles from './Run.module.css'

const m = runMessages.navigator

/** Manual control (no plan, DF31), as the navigator chooses it: the chosen plan, else the first. */
export function useManualControl(doc: ProjectDoc | undefined): boolean {
  const planId = useRun((s) => s.planId)
  const plans = doc === undefined ? [] : runnablePlans(doc)
  const chosen =
    planId === NO_PLAN || plans.some((p) => p.id === planId) ? planId : (plans[0]?.id ?? NO_PLAN)
  return chosen === NO_PLAN
}

/** The tab's scrolling body: the reason chip, then the tab's controls. */
function TabBody({ tab, children }: { tab: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className={styles['dockTab']} data-run-tab={tab}>
      {children}
    </div>
  )
}

/**
 * Probing: Probe Z, the tool setter and the X/Y zero routines (DF88, RV3–RV10). Hardening DF244:
 * no probe input group (the Position panel's Inputs and each probing dialog show it), and Probe Z
 * and the setter's Measure wait only for their dialog's touch (run-probing.md § DF244).
 */
export function ProbingPanel({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const store = useRunStore()
  const a = store.getState()
  const status = useRun((s) => s.status)
  const pending = useRun((s) => s.pending)
  const zeroUndo = useRun((s) => s.zeroUndo)
  const lastScratch = useRun((s) => s.lastScratch)
  const units = useRunUnits(doc)
  const plate = usePlateThickness(doc)
  const manual = useManualControl(doc)
  const trace = useTraceOutline(doc)
  const base = useId()
  const gates = runGates(status, { planChosen: !manual })
  // v0.5 RV5: Set X/Y zero needs the work-zero gate and no program (the routine is a job)
  const xyZeroGate =
    gates.workZero ?? (activeJob(status) !== undefined ? runMessages.xyZero.gate.running : null)
  // v0.5 RV6: Check alignment as Set X/Y zero, once G54 X/Y is set (the stops follow it)
  const checkGate =
    xyZeroGate ??
    (status.workZero[0] === 0 && status.workZero[1] === 0 ? runMessages.checkAlign.zeroFirst : null)
  const { reasons, reasonId } = useReasons([gates.workZero, xyZeroGate])
  const ids = {
    zero: reasonId(gates.workZero),
    xyZero: reasonId(xyZeroGate),
    check: `${base}-check`,
    trace: `${base}-trace`,
  }
  // DF172 OT2: "Trace outline…" beside Check alignment (RQ9); a reason the chip already says is not
  // repeated beside the buttons
  const traceSaid = trace.why !== null && reasons.some((r) => r.text === trace.why)
  const checkShown = xyZeroGate === null && checkGate !== null
  const traceShared = traceSaid || (checkShown && trace.why === checkGate)
  const traceWhy =
    trace.why === null ? '' : traceSaid ? reasonId(trace.why) : traceShared ? ids.check : ids.trace
  return (
    <TabBody tab="probing">
      <ReasonChip reasons={reasons} live={false} />
      {/* DF228 RL6: three groups that stack in a narrow pane and stand side by side in a wide one
          (Run.module.css, the dock pane's container query) */}
      <div className={styles['probeGroup']} data-probe-group="zero">
        <ProbeZButton
          doc={doc}
          thickness={plate}
          gate={gates.workZero}
          reasonId={ids.zero}
          units={units}
          busy={pending.includes('run.machine.probeZ')}
          onProbe={(t) => void a.probeZ(t)}
        />
        {plate === undefined ? (
          // DF228 RL4: a chip, the sentence behind its (i)
          <p className={styles['labelInfo']}>
            <StatusChip tone="warning">{m.noPlateShort}</StatusChip>
            <Info label={runMessages.about(m.noPlateShort)} align="start" testId="no-plate-info">
              {runTip('touchPlate', m.info.noPlate)}
            </Info>
          </p>
        ) : null}
        {/* DF172 TS2: the tool setter's reference, Measure and Clear (run-tool-setter-outline.md) */}
        <ToolSetterRow doc={doc} gate={gates.workZero} reasonId={ids.zero} />
      </div>
      {/* v0.5 RV5: Set X/Y zero (run-probing.md#set-xy-zero-rv5) and the undo of its last set */}
      <div className={`${styles['buttons']} ${styles['probeRoutines']}`} data-probe-group="xy">
        <Button
          disabled={xyZeroGate !== null}
          {...(xyZeroGate === null ? {} : { 'aria-describedby': ids.xyZero })}
          onClick={() => a.setXyZeroOpen(true)}
        >
          {runMessages.xyZero.button}
        </Button>
        {/* v0.5 RV6: Check alignment (alignment.md#check-alignment-rv6), after the X/Y zero */}
        <Button
          disabled={checkGate !== null}
          {...(checkGate === null
            ? {}
            : { 'aria-describedby': xyZeroGate === null ? ids.check : ids.xyZero })}
          onClick={() => a.setCheckAlignOpen(true)}
        >
          {runMessages.checkAlign.button}
        </Button>
        {/* DF228 RL4: why it waits, behind an (i) beside it (also its description) */}
        {checkShown ? (
          <Info id={ids.check} label={runMessages.aboutButton.checkAlign} align="start">
            {runTip('checkAlignment', checkGate)}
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
            {runTip('traceOutline', trace.why)}
          </Info>
        ) : null}
        {/* SO4: Scratch outline (proposal-scratch-outline.md#run--probing), Check alignment's
            gate: a work zero set, connected, homed, no run job */}
        {/* DF649: the button and its "Scratched" chip wrap as one */}
        <span className={styles['withChip']}>
          <Button
            disabled={checkGate !== null}
            {...(checkGate === null
              ? {}
              : { 'aria-describedby': xyZeroGate === null ? ids.check : ids.xyZero })}
            onClick={() => a.setScratchOpen(true)}
          >
            {runMessages.scratch.button}
          </Button>
          {/* DF649: the last scratch, while the work zero is still the one it was cut at */}
          {lastScratch !== undefined &&
          lastScratch.workZero.every((v, i) => v === status.workZero[i]) ? (
            <StatusChip tone="success">
              {runMessages.scratch.scratched(hhmm(lastScratch.at))}
            </StatusChip>
          ) : null}
        </span>
        {/* v0.5 RV10: Map stock surface (run-surface.md#probing-a-map) */}
        {!manual ? (
          <Button
            disabled={xyZeroGate !== null}
            {...(xyZeroGate === null ? {} : { 'aria-describedby': ids.xyZero })}
            onClick={() => a.setSurfaceMapOpen(true)}
          >
            {runMessages.surface.button}
          </Button>
        ) : null}
        {zeroUndo === undefined ? null : (
          <Tooltip
            content={runMessages.xyZero.undo}
            line={runMessages.controlTips.undoZero(
              formatLength(zeroUndo.before[0], units),
              formatLength(zeroUndo.before[1], units),
              runMessages.dro.units[units],
            )}
          >
            <Button
              variant="ghost"
              icon={<Icon name="undo" />}
              disabled={gates.workZero !== null}
              onClick={() => void a.undoXyZero()}
            >
              {runMessages.xyZero.undo}
            </Button>
          </Tooltip>
        )}
      </div>
    </TabBody>
  )
}

/**
 * Calibration (DF215): the machine's measurements, enabled while connected outside a run; each
 * button described by the chip's reason while it is not.
 */
export function CalibrationPanel({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const a = useRunStore().getState()
  const status = useRun((s) => s.status)
  const manual = useManualControl(doc)
  const gate = !isConnected(status)
    ? runMessages.why.notConnected
    : activeJob(status) !== undefined
      ? runMessages.why.running
      : null
  const { reasons, reasonId } = useReasons([gate])
  const described = gate === null ? {} : { 'aria-describedby': reasonId(gate) }
  return (
    <TabBody tab="calibration">
      <ReasonChip reasons={reasons} live={false} />
      <div className={styles['buttons']}>
        {/* v0.5 RV7: the work area, marked after homing (run.md#work-area-rv7) */}
        <Button disabled={gate !== null} {...described} onClick={() => a.setWorkAreaOpen(true)}>
          {runMessages.workArea.button}
        </Button>
        {/* v0.5 RV8: homing repeatability (run-machine.md#homing-repeatability-rv8) */}
        <Button disabled={gate !== null} {...described} onClick={() => a.setRepeatOpen(true)}>
          {runMessages.repeat.button}
        </Button>
        {/* v0.5 RV9: calibration cuts on the plan's stock (run-calibration.md) */}
        {!manual ? (
          <Button
            disabled={gate !== null}
            {...described}
            onClick={() => a.setCalibrationOpen(true)}
          >
            {runMessages.calibration.button}
          </Button>
        ) : null}
        {/* DF234 LZ5: the laser's offset, focus and material test (run-laser-calibration.md) */}
        {status.laser === undefined ? null : (
          <Button disabled={gate !== null} {...described} onClick={() => a.setLaserTestOpen(true)}>
            {runMessages.laserTest.button}
          </Button>
        )}
      </div>
    </TabBody>
  )
}

/** Spindle (v0.5 RV1; DF215/DF216: the current tool with its planned speed). */
export function SpindlePanel({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const a = useRunStore().getState()
  const status = useRun((s) => s.status)
  const machine = useMachineOverrideLimits(doc)
  // DF143: an advanced user starts the spindle without the confirmation
  const advanced = useSettings((s) => s.settings.advancedUser)
  const holding = useRunWorkholding()
  // DF785: none while it is out for the laser
  const toolOut = useRun((s) => s.toolOut)
  const current = toolOut ? undefined : holding?.tool
  const units = useRunUnits(doc)
  // DF655 (QoL 2026-12-12 Q1): the setup's spindle range findings, one card per cause as Start
  // run?'s checks (a preset above the machine is one card over its operations, not one per tool)
  const findings = usePlanFindings(holding?.plan.dto.id, holding !== undefined)
  const spindleFindings =
    holding === undefined || findings === undefined
      ? []
      : setupFindings(findings, holding.plan.dto, holding.setup.id).filter(
          (w) => w.code === 'plan.machine' && w.rule === 'spindleRange',
        )
  const turning = status.spindle > 0
  const { reasons, reasonId } = useReasons([
    turning ? null : spindleStartGate(status),
    spindleStopGate(status),
  ])
  return (
    <TabBody tab="spindle">
      <ReasonChip reasons={reasons} live={false} />
      <SpindleControl
        status={status}
        machine={machine}
        onSpindle={a.spindle}
        sharedReason={reasonId}
        confirmStart={!advanced}
        tool={
          current === undefined
            ? undefined
            : { name: current.tool.name, n: current.n, rpm: current.rpm }
        }
      />
      {holding === undefined ? null : (
        <PlanChecksList
          plan={holding.plan.dto}
          findings={spindleFindings}
          units={units}
          label={runMessages.spindle.checks}
        />
      )}
    </TabBody>
  )
}

/** Quick cuts (DF219): its own reason chip covers the machine and the form, so no tab chip. */
export function QuickCutsTab(): React.JSX.Element {
  return (
    <TabBody tab="quickCuts">
      <QuickCutsPanel />
    </TabBody>
  )
}
