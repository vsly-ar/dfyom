// "Recreate operations…" (v0.6 IM9, the list deferred from IM8): reads the reference from both
// faces (`design.reference.find { kind: 'operations' }`), lists the suggested operations in cut
// order as checkbox rows (operation, face, depth, the shape's minimum inside radius) and the
// findings (round-over, sloped walls, notch, undercuts) as notes in their own group, with the
// warning token and no checkbox. A row that builds on another (an edge chamfer on the outline) is
// only offered with it. Hardening DF591 (UX audit 3 H3): the checked rows are previewed on the
// part as a live gesture (`useRecreatePreview`: sent as an agent is told to, `recreateOperations`;
// cancelled and sent again when the rows change, cancelled on Close) and their findings listed;
// "Add n operations" keeps the gesture as the one undo step. Hardening DF546 (UX audit 3 H3, M9):
// once added, the dialog is done: Compare is on, the list gives way to the count, the findings of
// the added operations and, with an empty library, "Add starter tools"; the one button left is
// Done. The findings are live (DF592): the geometry ones join once the evaluation is done.
// A row that would cut into the model itself (`overcut`) starts unchecked, with the volume it would
// take (UXD-01).
// Doc: docs/modes/import.md#ui, docs/conventions/ui.md#import-files-v06-im9
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DfmWarning } from '../../../../core/geometry/model'
import { isBar } from '../../../../core/geometry/stock-shape'
import { starterTools } from '../../../../core/library/starter-tools'
import { fieldWords } from '../../../../core/design/issue-text'
import type { Finding, RecognisedOperation } from '../../../../core/design/reference-operations'
import { centredFit, extentOfBox } from '../../../../core/design/model-stock'
import type { Box } from '../../../../core/design/stl'
import type { ReferenceDTO } from '../../../../core/design/reference.dto'
import { recreateOperations, rowNeeds } from '../../../../core/design/reference-suggest'
import { AppError, type AppErrorData } from '../../../../shared/errors/app-error'
import { Err, Ok } from '../../../../shared/result'
import { designTip } from '../../messages/design-help'
import { dfmMessages } from '../../messages/dfm'
import { importMessages } from '../../messages/import'
import { recreateMessages as d } from '../../messages/recreate'
import { useCancelGesture } from '../../shell/hooks'
import { usePartEvaluation, useReplica, useShell, useUi } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  Dialog,
  ErrorMessage,
  Icon,
  LabelInfo,
  newGestureId,
  WarningList,
} from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import styles from './ImportReportDialog.module.css'
import { designWarningViews, useSuggestedFixes, warningLabels } from './design-warnings'
import { Doubt } from './Doubt'
import { designPart, type DesignPart } from './model'
import { useFlatEndMills } from './PatternPresetsDialog'
import { COMPARE_THRESHOLD_MM } from './reference-compare-state'
import { importFrame, referenceBox, stockSizeOf } from './reference-view'
import { sizeStockToModel } from './size-stock'
import { useCommand } from './useDesign'

const t = importMessages.recreate
const { doubts } = importMessages.model

/** `design.reference.find { kind: 'operations' }`'s answer (reference-commands.ts). */
export interface Recognised {
  readonly operations: readonly RecognisedOperation[]
  readonly findings: readonly Finding[]
  /** DF1610: the model sticks out of the stock by this much, mm; the rows it lost by that. */
  readonly outside?: {
    readonly by: { readonly x: number; readonly y: number; readonly z: number }
    readonly leftOut: readonly Pick<RecognisedOperation, 'role' | 'face' | 'depth'>[]
  }
  /** DF1615: the unit it is more likely in, the turn (deg) that lays it flat. */
  readonly misread?: {
    readonly sourceUnit?: 'mm' | 'inch'
    readonly rotation?: { readonly x: number; readonly y: number; readonly z: number }
  }
  readonly coverage?: { readonly removedVolume: number; readonly recognisedVolume: number }
}

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly error: AppErrorData }
  | { readonly kind: 'ready'; readonly found: Recognised }

