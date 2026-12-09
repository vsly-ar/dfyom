// Duplicate of a design row (QoL DF365): an independent copy beside the original
// (`design.duplicate`), selected; from the row menu and Cmd/Ctrl+D. Only rows the core copies are
// offered: operations other than facings, chamfers and outside profiles, and holes (a feature
// placed by its centre). Doc: docs/modes/design.md#duplicate-df365
import { useCallback } from 'react'
import { sentence } from '../../messages/plan'
import { useUi } from '../../shell/ShellContext'
import type { DesignPart } from './model'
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
  if (op.kind === 'profile' && op.side === 'outside') return undefined
  return op.id
}

/** Duplicates `id` and selects the copy; a refusal is said through `onRefused`. */
export function useDuplicate(
  part: Pick<DesignPart, 'dto'>,
  onRefused?: (why: string) => void,
): (id: string) => Promise<void> {
  const call = useCommand()
  const select = useUi((s) => s.select)
  const partId = part.dto.id
  return useCallback(
    async (id: string) => {
      const r = await call('design.duplicate', { partId, id })
      if (r.ok) select('design', (r.value as { id: string }).id)
      else onRefused?.(sentence(r.error.message))
    },
    [call, onRefused, partId, select],
  )
}
