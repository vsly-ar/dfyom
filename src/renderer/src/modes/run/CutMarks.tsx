// Already-cut marks from Run (hardening DF135 C2): after a real run to the end of an unchanged
// program, the window that started it marks the run's finished design operations already cut
// (one `design.part.update { alreadyCut, cutByRun }`, a pending design change like a hand mark)
// and the run section says so with Undo; after a stop or an interruption, once no resume is
// pending, it offers the finished operations instead (ticked); DF226 RO6 (OQ8) adds the
// completed (stopped) ones of the run's record, not ticked, with their percentage. The virtual
// machine marks nothing. The pre-flight's offer to clear the marks for a new blank when its setup
// is cut in full (Q199). Hardening DF248: the automatic mark is the project's "Mark as cut after a
// run" (off by default: a batch cuts the same design on every blank); off, a run to the end offers
// its operations, ticked, with "Mark cut".
// Doc: docs/modes/cut-state.md#marking, #implementation-c2, #a-new-blank-q199,
// #mark-as-cut-after-a-run-df248, docs/modes/run-operations.md#implementation-ro6. Hardening DF930:
// a plan of several parts (stock and part PF6) marks each of its parts in one step
// (`design.cutMarks.update`), the notice naming the units as the plan does ("Pocket 1 · Lid").
// Doc: docs/plans/proposal-stock-and-part.md#run-marks-df930
import { useEffect, useId, useState } from 'react'
import { cutSkins } from '../../../../core/design/already-cut'
import { unitOfOperation } from '../../../../core/design/disabled'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { marksCutAfterRun, type ProjectDoc } from '../../../../core/project/document'
import {
  runCutMarks,
  runMarkUndo,
  runMarkUpdate,
  runMarkUpdates,
} from '../../../../core/run/cut-marks'
import { planPartIds } from '../../../../core/plan/plan-parts'
import { markedCutUnits } from '../../../../core/run/piece'
import { planMessages } from '../../messages/plan'
import { runMessages, runTip } from '../../messages/run'
import { useCall } from '../../shell/hooks'
import { Button, Checkbox, Icon, LabelInfo } from '../../ui'
import { itemName } from '../design/model'
import { useRun, useRunStore, type CutMarksState } from './run-store'
import styles from './Run.module.css'

const m = runMessages.cutMarks

/** The run section's design part of `planId`, as the design is now. */
function livePart(doc: ProjectDoc | undefined, planId: string | undefined): PartDTO | undefined {
  const plan = planId === undefined ? undefined : doc?.plans[planId]
  return plan === undefined ? undefined : doc?.parts[plan.design.part.id]
}

/**
 * Decides once per ended run what to do with its marks, and marks a real `done` run's operations
 * when this window started it (real runs start in a window only, so one window marks). Mounted
 * with the run dialogs, in every mode.
 */
export function useRunCutMarks(doc: ProjectDoc | undefined): void {
  const store = useRunStore()
  const call = useCall()
  const lastRun = useRun((s) => s.status.lastRun)
  const running = useRun((s) => s.status.job !== undefined)
  const startedHere = useRun((s) => s.startedHere)
  const state = useRun((s) => s.cutMarks)
  // DF226 RO6: the run's operation record (its completed (stopped) operations are offered)
  const record = useRun((s) => s.status.operationRecord)
  useEffect(() => {
    if (running || lastRun === undefined || doc === undefined) return
    // DF1652: "The machine lost power" takes back what an offer still on screen counted on
    const claimed =
      (lastRun.finished?.length ?? 0) +
      (record?.operations.filter((e) => e.status === 'completedStopped').length ?? 0)
    const takenBack = state?.kind === 'offer' && claimed < state.claimed
    // decided once; a pending resume is decided again once it is gone (Dismiss)
    if (state?.jobId === lastRun.jobId && state.kind !== 'waiting' && !takenBack) return
    const plan = lastRun.planId === undefined ? undefined : doc.plans[lastRun.planId]
    const live = livePart(doc, lastRun.planId)
    // DF248: the project's setting decides whether a run to the end marks by itself
    const r = runCutMarks(lastRun, plan, live, record, marksCutAfterRun(doc), doc.parts)
    const jobId = lastRun.jobId
    if (r.kind === 'none') {
      const kind =
        r.reason === 'resumePending'
          ? 'waiting'
          : r.reason === 'changed' && lastRun.real === true
            ? 'changed'
            : 'none'
      if (state?.jobId !== jobId || state.kind !== kind)
        store.getState().setCutMarks({ jobId, kind })
      return
    }
    if (r.kind === 'offer' || live === undefined) {
      store.getState().setCutMarks({
        jobId,
        kind: 'offer',
        partId: live?.id ?? '',
        planId: r.planId,
        units: r.units,
        claimed,
        ...(r.kind === 'offer' && r.partial !== undefined ? { partial: r.partial } : {}),
        ...(r.skins === undefined ? {} : { skins: r.skins }),
        ...(r.kind === 'offer' && r.done === true ? { done: true as const } : {}),
      })
      return
    }
    // automatic only in the window that started the run (others say nothing)
    if (startedHere !== jobId) {
      store.getState().setCutMarks({ jobId, kind: 'none' })
      return
    }
    // DF930: a plan of several parts marks each part, one step
    if (plan?.design.parts !== undefined) {
      const { marks, recut } = runMarkUpdates(plan, doc.parts, r.units, r.skins)
      store.getState().setCutMarks({
        jobId,
        kind: 'marked',
        partId: live.id,
        planId: r.planId,
        units: r.units,
        ...(recut.length === 0 ? {} : { recut }),
        ...(r.skins === undefined ? {} : { skins: r.skins }),
      })
      if (marks.length === 0) return
      void call('design.cutMarks.update', { marks, cutByRun: r.planId }).then((reply) => {
        if (!reply.ok) store.getState().setCutMarks({ jobId, kind: 'none' })
      })
      return
    }
    const update = runMarkUpdate(live, r.units, r.skins)
    store.getState().setCutMarks({
      jobId,
      kind: 'marked',
      partId: live.id,
      units: r.units,
      ...(update.recut === undefined ? {} : { recut: update.recut }),
      ...(r.skins === undefined ? {} : { skins: r.skins }),
    })
    void call('design.part.update', {
      partId: live.id,
      ...update,
      cutByRun: r.planId,
    }).then((reply) => {
      if (!reply.ok) store.getState().setCutMarks({ jobId, kind: 'none' })
    })
  }, [call, doc, lastRun, record, running, startedHere, state, store])
}

