// The navigator's "Imports" group (IM5): the part's linked files with their state (up to date,
// changed, missing, not checked), asked on open, on focus and every 10 s while the window has
// focus (Changed and Missing in words, Up to date and Not checked as an icon whose name and the
// row's tooltip say it, hardening DF595). A row's menu updates from the file (a diff first, then one undo step), locates a moved
// file, or forgets the link. Doc: docs/modes/import.md#change-detection-and-update
import { useCallback, useEffect, useState } from 'react'
import type { SourceDiff } from '../../../../core/design/shape-source-update'
import type { SourceRow } from '../../../../core/design/source-commands'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { shapeMessages } from '../../messages/shape'
import { useShell, useUi } from '../../shell/ShellContext'
import {
  Button,
  Dialog,
  ErrorMessage,
  Icon,
  IconButton,
  LabelInfo,
  Menu,
  PanelHeader,
  StatusChip,
  TruncatedText,
  type StatusTone,
} from '../../ui'
import styles from './Design.module.css'
import { designTip } from '../../messages/design-help'
import type { DesignPart } from './model'
import { RecreateOperationsDialog } from './RecreateOperationsDialog'
import { useCommand, useDesignReferences } from './useDesign'

const t = shapeMessages.imports
/** How often a focused window asks again (no watchers: import.md § Change detection). */
export const IMPORTS_POLL_MS = 10_000

const TONE: Record<SourceRow['state'], StatusTone> = {
  current: 'success',
  changed: 'warning',
  missing: 'danger',
  unknown: 'neutral',
}

/** The part's linked sources, asked again on focus, every 10 s while focused, and after edits. */
function useSources(part: DesignPart): readonly SourceRow[] {
  const { bridge } = useShell()
  const [rows, setRows] = useState<readonly SourceRow[]>([])
  const partId = part.dto.id
  const ask = useCallback(() => {
    void bridge.call('design.source.list', { partId }).then((r) => {
      if (r.ok) setRows((r.value as { sources: SourceRow[] }).sources)
    })
  }, [bridge, partId])
  // after every edit of the document (a new import, an update, Forget)
  useEffect(ask, [ask, part.doc])
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hasFocus()) ask()
    }, IMPORTS_POLL_MS)
    window.addEventListener('focus', ask)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', ask)
    }
  }, [ask])
  return rows
}

type UpdateState =
  | { readonly kind: 'closed' }
  | {
      readonly kind: 'preview'
      readonly row: SourceRow
      readonly path: string
      readonly diff?: SourceDiff
    }
  | { readonly kind: 'failed'; readonly row: SourceRow; readonly error: AppErrorData }

export function ImportsGroup({ part }: { part: DesignPart }): React.JSX.Element | null {
  const { bridge } = useShell()
  const call = useCommand()
  const rows = useSources(part)
  const references = useDesignReferences(part)
  const [update, setUpdate] = useState<UpdateState>({ kind: 'closed' })
  // DF1611: the reference whose operations are recreated after its update
  const [recreate, setRecreate] = useState<{ referenceId: string; name: string } | undefined>()
  const setRemovedToast = useUi((st) => st.setRemovedToast)
  const partId = part.dto.id

  const shapeIds = (row: SourceRow) =>
    row.shapes.filter((s) => s.partId === partId).map((s) => s.shapeId)
  const shapeArgs = (row: SourceRow, path: string, preview: boolean) => ({
    partId,
    ...(path === row.path ? {} : { path }),
    update: { shapeIds: shapeIds(row), ...(preview ? { preview: true } : {}) },
  })

  /** Reads the file without changing anything and shows what would change. */
  const preview = async (row: SourceRow, path: string) => {
    if (shapeIds(row).length === 0) return setUpdate({ kind: 'preview', row, path })
    const r = await bridge.call('design.shape.import', shapeArgs(row, path, true))
    if (!r.ok) return setUpdate({ kind: 'failed', row, error: r.error })
    setUpdate({ kind: 'preview', row, path, diff: (r.value as { diff: SourceDiff }).diff })
  }
  const apply = async (row: SourceRow, path: string, then: 'close' | 'recreate') => {
    if (shapeIds(row).length > 0) {
      const r = await call('design.shape.import', shapeArgs(row, path, false))
      if (!r.ok) return setUpdate({ kind: 'failed', row, error: r.error })
    }
    const refs = row.references.filter((x) => x.partId === partId)
    for (const ref of refs) {
      const r = await call('design.reference.import', {
        partId,
        path,
        update: { referenceId: ref.referenceId },
      })
      if (!r.ok) return setUpdate({ kind: 'failed', row, error: r.error })
    }
    setUpdate({ kind: 'closed' })
    const first = refs[0]
    if (then === 'recreate' && first !== undefined)
      setRecreate({
        referenceId: first.referenceId,
        name: references.find((r) => r.ref.id === first.referenceId)?.ref.name ?? row.name,
      })
  }
  const locate = async (row: SourceRow) => {
    const drawing = row.format === 'svg' || row.format === 'dxf'
    const path = await (drawing ? bridge.files.chooseSvg() : bridge.files.chooseReference())
    if (path !== null) await preview(row, path)
  }
  const forget = async (row: SourceRow) => {
    const r = await call('design.source.forget', { path: row.path })
    // the navigator's undo toast (one region per window)
    if (r.ok) setRemovedToast(t.forgotten(row.name))
  }

  if (rows.length === 0) return null
  return (
    <section aria-label={t.title}>
      <PanelHeader title={t.title} />
      <ul className={styles['imports']}>
        {rows.map((row) => {
          const own = row.shapes.filter((s) => s.partId === partId).length
          const refs = row.references.filter((r) => r.partId === partId).length
          return (
            <li key={row.path} className={styles['importRow']}>
              <Icon name="import" />
              {/* the name over what it links, so a narrow navigator still shows the name */}
              <span className={styles['importText']}>
                <TruncatedText
                  className={styles['importName']}
                  full={t.stateTip(row.state, row.path)}
                >
                  {row.name}
                </TruncatedText>
                <span className={styles['importMeta']}>{t.linked(own, refs)}</span>
              </span>
              {/* DF595 (UX audit 3 L14): "Up to date" is an icon, so the name keeps the row;
                  Changed and Missing stay in words */}
              {row.state === 'changed' || row.state === 'missing' ? (
                <StatusChip tone={TONE[row.state]}>{t.states[row.state]}</StatusChip>
              ) : (
                <Icon
                  name={row.state === 'current' ? 'check' : 'busy'}
                  label={t.states[row.state] ?? row.state}
                  className={styles['importState']}
                  data-state={row.state}
                />
              )}
              <Menu
                label={t.actionsOf(row.name)}
                items={[
                  ...(row.state === 'missing'
                    ? []
                    : [
                        {
                          label: t.update,
                          icon: <Icon name="refresh" />,
                          onSelect: () => void preview(row, row.path),
                        },
                      ]),
                  { label: t.locate, icon: <Icon name="open" />, onSelect: () => void locate(row) },
                  'separator' as const,
                  {
                    label: t.forget,
                    icon: <Icon name="close" />,
                    onSelect: () => void forget(row),
                  },
                ]}
              >
                <IconButton label={t.actionsOf(row.name)} icon={<Icon name="more" />} />
              </Menu>
            </li>
          )
        })}
      </ul>
      {update.kind === 'closed' ? null : (
        <UpdateDialog
          state={update}
          units={part.units}
          references={update.row.references.filter((r) => r.partId === partId).length}
          operations={part.dto.operations.length}
          onCancel={() => setUpdate({ kind: 'closed' })}
          onApply={(then) => {
            if (update.kind === 'preview') void apply(update.row, update.path, then)
          }}
        />
      )}
      {recreate === undefined ? null : (
        <RecreateOperationsDialog
          partId={partId}
          referenceId={recreate.referenceId}
          name={recreate.name}
          onClose={() => setRecreate(undefined)}
        />
      )}
    </section>
  )
}

