// The Shape Editor's item edits and removals in one place (hardening DF488): the inspector's
// fields, its item and segment Remove, the flat view's Delete (DF468) and its fillet note (DF484)
// all send through here, so a refused edit is one state wherever it was made (DF449, DF489): the
// ui store's `shapeIssues` with the refusal (the command's error, the item, the field's text kept
// as "Not applied", the items it was refused against). It holds only while the items are those:
// it ends when an edit is taken, when the field goes back to the stored value (`revert`), when the
// items change elsewhere (a drag, undo, an agent) or when Undo discards it (DF481); never left
// behind while the shape shows a valid stored state.
// Doc: docs/conventions/ui.md#shape-editor
import { useCallback, useEffect, useMemo } from 'react'
import type { ShapeDTO } from '../../../../core/design/shape.dto'
import type { AppErrorData, Issue } from '../../../../shared/errors/app-error'
import { shapeMessages } from '../../messages/shape'
import { useShell, useUi } from '../../shell/ShellContext'
import type { ShapeIssues } from '../../state/ui-store'
import { adjustedNote } from './RoundField'
import { issueField, withoutItem, withoutSegment } from './shape-model'
import { useCommand } from './useDesign'

const sentence = (s: string) => (s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1))

/**
 * A command error's issues by field of item `n` (`center.0`, `segments.2.radius`). An issue that
 * names no field of the item (the closed path crosses itself, the shape has no area) shows at the
 * edited field when a field's edit was refused (DF483: at the field that caused it, as a named
 * field's own), else at the top.
 */
export interface ShapeFieldErrors {
  readonly index: number
  readonly byField: ReadonlyMap<string, string>
  /** The issue behind each field's message (its rule and params: SCQ13's "Use R <min>"). */
  readonly issueByField: ReadonlyMap<string, Issue>
  readonly summary: AppErrorData | undefined
}

export function placeShapeErrors(
  error: AppErrorData,
  index: number,
  field?: string,
): ShapeFieldErrors {
  const byField = new Map<string, string>()
  const issueByField = new Map<string, Issue>()
  let rest = false
  for (const issue of error.issues) {
    const named = issueField(issue, index)
    const f = named === undefined || named === '' ? field : named
    if (f === undefined) rest = true
    else if (!byField.has(f)) {
      byField.set(f, sentence(issue.message))
      issueByField.set(f, issue)
    }
  }
  return { index, byField, issueByField, summary: rest || byField.size === 0 ? error : undefined }
}

/** A field's refused text (DF117 "Not applied"): `key` names the field (`length`, `segments.2.radius`). */
export interface RefusedField {
  readonly key: string
  readonly source: string
}

/** The live refused edit of a shape: its errors by field, its issues and the field's text. */
export interface ShapeRefusal {
  readonly errors: ShapeFieldErrors
  readonly issues: readonly Issue[]
  readonly field: RefusedField | undefined
}

/** The items a refusal is checked against (it holds only while they are these). */
export const shapeItemsKey = (shape: ShapeDTO): string => JSON.stringify(shape.items)

/** Whether `stored` is a refused edit of `shape` that no longer holds (the items changed). */
const isStale = (stored: ShapeIssues | null, shapeId: string, key: string): boolean =>
  stored?.refused === true && stored.shapeId === shapeId && stored.refusal?.items !== key

/**
 * The shape's live refused edit, if any; a refusal that no longer holds is taken out of the store
 * (adjusting the store after render), so neither the view nor the fields show it.
 */
export function useShapeRefusal(shape: ShapeDTO | undefined): ShapeRefusal | undefined {
  const { ui } = useShell()
  const stored = useUi((s) => s.shapeIssues)
  const key = useMemo(() => (shape === undefined ? '' : shapeItemsKey(shape)), [shape])
  const id = shape?.id ?? ''
  const stale = shape !== undefined && isStale(stored, id, key)
  useEffect(() => {
    if (!stale) return
    const s = ui.getState()
    if (isStale(s.shapeIssues, id, key)) s.setShapeIssues(null)
  }, [stale, ui, id, key])
  const r = stored?.refusal
  return useMemo(() => {
    if (stale || stored?.shapeId !== id || r === undefined) return undefined
    return {
      errors: placeShapeErrors(r.error, r.index, r.field?.key),
      issues: stored.issues,
      field: r.field,
    }
  }, [stale, stored, id, r])
}

/**
 * Issues of the list after a removal, as paths of the list before it (the item or segment back
 * in): the view marks, and the fields show, what is there now.
 */
