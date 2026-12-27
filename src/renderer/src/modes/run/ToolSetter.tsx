// Hardening DF172 TS2: the tool setter in Run. `ToolSetterBlock` leads the tool-change dialog's
// Z zero column when the machine has a setter spot (RQ3 (a)): the reference line, Check or Measure
// (before the change) and Re-zero (after it), one steps list (up to the tool-change height, to the
// setter, probe down to the bound, back to where the move started: RQ6), the seek bound, the
// workholding guard over the moves and the probe column and the `setterOnStock` finding, each with
// "Go anyway"; the press is the confirmation, enabled after the DF168 touch the dialog shares with
// Probe Z. `ToolSetterRow` is the navigator Probing tab's row: the reference line, "Measure on the
// tool setter" (a confirmation with the same steps and touch, as Probe Z outside a dialog) and
// Clear. A probe that misses leaves the alarm for the operator (nothing written, the run keeps
// waiting) with the setter's own line. TS3: a reference kept from an earlier connection or the run
// journal is offered in both ("Kept", its sentence under (i), "Use kept reference"), never used by
// itself. Doc: docs/modes/run-tool-setter-outline.md#ui-sketch, #implementation-notes-ts2,
// #implementation-notes-ts3
import { useEffect, useId, useRef, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { GoToStep, Vec3 } from '../../../../core/run/goto'
import { SETTER_SEEK_BELOW_MM } from '../../../../core/run/tool-setter'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { lengthSource } from '../../messages/dfm'
import { runMessages, runTip } from '../../messages/run'
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Icon,
  Info,
  InfoSlot,
  StatusChip,
  Tooltip,
  useInfoSlotHost,
} from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { follow } from './CheckAlignmentDialog'
import { JOG_FEED } from './JogPad'
import { formatLength } from './machine-state'
import { findingText, mayGo, MoveGuardFinding, useGoAnyway, useMoveGuard } from './MoveGuardFinding'
import { setupPlacement, setupStock } from './plan-info'
import { useRetractAsk } from './ProbeInput'
import { FreshTouch, useProbeTouch, type ProbeTouch } from './ProbeZButton'
import { NO_PLAN, useRun, useRunStore, useRunUnits, type SetterResult } from './run-store'
import { RUN_INFO, useSetterViews } from './runInfoViews'
import {
  keptOffer,
  machineToolSetter,
  plateOnStock,
  referenceStale,
  setterPlan,
  type MachineToolSetter,
  type SetterPlan,
} from './tool-setter-ui'
import styles from './Run.module.css'

const m = runMessages.toolSetter
const g = runMessages.goTo

type Step = 'measure' | 'check' | 'rezero'

/** The machine's setter and what the command needs to find it (the plan, else the machine). */
export function useToolSetter(doc: ProjectDoc | undefined):
  | {
      readonly setter: MachineToolSetter
      readonly machine: { readonly planId: string } | { readonly machineId: string }
    }
  | undefined {
  const planId = useRun((s) => s.planId)
  const machineId = useRun((s) => s.machineId)
  const machines = useLibraryItems('machine')
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const setter = machineToolSetter(plan, machines, machineId)
  if (setter === undefined) return undefined
  if (plan !== undefined && planId !== undefined) return { setter, machine: { planId } }
  return machineId === undefined ? undefined : { setter, machine: { machineId } }
}

