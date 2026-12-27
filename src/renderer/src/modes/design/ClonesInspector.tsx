// Clones in the inspector (v0.4 task U3, ui.md § Clones): the "Make Clones…" draft (`ClonesDraft`:
// Source checkboxes, the rows editor, the read-out from `design.clones.preview` re-asked at most
// every 100 ms, no rows at first, Make clones (also Escape) / Discard; nothing is written until
// Make clones or leaving the draft (DF240 CU3: `useLeaveClonesDraft`), one `design.clones.add`), the Clones inspector (`ClonesInspector`: name, read-out with the
// 100-instance error, its warnings with "Skip them", the Source group with "Add to source…" and
// remove, the rows editor where each change is one `design.clones.update`, findings of the
// instances) and the instance inspector (`CloneInstanceInspector`: "Clone 3 of Clones 1", its
// position read-only, Skip this clone / Restore, one collapsed read-only group per source
// operation). `useSkipToggle` is the one skip command (viewport markers, instance rows, the
// inspector) and announces it politely. DF126 M2: the mirror card's context (`useMirrorContext`:
// axis labels per DF127, the references, the viewport pick), the refusals of mirror rows by name,
// the read-out's "on the line" and the instance's "Mirrored" fact.
// Doc: docs/conventions/ui.md#clones, #owned-operations-and-clone-instances;
// docs/modes/clones-mirror.md#ui
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { CLONES_MAX } from '../../../../core/design/clones/clones'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationDTO } from '../../../../core/design/part.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { useCancelGesture } from '../../shell/hooks'
import { useRegion2d, useShell, useUi, useReplica } from '../../shell/ShellContext'
import { frameAxisLabel } from '../../viewport/frame-axis-label'
import type { ClonesDraftState } from '../../state/ui-store'
import {
  Button,
  Checkbox,
  ErrorMessage,
  escapeTakenOnlyByTooltip,
  Icon,
  IconButton,
  Menu,
  PanelHeader,
  ReadOnlyReason,
  WarningList,
  InspectorGroup,
  LabelInfo,
} from '../../ui'
import { infoMessages } from '../../messages/info'
import type { ClonePathData } from '../../viewport/clone-path'
import { ShowInPlan } from '../design-plan-link'
import { CloneRowList, type AxisNames, type MirrorContext } from './CloneRowList'
import {
  addableFeatures,
  clonesSourceOf,
  draftSource,
  featurePathData,
  instanceId,
  isSkipped,
  mirrorIssues,
  mirrorRefs,
  pointOf,
  readoutOf,
  rowArgsOf,
  sourceIdsOf,
  sourceWith,
  sourceWithout,
  toggleSkip,
  type Readout,
  type RowArg,
} from './clones-view'
import { warningLabels, warningView } from './design-warnings'
import styles from './Design.module.css'
import { findUnit, operationUnits, unitOperations } from './feature-view'
import { NameField } from './NameField'
import { OperationFields, placeErrors, refusalText, type FieldError } from './OperationFields'
import { axisNames, itemName, surfaceDirection, type DesignPart } from './model'
import { surfaceFace } from './outline'
import {
  useCommand,
  useDesignEvaluation,
  useDesignSelection,
  type DesignWarnings,
} from './useDesign'
import { DesignNote } from '../../notes/Note'
import { CutField } from './CutField'

const m = designMessages
const f = m.features
const c = f.clones
const mm = c.mirror

/** "9.00 mm" / `0.354"`: a position in the inspector and the viewport's marker names. */
export function positionText(mm: number, units: UnitSystem): string {
  return units === 'inch' ? `${(mm / 25.4).toFixed(3)}"` : `${mm.toFixed(2)} mm`
}

