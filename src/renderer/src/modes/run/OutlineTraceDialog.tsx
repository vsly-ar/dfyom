// Trace outline (hardening DF172 R3, OT1): the pre-flight's "Outline" row and the trace dialog. The
// row offers "Trace outline…" once `run.job.check` returned the program's outline; pressing it closes
// the pre-flight (its choices kept) and opens the dialog at the window's end edge without a scrim,
// so the 3D view and the DRO stay visible. The dialog: the shape (hull or rectangle), the height
// above the stock top (the setup's clearance, at least 2 mm, capped at the machine top with Go to's
// note), the steps (`outlineTraceMoves`: Go to's safe order to the nearest corner, then around,
// counter-clockwise), the facts and Go. The steps go through the workholding guard (Go to's finding
// and "Go anyway") and are sent as guarded jogs (`moveTo`); the footer's Stop, Escape and Close
// cancel them. "Back to Start run?" reopens the pre-flight, whose checks run again.
// OT2: both publish the outline for the 3D view (`outlinePreview`: the polygon at the trace height
// and its projection on the stock top), the trace's first corner is marked "Trace start", and the
// navigator's Probing tab offers "Trace outline…" too (`TraceOutlineButton`, RQ9), which runs a
// `run.job.check` of its own.
// Doc: docs/modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight
import { useEffect, useId, useRef, useState } from 'react'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import {
  goToLimits,
  goToSeconds,
  goToTopShort,
  machineTopZ,
  type Vec3,
} from '../../../../core/run/goto'
import {
  defaultTraceHeight,
  outlineLength,
  outlineTraceMoves,
  OUTLINE_TRACE,
  type TraceStep,
} from '../../../../core/run/outline-trace'
import type { RunStatus } from '../../../../core/run/service'
import { lengthSource } from '../../messages/dfm'
import { runMessages, runTip } from '../../messages/run'
import { Button, Dialog, Field, FieldInput, Icon, LabelInfo, SegmentedControl } from '../../ui'
import { follow } from './CheckAlignmentDialog'
import { currentStep, parseGoToField, wcoOf } from './GoToDialog'
import { useJogControls, useMachineJog } from './JogPad'
import { planOnBar, formatFeed, formatLength, isConnected, runGates } from './machine-state'
import { findingText, mayGo, MoveGuardFinding, useGoAnyway, useMoveGuard } from './MoveGuardFinding'
import { guardActive, moveGuard } from './run-guard'
import { setupClearance, setupLargestToolDiameter } from './plan-info'
import {
  NO_PLAN,
  useRun,
  useRunStore,
  useRunUnits,
  type OutlineTraceRequest,
  type OutlinePreview,
  type OutlineView,
  type PreflightCheck,
  pieceAskOf,
} from './run-store'
import { RunDialogFooter } from './RunStop'
import styles from './Run.module.css'

const m = runMessages.outlineTrace
type Shape = 'hull' | 'rect'

/**
 * Why the trace cannot start now, or null: connected, homed (machine moves), Idle without a run
 * job, the position verified, no spindle reported on, a work zero set.
 */
export function traceGate(s: RunStatus, roundBar = false): string | null {
  if (!isConnected(s)) return runMessages.why.notConnected
  if (!s.homed) return runMessages.goTo.unknown
  return (
    runGates(s, { planChosen: true, roundBar }).start ??
    (s.spindle > 0
      ? runMessages.goTo.spindleOn
      : s.workZeroSet !== true && s.workZero.every((v) => v === 0)
        ? m.noZero
        : s.zeroLevelUnknown === true
          ? runMessages.why.zeroLevelUnknown
          : null)
  )
}

/**
 * The pre-flight's "Outline" row (a `dt`/`dd` pair of its facts): the hint at the default height
 * and "Trace outline…", enabled once the check returned an outline with cuts and `gate` is null.
 * Hardening DF639: a refused check leaves the outline unknown: "Unknown", why under its (i).
 */