const hhmm = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The reference line: where the setter lies, the setup, when; or none; or why it is stale. */
function ReferenceLine({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const units = useRunUnits(doc)
  const unit = runMessages.dro.units[units]
  // TS3 (RQ5 (a)): without one on the connection, the reference main kept (offered, not used)
  const kept = keptOffer(status)
  const ref = status.toolSetter ?? kept
  const stale = referenceStale(status)
  if (ref === undefined)
    return (
      <p className={styles['hint']} data-setter-reference="none">
        {m.none}
      </p>
    )
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const n = plan?.setups.findIndex((s) => s.id === ref.setupId) ?? -1
  const setup = n < 0 ? undefined : `setup ${n + 1}`
  const line = (ref.height <= 0 ? m.reference : m.referenceAbove)(
    formatLength(Math.abs(ref.height), units),
    unit,
    setup,
    hhmm(ref.measuredAt),
  )
  if (kept !== undefined)
    return (
      <>
        <p className={styles['hint']} data-setter-reference="kept">
          {line}
        </p>
        <p className={styles['labelInfo']} data-setter-kept="">
          <StatusChip tone="neutral">{m.keptShort}</StatusChip>
          <span className={styles['srOnly']}>{m.kept(hhmm(kept.measuredAt))}</span>
          <Info label={runMessages.about(m.title)} align="start">
            {runTip('toolSetter', m.kept(hhmm(kept.measuredAt)))}
          </Info>
        </p>
      </>
    )
  return (
    <>
      <p className={styles['hint']} data-setter-reference={stale ?? 'valid'}>
        {line}
      </p>
      {/* DF228 RL4: a chip, the sentence behind its (i) */}
      {stale === undefined ? null : (
        <p className={styles['labelInfo']} data-tone="warning" data-setter-stale={stale}>
          <StatusChip tone="warning">{m.staleShort}</StatusChip>
          <span className={styles['srOnly']}>{m.stale[stale]}</span>
          <Info label={runMessages.about(m.title)} align="start">
            {runTip('toolSetter', m.stale[stale])}
          </Info>
        </p>
      )}
    </>
  )
}

/**
 * TS3 (RQ5 (a)): "Use kept reference" while the connection has none and main offers the one it
 * kept (G54 Z unchanged); hands it to the host: no motion and no touch, nothing is probed.
 */
function UseKept({
  machine,
  busy,
  size,
}: {
  machine: { readonly planId: string } | { readonly machineId: string }
  busy: boolean
  size?: 'lg'
}): React.JSX.Element | null {
  const store = useRunStore()
  const offered = useRun((s) => keptOffer(s.status) !== undefined)
  const pending = useRun((s) => s.pending.includes('run.machine.probeSetter'))
  if (!offered) return null
  return (
    <Button
      {...(size === undefined ? {} : { size })}
      icon={<Icon name="probe" />}
      disabled={busy || pending}
      onClick={() => void store.getState().probeSetter('restore', machine)}
    >
      {m.useKept}
    </Button>
  )
}

/** A refused step's text (Go to's words: the travel, the work area or the machine top). */
function planError(e: AppErrorData, units: UnitSystem): string {
  const d = e.frames.find((f) => f.data?.['axis'] !== undefined)?.data as
    | { axis: string; target: number; min: number; max: number; workArea?: true; top?: true }
    | undefined
  if (d === undefined) return e.message
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => formatLength(mm, units)
  if (d.top === true) return g.aboveTop(f(d.target), f(d.max), unit)
  return (d.workArea === true ? g.workArea : g.travel)(
    d.axis.toUpperCase(),
    f(d.target),
    f(d.min),
    f(d.max),
    unit,
  )
}

/** The phase of a setter button's sequence, and its last outcome. */
type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'moving' | 'probing' | 'returning' }
  | {
      readonly kind: 'done'
      readonly text: string
      readonly short: string
      readonly tone?: 'warning'
    }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'missed' }

/**
 * The plan of the moves from the live position, the guard over them and the probe column, the
 * on-stock finding, and the sequence a press runs (to the setter, the probe, back).
 */