/** Toggles instance `n`'s skip: one `design.clones.update` (one undo step), announced politely. */
export function useSkipToggle(
  part: DesignPart | undefined,
): (feature: FeatureDTO, n: number) => void {
  const call = useCommand()
  const announce = useUi((s) => s.announce)
  const port = useRegion2d()
  return useCallback(
    (feature, n) => {
      if (part === undefined) return
      const data = featurePathData(part, feature.id, port)
      if (data === undefined || pointOf(data, n) === undefined) return
      const skipped = !isSkipped(data, n)
      void call('design.clones.update', {
        partId: part.dto.id,
        featureId: feature.id,
        rows: toggleSkip(rowArgsOf(feature), data, n),
      }).then((r) => {
        if (r.ok) announce(c.announceSkip(n, skipped))
      })
    },
    [part, call, announce, port],
  )
}

/**
 * A refusal with the mirror rules' texts by name (the core's name ids, ui.md § Selection and
 * picking): mirror rows last, a bad reference, `about` with `at`.
 */
export function mirrorRefusal(error: AppErrorData, part: DesignPart): AppErrorData {
  const named = (id: unknown) => (typeof id === 'string' ? itemName(part.dto, id) : mm.unknown)
  return {
    ...error,
    issues: mirrorIssues(error.issues, (rule, _row, message) => {
      if (rule === 'clonesMirrorLast') return mm.last
      if (rule === 'oneOf') return mm.oneOf
      if (rule !== 'clonesMirrorRef') return undefined
      if (message.includes('about itself')) return mm.refSelf
      if (message.includes('not in the part')) return mm.refGone
      if (message.includes('own clones')) return mm.refOwn
      if (message.includes('facing')) return mm.refFacing
      const issue = error.issues.find((i) => i.rule === rule)
      return mm.refNotHere(named(issue?.params?.['about']))
    }),
  }
}

/**
 * The mirror card's context for a Clones on face `on` (DF126 M2): the face axes named with the
 * part axis they run along (DF127 `frameAxisLabel`: "u (+X)"), the references (`mirrorRefs`, not
 * the Clones `self`), and the viewport pick (their surfaces; a picked surface's item).
 */
export function useMirrorContext(
  part: DesignPart,
  on: string,
  self: string | undefined,
): MirrorContext {
  const evaluation = useDesignEvaluation(part)
  const l = part.loaded
  const frame =
    l === undefined || part.table === undefined
      ? undefined
      : surfaceFace(on, l.stock, part.table).frame
  const labels =
    frame === undefined
      ? { u: 'u', v: 'v' }
      : { u: frameAxisLabel('u', frame.u), v: frameAxisLabel('v', frame.v) }
  const { refs, owners } = mirrorRefs(part, on, self)
  const ownerOf = (surface: string) => surface.slice(0, surface.indexOf('.'))
  return {
    labels,
    refs,
    pick: {
      eligible: () =>
        new Set((evaluation?.mesh?.surfaces ?? []).filter((x) => owners.has(ownerOf(x)))),
      refOf: (surface) => owners.get(ownerOf(surface)),
    },
  }
}

/** The read-out at the top of the rows group: counts, or the 100-instance error (D36). */
function ReadoutLine({ readout }: { readout: Readout | undefined }): React.JSX.Element {
  const text =
    readout === undefined
      ? ''
      : readout.over !== undefined
        ? c.overLimit(readout.over.actual, CLONES_MAX, readout.over.excess)
        : c.readout(
            readout.clones,
            readout.instances,
            readout.skipped,
            readout.mirrored ? readout.onLine : undefined,
          )
  return (
    <p
      className={styles['clonesReadout']}
      data-invalid={readout?.over !== undefined || undefined}
      aria-live="polite"
    >
      {readout?.over !== undefined ? <Icon name="error" size="sm" /> : null}
      <span>{text}</span>
    </p>
  )
}

/** The face-frame position (mm) where a new point row jumps from: the path's last position. */
function lastPosition(data: ClonePathData | undefined): { u: number; v: number } {
  const last = data?.rows.at(-1)?.points.at(-1)?.at ?? data?.instances[0]?.at ?? [0, 0]
  return { u: last[0], v: last[1] }
}

