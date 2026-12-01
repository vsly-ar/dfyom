// The navigator's "Imports" group (IM5): the part's linked files with their state (up to date,
// changed, missing, not checked), asked on open, on focus and every 10 s while the window has
// focus. A row's menu updates from the file (a diff first, then one undo step), locates a moved
// file, or forgets the link. Doc: docs/modes/import.md#change-detection-and-update
import { useCallback, useEffect, useState } from 'react'
import type { SourceDiff } from '../../../../core/design/shape-source-update'
import type { SourceRow } from '../../../../core/design/source-commands'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { shapeMessages } from '../../messages/shape'
import { useShell } from '../../shell/ShellContext'
import {
  Button,
  Dialog,
  ErrorMessage,
  Icon,
  IconButton,
  Menu,
  PanelHeader,
  StatusChip,
  Toast,
  ToastRegion,
  type StatusTone,
} from '../../ui'
import styles from './Design.module.css'
import type { DesignPart } from './model'
import { useCommand } from './useDesign'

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
  const [update, setUpdate] = useState<UpdateState>({ kind: 'closed' })
  const [forgotten, setForgotten] = useState<string | null>(null)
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
  const apply = async (row: SourceRow, path: string) => {
    if (shapeIds(row).length > 0) {
      const r = await call('design.shape.import', shapeArgs(row, path, false))
      if (!r.ok) return setUpdate({ kind: 'failed', row, error: r.error })
    }
    for (const ref of row.references.filter((x) => x.partId === partId)) {
      const r = await call('design.reference.import', {
        partId,
        path,
        update: { referenceId: ref.referenceId },
      })
      if (!r.ok) return setUpdate({ kind: 'failed', row, error: r.error })
    }
    setUpdate({ kind: 'closed' })
  }
  const locate = async (row: SourceRow) => {
    const drawing = row.format === 'svg' || row.format === 'dxf'
    const path = await (drawing ? bridge.files.chooseSvg() : bridge.files.chooseReference())
    if (path !== null) await preview(row, path)
  }
  const forget = async (row: SourceRow) => {
    const r = await call('design.source.forget', { path: row.path })
    if (r.ok) setForgotten(row.name)
  }

  if (rows.length === 0 && forgotten === null) return null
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
              <span className={styles['importName']} title={t.stateTip(row.state, row.path)}>
                {row.name}
              </span>
              <span className={styles['importMeta']}>{t.linked(own, refs)}</span>
              <StatusChip tone={TONE[row.state]}>{t.states[row.state] ?? row.state}</StatusChip>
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
          onCancel={() => setUpdate({ kind: 'closed' })}
          onApply={() => {
            if (update.kind === 'preview') void apply(update.row, update.path)
          }}
        />
      )}
      <ToastRegion>
        {forgotten !== null ? (
          <Toast
            key={forgotten}
            open
            onOpenChange={(o) => {
              if (!o) setForgotten(null)
            }}
            message={t.forgotten(forgotten)}
            action={{
              label: t.undo,
              altText: t.undo,
              onClick: () => {
                void bridge.call('history.undo', {})
                setForgotten(null)
              },
            }}
          />
        ) : null}
      </ToastRegion>
    </section>
  )
}

function UpdateDialog(props: {
  state: Exclude<UpdateState, { kind: 'closed' }>
  units: UnitSystem
  onCancel: () => void
  onApply: () => void
}): React.JSX.Element {
  const { state, units } = props
  const refs = state.row.references.length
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
      description={t.dialogDescription}
      size="lg"
      footer={
        <>
          <Button onClick={props.onCancel}>{t.cancel}</Button>
          {state.kind === 'preview' ? (
            <Button variant="primary" icon={<Icon name="refresh" />} onClick={props.onApply}>
              {t.apply}
            </Button>
          ) : null}
        </>
      }
    >
      {state.kind === 'failed' ? (
        <ErrorMessage error={state.error} message={t.failed} />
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
                    <td>{t.changes[s.change]}</td>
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
        </>
      )}
    </Dialog>
  )
}