/** Quiet time after a checkbox change before the preview is sent again (ui.md § Import files). */
export const PREVIEW_DELAY_MS = 300

/** Whether the part's stock is as high as the model on it: the model gave it its thickness. */
function sizedToModel(part: DesignPart, ref: ReferenceDTO | undefined): boolean {
  const box = ref === undefined ? undefined : referenceBox(ref)
  const stock = stockSizeOf(part)
  return (
    box !== undefined &&
    stock !== undefined &&
    Math.abs(extentOfBox(box).z - stock.thickness) < SAME_HEIGHT_MM
  )
}
const SAME_HEIGHT_MM = 1e-3

/** `checked` without the rows whose needed rows are unchecked (repeated: chains). */
export function consistent(
  rows: readonly RecognisedOperation[],
  checked: ReadonlySet<number>,
): Set<number> {
  const out = new Set(checked)
  let changed = true
  while (changed) {
    changed = false
    for (const i of [...out])
      if (waitsFor(rows, i, out).length > 0) {
        out.delete(i)
        changed = true
      }
  }
  return out
}

/** A changed operation others build on: the user changes it by hand (DF1612). */
const byHand = (o: RecognisedOperation) =>
  o.existing?.status === 'changed' && o.existing.replace === undefined

/**
 * The rows checked at the start: all but those that would cut into the model (UXD-01) and those
 * the part has already (DF1612).
 */
const suggested = (rows: readonly RecognisedOperation[]): Set<number> =>
  new Set(
    [...rows.keys()].filter(
      (i) =>
        rows[i]!.overcut === undefined && rows[i]!.existing?.status !== 'same' && !byHand(rows[i]!),
    ),
  )

/** The rows a row waits for: those it builds on that are neither chosen nor on the part. */
const waitsFor = (
  rows: readonly RecognisedOperation[],
  i: number,
  chosen: ReadonlySet<number>,
): number[] => rowNeeds(rows[i]!).filter((n) => !chosen.has(n) && rows[n]?.existing === undefined)

/** The preview's state as the dialog shows it. */
export type PreviewState =
  | { readonly kind: 'off' }
  | { readonly kind: 'running' }
  | { readonly kind: 'shown'; readonly key: string; readonly n: number }
  | {
      readonly kind: 'failed'
      readonly key: string
      readonly row: number
      readonly error: AppErrorData
    }
  /** A cancel found another commit on top: the preview stays on the part. */
  | { readonly kind: 'kept' }

/** The refused row and why: "1 · Outline profile: tab thickness must be less than …" (UXD-02). */
function refusedText(
  rows: readonly RecognisedOperation[],
  { row, error }: { readonly row: number; readonly error: AppErrorData },
): string {
  const role = rows[row]?.role
  if (role === undefined) return t.previewFailed
  const issue = error.issues?.[0]
  const path = issue?.path[0] === 'operations' ? issue.path.slice(2) : (issue?.path ?? [])
  return t.rowRefused(
    `${row + 1} · ${t.roles[role] ?? role}`,
    issue === undefined ? undefined : `${fieldWords(path)} ${issue.message}`.trim(),
  )
}

const keyOf = (chosen: ReadonlySet<number>) => [...chosen].sort((a, b) => a - b).join(',')

/**
 * Hardening DF591: the checked rows on the part as one live gesture. `want(chosen)` sends them
 * (after cancelling what is shown), runs one at a time and skips a superseded set; `keep()` ends
 * the preview with the set on the part (Add); unmounting otherwise cancels it (Close, Escape).
 */
