// Delete or Backspace in the Shape Editor's flat view (hardening DF468, UX report B7): removes the
// selected segment of a path item (with the segment list's undo toast), else the selected item
// (not the last one), each one command and so one undo step, as the inspector's Remove does.
// A refused removal shows its issues on the outline like a refused drag.
// Doc: docs/conventions/ui.md#shape-editor
import { useCallback } from 'react'
import type { ShapeDTO } from '../../../../core/design/shape.dto'
import { shapeMessages } from '../../messages/shape'
import { useShell } from '../../shell/ShellContext'
import { withoutItem, withoutSegment } from './shape-model'
import { useCommand } from './useDesign'

export function useShapeViewDelete(
  partId: string,
  shape: ShapeDTO | undefined,
): (item: number, segment: number | null) => void {
  const call = useCommand()
  const { ui } = useShell()
  return useCallback(
    (item: number, segment: number | null) => {
      if (shape === undefined) return
      const dto = shape.items[item]
      if (dto === undefined) return
      const s = ui.getState()
      const fields = segment === null ? undefined : withoutSegment(dto, segment)
      if (fields !== undefined && segment !== null) {
        void call('design.shape.item.update', {
          partId,
          shapeId: shape.id,
          index: item,
          ...fields,
        }).then((r) => {
          if (!r.ok) return s.setShapeIssues({ shapeId: shape.id, issues: r.error.issues })
          s.setShapeIssues(null)
          s.setRemovedToast(shapeMessages.segments.removed(segment + 1))
          s.selectShapeItem(shape.id, item, null)
        })
        return
      }
      const items = withoutItem(shape.items, item)
      if (items === undefined) return
      void call('design.shape.update', { partId, shapeId: shape.id, items }).then((r) => {
        if (!r.ok) return s.setShapeIssues({ shapeId: shape.id, issues: r.error.issues })
        s.setShapeIssues(null)
        s.selectShapeItem(shape.id, Math.max(0, Math.min(item, items.length - 1)))
      })
    },
    [call, partId, shape, ui],
  )
}