function useSetterSequence(
  doc: ProjectDoc | undefined,
  setter: MachineToolSetter,
  surface?: string,
) {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const units = useRunUnits(doc)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const abort = useRef(false)
  useEffect(() => {
    abort.current = false
    return () => {
      abort.current = true
    }
  }, [])
  const from: Vec3 = [status.mpos[0], status.mpos[1], status.mpos[2]]
  const planned = setterPlan({
    from,
    spot: setter.spot,
    toolChangeZ: setter.toolChangeZ,
    envelope: status.envelope,
    lowestContact: status.toolSetter?.lowestContact,
  })
  const plan = planned.ok ? planned.plan : undefined
  // the guard over the moves at the tool-change height and the probe column (the tool's envelope)
  const steps: GoToStep[] =
    plan === undefined ? [] : [...plan.to, ...(plan.column === undefined ? [] : [plan.column])]
  const guard = useMoveGuard(
    from,
    steps.map((s) => s.to),
  )
  const key = JSON.stringify(steps.map((s) => s.to))
  const [anyway, setAnyway] = useGoAnyway(key)
  // `setterOnStock` with a plan setup and G54 X/Y set
  const docPlan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const stock =
    docPlan === undefined ? undefined : setupStock(setupPlacement(docPlan, setupId, units))
  const onStock = plateOnStock({ spot: setter.spot, plateSize: setter.plateSize, stock, status })
  const [stockAnyway, setStockAnyway] = useGoAnyway(`${key}:stock`)
  const busy = phase.kind === 'moving' || phase.kind === 'probing' || phase.kind === 'returning'

  const feedOf = (s: GoToStep) => (s.axis === 'z' ? JOG_FEED.z : JOG_FEED.xy)
  /** Sends `steps` and follows them; true once Idle at the last end. */
  const travel = async (moves: readonly GoToStep[], go: boolean): Promise<boolean> => {
    if (moves.length === 0) return true
    const sent = await store.getState().moveTo(
      moves.map((s) => ({ to: s.to, feed: feedOf(s) })),
      { anyway: go },
    )
    return sent && (await follow(store, moves, abort))
  }

  const run = async (
    step: Step,
    machine: { readonly planId: string } | { readonly machineId: string },
  ) => {
    const s = store.getState().status
    const p = setterPlan({
      from: [s.mpos[0], s.mpos[1], s.mpos[2]],
      spot: setter.spot,
      toolChangeZ: setter.toolChangeZ,
      envelope: s.envelope,
      lowestContact: s.toolSetter?.lowestContact,
    })
    if (!p.ok) return
    const go = anyway || guard.pastOnce
    setPhase({ kind: 'moving' })
    if (!(await travel(p.plan.to, go))) {
      if (!abort.current) setPhase({ kind: 'stopped' })
      return
    }
    if (abort.current) return
    setPhase({ kind: 'probing' })
    const r = await store.getState().probeSetter(step, machine)
    if (abort.current) return
    if (r === undefined) {
      const alarm = store.getState().status.alarm?.code
      // a miss: the alarm stays for the operator; nothing was written, the run keeps waiting
      setPhase(alarm === 4 || alarm === 5 ? { kind: 'missed' } : { kind: 'idle' })
      return
    }
    const outcome = outcomeText(step, r, units, surface)
    setPhase({ kind: 'returning' })
    const now = store.getState().status
    const back = setterPlan({
      from: [now.mpos[0], now.mpos[1], now.mpos[2]],
      spot: p.plan.back,
      toolChangeZ: setter.toolChangeZ,
      envelope: now.envelope,
      lowestContact: undefined,
    })
    if (back.ok) await travel(back.plan.to, go)
    if (!abort.current) setPhase({ kind: 'done', ...outcome })
  }
  const stop = () => void store.getState().jogCancel()

  return {
    plan,
    error: planned.ok ? undefined : planError(planned.error, units),
    from,
    steps,
    guard,
    anyway,
    setAnyway,
    onStock,
    stockAnyway,
    setStockAnyway,
    phase,
    busy,
    run,
    stop,
    units,
  }
}

function outcomeText(
  step: Step,
  r: SetterResult,
  units: UnitSystem,
  surface: string | undefined,
): { text: string; short: string; tone?: 'warning' } {
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => formatLength(mm, units)
  if (step === 'measure')
    return { text: m.measured(f(Math.abs(r.height ?? 0)), unit), short: m.short.measured }
  if (step === 'check')
    return r.stale === 'drift'
      ? { text: m.drift(f(r.drift ?? 0), unit), short: m.short.drift, tone: 'warning' }
      : { text: m.checked(f(r.drift ?? 0), unit), short: m.short.checked }
  return { text: m.rezeroed(surface ?? m.stockTop), short: m.short.rezeroed }
}

/** DF228: a setter gate's sentence as the row's short words (the sentence is its (i)). */
function setterShort(why: string): string {
  if (why === m.notHomed) return runMessages.navigator.reason.homeFirst
  if (why === m.spindleOn) return runMessages.navigator.reason.spindle
  if (why === m.busy) return m.short.busy
  return runMessages.navigator.reason.blocked
}

