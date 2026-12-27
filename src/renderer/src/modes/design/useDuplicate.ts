// Duplicate of a design row (QoL DF365): an independent copy beside the original
// (`design.duplicate`), selected; from the row menu and Cmd/Ctrl+D. Only rows the core copies are
// offered: operations other than facings and chamfers (FR5: outside profiles too), and holes (a
// feature placed by its centre). DF658 (QoL 2026-12-12 Q5): the copy's row takes the focus.
// Doc: docs/modes/design.md#duplicate-df365, docs/conventions/ui.md#keyboard-and-focus
import { useCallback } from 'react'
import { designMessages } from '../../messages/design'
import { sentence } from '../../messages/plan'
import { useUi } from '../../shell/ShellContext'
import { focusRowSoon, rowButton } from './focus-new-item'
import type { DesignPart } from './model'
import { addRefusalText } from './useAddOperation'
import { useCommand } from './useDesign'

/**
 * The id `design.duplicate` copies for row or selection `id` (an owned operation stands for its
 * hole), or undefined when it cannot be copied.
 */
export function duplicateTarget(
  part: Pick<DesignPart, 'dto'>,
  id: string | null,
): string | undefined {
  if (id === null) return undefined
  const op = part.dto.operations.find((o) => o.id === id)
  const featureId = op === undefined ? id : op.featureId
  if (featureId !== undefined) {
    const feature = part.dto.features?.find((f) => f.id === featureId)
    return feature !== undefined && Array.isArray(feature['center']) ? feature.id : undefined
  }
  if (op === undefined || op.kind === 'facing' || op.kind === 'chamfer') return undefined
  return op.id
}

/** The name of the operation or feature `id`, or undefined (a face, a plane, nothing). */
export const rowName = (part: Pick<DesignPart, 'dto'>, id: string | null): string | undefined =>
  (part.dto.features?.find((f) => f.id === id) ?? part.dto.operations.find((o) => o.id === id))
    ?.name

/**
 * Duplicates `id`, selects the copy and focuses its row (from the source row, the row menu or the
 * body; focus elsewhere stays); a refusal is said through `onRefused`, absent in a toast, as a refused Add's (UXD-13).
 */
export function useDuplicate(
  part: Pick<DesignPart, 'dto'>,
  onRefused?: (why: string) => void,
): (id: string) => Promise<void> {
  const call = useCommand()
  const select = useUi((s) => s.select)
  const setToast = useUi((s) => s.setRemovedToast)
  return useCallback(
    async (id: string) => {
      const from = [document.activeElement, rowButton(id)]
      const r = await call('design.duplicate', { partId: part.dto.id, id })
      if (!r.ok) {
        const why = addRefusalText(r.error)
        if (onRefused !== undefined) onRefused(sentence(why))
        else
          setToast(designMessages.features.notDuplicated(rowName(part, id) ?? id, why), {
            refusal: true,
          })
        return
      }
      const copy = (r.value as { id: string }).id
      select('design', copy)
      focusRowSoon(copy, [...from, document.activeElement, rowButton(id)])
    },
    [call, onRefused, part, select, setToast],
  )
}