function UpdateDialog(props: {
  state: Exclude<UpdateState, { kind: 'closed' }>
  units: UnitSystem
  /** This part's references and operations: a reference's operations do not follow it (DF1611). */
  references: number
  operations: number
  onCancel: () => void
  onApply: (then: 'close' | 'recreate') => void
}): React.JSX.Element {
  const { state, units } = props
  const refs = props.references
  const diff = state.kind === 'preview' ? state.diff : undefined
  const nothing =
    diff !== undefined && diff.added.length === 0 && diff.shapes.every((s) => s.change === 'same')
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) props.onCancel()
      }}
      title={t.dialogTitle(state.row.name)}
      description={refs === 0 ? t.dialogDescription : t.modelDialogDescription}
      size="lg"
      footer={
        <>
          <Button onClick={props.onCancel}>{t.cancel}</Button>
          {state.kind === 'preview' ? (
            <>
              <Button
                variant={refs > 0 ? 'default' : 'primary'}
                icon={<Icon name="refresh" />}
                onClick={() => props.onApply('close')}
              >
                {t.apply}
              </Button>
              {refs > 0 ? (
                <Button
                  variant="primary"
                  icon={<Icon name="refresh" />}
                  onClick={() => props.onApply('recreate')}
                >
                  {t.applyAndRecreate}
                </Button>
              ) : null}
            </>
          ) : null}
        </>
      }
    >
      {state.kind === 'failed' ? (
        <ErrorMessage error={state.error} title={t.failed} />
      ) : (
        <>
          {diff !== undefined ? (
            <table className={styles['importDiff']}>
              <thead>
                <tr>
                  <th scope="col">{t.columns.shape}</th>
                  <th scope="col">{t.columns.change}</th>
                  <th scope="col">{t.columns.size}</th>
                </tr>
              </thead>
              <tbody>
                {diff.shapes.map((s) => (
                  <tr key={s.shapeId}>
                    <td>{s.name}</td>
                    <td>
                      {t.changes[s.change]}
                      {s.repeatsLost !== undefined ? ` · ${t.repeatsLost(s.repeatsLost)}` : null}
                    </td>
                    <td>{t.sizeChange(s.before?.size, s.after?.size ?? s.before?.size, units)}</td>
                  </tr>
                ))}
                {diff.added.map((a) => (
                  <tr key={`+${a.name}`}>
                    <td>{a.name}</td>
                    <td>{t.changes['added']}</td>
                    <td />
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {nothing ? <p className={styles['note']}>{t.nothing}</p> : null}
          {refs > 0 ? <p className={styles['note']}>{t.references(refs)}</p> : null}
          {refs > 0 && props.operations > 0 ? (
            <LabelInfo
              as="p"
              className={styles['note']}
              label={t.keepLabel}
              info={designTip('import', t.keepHint)}
            >
              <Icon name="warning" /> {t.keep}
            </LabelInfo>
          ) : null}
        </>
      )}
    </Dialog>
  )
}
