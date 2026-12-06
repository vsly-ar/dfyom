// Why `design.part.update` refused a new already-cut or disabled list, by name (hardening DF236
// follow-up): the inspector's Already cut switch, the row menu's Mark as already cut / not cut and
// Disable / Enable, and the multi-selection's bulk marks all say it, never drop it.
// Doc: docs/modes/cut-state.md#marks-on-clones, docs/conventions/ui.md#multi-select-in-the-design-navigator-df135
import type { PartDTO } from '../../../../core/design/part.dto'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { itemName } from './model'

const m = designMessages.navigator

/**
 * The reason, items by name: a nested id "Pocket 1 is part of Clones 1: mark Clones 1 instead.",
 * else the core's message (as the command log has it).
 */
export function listRefusalReason(part: PartDTO, error: AppErrorData): string {
  const inside = error.issues.find((i) => i.rule === 'insideFeature')
  if (inside !== undefined)
    return m.cutInsideFeatureTip(
      itemName(part, String(inside.params?.['id'])),
      itemName(part, String(inside.params?.['featureId'])),
    )
  return error.message
}

/** The navigator's line for a refused list: "Mark not changed: …" or "Not changed: …". */
export function listRefusal(
  part: PartDTO,
  error: AppErrorData,
  list: 'alreadyCut' | 'disabled',
): string {
  const why = listRefusalReason(part, error)
  return list === 'alreadyCut' ? m.cutNotChanged(why) : m.offNotChanged(why)
}