/** The steps under the buttons, machine coordinates (the press is the confirmation, rule 3). */
function SetterSteps({
  id,
  plan,
  units,
  spot,
}: {
  id: string
  plan: SetterPlan
  units: UnitSystem
  spot: readonly [number, number]
}): React.JSX.Element {
  const f = (mm: number) => formatLength(mm, units)
  const items: string[] = []
  for (const s of plan.to)
    items.push(s.axis === 'z' ? m.stepUp(f(s.to[2])) : m.stepTo(f(s.to[0]), f(s.to[1])))
  if (plan.to.length === 0) items.push(m.stepTo(f(spot[0]), f(spot[1])))
  items.push(plan.bottom === undefined ? m.stepProbeTravel : m.stepProbe(f(plan.bottom)))
  items.push(m.stepBack)
  return (
    <div className={styles['goToSteps']}>
      <p className={styles['sectionLabel']}>{m.steps}</p>
      <ol id={id} className={styles['goToList']} aria-label={m.steps} data-setter-steps="">
        {items.map((text, i) => (
          <li key={i}>
            <span>{m.stepsLabel(i + 1, text)}</span>
          </li>
        ))}
      </ol>
      <p className={styles['hint']}>{m.plate}</p>
    </div>
  )
}

/** The seek bound in words (RQ4), and the DF221 warning until Z's far side is marked. */
function BoundLine({
  plan,
  setter,
  units,
}: {
  plan: SetterPlan
  setter: MachineToolSetter
  units: UnitSystem
}): React.JSX.Element {
  const lowest = useRun((s) => s.status.toolSetter?.lowestContact)
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => formatLength(mm, units)
  const bottom = plan.bottom
  return (
    <>
      {bottom === undefined ? null : (
        <p className={styles['hint']} data-setter-bound="">
          {lowest === undefined
            ? m.boundFirst(f(bottom), unit)
            : m.bound(f(bottom), f(SETTER_SEEK_BELOW_MM), unit)}
        </p>
      )}
      {lowest === undefined && !setter.zCalibrated ? (
        <p className={styles['hint']} data-tone="warning" data-setter-calibrate="">
          {m.calibrateZ}
        </p>
      ) : null}
    </>
  )
}

/** The guard's finding (Go to's words) and the on-stock finding, each with its "Go anyway". */
function SetterFindings({
  seq,
  findingId,
  stockId,
}: {
  seq: ReturnType<typeof useSetterSequence>
  findingId: string
  stockId: string
}): React.JSX.Element {
  const units = seq.units
  const shown = (mm: number) => formatLength(mm, units)
  return (
    <>
      {seq.guard.finding === undefined ? null : (
        <MoveGuardFinding
          id={findingId}
          text={findingText(seq.guard.finding, seq.from, seq.steps, shown, (mm) =>
            lengthSource(mm, units),
          )}
          guard={seq.guard}
          anyway={seq.anyway}
          onAnyway={seq.setAnyway}
          disabled={seq.busy}
        />
      )}
      {seq.onStock ? (
        <div className={styles['notice']} data-tone="danger" data-setter-on-stock="">
          <Icon name="warning" />
          <div>
            <p id={stockId} className={styles['why']}>
              {m.onStock}
            </p>
            <Checkbox
              label={m.onStockAnyway}
              checked={seq.stockAnyway}
              disabled={seq.busy}
              onCheckedChange={(c) => seq.setStockAnyway(c === true)}
            />
          </div>
        </div>
      ) : null}
    </>
  )
}

/**
 * What a phase says under the buttons (role="status"); a miss says it as an alert. `compact` (the
 * Probing tab, DF228): a chip, the sentence behind its (i) and still announced.
 */
function PhaseLine({
  phase,
  setter,
  units,
  compact = false,
}: {
  phase: Phase
  setter: MachineToolSetter
  units: UnitSystem
  compact?: boolean
}): React.JSX.Element {
  const f = (mm: number) => formatLength(mm, units)
  if (compact)
    return <CompactPhase phase={phase} missed={m.missed(f(setter.spot[0]), f(setter.spot[1]))} />
  const text =
    phase.kind === 'moving'
      ? m.moving
      : phase.kind === 'probing'
        ? m.probing
        : phase.kind === 'returning'
          ? m.returning
          : phase.kind === 'stopped'
            ? m.stopped
            : phase.kind === 'done'
              ? phase.text
              : ''
  return (
    <>
      <p
        className={styles['hint']}
        role="status"
        data-setter-phase={phase.kind}
        {...(phase.kind === 'done' && phase.tone === 'warning' ? { 'data-tone': 'warning' } : {})}
      >
        {text}
      </p>
      {phase.kind === 'missed' ? (
        <p className={styles['why']} role="alert" data-setter-missed="">
          {m.missed(f(setter.spot[0]), f(setter.spot[1]))}
        </p>
      ) : null}
    </>
  )
}

