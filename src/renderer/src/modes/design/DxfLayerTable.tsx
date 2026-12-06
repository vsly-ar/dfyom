// The import report's layer table for a DXF (IM3): one row per layer with its suggested operation
// (checkbox, layer name and colour, the operation and where the hint came from, depth), and "Add
// operations", which hands the checked rows' ready-to-send commands to the caller (it sends them
// in the import's gesture, one undo step). Rows start checked as `design.shape.import` says
// (outside the outline, information, no depth, off layers and an outline on the bottom face
// unchecked); nothing is added unless the user presses the button. A drawing of several parts
// (IM4) has rows per new part: the row names its part and its calls go to it.
// Doc: docs/modes/import.md#layer-mapping, docs/conventions/ui.md#import-report
import { useState } from 'react'
import type { DxfLayerRow } from '../../../../core/design/dxf-layers'
import { importMessages } from '../../messages/import'
import { infoMessages } from '../../messages/info'
import { shapeMessages } from '../../messages/shape'
import { Button, Checkbox, FieldInput, Icon, Info } from '../../ui'
import styles from './ImportReportDialog.module.css'

const t = shapeMessages.importReport
const tips = importMessages.tips

/** One command the table asks to send; `partId`: a new part's row (IM4), else the open part. */
export interface LayerCall {
  readonly command: string
  readonly args: Readonly<Record<string, unknown>>
  readonly partId?: string
}

/** Rows whose operation takes a depth the user may set (Line and drilling have defaults). */
const DEPTH_ROLES = new Set(['pocket', 'step', 'groove', 'drill'])
const NEEDS_DEPTH = new Set(['pocket', 'step', 'groove'])

/** The depth as entered: a bare number is mm (the drawing's unit), else as typed. */
const depthSource = (s: string): string => (/^\s*\d+(\.\d+)?\s*$/.test(s) ? `${s.trim()} mm` : s)

/** A row's key: its layer, within its new part (IM4: one layer may give rows in several parts). */
export const rowKey = (r: DxfLayerRow): string =>
  r.partId === undefined ? r.name : `${r.partId}:${r.name}`

/** The checked rows' calls (`partId` added by the caller), the entered depth applied. */
export function layerCalls(
  rows: readonly DxfLayerRow[],
  checked: ReadonlySet<string>,
  depths: Readonly<Record<string, string>>,
): LayerCall[] {
  return rows.flatMap((r) => {
    const key = rowKey(r)
    if (!checked.has(key) || r.suggest === undefined) return []
    const d = depths[key]?.trim() ?? ''
    const withDepth = (a: Readonly<Record<string, unknown>>) =>
      d.length === 0
        ? a
        : r.hint.role === 'drill'
          ? { ...a, bottom: 'drillPoint', depth: depthSource(d) }
          : { ...a, depth: depthSource(d) }
    return [r.suggest.args, ...(r.suggest.also ?? [])].map((a) => ({
      command: r.suggest!.command,
      args: withDepth(a),
      ...(r.partId === undefined ? {} : { partId: r.partId }),
    }))
  })
}

const initialDepth = (r: DxfLayerRow) => (r.hint.depth === undefined ? '' : String(r.hint.depth))

export function DxfLayerTable({
  rows,
  parts,
  added,
  onAdd,
}: {
  rows: readonly DxfLayerRow[]
  /** IM4: the new parts' names by id. */
  parts?: Readonly<Record<string, string>>
  /** The operations were added (the button is spent). */
  added?: boolean
  onAdd: (calls: LayerCall[]) => void
}): React.JSX.Element {
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(rows.filter((r) => r.checked && r.suggest !== undefined).map(rowKey)),
  )
  const [depths, setDepths] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((r) => [rowKey(r), initialDepth(r)])),
  )
  const missing = rows.some(
    (r) =>
      checked.has(rowKey(r)) &&
      NEEDS_DEPTH.has(r.hint.role) &&
      (depths[rowKey(r)]?.trim() ?? '').length === 0,
  )
  const calls = layerCalls(rows, checked, depths)
  const toggle = (key: string, on: boolean) =>
    setChecked((s) => {
      const n = new Set(s)
      if (on) n.add(key)
      else n.delete(key)
      return n
    })
  return (
    <section aria-label={t.layers} className={styles['layers']}>
      <h3 className={styles['heading']}>
        {t.layers}
        <Info label={infoMessages.about(t.layers)} align="start">
          {tips.layers}
        </Info>
      </h3>
      <table className={styles['layerTable']}>
        <thead>
          <tr>
            <th scope="col">{t.layerColumns.layer}</th>
            <th scope="col">{t.layerColumns.role}</th>
            <th scope="col">{t.layerColumns.depth}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const key = rowKey(r)
            const part = r.partId === undefined ? undefined : parts?.[r.partId]
            const notes = [
              part === undefined ? '' : t.partOf(part),
              r.hint.from === 'name' ? t.fromName : '',
              r.hint.thickness === undefined ? '' : t.thickness(r.hint.thickness),
              r.unchecked === undefined ? '' : (t.unchecked[r.unchecked] ?? ''),
            ].filter((s) => s.length > 0)
            return (
              <tr key={key}>
                <td>
                  <Checkbox
                    id={`dxf-layer-${key}`}
                    label={r.name}
                    checked={checked.has(key)}
                    disabled={r.suggest === undefined || added === true}
                    onCheckedChange={(c) => toggle(key, c === true)}
                  />
                </td>
                <td>
                  <span>{t.roles[r.hint.role] ?? r.hint.role}</span>
                  {notes.length > 0 ? (
                    <span className={styles['source']}> · {notes.join(' · ')}</span>
                  ) : null}
                </td>
                <td>
                  {DEPTH_ROLES.has(r.hint.role) && r.suggest !== undefined ? (
                    <FieldInput
                      aria-label={t.depthOf(
                        part === undefined ? r.name : `${r.name} ${t.partOf(part)}`,
                      )}
                      className={styles['depth']}
                      value={depths[key] ?? ''}
                      unit="mm"
                      readOnly={added === true}
                      onChange={(e) => setDepths((d) => ({ ...d, [key]: e.target.value }))}
                    />
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className={styles['layerActions']}>
        {missing ? <p className={styles['source']}>{t.needsDepth}</p> : null}
        <Button
          variant="primary"
          icon={<Icon name="add" />}
          disabled={added === true || missing || calls.length === 0}
          onClick={() => onAdd(calls)}
        >
          {t.addOperations}
        </Button>
      </div>
    </section>
  )
}
