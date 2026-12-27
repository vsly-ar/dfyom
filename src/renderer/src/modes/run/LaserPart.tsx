// The Laser tab's **Frame…** and **Focus check…** (DF1230 LS3): the chosen setup's laser marks shown
// on the machine before any run, beam off. A press checks the program (`run.job.check`) and opens the
// dialog: the heights, the steps of the run's own way (`laserWay`), the workholding guard's finding,
// Go. Main reads the program again and the machine host checks the heights itself
// (`run.laser.move` with `part`). The footer's Stop, Escape and Close cancel the move.
// Doc: docs/modes/run-laser.md#frame-and-focus-check-before-a-run
import { useEffect, useId, useRef, useState } from 'react'
import { laserMarksOf } from '../../../../core/plan/laser-marks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { goToLimits, goToSeconds, type GoToStep, type Vec3 } from '../../../../core/run/goto'
import { limitViolation } from '../../../../core/run/work-area'
import { laserToolRule } from '../../../../core/run/laser-aim'
import { laserWay, movesOf } from '../../../../core/run/laser-stretch'
import { lengthSource } from '../../messages/dfm'
import { runMessages, runTip } from '../../messages/run'
import { Button, Checkbox, Dialog, Icon, Info, LabelInfo, StatusChip } from '../../ui'
import { currentStep, wcoOf } from './GoToDialog'
import { useJogControls, useMachineJog } from './JogPad'
import { laserFireGate } from './LaserFire'
import { formatFeed, formatLength, shortReason, withMinus } from './machine-state'
import { findingText, mayGo, MoveGuardFinding, useGoAnyway, useMoveGuard } from './MoveGuardFinding'
import { runSetup } from './plan-info'
import {
  NO_PLAN,
  useRun,
  useRunStore,
  useRunUnits,
  type LaserPartRequest,
  type RunState,
} from './run-store'
import { RunDialogFooter } from './RunStop'
import styles from './Run.module.css'

const m = runMessages.laserPart

/** Why the setup's marks cannot be shown now, beyond the machine's own gate (`laserFireGate`). */
export function laserPartGate(
  s: Pick<RunState, 'status' | 'setupId' | 'setupChange' | 'zeroSinceChange' | 'file'>,
  plan: PlanDTO | undefined,
): string | null {
  const machine = laserFireGate(s.status)
  if (machine !== null) return machine
  if (plan === undefined || s.file !== undefined) return runMessages.why.noPlan
  if (laserMarksOf(runSetup(plan, s.setupId)).length === 0) return m.why.noMarksHint
  if (
    s.status.connection.target === 'serial' &&
    plan.status !== 'finalized' &&
    plan.status !== 'inUse'
  )
    return runMessages.preflight.notFinalized
  const unset = s.status.workZeroSet !== true && s.status.workZero.every((v) => v === 0)
  // after a setup change the zero is the last setup's until each axis is set
  const old = s.setupChange !== undefined && s.zeroSinceChange.length < 3
  if (unset || old) return m.why.noZeroHint
  return s.status.zeroLevelUnknown === true ? runMessages.why.zeroLevelUnknown : null
}

/** The two buttons, their (i), and beside them why they wait or why the last check refused. */
export function LaserPartRow({
  doc,
  gate,
  gateId,
}: {
  doc: ProjectDoc | undefined
  /** The tab's own gate, said by its chip, with the id of its sentence. */
  gate: string | null
  gateId: string
}): React.JSX.Element {
  const store = useRunStore()
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const why = useRun((s) => laserPartGate(s, plan))
  const open = useRun((s) => s.laserPart !== undefined)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<{ key: string; text: string } | undefined>(undefined)
  const whyId = useId()
  // a refusal is about the last press: gone when the program or the gate changes
  const key = `${planId ?? ''}|${setupId ?? ''}|${why ?? ''}`
  const text = why ?? (refused?.key === key ? refused.text : null)
  const own = gate === null && text !== null
  const press = async (step: LaserPartRequest['step']) => {
    if (plan === undefined) return
    setBusy(true)
    setRefused(undefined)
    const no = await store.getState().openLaserPart(step, runSetup(plan, setupId).id)
    setBusy(false)
    if (no !== undefined) setRefused({ key, text: no })
  }
  const described = gate !== null ? gateId : own ? whyId : undefined
  return (
    <div className={styles['laserAim']} data-laser-part="">
      <span>{m.label}</span>
      {(['frame', 'focus'] as const).map((step) => (
        <Button
          key={step}
          disabled={why !== null || busy || open}
          {...(described === undefined ? {} : { 'aria-describedby': described })}
          onClick={() => void press(step)}
        >
          {m.button[step]}
        </Button>
      ))}
      <Info label={runMessages.about(m.label)} align="start" testId="laser-part-info">
        {runTip('laserPart', m.hint)}
      </Info>
      {own ? (
        <LabelInfo as="span" label={runMessages.about(m.waits)} info={runTip('laserPart', text)}>
          <StatusChip tone={why === null ? 'warning' : shortReason(why).tone}>
            {why === null ? m.refused : shortReason(why).label}
          </StatusChip>
        </LabelInfo>
      ) : null}
      <span id={whyId} hidden>
        {own ? text : null}
      </span>
    </div>
  )
}