function useRecreatePreview(rows: readonly RecognisedOperation[], partId: string) {
  const call = useCommand()
  const cancelGesture = useCancelGesture()
  const [state, setState] = useState<PreviewState>({ kind: 'off' })
  const queue = useRef<Promise<void>>(Promise.resolve())
  const live = useRef<{ gesture: string; key: string } | undefined>(undefined)
  const wanted = useRef<string | undefined>(undefined)
  const stuck = useRef(false)
  const kept = useRef(false)
  const gone = useRef(false)
  const latest = useRef({ rows, partId, call, cancelGesture })
  useEffect(() => {
    latest.current = { rows, partId, call, cancelGesture }
  })

  /** Takes the shown set off the part; false when another commit came after it. */
  const takeOff = useCallback(async (): Promise<boolean> => {
    const shown = live.current
    if (shown === undefined) return true
    live.current = undefined
    if (await latest.current.cancelGesture(shown.gesture)) return true
    stuck.current = true
    return false
  }, [])

  const want = useCallback(
    (chosen: ReadonlySet<number>): Promise<void> => {
      const key = keyOf(chosen)
      wanted.current = key
      const job = queue.current.then(async () => {
        if (gone.current || kept.current || stuck.current) return
        if (wanted.current !== key || live.current?.key === key) return
        if (!(await takeOff())) return setState({ kind: 'kept' })
        if (chosen.size === 0) return setState({ kind: 'off' })
        setState({ kind: 'running' })
        const { rows: all, partId: part, call: send } = latest.current
        const gesture = newGestureId()
        let row = 0
        let landed = false
        const r = await recreateOperations(
          all,
          chosen,
          part,
          async (command, args) => {
            const reply = await send(command, args, { gesture })
            landed ||= reply.ok
            return reply.ok ? Ok(reply.value) : Err(AppError.fromJSON(reply.error))
          },
          (i) => (row = i),
        )
        // refused at once: nothing to take off (an undo of nothing reads as "kept")
        if (landed) live.current = { gesture, key }
        if (r.isOk()) return setState({ kind: 'shown', key, n: r.unwrap() })
        // all or nothing: what was sent before the refusal goes again
        if (!(await takeOff())) return setState({ kind: 'kept' })
        setState({ kind: 'failed', key, row, error: r.unwrapErr().toJSON() })
      })
      queue.current = job
      return job
    },
    [takeOff],
  )

  /** Add: the set on the part stays (sent first when it is not); its count, or undefined. */
  const keep = useCallback(
    async (chosen: ReadonlySet<number>): Promise<number | undefined> => {
      await want(chosen)
      if (stuck.current || live.current?.key !== keyOf(chosen)) return undefined
      kept.current = true
      return [...chosen].length
    },
    [want],
  )

  // Close, Escape or the dialog going away for another reason: the preview comes off the part
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      queue.current = queue.current.then(async () => {
        if (!kept.current) await takeOff()
      })
    }
  }, [takeOff])

  return { state, want, keep }
}