export function OutlineRow({
  check,
  gate,
  clearance,
  toolDiameter,
  units,
}: {
  check: PreflightCheck | undefined
  /** The pre-flight's own gate (machine, plan; said by the pre-flight); the trace's here. */
  gate: string | null
  clearance: number | undefined
  toolDiameter?: number | undefined
  units: UnitSystem
}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const whyId = useId()
  const p = runMessages.preflight
  const outline: OutlineView | undefined = check?.state === 'done' ? check.outline : undefined
  const empty = outline !== undefined && outline.hull.length === 0
  // OT2: the hull at the default height in the 3D view while the pre-flight shows it
  const height = defaultTraceHeight(clearance)
  const previewKey = outline === undefined || empty ? '' : JSON.stringify([outline.hull, height])
  useEffect(() => {
    if (previewKey === '') return
    const [points, h] = JSON.parse(previewKey) as [[number, number][], number]
    return publishOutline(store, { points, height: h })
  }, [previewKey, store])
  // the pre-flight says its own gate once, under its facts; the row waits for the check
  // (one that asks for the piece waits for the answer)
  const failed = check?.state === 'failed' && pieceAskOf(check.error) === undefined
  const why = failed
    ? p.outlineFailed
    : gate !== null || check?.state !== 'done'
      ? p.outlineWait
      : empty
        ? p.outlineNone
        : traceGate(status)
  if (failed)
    return (
      <>
        <dt>{p.outline}</dt>
        <dd data-outline-row="">
          <LabelInfo
            as="span"
            label={runMessages.about(p.outline)}
            info={runTip('traceOutline', p.outlineFailed)}
          >
            {p.outlineUnknown}
          </LabelInfo>
        </dd>
      </>
    )
  return (
    <>
      <dt>{p.outline}</dt>
      <dd data-outline-row="">
        <p className={styles['why']}>
          {empty
            ? p.outlineNone
            : p.outlineHint(formatLength(height, units), runMessages.dro.units[units])}
        </p>
      </dd>
      {/* DF704: the button on a line of its own across both columns, at the end edge, as the
          Placement row's (DF639): beside the long labels its column is narrower than the button */}
      <dd className={styles['preflightRowAction']} data-outline-action="">
        <Button
          size="sm"
          icon={<Icon name="jog" />}
          disabled={why !== null || outline === undefined}
          {...(why === null ? {} : { 'aria-describedby': whyId })}
          onClick={() => {
            if (outline === undefined) return
            store.getState().openOutlineTrace({
              outline,
              clearance,
              toolDiameter,
              fromPreflight: true,
            })
          }}
        >
          {m.button}
        </Button>
        {why === null || why === p.outlineNone ? null : (
          <p id={whyId} className={styles['hint']}>
            {why}
          </p>
        )}
      </dd>
    </>
  )
}

/**
 * OT2: "Trace outline…" in the navigator's Probing tab (RQ9): enabled with a plan setup or a loaded
 * file and the trace gate (a work zero among it); the press checks the program and opens the
 * dialog (no "Back to Start run?"). `why`: the reason it is disabled, the check under way or the
 * last press's refusal (the navigator shows it under the tab's buttons).
 */
export function useTraceOutline(doc: ProjectDoc | undefined): {
  disabled: boolean
  why: string | null
  press: () => void
} {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const fileReady = useRun((s) => s.file?.state === 'ready')
  const open = useRun((s) => s.outlineTrace !== undefined)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | undefined>(undefined)
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const gate =
    plan === undefined && !fileReady
      ? m.noProgram
      : traceGate(status, !fileReady && planOnBar(doc, planId))
  // a refusal is about the last press: forgotten when the program or the gate changes
  const key = `${planId ?? ''}|${setupId ?? ''}|${fileReady}|${gate ?? ''}`
  const [refusedKey, setRefusedKey] = useState(key)
  const shownRefusal = refusedKey === key ? refused : undefined
  const why = busy ? m.checking : (gate ?? shownRefusal ?? null)
  const press = async () => {
    setBusy(true)
    setRefused(undefined)
    const r = await store.getState().traceOutline(
      plan === undefined
        ? {}
        : {
            clearance: setupClearance(plan, setupId),
            toolDiameter: setupLargestToolDiameter(plan, setupId),
          },
    )
    setBusy(false)
    setRefusedKey(key)
    setRefused(
      r === undefined ? undefined : r.refused === 'noCuts' ? m.noCuts : m.checkFailed(r.message),
    )
  }
  return { disabled: gate !== null || busy || open, why, press: () => void press() }
}

/**
 * OT2: shows `preview` in the 3D view; the returned cleanup clears it only while it is still this
 * one (the pre-flight's content may unmount after the trace dialog published its own).
 */
function publishOutline(
  store: ReturnType<typeof useRunStore>,
  preview: OutlinePreview,
): () => void {
  store.getState().setOutlinePreview(preview)
  return () => {
    if (store.getState().outlinePreview === preview) store.getState().setOutlinePreview(undefined)
  }
}