/** DF228: the Probing tab's phase: a status chip, the sentence behind its (i) and announced. */
function CompactPhase({ phase, missed }: { phase: Phase; missed: string }): React.JSX.Element {
  const shown =
    phase.kind === 'moving' || phase.kind === 'probing' || phase.kind === 'returning'
      ? { short: m.short.moving, text: undefined, tone: 'busy' as const }
      : phase.kind === 'stopped'
        ? { short: m.short.stopped, text: m.stopped, tone: 'neutral' as const }
        : phase.kind === 'done'
          ? {
              short: phase.short,
              text: phase.text,
              tone: phase.tone === 'warning' ? ('warning' as const) : ('success' as const),
            }
          : phase.kind === 'missed'
            ? { short: m.short.missed, text: missed, tone: 'danger' as const }
            : undefined
  return (
    <>
      <span role="status" className={styles['srOnly']} data-setter-phase={phase.kind}>
        {phase.kind === 'missed' ? '' : (shown?.text ?? shown?.short ?? '')}
      </span>
      {shown === undefined ? null : (
        <p className={styles['labelInfo']} data-setter-outcome={phase.kind}>
          <StatusChip tone={shown.tone}>{shown.short}</StatusChip>
          {shown.text === undefined ? null : (
            <Info label={runMessages.about(m.title)} align="start" testId="setter-outcome-info">
              {runTip('toolSetter', shown.text)}
            </Info>
          )}
        </p>
      )}
      {phase.kind === 'missed' ? (
        <span role="alert" className={styles['srOnly']} data-setter-missed="">
          {missed}
        </span>
      ) : null}
    </>
  )
}

/** Why a setter button cannot act now (first reason), or null. */
function useSetterGate(
  gate: string | null,
  seq: ReturnType<typeof useSetterSequence>,
): string | null {
  const status = useRun((s) => s.status)
  const probing = useRun((s) => s.probeJobId !== undefined)
  if (gate !== null) return gate
  if (!status.homed || status.positionUnverified === true) return m.notHomed
  if (status.spindle > 0) return m.spindleOn
  // DF1558: a new reference counts from the stock top
  if (status.zeroLevelUnknown === true && status.toolSetter === undefined)
    return runMessages.why.zeroLevelUnknown
  if (seq.busy || probing) return m.busy
  if (seq.error !== undefined) return seq.error
  return null
}

/**
 * The tool-change dialog's block (RQ3 (a)): above today's surface touch-off, which stays below it
 * as the fallback. `touch` is the dialog's DF168 touch, shared with Probe Z.
 */
export function ToolSetterBlock({
  doc,
  gate,
  reasonId,
  touch,
  surface,
}: {
  doc: ProjectDoc | undefined
  /** Why jogging is not possible now (the jog gate), or null. */
  gate: string | null
  reasonId: string
  touch: ProbeTouch
  /** DF69: the tool run's Z reference surface (the re-zero sets Z on it); absent = the stock top. */
  surface?: string
}): React.JSX.Element | null {
  const found = useToolSetter(doc)
  if (found === undefined) return null
  return (
    <SetterBlockBody
      doc={doc}
      setter={found.setter}
      machine={found.machine}
      gate={gate}
      reasonId={reasonId}
      touch={touch}
      surface={surface}
    />
  )
}