export function issuesBeforeRemoval(
  issues: readonly Issue[],
  item: number,
  segment: number | null,
): Issue[] {
  return issues.map((i) => {
    const p = i.path
    if (p[0] !== 'items' || typeof p[1] !== 'number') return i
    if (segment === null)
      return p[1] >= item ? { ...i, path: ['items', p[1] + 1, ...p.slice(2)] } : i
    if (p[1] !== item || p[2] !== 'segments' || typeof p[3] !== 'number' || p[3] < segment) return i
    return { ...i, path: [...p.slice(0, 3), p[3] + 1, ...p.slice(4)] }
  })
}

export interface ShapeEdits {
  /**
   * One `design.shape.item.update` of item `n`; refused, its errors show at the fields (`field`:
   * that field's text is kept as "Not applied"). Resolves whether it was taken.
   */
  sendItem(
    n: number,
    fields: Record<string, unknown>,
    gesture?: string,
    field?: RefusedField,
  ): Promise<boolean>
  /**
   * Removes segment `segment` of path item `item` (its fillet dropped, the later ones one vertex
   * down; "Removed segment 2" with Undo), or with `segment` null the item (not the last one): one
   * command, one undo step. Resolves whether it was taken.
   */
  remove(item: number, segment: number | null): Promise<boolean>
  /** The refused field went back to the stored value (its `onRevert`): the refusal ends. */
  revert(): void
}

export function useShapeEdits(partId: string, shape: ShapeDTO | undefined): ShapeEdits {
  const call = useCommand()
  const { ui } = useShell()
  const refuse = useCallback(
    (shapeId: string, items: string, error: AppErrorData, index: number, field?: RefusedField) =>
      ui.getState().setShapeIssues({
        shapeId,
        issues: error.issues,
        refused: true,
        refusal: { error, index, items, ...(field === undefined ? {} : { field }) },
      }),
    [ui],
  )
  const sendItem = useCallback(
    async (
      n: number,
      fields: Record<string, unknown>,
      gesture?: string,
      field?: RefusedField,
    ): Promise<boolean> => {
      if (shape === undefined) return false
      const items = shapeItemsKey(shape)
      const r = await call(
        'design.shape.item.update',
        { partId, shapeId: shape.id, index: n, ...fields },
        gesture === undefined ? undefined : { gesture },
      )
      const s = ui.getState()
      if (r.ok) {
        s.setShapeIssues(null)
        // DF120: a radius too large for the rectangle applied as Round; say so, with Undo
        const note = adjustedNote(r)
        if (note !== undefined) s.setRemovedToast(note, { edit: true })
      } else refuse(shape.id, items, r.error, n, field)
      return r.ok
    },
    [call, partId, shape, ui, refuse],
  )
  const remove = useCallback(
    async (item: number, segment: number | null): Promise<boolean> => {
      if (shape === undefined) return false
      const dto = shape.items[item]
      if (dto === undefined) return false
      const items = shapeItemsKey(shape)
      const refused = (error: AppErrorData) =>
        refuse(
          shape.id,
          items,
          { ...error, issues: issuesBeforeRemoval(error.issues, item, segment) },
          item,
        )
      if (segment !== null) {
        const fields = withoutSegment(dto, segment)
        if (fields === undefined) return false
        const r = await call('design.shape.item.update', {
          partId,
          shapeId: shape.id,
          index: item,
          ...fields,
        })
        if (!r.ok) {
          refused(r.error)
          return false
        }
        const s = ui.getState()
        s.setShapeIssues(null)
        // the navigator's undo toast (one toast region per mode)
        s.setRemovedToast(shapeMessages.segments.removed(segment + 1))
        s.selectShapeItem(shape.id, item, null)
        return true
      }
      const list = withoutItem(shape.items, item)
      if (list === undefined) return false
      const r = await call('design.shape.update', { partId, shapeId: shape.id, items: list })
      if (!r.ok) {
        refused(r.error)
        return false
      }
      const s = ui.getState()
      s.setShapeIssues(null)
      // the selection stays on its item (one up past the removed one), else the nearest
      const sel = s.shapeEditor?.shapeId === shape.id ? s.shapeEditor.item : item
      const next = sel > item ? sel - 1 : sel
      s.selectShapeItem(shape.id, Math.max(0, Math.min(next, list.length - 1)))
      return true
    },
    [call, partId, shape, ui, refuse],
  )
  const shapeId = shape?.id
  const revert = useCallback(() => {
    const s = ui.getState()
    if (s.shapeIssues?.refused === true && s.shapeIssues.shapeId === shapeId) s.setShapeIssues(null)
  }, [ui, shapeId])
  return useMemo(() => ({ sendItem, remove, revert }), [sendItem, remove, revert])
}