export function RecreateOperationsDialog({
  partId,
  referenceId,
  name,
  onClose,
  initial,
}: {
  partId: string
  referenceId: string
  /** The reference's name (the title). */
  name: string
  onClose: () => void
  /** Tests and the gallery: the answer instead of reading it. */
  initial?: Recognised
}): React.JSX.Element {
  const { bridge } = useShell()
  const [read, setRead] = useState<Read>(
    initial === undefined ? { kind: 'reading' } : { kind: 'ready', found: initial },
  )
  const [checked, setChecked] = useState<ReadonlySet<number>>(() =>
    initial === undefined ? new Set() : suggested(initial.operations),
  )
  const [added, setAdded] = useState<
    { readonly n: number; readonly replaced: number } | 'adding' | undefined
  >(undefined)
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const setCompare = useUi((s) => s.setReferenceCompare)
  const call = useCommand()
  const mills = useFlatEndMills()
  const focus = useUi((s) => s.focusViewport)
  // the part's operations before the preview: the findings of the others are the suggestions'
  const [before] = useState(
    () =>
      new Set(
        (doc === undefined ? undefined : designPart(doc, partId))?.dto.operations.map((o) => o.id),
      ),
  )
  // DF1615: read again once the unit or the turn is set right
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (initial !== undefined && again === 0) return
    let live = true
    void bridge
      .call('design.reference.find', { partId, referenceId, kind: 'operations' })
      .then((r) => {
        if (!live) return
        if (!r.ok) return setRead({ kind: 'failed', error: r.error })
        const found = r.value as Recognised
        setRead({ kind: 'ready', found })
        setChecked(suggested(found.operations))
      })
    return () => {
      live = false
    }
  }, [bridge, partId, referenceId, initial, again])

  const rows = read.kind === 'ready' ? read.found.operations : []
  const chosen = consistent(rows, checked)
  const old = [...chosen].flatMap((i) => rows[i]!.existing ?? [])
  const replaced = old.length
  // what a chosen row changes in place counts as its own: its findings are the suggestions'
  const ownKey = ((doc === undefined ? undefined : designPart(doc, partId))?.dto.operations ?? [])
    .filter((o) =>
      old.some(
        (e) =>
          e.operationId === o.id ||
          (o.featureId !== undefined && [e.featureId, e.clonesId].includes(o.featureId)),
      ),
    )
    .map((o) => o.id)
    .join(',')
  const others = useMemo(() => {
    const own = new Set(ownKey.split(','))
    return new Set([...before].filter((id) => !own.has(id)))
  }, [before, ownKey])
  const cutsInto = rows.some((o) => o.overcut !== undefined)
  const chosenKey = keyOf(chosen)
  const preview = useRecreatePreview(rows, partId)
  const { want } = preview
  // the first set at once, a changed one after a quiet moment
  const first = useRef(true)
  useEffect(() => {
    if (read.kind !== 'ready' || added !== undefined) return
    const set = new Set(chosenKey === '' ? [] : chosenKey.split(',').map(Number))
    const delay = first.current ? 0 : PREVIEW_DELAY_MS
    first.current = false
    const timer = setTimeout(() => void want(set), delay)
    return () => clearTimeout(timer)
  }, [read.kind, chosenKey, want, added])

  /**
   * DF1615: sets the unit or the turn right and reads the model again. The preview comes off
   * first; an empty part's stock follows the model (reference-model.md § Stock to model).
   */
  const correct = async (change: { sourceUnit: 'mm' | 'inch' } | { rotation: object }) => {
    // the rows and what is checked go together
    setRead({ kind: 'reading' })
    setChecked(new Set())
    await want(new Set())
    const gesture = newGestureId()
    const r = await call(
      'design.reference.update',
      {
        partId,
        referenceId,
        ...('rotation' in change
          ? {
              rotation: Object.fromEntries(
                Object.entries(change.rotation).map(([k, v]) => [k, `${v}°`]),
              ),
            }
          : change),
        fit: { anchor: { u: 'centre', v: 'centre' } },
      },
      { gesture },
    )
    if (!r.ok) return setRead({ kind: 'failed', error: r.error })
    const part = doc === undefined ? undefined : designPart(doc, partId)
    const stock = part === undefined ? undefined : stockSizeOf(part)
    const { placed } = r.value as { placed?: Box }
    if (part !== undefined && stock !== undefined && placed !== undefined && before.size === 0) {
      const e = extentOfBox(placed)
      if (
        !isBar(stock) &&
        (!centredFit(e, stock).fits || sizedToModel(part, doc?.references[referenceId]))
      ) {
        const s = await sizeStockToModel(
          call,
          {
            partId,
            referenceId,
            units: part.units,
            placed,
            mill: mills[0]?.diameter,
            thickness: 0,
          },
          gesture,
        )
        if (!s.ok) return setRead({ kind: 'failed', error: s.error })
        const frame = importFrame(undefined, (s.value as { placed?: Box }).placed)
        if (frame !== undefined) focus(frame)
      }
    }
    setAgain((n) => n + 1)
  }

  const add = async () => {
    setAdded('adding')
    const n = await preview.keep(chosen)
    if (n === undefined) return setAdded(undefined)
    // DF546: Compare shows what is left; the new operations' findings stay in view
    setCompare({ partId, referenceId, threshold: COMPARE_THRESHOLD_MM })
    setAdded({ n, replaced })
  }
  const toggle = (i: number, on: boolean) =>
    setChecked((s) => {
      const n = new Set(s)
      if (on) n.add(i)
      else n.delete(i)
      return n
    })

  const p = preview.state
  const done = typeof added === 'object'
  const kept = p.kind === 'kept'
  const failed = p.kind === 'failed' && p.key === chosenKey
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={t.title(name)}
      description={t.description}
      about={{ label: t.about, more: { article: 'import', anchor: 'models' } }}
      size="lg"
      // DF591: the part beside the dialog shows the preview
      placement="end"
      footer={
        done ? (
          <Button variant="primary" icon={<Icon name="check" />} onClick={onClose}>
            {d.done}
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>{t.close}</Button>
            {read.kind === 'ready' && rows.length > 0 && !kept ? (
              <Button
                variant="primary"
                icon={<Icon name="add" />}
                disabled={added === 'adding' || chosen.size === 0 || failed}
                onClick={() => void add()}
              >
                {added === 'adding' ? t.adding : t.add(chosen.size, replaced)}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {done ? (
        <Added
          n={added.n}
          replaced={added.replaced}
          partId={partId}
          before={others}
          units={doc?.unitSystem ?? 'mm'}
          leftOver={read.kind === 'ready' ? read.found.findings : []}
        />
      ) : read.kind === 'reading' ? (
        <p className={styles['note']} role="status">
          {t.reading}
        </p>
      ) : read.kind === 'failed' ? (
        <ErrorMessage error={read.error} message={t.failed} />
      ) : (
        <>
          {read.found.misread?.sourceUnit === undefined ? null : (
            <Doubt
              doubt={doubts.unit(read.found.misread.sourceUnit === 'inch' ? 'mm' : 'inch')}
              disabled={added !== undefined || kept}
              onFix={() => void correct({ sourceUnit: read.found.misread!.sourceUnit! })}
            />
          )}
          {read.found.misread?.rotation === undefined ? null : (
            <Doubt
              doubt={doubts.stands}
              disabled={added !== undefined || kept}
              onFix={() => void correct({ rotation: read.found.misread!.rotation! })}
            />
          )}
          <section aria-label={t.operations}>
            <h3 className={styles['heading']}>{t.operations}</h3>
            {rows.length === 0 ? (
              <p className={styles['note']}>{t.none}</p>
            ) : (
              <table className={styles['layerTable']}>
                <thead>
                  <tr>
                    <th scope="col">{t.columns.operation}</th>
                    <th scope="col">{t.columns.face}</th>
                    <th scope="col">{t.columns.depth}</th>
                    <th scope="col">{t.columns.radius}</th>
                    {cutsInto ? (
                      <th scope="col">
                        <LabelInfo
                          as="span"
                          label={t.columns.overcut}
                          info={designTip('import', t.overcutHint)}
                        >
                          {t.columns.overcut}
                        </LabelInfo>
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o, i) => {
                    const missing = waitsFor(rows, i, chosen)
                    const existing = o.existing
                    const label = `${i + 1} · ${t.roles[o.role] ?? o.role}`
                    return (
                      <tr key={i}>
                        <td>
                          <Checkbox
                            id={`recreate-row-${i}`}
                            label={label}
                            checked={chosen.has(i)}
                            disabled={
                              added !== undefined ||
                              kept ||
                              missing.length > 0 ||
                              existing?.status === 'same' ||
                              byHand(o)
                            }
                            onCheckedChange={(c) => toggle(i, c === true)}
                          />
                          {missing.length > 0 ? (
                            <span className={styles['source']}> · {t.needs(missing[0]!)}</span>
                          ) : o.note !== undefined ? (
                            <span className={styles['source']}> · {o.note}</span>
                          ) : null}
                          {existing === undefined ? null : (
                            <LabelInfo
                              as="p"
                              className={styles['source']}
                              label={t.existing.label}
                              info={designTip(
                                'import',
                                byHand(o) ? t.existing.byHandHint : t.existing.hint,
                              )}
                            >
                              {existing.status === 'same'
                                ? t.existing.same(existing.name)
                                : byHand(o)
                                  ? t.existing.byHand(existing.name)
                                  : t.existing.changed(existing.name)}
                            </LabelInfo>
                          )}
                        </td>
                        <td>{t.faces[o.face] ?? o.face}</td>
                        <td className={styles['number']}>
                          {o.depth === undefined ? t.through : t.depth(o.depth)}
                        </td>
                        <td className={styles['number']}>
                          {t.radius(o.shape?.minInsideRadius)}
                          {o.shape !== undefined && o.shape.sharpCount > 0 ? (
                            <span className={styles['source']}>
                              {' '}
                              · {t.sharp(o.shape.sharpCount)}
                            </span>
                          ) : null}
                        </td>
                        {cutsInto ? (
                          <td className={styles['number']}>
                            {o.overcut === undefined ? null : (
                              <span className={styles['cutsInto']}>
                                <Icon name="warning" />
                                {t.overcut(o.overcut.volume)}
                              </span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
            {read.found.coverage !== undefined && rows.length > 0 ? (
              <LabelInfo
                as="p"
                className={styles['source']}
                label={t.coverageLabel}
                info={designTip('import', t.coverageHint)}
              >
                {t.coverage(
                  read.found.coverage.recognisedVolume,
                  read.found.coverage.removedVolume,
                )}
              </LabelInfo>
            ) : null}
          </section>
          {read.found.outside === undefined ? null : (
            <section aria-label={t.outside} className={styles['layers']}>
              <h3 className={styles['heading']}>
                <LabelInfo as="span" label={t.outside} info={designTip('import', t.outsideHint)}>
                  {t.outside}
                </LabelInfo>
              </h3>
              <ul className={styles['findings']}>
                <li>
                  <Icon name="warning" />
                  <strong>{importMessages.model.sticksOut(read.found.outside.by)}</strong>
                </li>
                {read.found.outside.leftOut.map((o, i) => (
                  <li key={i}>
                    <Icon name="warning" />
                    <span>
                      <strong>{t.leftOut}</strong>
                      {' · '}
                      {t.roles[o.role] ?? o.role} · {t.faces[o.face] ?? o.face} ·{' '}
                      {o.depth === undefined ? t.through : t.depth(o.depth)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <LeftOver findings={read.found.findings} />
          {p.kind === 'running' ? (
            <p className={styles['source']} role="status">
              {t.previewing}
            </p>
          ) : null}
          {p.kind === 'shown' && p.key === chosenKey ? (
            <Findings partId={partId} before={others} hint={d.previewHint} />
          ) : null}
          {failed ? <ErrorMessage error={p.error} message={refusedText(rows, p)} /> : null}
          {kept ? (
            <p className={styles['note']} role="status">
              <Icon name="warning" /> {t.previewKept}
            </p>
          ) : null}
        </>
      )}
    </Dialog>
  )
}

/**
 * The findings of the operations the part has beyond `before` (the preview's or the added ones),
 * read from `design.warning.list` at each revision and evaluation of the part (DF592: the
 * geometry findings join once the evaluation is done).
 */
function Findings({
  partId,
  before,
  hint,
  fixable = false,
}: {
  partId: string
  before: ReadonlySet<string>
  hint: string
  /** The operations are added: their fixes may change them (a preview is taken off as one step). */
  fixable?: boolean
}): React.JSX.Element {
  const { bridge } = useShell()
  const replica = useReplica()
  const evaluation = usePartEvaluation(partId)
  const revision = replica.status === 'open' ? replica.revision : -1
  const tag = `${revision}:${evaluation?.status ?? '-'}:${evaluation?.inputHash ?? ''}`
  const [found, setFound] = useState<
    | {
        readonly findings: readonly { readonly w: DfmWarning; readonly name: string }[]
        readonly pending: boolean
      }
    | undefined
  >(undefined)
  useEffect(() => {
    let live = true
    void (async () => {
      const listed = await bridge.call('design.warning.list', { partId })
      const list = await bridge.call('design.operation.list', { partId })
      if (!live || !listed.ok || !list.ok) return
      const v = listed.value as { warnings: readonly DfmWarning[]; evaluation?: string }
      const ops = (list.value as { operations: readonly { id: string; name: string }[] }).operations
      const added = new Map(ops.filter((o) => !before.has(o.id)).map((o) => [o.id, o.name]))
      setFound({
        findings: v.warnings
          .filter((w) => added.has(w.operation))
          .map((w) => ({ w, name: added.get(w.operation)! })),
        pending: v.evaluation !== 'done',
      })
    })()
    return () => {
      live = false
    }
  }, [bridge, partId, before, tag])
  const findings = found?.findings ?? []
  const part = replica.status === 'open' ? designPart(replica.doc, partId) : undefined
  const apply = useSuggestedFixes(part)
  const nameOf = new Map(findings.map((f) => [f.w.operation, f.name]))
  const views =
    part === undefined
      ? []
      : designWarningViews(
          findings.map((f) => f.w),
          part,
          {
            ...(fixable ? { apply } : {}),
            // the names just read: the part shown may be a revision behind
            link: (v, w) => ({ ...v, subject: nameOf.get(w.operation) ?? w.operation }),
          },
        )
  return (
    <section aria-label={d.findings} className={styles['layers']}>
      <h3 className={styles['heading']}>
        <LabelInfo as="span" label={d.findings} info={designTip('import', hint)}>
          {d.findings}
        </LabelInfo>
      </h3>
      {findings.length === 0 ? (
        found === undefined || found.pending ? null : (
          <p className={styles['source']}>{d.noFindings}</p>
        )
      ) : (
        // UXD-15: Design's cards, one per cause; once added, with one fix for all
        <WarningList labels={warningLabels} items={views} />
      )}
      {found?.pending === true ? (
        <p className={styles['source']} role="status">
          {dfmMessages.checksPending}
        </p>
      ) : null}
    </section>
  )
}

/** What the model has and no suggestion cuts (DF1614): in the list, and still there after Add. */
function LeftOver({ findings }: { findings: readonly Finding[] }): React.JSX.Element | null {
  if (findings.length === 0) return null
  return (
    <section aria-label={t.findings} className={styles['layers']}>
      <h3 className={styles['heading']}>
        <LabelInfo as="span" label={t.findings} info={designTip('import', t.findingsHint)}>
          {t.findings}
        </LabelInfo>
      </h3>
      <ul className={styles['findings']}>
        {findings.map((f, i) => {
          const { name, details, help } = t.leftOver(f)
          return (
            <li key={i}>
              <Icon name="warning" />
              <LabelInfo as="span" label={name} info={designTip('import', help)}>
                <strong>{name}</strong>
                {[t.faces[f.face] ?? f.face, ...details].map((x) => ` · ${x}`).join('')}
              </LabelInfo>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * DF546: the done state: the count, the findings of the added operations (title and operation;
 * the sentence under (i)), and "Add starter tools" while the library has no tools.
 */
function Added({
  n,
  replaced,
  partId,
  before,
  units,
  leftOver,
}: {
  n: number
  replaced: number
  leftOver: readonly Finding[]
  partId: string
  before: ReadonlySet<string>
  units: 'mm' | 'inch'
}): React.JSX.Element {
  const { bridge } = useShell()
  const [refresh, setRefresh] = useState(0)
  const tools = useLibraryItems('tool', refresh)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const addTools = async () => {
    setBusy(true)
    for (const s of starterTools(units)) {
      const r = await bridge.call('library.tool.add', { values: s.values, units })
      if (!r.ok) {
        setError(r.error)
        break
      }
    }
    setRefresh((x) => x + 1)
    setBusy(false)
  }
  return (
    <>
      <p className={styles['note']} role="status">
        {d.added(n, replaced)}
      </p>
      <LeftOver findings={leftOver} />
      <Findings partId={partId} before={before} hint={d.findingsHint} fixable />
      {tools !== undefined && tools.length === 0 ? (
        <p className={styles['note']}>
          {d.noTools}{' '}
          <Button
            size="sm"
            icon={<Icon name="add" />}
            disabled={busy}
            onClick={() => void addTools()}
          >
            {d.addStarterTools}
          </Button>
        </p>
      ) : refresh > 0 && error === undefined ? (
        <p className={styles['source']} role="status">
          {d.starterAdded}
        </p>
      ) : null}
      {error !== undefined ? <ErrorMessage error={error} message={t.addFailed} /> : null}
    </>
  )
}