function SetterBlockBody({
  doc,
  setter,
  machine,
  gate,
  reasonId,
  touch,
  surface,
}: {
  doc: ProjectDoc | undefined
  setter: MachineToolSetter
  machine: { readonly planId: string } | { readonly machineId: string }
  gate: string | null
  reasonId: string
  touch: ProbeTouch
  surface: string | undefined
}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const seq = useSetterSequence(doc, setter, surface)
  const ids = {
    steps: useId(),
    touch: touch.lineId,
    finding: useId(),
    stock: useId(),
    why: useId(),
  }
  const ref = status.toolSetter
  const valid = ref !== undefined && referenceStale(status) === undefined
  const why = useSetterGate(gate, seq)
  // hardening DF244: the touch is the probe check (no session check besides)
  const ready = touch.ready
  const clear = mayGo(seq.guard, seq.anyway) && (!seq.onStock || seq.stockAnyway)
  const disabled = why !== null || !ready || !clear
  const describedBy = [
    why === gate && gate !== null ? reasonId : why !== null ? ids.why : '',
    !ready ? ids.touch : '',
    seq.guard.finding === undefined ? '' : ids.finding,
    seq.onStock ? ids.stock : '',
    ids.steps,
  ]
    .filter((x) => x !== '')
    .join(' ')
  // the 3D path while a setter button is hovered or focused (Go to's dashed path)
  const preview = {
    onMouseEnter: () => showPreview(),
    onFocus: () => showPreview(),
    onMouseLeave: () => store.getState().setGoToPreview(undefined),
    onBlur: () => store.getState().setGoToPreview(undefined),
  }
  const showPreview = () => {
    if (seq.plan === undefined) return
    store.getState().setGoToPreview({ from: seq.from, points: seq.steps.map((s) => s.to) })
  }
  useEffect(() => () => store.getState().setGoToPreview(undefined), [store])
  const press = (step: Step) => {
    touch.reset()
    store.getState().setGoToPreview(undefined)
    void seq.run(step, machine)
  }
  return (
    <section className={styles['setterBlock']} aria-label={m.region} data-tool-setter="">
      <p className={styles['sectionLabel']}>{m.title}</p>
      <ReferenceLine doc={doc} />
      <FreshTouch
        fresh={touch.fresh}
        touching={touch.touching}
        id={ids.touch}
        retract={touch.retract}
      />
      <div className={styles['buttons']}>
        <UseKept machine={machine} busy={seq.busy} size="lg" />
        {valid ? (
          <Tooltip content={m.check} line={runMessages.controlTips.checkTool}>
            <Button
              size="lg"
              icon={<Icon name="probe" />}
              disabled={disabled}
              aria-describedby={describedBy}
              onClick={() => press('check')}
              {...preview}
            >
              {m.check}
            </Button>
          </Tooltip>
        ) : (
          <Button
            size="lg"
            icon={<Icon name="probe" />}
            disabled={disabled}
            aria-describedby={describedBy}
            onClick={() => press('measure')}
            {...preview}
          >
            {m.measure}
          </Button>
        )}
        {valid ? (
          <Button
            size="lg"
            icon={<Icon name="probe" />}
            disabled={disabled}
            aria-describedby={describedBy}
            onClick={() => press('rezero')}
            {...preview}
          >
            {m.rezero}
          </Button>
        ) : null}
        {seq.busy && seq.phase.kind !== 'probing' ? (
          <Button size="lg" onClick={seq.stop}>
            {g.stop}
          </Button>
        ) : null}
      </div>
      {valid ? null : <p className={styles['hint']}>{m.measureNote}</p>}
      {why !== null && why !== gate ? (
        <p id={ids.why} className={styles['hint']} data-setter-why="">
          {why}
        </p>
      ) : null}
      {seq.plan === undefined ? null : (
        <>
          <SetterSteps id={ids.steps} plan={seq.plan} units={seq.units} spot={setter.spot} />
          <BoundLine plan={seq.plan} setter={setter} units={seq.units} />
        </>
      )}
      <SetterFindings seq={seq} findingId={ids.finding} stockId={ids.stock} />
      <PhaseLine phase={seq.phase} setter={setter} units={seq.units} />
    </section>
  )
}

/**
 * The navigator Probing tab's row: the reference line, "Measure on the tool setter" (a
 * confirmation with the steps and the DF168 touch, as Probe Z outside a dialog) and Clear.
 */
export function ToolSetterRow({
  doc,
  gate,
  reasonId,
}: {
  doc: ProjectDoc | undefined
  /** Why probing is not possible now (the work-zero gate), or null. */
  gate: string | null
  reasonId: string
}): React.JSX.Element | null {
  const found = useToolSetter(doc)
  if (found === undefined) return null
  return (
    <SetterRowBody
      doc={doc}
      setter={found.setter}
      machine={found.machine}
      gate={gate}
      reasonId={reasonId}
    />
  )
}