/** Mounted with the run dialogs; open while the run store's `outlineTrace` is set. */
export function OutlineTraceDialog({
  doc,
}: {
  doc: ProjectDoc | undefined
}): React.JSX.Element | null {
  const request = useRun((s) => s.outlineTrace)
  return request === undefined ? null : <TraceOpen doc={doc} request={request} />
}

type Phase =
  | { readonly kind: 'editing' }
  | {
      readonly kind: 'moving'
      readonly from: Vec3
      readonly steps: readonly TraceStep[]
      readonly current: number
      readonly hit?: { readonly step: number; readonly at: Vec3 }
    }
  | { readonly kind: 'stopped'; readonly at: Vec3 }
  | { readonly kind: 'done' }

function TraceOpen({
  doc,
  request,
}: {
  doc: ProjectDoc | undefined
  request: OutlineTraceRequest
}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const actionError = useRun((s) => s.actionError)
  const guardSetup = useRun((s) => s.guardSetup)
  const guardOff = useRun((s) => s.guardOff)
  const units = useRunUnits(doc)
  const unit = runMessages.dro.units[units]
  const f = (mm: number) => formatLength(mm, units)
  const controls = useJogControls(doc)
  const machine = useMachineJog(doc)
  const feed = {
    xy: controls.feed,
    z: machine.maxZ === undefined ? controls.feed : Math.min(controls.feed, machine.maxZ),
  }
  const ids = { why: useId(), steps: useId(), finding: useId() }

  const [shape, setShape] = useState<Shape>('hull')
  const [heightText, setHeightText] = useState(() =>
    formatLength(defaultTraceHeight(request.clearance), units),
  )
  const [phase, setPhase] = useState<Phase>({ kind: 'editing' })
  const abort = useRef(false)
  useEffect(
    () => () => {
      abort.current = true
    },
    [],
  )

  const outline = shape === 'hull' ? request.outline.hull : request.outline.rect
  const height = parseGoToField(heightText, units)
  const tooLow = height !== undefined && height < OUTLINE_TRACE.minHeight - 1e-9
  const envelope = goToLimits(status)
  const top = machineTopZ(envelope)
  const wco = wcoOf(status)
  const from: Vec3 = [status.mpos[0], status.mpos[1], status.mpos[2]]
  const plan = (s: RunStatus) =>
    height === undefined || tooLow
      ? undefined
      : outlineTraceMoves({
          outline,
          from: [s.mpos[0], s.mpos[1], s.mpos[2]],
          wco: wcoOf(s),
          zeroLevel: s.zeroLevel,
          height,
          top: machineTopZ(goToLimits(s)),
          envelope: goToLimits(s),
        })
  const planned = plan(status)
  const steps = planned?.isOk() === true ? planned.unwrap() : undefined
  const travel =
    planned?.isErr() === true
      ? (planned.unwrapErr().frames[0]?.data as
          | { axis: string; target: number; min: number; max: number; workArea?: true; top?: true }
          | undefined)
      : undefined

  // the guard over the whole trace; "Go anyway" is for this very trace
  const tos = steps?.map((s) => s.to) ?? []
  const guard = useMoveGuard(from, tos)
  const [anyway, setAnyway] = useGoAnyway(JSON.stringify([from, ...tos]))

  const gate = traceGate(status)
  const moving = phase.kind === 'moving'
  const why =
    gate ??
    (outline.length === 0
      ? m.noCuts
      : height === undefined
        ? runMessages.goTo.invalid
        : tooLow
          ? m.tooLow(f(OUTLINE_TRACE.minHeight), unit)
          : travel !== undefined
            ? travel.top === true
              ? runMessages.goTo.aboveTop(f(travel.target), f(travel.max), unit)
              : (travel.workArea === true ? runMessages.goTo.workArea : runMessages.goTo.travel)(
                  travel.axis.toUpperCase(),
                  f(travel.target),
                  f(travel.min),
                  f(travel.max),
                  unit,
                )
            : null)
  const canGo =
    !moving && why === null && steps !== undefined && steps.length > 0 && mayGo(guard, anyway)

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
      const at: Vec3 = [st.status.mpos[0], st.status.mpos[1], st.status.mpos[2]]
      const current = currentStep(at, p.from, p.steps, p.current)
      if (current !== p.current) setPhase({ ...p, current })
    })
  }, [moving, store])

  const go = async () => {
    if (!canGo) return
    // again from the live position: the machine may have moved since the dialog opened
    const s = store.getState().status
    const r = plan(s)
    if (r === undefined || r.isErr() || r.unwrap().length === 0) return
    const todo = r.unwrap()
    const start: Vec3 = [s.mpos[0], s.mpos[1], s.mpos[2]]
    const st = store.getState()
    const live = guardActive(st.status, st.guardSetup, st.guardOff)
      ? moveGuard(
          st.status,
          st.guardSetup,
          start,
          todo.map((x) => x.to),
        )
      : undefined
    if (live !== undefined && !anyway && st.pastOnceUntil === undefined) return
    setPhase({
      kind: 'moving',
      from: start,
      steps: todo,
      current: 0,
      ...(live === undefined ? {} : { hit: { step: live.hit.step, at: live.hit.at } }),
    })
    const sent = await store.getState().moveTo(
      todo.map((x) => ({ to: x.to, feed: x.axis === 'z' ? feed.z : feed.xy })),
      { anyway },
    )
    const arrived = sent && (await follow(store, todo, abort))
    if (abort.current) return
    const now = store.getState().status
    setPhase(
      arrived ? { kind: 'done' } : { kind: 'stopped', at: [now.mpos[0], now.mpos[1], now.mpos[2]] },
    )
  }

  /** Escape (Radix), Close: stops a trace under way (jog cancel), then closes. */
  const close = () => {
    if (moving) void store.getState().jogCancel()
    store.getState().closeOutlineTrace()
  }
  const back = () => {
    if (moving) void store.getState().jogCancel()
    store.getState().backToPreflight()
  }

  // the trace drawn in the 3D view as Go to's dashed path (by value), red from a guard contact on
  const list = phase.kind === 'moving' ? phase.steps : (steps ?? [])
  const listFrom = phase.kind === 'moving' ? phase.from : from
  const hit =
    phase.kind === 'moving'
      ? phase.hit
      : guard.finding === undefined
        ? undefined
        : { step: guard.finding.hit.step, at: guard.finding.hit.at }
  const previewKey =
    list.length === 0 ? '' : JSON.stringify([[listFrom, ...list.map((s) => s.to)], hit ?? null])
  useEffect(() => {
    const [pts, h] =
      previewKey === ''
        ? [[], null]
        : (JSON.parse(previewKey) as [Vec3[], { step: number; at: Vec3 } | null])
    store.getState().setGoToPreview(
      pts.length < 2
        ? undefined
        : {
            from: pts[0]!,
            points: pts.slice(1),
            label: m.startMarker,
            ...(h === null ? {} : { hit: h }),
          },
    )
  }, [previewKey, store])
  useEffect(() => () => store.getState().setGoToPreview(undefined), [store])
  // OT2: the chosen shape at the chosen height (the default while the field is invalid)
  const shownHeight =
    height === undefined || tooLow ? defaultTraceHeight(request.clearance) : height
  const outlineKey = JSON.stringify([outline, shownHeight])
  useEffect(() => {
    const [points, h] = JSON.parse(outlineKey) as [[number, number][], number]
    return points.length < 3 ? undefined : publishOutline(store, { points, height: h })
  }, [outlineKey, store])

  // the steps: each approach jog, then the outline as one row
  const shownX = (mm: number) => f(mm - wco[0])
  const shownY = (mm: number) => f(mm - wco[1])
  const shownZ = (mm: number) => f(mm - wco[2])
  const approach = list.filter((s) => s.leg === 'approach')
  const around = list.filter((s) => s.leg === 'around')
  const aroundLength = outlineLength(outline)
  const corners = outline.length
  const rows = [
    ...approach.map((st, i) => {
      const prev = i === 0 ? listFrom : approach[i - 1]!.to
      return st.axis === 'xy'
        ? m.stepStart(shownX(st.to[0]), shownY(st.to[1]))
        : st.to[2] > prev[2]
          ? runMessages.goTo.stepUp(shownZ(st.to[2]))
          : runMessages.goTo.stepDown(shownZ(st.to[2]))
    }),
    ...(around.length === 0 ? [] : [m.stepAround(corners, f(aroundLength), unit)]),
  ]
  const currentRow =
    phase.kind !== 'moving'
      ? -1
      : phase.steps[phase.current]?.leg === 'around'
        ? approach.length
        : phase.current
  const seconds = steps === undefined ? undefined : goToSeconds(from, steps, feed)

  // DF214: the top below the wanted height: the trace runs at the top
  const short =
    height === undefined || tooLow
      ? undefined
      : goToTopShort({ wcoZ: wco[2], zeroLevel: status.zeroLevel, clearance: height, top })
  const guarded = guardActive(status, guardSetup, guardOff)
  const serial = status.connection.target === 'serial'
  const done = phase.kind === 'done'
  const radius = request.toolDiameter === undefined ? undefined : request.toolDiameter / 2
  // once the trace is done, "Back to Start run?" is the primary choice and takes the focus
  const backRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (done) backRef.current?.focus()
  }, [done])

  return (
    <Dialog
      open
      placement="end"
      onOpenChange={(o) => (o ? undefined : close())}
      title={m.title}
      description={m.description}
      hideDescription
      footer={
        <RunDialogFooter>
          <Button onClick={close}>{m.close}</Button>
          {request.fromPreflight ? (
            done ? (
              <Button ref={backRef} variant="primary" icon={<Icon name="run" />} onClick={back}>
                {m.back}
              </Button>
            ) : (
              <Button onClick={back}>{m.back}</Button>
            )
          ) : null}
          <Button
            {...(done ? {} : { variant: 'primary' as const })}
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
      <div className={styles['goTo']} data-outline-trace="">
        <SegmentedControl<Shape>
          label={m.shape}
          size="sm"
          options={[
            { value: 'hull', label: m.hull },
            { value: 'rect', label: m.rect },
          ]}
          value={shape}
          onValueChange={(v) => {
            setShape(v)
            if (phase.kind === 'done') setPhase({ kind: 'editing' })
          }}
          disabled={moving}
        />
        <Field
          label={m.height}
          info={runTip('traceOutline', m.heightHint)}
          messages={
            height === undefined
              ? [{ id: 'invalid', severity: 'error', text: runMessages.goTo.invalid }]
              : tooLow
                ? [
                    {
                      id: 'low',
                      severity: 'error',
                      text: m.tooLow(f(OUTLINE_TRACE.minHeight), unit),
                    },
                  ]
                : []
          }
        >
          <FieldInput
            unit={unit}
            inputMode="decimal"
            value={heightText}
            readOnly={moving}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setHeightText(e.target.value)
              if (phase.kind === 'done') setPhase({ kind: 'editing' })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void go()
              }
            }}
          />
        </Field>
        <dl className={styles['facts']}>
          <dt>{m.corners}</dt>
          <dd className={styles['mono']}>{corners}</dd>
          <dt>{m.length}</dt>
          <dd className={styles['mono']}>
            {f(aroundLength)} {unit}
          </dd>
          <dt>{m.feed}</dt>
          <dd>
            {runMessages.goTo.feed(
              formatFeed(feed.xy, units),
              formatFeed(feed.z, units),
              runMessages.dro.feedUnits[units],
            )}
            {seconds === undefined ? null : ` · ${runMessages.goTo.seconds(seconds)}`}
          </dd>
        </dl>
        <p className={styles['hint']}>
          {radius === undefined ? m.centreNoRadius : m.centre(f(radius), unit)}
        </p>
        <div className={styles['goToSteps']}>
          <p className={styles['sectionLabel']}>{m.steps}</p>
          <ol id={ids.steps} className={styles['goToList']} aria-label={m.steps}>
            {rows.map((text, i) => (
              <li key={i} {...(i === currentRow ? { 'aria-current': 'step' as const } : {})}>
                <span>
                  <span className={styles['mono']}>{i + 1}</span> · {text}
                </span>
              </li>
            ))}
          </ol>
        </div>
        {phase.kind !== 'moving' && short !== undefined ? (
          <p className={styles['hint']} data-tone="warning" data-trace-height="">
            {runMessages.goTo.topShort(f(short.above), f(short.clearance), unit, guarded)}
          </p>
        ) : null}
        {phase.kind !== 'moving' && steps !== undefined ? (
          <MoveGuardFinding
            id={ids.finding}
            text={
              guard.finding === undefined
                ? undefined
                : findingText(
                    guard.finding,
                    from,
                    steps,
                    (mm, axis) => f(mm - wco[axis]!),
                    (mm) => lengthSource(mm, units),
                  )
            }
            guard={guard}
            anyway={anyway}
            onAnyway={setAnyway}
          />
        ) : null}
        <p id={ids.why} className={styles['why']} role="status">
          {phase.kind === 'moving'
            ? runMessages.goTo.moving(phase.current + 1, phase.steps.length)
            : phase.kind === 'stopped'
              ? m.stopped(f(phase.at[0] - wco[0]), f(phase.at[1] - wco[1]), f(phase.at[2] - wco[2]))
              : done
                ? m.done
                : (why ?? (serial ? runMessages.goTo.spindleReal : ''))}
        </p>
        {phase.kind === 'stopped' && actionError !== undefined ? (
          <p className={styles['why']}>{actionError.message}</p>
        ) : null}
      </div>
    </Dialog>
  )
}
