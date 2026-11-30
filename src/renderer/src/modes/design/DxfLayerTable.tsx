// The import report's layer table for a DXF (IM3): one row per layer with its suggested operation
// (checkbox, layer name and colour, the operation and where the hint came from, depth), and "Add
// operations", which hands the checked rows' ready-to-send commands to the caller (it sends them
// in the import's gesture, one undo step). Rows start checked as `design.shape.import` says
// (outside the outline, information, no depth and off layers unchecked); nothing is added unless
// the user presses the button. Doc: docs/modes/import.md#layer-mapping, docs/conventions/ui.md#import-report
import { useState } from 'react'
import type { DxfLayerRow } from '../../../../core/design/dxf-layers'
import { shapeMessages } from '../../messages/shape'
import { Button, Checkbox, FieldInput, Icon } from '../../ui'
import styles from './ImportReportDialog.module.css'

const t = shapeMessages.importReport

/** One command the table asks to send. */
export interface LayerCall {
  readonly command: string
  readonly args: Readonly<Record<string, unknown>>
}

/** Rows whose operation takes a depth the user may set (Line and drilling have defaults). */
const DEPTH_ROLES = new Set(['pocket', 'step', 'groove', 'drill'])
const NEEDS_DEPTH = new Set(['pocket', 'step', 'groove'])

/** The depth as entered: a bare number is mm (the drawing's unit), else as typed. */
const depthSource = (s: string): string => (/^\s*\d+(\.\d+)?\s*$/.test(s) ? `${s.trim()} mm` : s)

/** The checked rows' calls (`partId` added by the caller), the entered depth applied. */
export function layerCalls(
  rows: readonly DxfLayerRow[],
  checked: ReadonlySet<string>,
  depths: Readonly<Record<string, string>>,
): LayerCall[] {
  return rows.flatMap((r) => {
    if (!checked.has(r.name) || r.suggest === undefined) return []
    const d = depths[r.name]?.trim() ?? ''
    const withDepth = (a: Readonly<Record<string, unknown>>) =>
      d.length === 0
        ? a
        : r.hint.role === 'drill'
          ? { ...a, bottom: 'drillPoint', depth: depthSource(d) }
          : { ...a, depth: depthSource(d) }
    return [r.suggest.args, ...(r.suggest.also ?? [])].map((a) => ({
      command: r.suggest!.command,
      args: withDepth(a),
    }))
  })
}

const initialDepth = (r: DxfLayerRow) => (r.hint.depth === undefined ? '' : String(r.hint.depth))

export function DxfLayerTable({
  rows,
  added,
  onAdd,
}: {
  rows: readonly DxfLayerRow[]
  /** The operations were added (the button is spent). */
  added?: boolean
  onAdd: (calls: LayerCall[]) => void
}): React.JSX.Element {
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(rows.filter((r) => r.checked && r.suggest !== undefined).map((r) => r.name)),
  )
  const [depths, setDepths] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((r) => [r.name, initialDepth(r)])),
  )
  const missing = rows.some(
    (r) =>
      checked.has(r.name) &&
      NEEDS_DEPTH.has(r.hint.role) &&
      (depths[r.name]?.trim() ?? '').length === 0,
  )
  const calls = layerCalls(rows, checked, depths)
  const toggle = (name: string, on: boolean) =>
    setChecked((s) => {
      const n = new Set(s)
      if (on) n.add(name)
      else n.delete(name)
      return n
    })
  return (
    <section aria-label={t.layers} className={styles['layers']}>
      <h3 className={styles['heading']}>{t.layers}</h3>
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
            const notes = [
              r.hint.from === 'name' ? t.fromName : '',
              r.hint.thickness === undefined ? '' : t.thickness(r.hint.thickness),
              r.unchecked === undefined ? '' : (t.unchecked[r.unchecked] ?? ''),
            ].filter((s) => s.length > 0)
            return (
              <tr key={r.name}>
                <td>
                  <Checkbox
                    id={`dxf-layer-${r.name}`}
                    label={r.name}
                    checked={checked.has(r.name)}
                    disabled={r.suggest === undefined || added === true}
                    onCheckedChange={(c) => toggle(r.name, c === true)}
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
                      aria-label={t.depthOf(r.name)}
                      className={styles['depth']}
                      value={depths[r.name] ?? ''}
                      unit="mm"
                      readOnly={added === true}
                      onChange={(e) => setDepths((d) => ({ ...d, [r.name]: e.target.value }))}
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
