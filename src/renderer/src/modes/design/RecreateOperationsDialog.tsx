// "Recreate operations…" (v0.6 IM9, the list deferred from IM8): reads the reference from both
// faces (`design.reference.find { kind: 'operations' }`), lists the suggested operations in cut
// order as checkbox rows (operation, face, depth, the shape's minimum inside radius) and the
// findings (round-over, sloped walls, notch, undercuts) as notes in their own group, with the
// warning token and no checkbox. "Add n operations" sends the checked rows as an agent is told to
// (`recreateOperations`: the shape from the section first, then the operation) in one gesture,
// so one undo removes them all; a refusal takes back what was added. A row that builds on
// another (an edge chamfer on the outline) is only offered with it. Hardening DF546 (UX audit 3
// H3, M9): once added, the dialog is done: Compare is on, the list gives way to the count, the
// design findings of the added operations and, with an empty library, "Add starter tools"; the
// one button left is Done.
// Doc: docs/modes/import.md#ui, docs/conventions/ui.md#import-files-v06-im9
import { useEffect, useState } from 'react'
import type { DfmWarning } from '../../../../core/geometry/model'
import { starterTools } from '../../../../core/library/starter-tools'
import type { Finding, RecognisedOperation } from '../../../../core/design/reference-operations'
import { recreateOperations, rowNeeds } from '../../../../core/design/reference-suggest'
import { AppError, type AppErrorData } from '../../../../shared/errors/app-error'
import { Err, Ok } from '../../../../shared/result'
import { designTip } from '../../messages/design-help'
import { dfmMessages } from '../../messages/dfm'
import { importMessages } from '../../messages/import'
import { recreateMessages as d } from '../../messages/recreate'
import { useCancelGesture } from '../../shell/hooks'
import { useReplica, useShell, useUi } from '../../shell/ShellContext'
import { Button, Checkbox, Dialog, ErrorMessage, Icon, LabelInfo, newGestureId } from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import styles from './ImportReportDialog.module.css'
import { designPart } from './model'
import { COMPARE_THRESHOLD_MM } from './reference-compare-state'
import { useCommand } from './useDesign'

const t = importMessages.recreate

/** `design.reference.find { kind: 'operations' }`'s answer (reference-commands.ts). */
export interface Recognised {
  readonly operations: readonly RecognisedOperation[]
  readonly findings: readonly Finding[]
  readonly coverage?: { readonly removedVolume: number; readonly recognisedVolume: number }
}

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly error: AppErrorData }
  | { readonly kind: 'ready'; readonly found: Recognised }

type Adding =
  | { readonly kind: 'idle' }
  | { readonly kind: 'adding' }
  | {
      readonly kind: 'added'
      readonly n: number
      /** DF546: the design findings of the operations just added (with their names). */
      readonly findings: readonly { readonly w: DfmWarning; readonly name: string }[]
    }
  | { readonly kind: 'failed'; readonly error: AppErrorData }