/** Mounted with the run dialogs; open while the run store's `laserPart` is set. */
export function LaserPartDialog({
  doc,
}: {
  doc: ProjectDoc | undefined
}): React.JSX.Element | null {
  const request = useRun((s) => s.laserPart)
  return request === undefined ? null : <PartOpen doc={doc} request={request} />
}

type Phase =
  | { readonly kind: 'ready' }
  | {
      readonly kind: 'moving'
      readonly from: Vec3
      readonly steps: readonly GoToStep[]
      readonly current: number
    }
  | { readonly kind: 'stopped'; readonly at: Vec3 }
  | { readonly kind: 'done' }

const at3 = (v: readonly number[]): Vec3 => [v[0]!, v[1]!, v[2]!]

function PartOpen({
  doc,
  request,
}: {
  doc: ProjectDoc | undefined
  request: LaserPartRequest
}): React.JSX.Element {
  const { step, part, planId, setupId } = request
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const actionError = useRun((s) => s.actionError)
  const plan = doc?.plans[planId]
  const gate = useRun((s) => laserPartGate(s, plan))
  const chosen = useRun(
    (s) => s.planId === planId && plan !== undefined && runSetup(plan, s.setupId).id === setupId,
  )
  const units = useRunUnits(doc)
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => withMinus(formatLength(mm, units))
  const xyFeed = useJogControls(doc).feed
  const { maxZ } = useMachineJog(doc)
  const feed = { xy: xyFeed, z: maxZ === undefined ? xyFeed : Math.min(xyFeed, maxZ) }
  const ids = { why: useId(), steps: useId(), finding: useId() }
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' })
  const [noTool, setNoTool] = useState(false)
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])

  const from = at3(status.mpos)
  const wco = wcoOf(status)
  const steps = laserSteps(request, from, wco)
  const envelope = goToLimits(status)
  const outside =
    envelope === undefined
      ? undefined
      : steps
          .map((s, i) => limitViolation(envelope, s.to, i === 0 ? from : steps[i - 1]!.to))
          .find((v) => v !== undefined)
  const points = steps.map((s) => s.to)
  const guard = useMoveGuard(from, points)
  const [anyway, setAnyway] = useGoAnyway(JSON.stringify([from, ...points]))
  const tool = laserToolRule(part, status.toolInSpindle)
  const moving = phase.kind === 'moving'
  const done = phase.kind === 'done'
  const why =
    gate ??
    (!chosen
      ? m.why.changedHint
      : Math.abs((status.zeroLevel ?? 0) - part.zeroLevel) > 1e-3
        ? m.why.zeroLevelHint
        : tool === 'refused'
          ? m.why.toolHint(part.tool?.name ?? '')
          : outside !== undefined
            ? (outside.workArea === true ? runMessages.goTo.workArea : runMessages.goTo.travel)(
                outside.axis.toUpperCase(),
                f(outside.target),
                f(outside.min),
                f(outside.max),
                unit,
              )
            : tool === 'ask' && !noTool
              ? m.why.tickToolHint
              : null)
  const canGo = !moving && why === null && steps.length > 0 && mayGo(guard, anyway)

  // the step under way, from the status reports (Go to's rule)
  const phaseRef = useRef(phase)
  useEffect(() => {
    phaseRef.current = phase
  })
  useEffect(() => {
    if (!moving) return
    return store.subscribe((st, prev) => {
      const p = phaseRef.current
      if (st.status === prev.status || p.kind !== 'moving') return
      const current = currentStep(at3(st.status.mpos), p.from, p.steps, p.current)
      if (current !== p.current) setPhase({ ...p, current })
    })
  }, [moving, store])

  const go = async () => {
    if (!canGo) return
    // again from the live position: the machine may have moved since the last render
    const s = store.getState().status
    const start = at3(s.mpos)
    const todo = laserSteps(request, start, wcoOf(s))
    if (todo.length === 0) return
    setPhase({ kind: 'moving', from: start, steps: todo, current: 0 })
    const arrived = await store.getState().showLaserPart(request, start, todo, {
      feed,
      anyway,
      noTool: tool === 'ask' && noTool,
    })
    if (closed.current) return
    setPhase(
      arrived ? { kind: 'done' } : { kind: 'stopped', at: at3(store.getState().status.mpos) },
    )
  }
  const close = () => {
    if (moving) void store.getState().jogCancel()
    store.getState().closeLaserPart()
  }

  // the way in the 3D view, as Go to's dashed path
  const list = moving ? phase.steps : steps
  const listFrom = moving ? phase.from : from
  const hit =
    moving || guard.finding === undefined
      ? undefined
      : { step: guard.finding.hit.step, at: guard.finding.hit.at }
  const previewKey =
    list.length === 0 ? '' : JSON.stringify([[listFrom, ...list.map((s) => s.to)], hit ?? null])
  useEffect(() => {
    if (previewKey === '') return
    const [pts, h] = JSON.parse(previewKey) as [Vec3[], { step: number; at: Vec3 } | null]
    store.getState().setGoToPreview({
      from: pts[0]!,
      points: pts.slice(1),
      label: m.marker[step],
      ...(h === null ? {} : { hit: h }),
    })
  }, [previewKey, store, step])
  useEffect(() => () => store.getState().setGoToPreview(undefined), [store])

  const shown = (mm: number, axis: number) => f(mm - wco[axis]!)
  const seconds = goToSeconds(from, steps, feed)
  return (
    <Dialog
      open
      placement="end"
      onOpenChange={(o) => (o ? undefined : close())}
      title={m.title[step]}
      description={m.description[step]}
      hideDescription
      footer={
        <RunDialogFooter>
          <Button onClick={close}>{m.close}</Button>
          <Button
            variant="primary"
            icon={<Icon name="jog" />}
            disabled={!canGo}
            aria-describedby={`${ids.steps} ${guard.finding === undefined ? '' : `${ids.finding} `}${ids.why}`}
            onClick={() => void go()}
          >
            {done ? m.again : m.go}
          </Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['goTo']} data-laser-part-dialog={step}>
        <dl className={styles['facts']}>
          <dt>{m.travel}</dt>
          <dd className={styles['mono']} data-laser-travel="">
            Z {f(part.travelZ)} {unit}
          </dd>
          {step === 'focus' ? (
            <>
              <dt>{m.focus}</dt>
              <dd className={styles['mono']} data-laser-focus="">
                Z {f(part.focusZ)} {unit}
              </dd>
            </>
          ) : null}
          <dt>{runMessages.outlineTrace.feed}</dt>
          <dd>
            {runMessages.goTo.feed(
              formatFeed(feed.xy, units),
              formatFeed(feed.z, units),
              runMessages.dro.feedUnits[units],
            )}
            {steps.length === 0 ? null : ` · ${runMessages.goTo.seconds(seconds)}`}
          </dd>
        </dl>
        {tool === 'ask' ? (
          <LabelInfo label={runMessages.about(m.noTool)} info={runTip('laserPart', m.noToolHint)}>
            <Checkbox
              label={m.noTool}
              checked={noTool}
              disabled={moving}
              onCheckedChange={(v) => setNoTool(v === true)}
            />
          </LabelInfo>
        ) : null}
        <div className={styles['goToSteps']}>
          <p className={styles['sectionLabel']}>{runMessages.goTo.steps}</p>
          <ol id={ids.steps} className={styles['goToList']} aria-label={runMessages.goTo.steps}>
            {list.map((s, i) => {
              const z = (i === 0 ? listFrom : list[i - 1]!.to)[2]
              return (
                <li
                  key={i}
                  {...(moving && i === phase.current ? { 'aria-current': 'step' as const } : {})}
                >
                  <span>
                    <span className={styles['mono']}>{i + 1}</span> ·{' '}
                    {s.axis === 'xy'
                      ? runMessages.goTo.stepXY(shown(s.to[0], 0), shown(s.to[1], 1))
                      : (s.to[2] > z ? runMessages.goTo.stepUp : runMessages.goTo.stepDown)(
                          shown(s.to[2], 2),
                        )}
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
        {moving ? null : (
          <MoveGuardFinding
            id={ids.finding}
            text={
              guard.finding === undefined
                ? undefined
                : findingText(guard.finding, from, steps, shown, (mm) => lengthSource(mm, units))
            }
            guard={guard}
            anyway={anyway}
            onAnyway={setAnyway}
          />
        )}
        <p id={ids.why} className={styles['why']} role="status">
          {moving
            ? runMessages.goTo.moving(phase.current + 1, phase.steps.length)
            : phase.kind === 'stopped'
              ? m.stopped(shown(phase.at[0], 0), shown(phase.at[1], 1), shown(phase.at[2], 2))
              : done
                ? m.done[step]
                : (why ?? '')}
        </p>
        {phase.kind === 'stopped' && actionError !== undefined ? (
          <p className={styles['why']}>{actionError.message}</p>
        ) : null}
      </div>
    </Dialog>
  )
}

/** The run's own way (`laserWay`) from `from`, without the steps that move nothing. */
function laserSteps({ step, part }: LaserPartRequest, from: Vec3, wco: Vec3): GoToStep[] {
  let at = from
  return movesOf(laserWay(step, part, from, wco) ?? [], from).map((to) => {
    const axis = Math.hypot(to[0] - at[0], to[1] - at[1]) < 1e-3 ? 'z' : 'xy'
    at = to
    return { to, axis }
  })
}