function SetterRowBody({
  doc,
  setter,
  machine,
  gate,
  reasonId,
}: {
  doc: ProjectDoc | undefined
  setter: MachineToolSetter
  machine: { readonly planId: string } | { readonly machineId: string }
  gate: string | null
  reasonId: string
}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const retractAsk = useRetractAsk(doc)
  const seq = useSetterSequence(doc, setter)
  const [open, setOpen] = useState(false)
  const whyId = useId()
  // hardening DF244: no probe check here; "Measure on the tool setter?" waits for the touch (DF168)
  const why = useSetterGate(gate, seq)
  const clearing = useRun((s) => s.pending.includes('run.machine.probeSetter'))
  const slot = useInfoSlotHost()
  const views = useSetterViews(doc, true)
  return (
    <div className={styles['setterRow']} data-tool-setter-row="">
      {/* DF228 RL5: an active (i): the setter's height against Z0, its spot in the 3D view */}
      <p className={styles['setterHead']}>
        <span>{m.title}</span>
        <InfoSlot value={slot.el}>
          <Info
            label={runMessages.about(m.title)}
            align="start"
            testId="setter-info"
            active={views}
            infoId={RUN_INFO.setter}
          >
            {runTip('toolLength', m.info)}
          </Info>
        </InfoSlot>
      </p>
      {slot.slot}
      <ReferenceLine doc={doc} />
      <div className={styles['buttons']}>
        <UseKept machine={machine} busy={seq.busy} />
        <Button
          icon={<Icon name="probe" />}
          disabled={why !== null}
          {...(why === null ? {} : { 'aria-describedby': why === gate ? reasonId : whyId })}
          onClick={() => setOpen(true)}
        >
          {m.measureLong}
        </Button>
        {status.toolSetter === undefined && status.keptToolSetter === undefined ? null : (
          <Button
            variant="ghost"
            icon={<Icon name="delete" />}
            disabled={seq.busy || clearing}
            onClick={() => void store.getState().probeSetter('clear', machine)}
          >
            {m.clear}
          </Button>
        )}
        {seq.busy && seq.phase.kind !== 'probing' ? (
          <Button onClick={seq.stop}>{g.stop}</Button>
        ) : null}
      </div>
      {/* DF228: a chip, the sentence behind its (i) and in Measure's description */}
      {why !== null && why !== gate ? (
        <p className={styles['labelInfo']} data-setter-why="">
          {/* DF238: a homing gate is a neutral hint; "Not homed" is the Homing section's */}
          <StatusChip tone={why === m.notHomed ? 'neutral' : 'warning'}>
            {setterShort(why)}
          </StatusChip>
          <Info id={whyId} label={runMessages.about(m.measureLong)} align="start">
            {runTip('toolSetter', why)}
          </Info>
        </p>
      ) : null}
      <PhaseLine phase={seq.phase} setter={setter} units={seq.units} compact />
      {open ? (
        <MeasureConfirm
          retractAsk={retractAsk}
          seq={seq}
          setter={setter}
          onClose={() => setOpen(false)}
          onGo={() => void seq.run('measure', machine)}
        />
      ) : null}
    </div>
  )
}

/** "Measure on the tool setter?": the steps, the bound, the findings and the DF168 touch. */
function MeasureConfirm({
  seq,
  setter,
  retractAsk,
  onClose,
  onGo,
}: {
  seq: ReturnType<typeof useSetterSequence>
  setter: MachineToolSetter
  /** Hardening DF172: the machine has a 3D probe on the carriage: ask it retracted. */
  retractAsk: boolean
  onClose: () => void
  onGo: () => void
}): React.JSX.Element {
  const touch = useProbeTouch(retractAsk)
  const ids = { steps: useId(), finding: useId(), stock: useId() }
  const clear = mayGo(seq.guard, seq.anyway) && (!seq.onStock || seq.stockAnyway)
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`${m.measureLong}?`}
      description={m.measureNote}
      confirmLabel={m.measure}
      confirmDisabled={!touch.ready || !clear || seq.plan === undefined || seq.busy}
      onConfirm={onGo}
      extra={
        <div className={styles['setterBlock']}>
          {seq.plan === undefined ? (
            <p className={styles['why']}>{seq.error}</p>
          ) : (
            <>
              <SetterSteps id={ids.steps} plan={seq.plan} units={seq.units} spot={setter.spot} />
              <BoundLine plan={seq.plan} setter={setter} units={seq.units} />
            </>
          )}
          <SetterFindings seq={seq} findingId={ids.finding} stockId={ids.stock} />
          <FreshTouch fresh={touch.fresh} touching={touch.touching} retract={touch.retract} />
        </div>
      }
    />
  )
}