/** The rows checked at the start: all of them (each builds only on earlier rows). */
const allRows = (found: Recognised) => new Set(found.operations.keys())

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
      if (rowNeeds(rows[i]!).some((n) => !out.has(n))) {
        out.delete(i)
        changed = true
      }
  }
  return out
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
  const call = useCommand()
  const cancelGesture = useCancelGesture()
  const [read, setRead] = useState<Read>(
    initial === undefined ? { kind: 'reading' } : { kind: 'ready', found: initial },
  )
  const [checked, setChecked] = useState<ReadonlySet<number>>(() =>
    initial === undefined ? new Set() : allRows(initial),
  )
  const [adding, setAdding] = useState<Adding>({ kind: 'idle' })
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const setCompare = useUi((s) => s.setReferenceCompare)
  useEffect(() => {
    if (initial !== undefined) return
    let live = true
    void bridge
      .call('design.reference.find', { partId, referenceId, kind: 'operations' })
      .then((r) => {
        if (!live) return
        if (!r.ok) return setRead({ kind: 'failed', error: r.error })
        const found = r.value as Recognised
        setRead({ kind: 'ready', found })
        setChecked(allRows(found))
      })
    return () => {
      live = false
    }
  }, [bridge, partId, referenceId, initial])

  const rows = read.kind === 'ready' ? read.found.operations : []
  const chosen = consistent(rows, checked)
  const done = adding.kind === 'added' || adding.kind === 'adding'
  const add = async () => {
    setAdding({ kind: 'adding' })
    const before = new Set(
      (doc === undefined ? undefined : designPart(doc, partId))?.dto.operations.map((o) => o.id),
    )
    const gesture = newGestureId()
    const r = await recreateOperations(rows, chosen, partId, async (command, args) => {
      const reply = await call(command, args, { gesture })
      return reply.ok ? Ok(reply.value) : Err(AppError.fromJSON(reply.error))
    })
    if (r.isOk()) {
      // DF546: Compare shows what is left; the new operations' findings stay in view
      setCompare({ partId, referenceId, threshold: COMPARE_THRESHOLD_MM })
      const listed = await bridge.call('design.warning.list', { partId })
      const ops = listed.ok
        ? (listed.value as { warnings: readonly DfmWarning[] }).warnings.filter(
            (w) => !before.has(w.operation),
          )
        : []
      const list = await bridge.call('design.operation.list', { partId })
      const named = list.ok
        ? (list.value as { operations: readonly { id: string; name: string }[] }).operations
        : []
      const nameOf = (id: string) => named.find((o) => o.id === id)?.name ?? id
      return setAdding({
        kind: 'added',
        n: r.unwrap(),
        findings: ops.map((w) => ({ w, name: nameOf(w.operation) })),
      })
    }
    // all or nothing: what was added before the refusal goes again
    await cancelGesture(gesture)
    setAdding({ kind: 'failed', error: r.unwrapErr().toJSON() })
  }
  const toggle = (i: number, on: boolean) =>
    setChecked((s) => {
      const n = new Set(s)
      if (on) n.add(i)
      else n.delete(i)
      return n
    })

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={t.title(name)}
      description={t.description}
      size="lg"
      footer={
        adding.kind === 'added' ? (
          <Button variant="primary" icon={<Icon name="check" />} onClick={onClose}>
            {d.done}
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>{t.close}</Button>
            {read.kind === 'ready' && rows.length > 0 ? (
              <Button
                variant="primary"
                icon={<Icon name="add" />}
                disabled={done || chosen.size === 0}
                onClick={() => void add()}
              >
                {adding.kind === 'adding' ? t.adding : t.add(chosen.size)}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {adding.kind === 'added' ? (
        <Added n={adding.n} findings={adding.findings} units={doc?.unitSystem ?? 'mm'} />
      ) : read.kind === 'reading' ? (
        <p className={styles['note']} role="status">
          {t.reading}
        </p>
      ) : read.kind === 'failed' ? (
        <ErrorMessage error={read.error} message={t.failed} />
      ) : (
        <>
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
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o, i) => {
                    const missing = rowNeeds(o).filter((n) => !chosen.has(n))
                    const label = `${i + 1} · ${t.roles[o.role] ?? o.role}`
                    return (
                      <tr key={i}>
                        <td>
                          <Checkbox
                            id={`recreate-row-${i}`}
                            label={label}
                            checked={chosen.has(i)}
                            disabled={done || missing.length > 0}
                            onCheckedChange={(c) => toggle(i, c === true)}
                          />
                          {missing.length > 0 ? (
                            <span className={styles['source']}> · {t.needs(missing[0]!)}</span>
                          ) : o.note !== undefined ? (
                            <span className={styles['source']}> · {o.note}</span>
                          ) : null}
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
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
            {read.found.coverage !== undefined && rows.length > 0 ? (
              <p className={styles['source']}>
                {t.coverage(
                  read.found.coverage.recognisedVolume,
                  read.found.coverage.removedVolume,
                )}
              </p>
            ) : null}
          </section>
          {read.found.findings.length > 0 ? (
            <section aria-label={t.findings} className={styles['layers']}>
              <h3 className={styles['heading']}>{t.findings}</h3>
              <p className={styles['source']}>{t.findingsHint}</p>
              <ul className={styles['findings']}>
                {read.found.findings.map((f, i) => (
                  <li key={i}>
                    <Icon name="warning" />
                    <span>
                      <strong>{t.findingKinds[f.kind] ?? f.kind}</strong>
                      {' · '}
                      {t.faces[f.face] ?? f.face} · {f.note}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {adding.kind === 'failed' ? (
            <ErrorMessage error={adding.error} message={t.addFailed} />
          ) : null}
        </>
      )}
    </Dialog>
  )
}

/**
 * DF546: the done state: the count, the design findings of the added operations (title and
 * operation; the sentence under (i)), and "Add starter tools" while the library has no tools.
 */
function Added({
  n,
  findings,
  units,
}: {
  n: number
  findings: readonly { readonly w: DfmWarning; readonly name: string }[]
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
  const names = { item: (id: string) => findings.find((f) => f.w.operation === id)?.name ?? id }
  return (
    <>
      <p className={styles['note']} role="status">
        {d.added(n)}
      </p>
      <section aria-label={d.findings}>
        <h3 className={styles['heading']}>
          <LabelInfo as="span" label={d.findings} info={designTip('import', d.findingsHint)}>
            {d.findings}
          </LabelInfo>
        </h3>
        {findings.length === 0 ? (
          <p className={styles['source']}>{d.noFindings}</p>
        ) : (
          <ul className={styles['findings']}>
            {findings.map(({ w, name }, i) => (
              <li key={i}>
                <Icon name={w.severity === 'info' ? 'info' : 'warning'} />
                <LabelInfo
                  as="span"
                  label={dfmMessages.title(w)}
                  info={designTip(
                    'import',
                    dfmMessages.text(w, units, { ...names, surface: names.item }),
                  )}
                >
                  <strong>{dfmMessages.title(w)}</strong> · {name}
                </LabelInfo>
              </li>
            ))}
          </ul>
        )}
      </section>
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