/** The step of a new row (mm): the first row's u step when it is an offset, else 10 mm. */
function newRowStep(
  rows: readonly RowArg[],
  data: ClonePathData | undefined,
  first?: number,
): number {
  // DF240 CU3: a draft starts without rows; its first row steps beside the source
  if (rows.length === 0 && first !== undefined && first > 0) return first
  const pts = data?.rows[0]?.points
  const origin = data?.instances[0]?.at
  if (rows[0]?.kind === 'offset' && pts?.[0] !== undefined && origin !== undefined) {
    const d = Math.hypot(pts[0].at[0] - origin[0], pts[0].at[1] - origin[1])
    if (d > 0) return Math.round(d * 1000) / 1000
  }
  return 10
}

/** Where the source starts in design order: references resolve against what comes before it. */
function sourceIndex(part: DesignPart, ids: readonly string[]): number {
  const set = new Set(ids)
  const i = part.dto.operations.findIndex((o) => set.has(o.id) || set.has(o.featureId ?? ''))
  return i < 0 ? part.dto.operations.length : i
}

// ── draft ────────────────────────────────────────────────────────────────────────────────

/** The draft's preview, asked at most every 100 ms; stale replies are dropped. */
function useThrottledPreview(
  part: DesignPart,
  request: { source: unknown; rows: readonly RowArg[] },
  onResult: (data: ClonePathData | null, error: AppErrorData | undefined) => void,
): void {
  const { bridge } = useShell()
  const replica = useReplica()
  const revision = replica.status === 'open' ? replica.revision : -1
  const last = useRef(0)
  const latest = useRef('')
  const key = JSON.stringify(request)
  const result = useRef(onResult)
  useEffect(() => {
    result.current = onResult
  })
  useEffect(() => {
    latest.current = key
    // DF240 CU3: no rows, no path (the draft starts empty)
    if (request.rows.length === 0) return
    const run = () => {
      last.current = Date.now()
      void bridge
        .call('design.clones.preview', { partId: part.dto.id, ...(JSON.parse(key) as object) })
        .then((r) => {
          if (latest.current !== key) return
          if (r.ok) result.current(r.value as ClonePathData, undefined)
          else result.current(null, r.error)
        })
    }
    const wait = Math.max(0, 100 - (Date.now() - last.current))
    const t = setTimeout(run, wait)
    return () => clearTimeout(t)
    // the request by its key (a new object each render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, part.dto.id, key, revision])
}

/** Mounted `ClonesDraft`s: a draft left without one is made (StrictMode remounts at once). */
let draftViews = 0
/** Make clones is on its way: leaving meanwhile must not add the Clones twice. */
let draftMaking = false

/**
 * DF240 CU3 (docs/modes/features.md#clones-ux-hardening-df240): leaving the open "Make Clones…"
 * draft makes it as it is (one `design.clones.add`, one undo step) and closes it; a draft
 * without a row is only closed, and a refusal is announced. Idempotent: the draft closes at once.
 */
export function useLeaveClonesDraft(): () => void {
  const call = useCommand()
  const { ui } = useShell()
  return useCallback(() => {
    const s = ui.getState()
    const draft = s.clonesDraft
    if (draft === null || draftMaking) return
    s.setClonesDraft(null)
    if (s.clonesRow?.owner === 'draft') s.setClonesRow(null)
    if (draft.rows.length === 0) return
    const source = draftSource(draft.options, draft.unchecked, draft.feature)
    void call('design.clones.add', { partId: draft.partId, source, rows: draft.rows }).then((r) => {
      if (!r.ok) ui.getState().announce(c.notMade(r.error.issues[0]?.message ?? r.error.message))
    })
  }, [call, ui])
}

/** The axis names of the face an item sits on (X/Y on the top face, else u/v; DF47). */
function faceAxes(part: DesignPart, id: string): AxisNames {
  return axisNames(surfaceDirection(part.table, faceOn(part, id)))
}

/** The face target an item sits on (`stock.top` when unknown). */
function faceOn(part: DesignPart, id: string): string {
  return (
    part.dto.features?.find((f) => f.id === id)?.on ??
    part.dto.operations.find((o) => o.id === id)?.on ??
    'stock.top'
  )
}

export function ClonesDraft({
  part,
  draft,
}: {
  part: DesignPart
  draft: ClonesDraftState
}): React.JSX.Element {
  const call = useCommand()
  const { ui } = useShell()
  const [, select] = useDesignSelection()
  const cancelGesture = useCancelGesture()
  const [rowErrors, setErrors] = useState<FieldError[]>([])
  const [rowSummary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const source = draftSource(draft.options, draft.unchecked, draft.feature)
  const data = draft.preview ?? undefined
  const readout = data === undefined ? undefined : readoutOf(data)
  const mirror = useMirrorContext(part, faceOn(part, draft.openedFor), undefined)

  const patch = (p: Partial<ClonesDraftState>) => {
    const now = ui.getState().clonesDraft
    if (now !== null) ui.getState().setClonesDraft({ ...now, ...p })
  }
  // DF240 CU3: the draft unmounted while still open (another mode, the Reference panel, the part
  // closed) is made; a StrictMode remount is not a leave
  const leave = useLeaveClonesDraft()
  const leaveRef = useRef(leave)
  useEffect(() => {
    leaveRef.current = leave
  })
  useEffect(() => {
    draftViews++
    return () => {
      draftViews--
      setTimeout(() => {
        if (draftViews === 0) leaveRef.current()
      }, 0)
    }
  }, [])
  // DF240 CU3: an empty draft has no path, so no refusal of one
  const empty = draft.rows.length === 0
  const [errors, summary] = empty ? [[], undefined] : [rowErrors, rowSummary]
  useThrottledPreview(part, { source, rows: draft.rows }, (preview, error) => {
    if (preview !== null) {
      patch({ preview })
      setErrors([])
      setSummary(undefined)
    } else if (error !== undefined) {
      const placed = placeErrors(mirrorRefusal(error, part), 'rows')
      setErrors(placed.errors)
      setSummary(placed.summary)
    }
  })

  const discard = () => {
    ui.getState().setClonesDraft(null)
    ui.getState().setClonesRow(null)
  }
  const make = async () => {
    if (busy) return
    // DF240 CU3: nothing to make without a row: leaving (Escape) closes it
    if (draft.rows.length === 0) return discard()
    setBusy(true)
    draftMaking = true
    const r = await call('design.clones.add', { partId: part.dto.id, source, rows: draft.rows })
    draftMaking = false
    setBusy(false)
    if (!r.ok) {
      const placed = placeErrors(mirrorRefusal(r.error, part), 'rows')
      setErrors(placed.errors)
      setSummary(placed.summary)
      return
    }
    const id = (r.value as { featureId: string }).featureId
    ui.getState().setClonesDraft(null)
    ui.getState().setClonesRow({ owner: id, row: 0 })
    select(id)
  }
  // DF240 CU3: Escape leaves the draft, which makes the Clones (the user's "create them anyway"),
  // wherever the focus is; a field's own Escape, an open menu, list or dialog takes it first. A
  // control tooltip does not: it goes on any key and the key still acts (follow-up: one Escape)
  const makeRef = useRef(make)
  useEffect(() => {
    makeRef.current = make
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.defaultPrevented && !escapeTakenOnlyByTooltip(e))) return
      const layer = document.querySelector(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
      )
      if (layer !== null) return
      e.preventDefault()
      void makeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const ids = draft.options.map((o) => o.id)
  const resolver = part.table?.resolver(sourceIndex(part, ids), part.variables)

  return (
    <div className={styles['draftInspector']}>
      <PanelHeader title={c.draftTitle} meta={c.draftMeta} />
      <div className={`${styles['fields']} ${styles['draftBody']}`}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={designMessages.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <InspectorGroup title={c.source} info={c.tips.source}>
          <ul className={styles['cloneSources']}>
            {draft.options.map((o) =>
              o.fixed ? (
                <li key={o.id} className={styles['cloneSourceFixed']}>
                  <Icon name="clones" size="sm" />
                  {o.label}
                </li>
              ) : (
                <li key={o.id}>
                  <Checkbox
                    label={o.label}
                    checked={!draft.unchecked.has(o.id)}
                    onCheckedChange={(v) => {
                      const next = new Set(draft.unchecked)
                      if (v === true) next.delete(o.id)
                      else next.add(o.id)
                      patch({ unchecked: next })
                    }}
                  />
                </li>
              ),
            )}
          </ul>
          {errors
            .filter((e) => e.path.startsWith('source'))
            .map((e, i) => (
              <p key={i} className={styles['fieldError']}>
                {e.text}
              </p>
            ))}
        </InspectorGroup>
        <InspectorGroup title={c.rows} info={c.tips.rows}>
          <ReadoutLine readout={readout} />
          <CloneRowList
            owner="draft"
            rows={draft.rows}
            axes={faceAxes(part, draft.openedFor)}
            units={part.units}
            shapes={part.dto.shapes ?? []}
            resolver={resolver}
            data={data}
            errors={errors}
            over={readout?.over}
            step={newRowStep(draft.rows, data, draft.firstStep)}
            gridStep={draft.rows.length === 0 ? draft.firstGrid : undefined}
            lastAt={lastPosition(data)}
            onChange={(rows) => patch(rows.length === 0 ? { rows, preview: null } : { rows })}
            onCancelGesture={cancelGesture}
            onRestore={(n) =>
              data !== undefined && patch({ rows: toggleSkip(draft.rows, data, n) })
            }
            mirror={mirror}
          />
        </InspectorGroup>
      </div>
      {/* the draft's outcome, as a dialog footer: Discard, then the primary at the end (DF47);
          Escape makes it, as leaving does (DF240 CU3) */}
      <div role="group" aria-label={c.actions} className={styles['draftFooter']}>
        <Button variant="ghost" onClick={discard}>
          {c.discard}
        </Button>
        <Button
          variant="primary"
          icon={<Icon name="clones" />}
          onClick={() => void make()}
          disabled={busy || empty}
          aria-keyshortcuts="Escape"
        >
          {c.make}
        </Button>
      </div>
    </div>
  )
}

// ── feature ──────────────────────────────────────────────────────────────────────────────

/** Plain operations on the Clones' face that could join its source ("Add to source…"). */
function addableToSource(part: DesignPart, feature: FeatureDTO, ids: readonly string[]) {
  const nested = new Set<string>()
  for (const u of operationUnits(part))
    if (u.kind === 'feature') for (const n of u.nested) nested.add(n.id)
  const owner = (on: string) => on.slice(0, on.indexOf('.') < 0 ? on.length : on.indexOf('.'))
  const inSource = new Set(ids)
  return part.dto.operations.filter(
    (o) =>
      !inSource.has(o.id) &&
      o.featureId === undefined &&
      !nested.has(o.id) &&
      o.kind !== 'facing' &&
      (o.on === feature.on || inSource.has(owner(o.on ?? 'stock.top'))),
  )
}

export function ClonesInspector({
  part,
  feature,
  warnings,
}: {
  part: DesignPart
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const { bridge } = useShell()
  const [, select] = useDesignSelection()
  const cancelGesture = useCancelGesture()
  const toggle = useSkipToggle(part)
  const port = useRegion2d()
  const mirror = useMirrorContext(part, feature.on, feature.id)
  const [errors, setErrors] = useState<FieldError[]>([])
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  // a refused change over the limit: its rows' path, so the read-out says how far over
  const [attempt, setAttempt] = useState<ClonePathData | undefined>(undefined)
  const rows = rowArgsOf(feature)
  const data = featurePathData(part, feature.id, port)
  const shown = attempt ?? data
  const readout = shown === undefined ? undefined : readoutOf(shown)
  const source = clonesSourceOf(feature)
  const unit = findUnit(operationUnits(part), feature.id)
  const nested = unit?.kind === 'feature' ? unit.nested : []
  const owned = unit?.kind === 'feature' ? unit.ops : []
  const sourceIds = sourceIdsOf(source)
  const resolver = part.table?.resolver(sourceIndex(part, sourceIds), part.variables)
  const own = warnings.warnings.filter((w) => w.operation === feature.id)
  const ownedIds = new Set(owned.map((o) => o.id))
  const findings = warnings.warnings.filter((w) => ownedIds.has(w.operation))

  const update = async (args: Record<string, unknown>, path: string, gesture?: string) => {
    const r = await call(
      'design.clones.update',
      { partId: part.dto.id, featureId: feature.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    if (r.ok) {
      setErrors([])
      setSummary(undefined)
      setAttempt(undefined)
      return
    }
    const limit = r.error.issues.some((i) => i.rule === 'clonesLimit')
    if (limit && args['rows'] !== undefined) {
      const p = await bridge.call('design.clones.preview', {
        partId: part.dto.id,
        source,
        rows: args['rows'],
      })
      if (p.ok) {
        setAttempt(p.value as ClonePathData)
        setErrors([])
        setSummary(undefined)
        return
      }
    }
    setAttempt(undefined)
    const placed = placeErrors(mirrorRefusal(r.error, part), path)
    setErrors(placed.errors)
    setSummary(placed.summary)
  }

  // "Skip them" of dfm.cloneOutsideStock: every listed position skipped in one command
  const skipAll = (numbers: readonly number[]) => {
    if (data === undefined) return
    let next: RowArg[] = rows
    for (const n of numbers) if (!isSkipped(data, n)) next = toggleSkip(next, data, n)
    void update({ rows: next }, 'rows')
  }
  // Clones v2 (G9): plain operations, then holes, patterns and Clones on the face
  const addable = [
    ...addableToSource(
      part,
      feature,
      nested.flatMap(unitOperations).map((o) => o.id),
    ).map((o) => ({ id: o.id, label: o.name, feature: false })),
    ...addableFeatures(part, feature).map((x) => ({ id: x.id, label: x.name, feature: true })),
  ]

  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={feature.name}
        itemId={feature.id}
        actions={<ShowInPlan part={part} id={feature.id} />}
      />
      <div className={styles['fields']}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={designMessages.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <NameField
          label={m.inspector.name}
          name={feature.name}
          onCommit={(n) => void update({ name: n }, 'name')}
        />
        <DesignNote part={part.dto} id={feature.id} name={feature.name} />
        {/* DF135 C3: the same mark as the row menu's (cut-state.md#implementation-c3) */}
        <CutField part={part} id={feature.id} />
        <InspectorGroup title={c.source} info={c.tips.source}>
          <ul className={styles['cloneSources']} aria-label={c.sourceList}>
            {nested.map((n) => {
              const label = n.kind === 'operation' ? n.op.name : n.feature.name
              // a member Clones goes with its own source (G5); the last member stays
              const next = nested.length > 1 ? sourceWithout(source, n) : undefined
              return (
                <li key={n.id} className={styles['cloneSourceItem']}>
                  <button
                    type="button"
                    className={styles['inlineLink']}
                    onClick={() => select(n.id)}
                  >
                    {label}
                  </button>
                  <IconButton
                    label={c.removeFromSource(label)}
                    icon={<Icon name="close" />}
                    {...(next !== undefined
                      ? {}
                      : { 'aria-disabled': true, tooltip: c.removeLastSource })}
                    onClick={() =>
                      next !== undefined ? void update({ source: next }, 'source') : undefined
                    }
                  />
                </li>
              )
            })}
          </ul>
          <Menu
            label={c.addToSource}
            items={
              addable.length > 0
                ? addable.map((o) => ({
                    label: o.label,
                    onSelect: () =>
                      void update({ source: sourceWith(source, o.id, o.feature) }, 'source'),
                  }))
                : [{ label: c.noneToAdd, onSelect: () => {}, disabledReason: c.noneToAddHint }]
            }
          >
            <Button size="sm" icon={<Icon name="add" />}>
              {c.addToSource}
            </Button>
          </Menu>
          {errors
            .filter((e) => e.path.startsWith('source'))
            .map((e, i) => (
              <p key={i} className={styles['fieldError']}>
                {e.text}
              </p>
            ))}
        </InspectorGroup>
        <InspectorGroup title={c.rows} info={c.tips.rows} data-feature-field="rows">
          <ReadoutLine readout={readout} />
          {own.length > 0 ? (
            <WarningList
              labels={warningLabels}
              items={own.map((w) => {
                const view = warningView(w, part, undefined)
                const numbers = (w.params['numbers'] as number[] | undefined) ?? []
                // the same rows once more: the command places every copy anew, one undo step
                if (w.code === 'dfm.cloneMisplaced')
                  return {
                    ...view,
                    fix: { label: c.placeAgain, onApply: () => void update({ rows }, 'rows') },
                  }
                return w.code === 'dfm.cloneOutsideStock' && numbers.length > 0
                  ? { ...view, fix: { label: c.skipThem, onApply: () => skipAll(numbers) } }
                  : view
              })}
            />
          ) : null}
          <CloneRowList
            owner={feature.id}
            rows={rows}
            axes={axisNames(surfaceDirection(part.table, feature.on))}
            units={part.units}
            shapes={part.dto.shapes ?? []}
            resolver={resolver}
            data={data}
            errors={errors}
            over={readout?.over}
            step={newRowStep(rows, data)}
            lastAt={lastPosition(data)}
            onChange={(next, path, gesture) => void update({ rows: next }, path, gesture)}
            onCancelGesture={cancelGesture}
            onRestore={(n) => toggle(feature, n)}
            mirror={mirror}
          />
        </InspectorGroup>
        {findings.length > 0 ? (
          <InspectorGroup title={f.findings}>
            <WarningList
              labels={warningLabels}
              items={findings.map((w) => warningView(w, part, undefined, select))}
            />
          </InspectorGroup>
        ) : null}
      </div>
    </div>
  )
}

// ── instance ─────────────────────────────────────────────────────────────────────────────

export function CloneInstanceInspector({
  part,
  feature,
  n,
}: {
  part: DesignPart
  feature: FeatureDTO
  n: number
}): React.JSX.Element {
  const [, select] = useDesignSelection()
  const toggle = useSkipToggle(part)
  const cancelGesture = useCancelGesture()
  const reasonId = useId()
  const port = useRegion2d()
  const mirror = useMirrorContext(part, feature.on, feature.id)
  const data = featurePathData(part, feature.id, port)
  const at = data === undefined ? undefined : pointOf(data, n)
  const point = at === undefined ? undefined : data!.rows[at.row]!.points[at.point]!
  const skipped = point?.kind === 'skipped'
  // an on-line mirror image is not cut either (DF126, Q165): read like a duplicate
  const onLine = point?.kind === 'onLine'
  const duplicate = point?.kind === 'duplicate' || onLine
  const flips = point?.mirrored
  const unit = findUnit(operationUnits(part), feature.id)
  const nested = unit?.kind === 'feature' ? unit.nested : []
  // the source operations in design order (a feature source: its owned operations)
  const sourceOps: OperationDTO[] = nested.flatMap(unitOperations)
  const instanceOp = (src: OperationDTO) =>
    part.dto.operations.find((o) => o.id === `${instanceId(feature.id, n)}_${src.id}`)
  const units = part.units

  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={c.instanceTitle(n, feature.name)}
        itemId={instanceId(feature.id, n)}
        actions={<ShowInPlan part={part} id={feature.id} />}
      />
      <div className={styles['fields']}>
        <nav aria-label={f.breadcrumb}>
          <ol className={styles['breadcrumb']}>
            <li>
              <button type="button" className={styles['crumb']} onClick={() => select(feature.id)}>
                {feature.name}
              </button>
            </li>
            <li aria-hidden="true" className={styles['crumbSep']}>
              ›
            </li>
            <li>
              <button
                type="button"
                className={styles['crumb']}
                aria-current="page"
                onClick={() => select(instanceId(feature.id, n))}
              >
                {f.instance(n)}
              </button>
            </li>
          </ol>
        </nav>
        <dl className={styles['featureFacts']}>
          <div className={styles['featureFact']}>
            <dt>{c.position}</dt>
            <dd>
              {point === undefined
                ? '–'
                : c.at(positionText(point.at[0], units), positionText(point.at[1], units))}
            </dd>
          </div>
          {flips !== undefined ? (
            <div className={styles['featureFact']}>
              <dt>{mm.mirrored}</dt>
              <dd>
                {flips.u === true && flips.v === true
                  ? mm.halfTurn(mirror.labels.u, mirror.labels.v)
                  : mm.mirroredIn(flips.u === true ? mirror.labels.u : mirror.labels.v)}
              </dd>
            </div>
          ) : null}
        </dl>
        {/* RL10: state labels, their sentences behind the (i) */}
        {skipped ? (
          <LabelInfo
            className={styles['muted']}
            label={infoMessages.about(c.skipped)}
            info={designTip('clones', c.skippedHint)}
          >
            {c.skipped}
          </LabelInfo>
        ) : null}
        {onLine ? (
          <LabelInfo
            className={styles['muted']}
            label={infoMessages.about(c.onLine)}
            info={designTip('clones', c.onLineHint)}
          >
            {c.onLine}
          </LabelInfo>
        ) : duplicate ? (
          <LabelInfo
            className={styles['muted']}
            label={infoMessages.about(c.duplicate)}
            info={designTip('clones', c.duplicateHint)}
          >
            {c.duplicate}
          </LabelInfo>
        ) : null}
        {point !== undefined && !duplicate ? (
          <div className={styles['draftActions']}>
            <Button size="sm" onClick={() => toggle(feature, n)}>
              {skipped ? c.restore : c.skipThis}
            </Button>
          </div>
        ) : null}
        {!skipped && !duplicate ? (
          <ReadOnlyReason id={reasonId}>
            <span id={reasonId} className={styles['srOnly']}>
              {c.readOnly(feature.name)}
            </span>
            {sourceOps.map((src) => {
              const op = instanceOp(src)
              return (
                <InspectorGroup
                  key={src.id}
                  title={c.instanceGroup(src.name, n)}
                  collapsible
                  rememberKey="clone.sourceOperation"
                >
                  <p className={styles['ownedNoteText']}>
                    {c.cloneOf}{' '}
                    <button
                      type="button"
                      className={styles['inlineLink']}
                      onClick={() => select(src.id)}
                    >
                      {src.name}
                    </button>
                  </p>
                  <p className={styles['muted']}>{c.followsTool(src.name)}</p>
                  {op !== undefined ? (
                    <OperationFields
                      level={4}
                      ctx={{
                        part,
                        op,
                        units,
                        warnings: [],
                        errors: [],
                        readOnly: true,
                        pickable: false,
                        send: () => {},
                        cancelGesture,
                      }}
                    />
                  ) : null}
                </InspectorGroup>
              )
            })}
          </ReadOnlyReason>
        ) : null}
      </div>
    </div>
  )
}
