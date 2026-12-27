// The Library window's list groupings (DF1529): which a list offers, and the groups of its rows in
// their order. Workholding is always grouped by device type (WL3, ItemTable).
// Doc: docs/conventions/ui-library-window.md#grouping
import { MATERIAL_CLASSES, type LibraryTabKind } from '../../../core/library/item'
import type { LibraryItemApiDTO } from '../../../core/library/tool-api'
import { STOCK_FORMS } from '../../../core/library/stock.dto'
import { TOOL_TYPES } from '../../../core/library/tool.dto'
import { libraryMessages } from '../messages/library'
import { formOf, quantityOf, quantityText } from './form'

const w = libraryMessages.window

export type Grouping = keyof typeof w.groupings

/** The groupings a list offers besides None; none for a list without the control. */
export const GROUPINGS: Readonly<Record<LibraryTabKind, readonly Grouping[]>> = {
  machine: [],
  tool: ['type', 'shankDiameter'],
  stock: ['form', 'materialClass'],
  workholding: [],
}

/** The setting's grouping for the list; one it does not offer (another version's) is none. */
export function groupingOf(kind: LibraryTabKind, setting: string | undefined): Grouping {
  return GROUPINGS[kind].find((g) => g === setting) ?? 'none'
}

export interface RowGroup {
  readonly key: string
  readonly label: string
  readonly rows: readonly LibraryItemApiDTO[]
}

/** A length's group: equal to 1 µm, so 6.35 mm and 1/4" are one shank. */
const lengthKey = (mm: number): number => Math.round(mm * 1000)

/** The group of one item: its key and its place among the groups. */
function placeOf(i: LibraryItemApiDTO, by: Grouping): { key: string; order: number } {
  if (i.kind === 'stock' && by === 'form')
    return { key: formOf(i), order: STOCK_FORMS.indexOf(formOf(i)) }
  if (i.kind === 'stock')
    return { key: i.material.class, order: MATERIAL_CLASSES.indexOf(i.material.class) }
  if (i.kind !== 'tool') return { key: '', order: 0 }
  if (by === 'type') return { key: i.type, order: TOOL_TYPES.indexOf(i.type) }
  const mm = i.shankDiameter === undefined ? undefined : quantityOf(i.shankDiameter)?.canonical
  if (mm === undefined) return { key: 'none', order: Infinity }
  return { key: String(lengthKey(mm)), order: mm }
}

function labelOf(rows: readonly LibraryItemApiDTO[], by: Grouping): string {
  const first = rows[0]
  if (first?.kind === 'stock' && by === 'form') return libraryMessages.stock.forms[formOf(first)]
  if (first?.kind === 'stock') return libraryMessages.classes[first.material.class]
  if (first?.kind !== 'tool') return ''
  if (by === 'type') return libraryMessages.tool.types[first.type]
  // each way the size was entered, once: 6.35 mm · 1/4"
  const texts = rows.flatMap((i) =>
    i.kind === 'tool' && i.shankDiameter !== undefined ? [quantityText(i.shankDiameter)] : [],
  )
  return texts.length === 0 ? w.noShankGroup : w.shankGroup([...new Set(texts)].sort())
}

/**
 * `rows` in groups, each keeping their order; one group without a heading for `none`. A stock
 * variant stands with its parent, whatever its own material (DF13).
 */
export function groupRows(rows: readonly LibraryItemApiDTO[], by: Grouping): RowGroup[] {
  if (by === 'none') return [{ key: '', label: '', rows }]
  const groups = new Map<string, { order: number; rows: LibraryItemApiDTO[] }>()
  const byId = new Map(rows.map((i) => [i.id, i]))
  for (const i of rows) {
    const { key, order } = placeOf(byId.get(i.parentId ?? '') ?? i, by)
    const g = groups.get(key)
    if (g === undefined) groups.set(key, { order, rows: [i] })
    else g.rows.push(i)
  }
  return [...groups]
    .sort(([, a], [, b]) => (a.order === b.order ? 0 : a.order - b.order))
    .map(([key, g]) => ({ key, label: labelOf(g.rows, by), rows: g.rows }))
}