/**
 * Names of `units` in `part`, for the notice; a unit with an onion skin the run left standing
 * (none of `skins`) says so (docs/modes/onion-skin.md#run).
 */
function names(
  part: PartDTO | undefined,
  units: readonly string[],
  skins: readonly string[] = [],
): string[] {
  if (part === undefined) return [...units]
  const standing = new Set(
    part.operations
      .filter((o) => o.kind === 'profile' && o.skin !== undefined && !skins.includes(o.id))
      .map((o) => unitOfOperation(part, o.id)),
  )
  return units.map((id) => (standing.has(id) ? m.toSkin(itemName(part, id)) : itemName(part, id)))
}

/** The run section's notice of the last run's marks (none while a run streams). */
export function CutMarksNote({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element | null {
  const state = useRun((s) => s.cutMarks)
  const running = useRun((s) => s.status.job !== undefined)
  const lastJob = useRun((s) => s.status.lastRun?.jobId)
  if (running || state === undefined || state.jobId !== lastJob) return null
  return (
    <CutMarksView
      key={state.jobId}
      state={state}
      part={partOf(doc, state)}
      several={severalOf(doc, state)}
    />
  )
}

/** DF930: the plan of several parts the marks are of, with the design's parts now. */
interface SeveralParts {
  readonly plan: PlanDTO
  readonly parts: Readonly<Record<string, PartDTO | undefined>>
}

function severalOf(doc: ProjectDoc | undefined, state: CutMarksState): SeveralParts | undefined {
  const planId = 'planId' in state ? state.planId : undefined
  const plan = planId === undefined ? undefined : doc?.plans[planId]
  return plan?.design.parts === undefined || doc === undefined
    ? undefined
    : { plan, parts: doc.parts }
}

function partOf(doc: ProjectDoc | undefined, state: CutMarksState): PartDTO | undefined {
  return 'partId' in state ? doc?.parts[state.partId] : undefined
}

/** The notice itself (exported for the component test). */
export function CutMarksView({
  state,
  part,
  several,
}: {
  state: CutMarksState
  part: PartDTO | undefined
  /** DF930: a plan of several parts: its units are the merged part's, each part marked. */
  several?: SeveralParts | undefined
}): React.JSX.Element | null {
  const store = useRunStore()
  const call = useCall()
  const listId = useId()
  // the offer's ticks (DF226 RO6, OQ8): the finished units ticked, the completed (stopped) not
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(state.kind === 'offer' ? state.units : []),
  )
  if (state.kind === 'changed')
    return (
      <div className={styles['notice']} role="status" aria-label={m.region}>
        <Icon name="info" />
        <div>
          <LabelInfo
            label={runMessages.about(m.region)}
            info={runTip('cutMarks', m.changedHint)}
            className={styles['why']}
          >
            {m.changed}
          </LabelInfo>
        </div>
      </div>
    )
  if (state.kind !== 'marked' && state.kind !== 'offer') return null
  // DF930: the merged part names its units with their part
  const named = several === undefined ? part : several.plan.design.part
  const list = names(named, state.units, state.skins)
  // C4: Undo takes back the ids the run added; a recut unit keeps its new mark (without any it
  // would be cut in full again), Design's Undo takes that back
  const recut = state.kind === 'marked' ? (state.recut ?? []) : []
  const without = (part?.alreadyCut ?? []).filter(
    (id) => !state.units.includes(id) || recut.includes(id),
  )
  if (state.kind === 'marked')
    return (
      <div className={styles['notice']} role="status" aria-label={m.region}>
        <Icon name={state.undone === true ? 'info' : 'success'} />
        <div>
          {/* DF228: a label, the sentence behind its (i) */}
          <LabelInfo
            label={runMessages.about(m.region)}
            info={runTip(
              'cutMarks',
              state.undone === true ? m.undoneHint : m.markedHint(state.units.length),
            )}
            className={styles['why']}
          >
            {state.undone === true ? m.undone : m.marked(state.units.length)}
          </LabelInfo>
          {state.undone === true ? null : (
            <>
              <p className={styles['hint']}>{list.join(', ')}</p>
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={part === undefined}
                  onClick={() => {
                    if (part === undefined) return
                    const skins = state.skins ?? []
                    if (several !== undefined) {
                      const marks = runMarkUndo(
                        several.plan,
                        several.parts,
                        state.units,
                        recut,
                        skins,
                      )
                      if (marks.length > 0) void call('design.cutMarks.update', { marks })
                      store.getState().setCutMarks({ ...state, undone: true })
                      return
                    }
                    void call('design.part.update', {
                      partId: part.id,
                      alreadyCut: without,
                      ...(skins.length === 0
                        ? {}
                        : { skinsCut: cutSkins(part).filter((d) => !skins.includes(d)) }),
                    })
                    store.getState().setCutMarks({ ...state, undone: true })
                  }}
                >
                  {m.undo}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    )
  const partial = state.partial ?? []
  const partialNames = names(
    named,
    partial.map((u) => u.unit),
    state.skins,
  )
  const items = [
    ...state.units.map((unit, i) => ({ unit, name: list[i]!, share: undefined })),
    ...partial.map((u, i) => ({ unit: u.unit, name: partialNames[i]!, share: u.progress })),
  ]
  const chosen = items.map((it) => it.unit).filter((u) => ticked.has(u))
  const done = state.done === true
  const info = done
    ? m.doneHint
    : partial.length === 0
      ? `${m.offerQuestionHint(state.units.length)} ${m.offerHint}`
      : `${m.offerTickedHint} ${m.partialHint}`
  return (
    <div className={styles['notice']} role="group" aria-label={m.region}>
      <Icon name="info" />
      <div>
        <LabelInfo
          label={runMessages.about(m.region)}
          info={runTip('cutMarks', info)}
          className={styles['why']}
        >
          {done
            ? m.doneOffer(state.units.length)
            : state.units.length > 0
              ? m.offer(state.units.length)
              : m.offerPartial(partial.length)}
        </LabelInfo>
        <ul className={styles['cutChecks']}>
          {items.map((it, i) => (
            <li key={it.unit}>
              <Checkbox
                label={it.name}
                checked={ticked.has(it.unit)}
                onCheckedChange={(on) =>
                  setTicked((was) => {
                    const next = new Set(was)
                    if (on === true) next.add(it.unit)
                    else next.delete(it.unit)
                    return next
                  })
                }
                {...(it.share === undefined ? {} : { 'aria-describedby': `${listId}-${i}` })}
              />
              {it.share === undefined ? null : (
                <span id={`${listId}-${i}`} className={styles['cutShare']}>
                  {m.partial(it.share)}
                </span>
              )}
            </li>
          ))}
        </ul>
        <div className={styles['cutActions']}>
          <Button
            size="sm"
            variant="primary"
            icon={<Icon name="check" />}
            disabled={part === undefined || chosen.length === 0}
            onClick={() => {
              if (part === undefined || chosen.length === 0) return
              if (several !== undefined) {
                const { marks, recut: again } = runMarkUpdates(
                  several.plan,
                  several.parts,
                  chosen,
                  state.skins,
                )
                if (marks.length > 0)
                  void call('design.cutMarks.update', { marks, cutByRun: state.planId })
                store.getState().setCutMarks({
                  jobId: state.jobId,
                  kind: 'marked',
                  partId: part.id,
                  planId: state.planId,
                  units: chosen,
                  ...(again.length === 0 ? {} : { recut: again }),
                  ...(state.skins === undefined ? {} : { skins: state.skins }),
                })
                return
              }
              const update = runMarkUpdate(part, chosen, state.skins)
              void call('design.part.update', {
                partId: part.id,
                ...update,
                cutByRun: state.planId,
              })
              store.getState().setCutMarks({
                jobId: state.jobId,
                kind: 'marked',
                partId: part.id,
                units: chosen,
                ...(update.recut === undefined ? {} : { recut: update.recut }),
                ...(state.skins === undefined ? {} : { skins: state.skins }),
              })
            }}
          >
            {done ? m.markCut : m.mark}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => store.getState().setCutMarks({ jobId: state.jobId, kind: 'closed' })}
          >
            {m.notNow}
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * Q199 (cut-state.md#a-new-blank-q199): the pre-flight's offer when every operation of the setup
 * is already cut (the plan's design copy). Clear marks clears the part's marks in Design (one undo
 * step); a draft plan then follows at once (`project.apply`), a plan that is not a draft keeps
 * its copy (a snapshot) until it is rebuilt in Plan, and says so.
 */
export function AllCutOffer({
  doc,
  plan,
  setupName,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  setupName: string
}): React.JSX.Element {
  return (
    <div className={styles['notice']} role="group" aria-label={m.region}>
      <Icon name="info" />
      <div>
        <p className={styles['why']}>{runMessages.preflight.allCut(setupName)}</p>
        <ClearMarks doc={doc} plan={plan} />
      </div>
    </div>
  )
}

/** Clear marks, with what a plan that keeps its copy of them needs then. */
function ClearMarks({ doc, plan }: { doc: ProjectDoc; plan: PlanDTO }): React.JSX.Element {
  const call = useCall()
  const marked = planPartIds(plan).filter((id) => (doc.parts[id]?.alreadyCut?.length ?? 0) > 0)
  const draft = plan.status === 'draft'
  const p = runMessages.preflight
  const clear = async () => {
    const [partId] = marked
    if (partId !== undefined) {
      const r =
        marked.length === 1
          ? await call('design.part.update', { partId, alreadyCut: [] })
          : await call('design.cutMarks.update', {
              marks: marked.map((id) => ({ partId: id, alreadyCut: [] })),
            })
      if (!r.ok) return
    }
    if (draft) await call('project.apply', {})
  }
  return (
    <>
      {draft ? null : (
        <p className={styles['hint']}>
          {marked.length > 0
            ? p.allCutSnapshot(plan.name, planMessages.statuses[plan.status])
            : p.allCutCleared(plan.name)}
        </p>
      )}
      {draft || marked.length > 0 ? (
        <div className={styles['cutActions']}>
          <Button size="sm" icon={<Icon name="undo" />} onClick={() => void clear()}>
            {p.clearMarks}
          </Button>
        </div>
      ) : null}
    </>
  )
}

/** What a start leaves out on the design's marks, and whether it was said to be cut. */
export interface MarkedCut {
  readonly names: string
  readonly told: boolean
  /** Why Start waits: nobody said it yet. */
  readonly gate: string | null
}

/**
 * UXR2: asked at each opening of a start dialog, never remembered: marks left from the last piece
 * look the same as a blank that came prepared. The operator's "Everything before this start is
 * cut" says it too. `asks`: false for an air pass, and a setup with nothing left to cut.
 */
export function useMarkedCut(
  plan: PlanDTO | undefined,
  setupId: string | undefined,
  asks: boolean,
): MarkedCut {
  const said = useRun((s) => s.markedCut)
  const all = useRun((s) => s.piece === 'cut')
  const names =
    !asks || plan === undefined || setupId === undefined
      ? ''
      : markedCutUnits(plan, setupId).join(' · ')
  const told = names === '' || all || said === names
  return { names, told, gate: told ? null : runMessages.preflight.markedCut.gate }
}

/** The operations marked as cut in Design by name, with the question and Clear marks. */
export function MarkedCutCheck({
  marked,
  doc,
  plan,
}: {
  marked: MarkedCut
  doc: ProjectDoc
  plan: PlanDTO
}): React.JSX.Element | null {
  const store = useRunStore()
  const p = runMessages.preflight.markedCut
  if (marked.names === '') return null
  return (
    <div
      className={styles['notice']}
      data-tone="warning"
      role="group"
      aria-label={p.title}
      data-marked-cut=""
    >
      <Icon name="warning" />
      <div>
        <LabelInfo label={runMessages.about(p.title)} info={runTip('cutMarks', p.hint)}>
          <strong>{p.title}</strong>
        </LabelInfo>
        <p className={styles['why']}>{marked.names}</p>
        <Checkbox
          label={p.tick}
          checked={marked.told}
          onCheckedChange={(c) =>
            store.getState().setMarkedCut(c === true ? marked.names : undefined)
          }
        />
        <ClearMarks doc={doc} plan={plan} />
      </div>
    </div>
  )
}
