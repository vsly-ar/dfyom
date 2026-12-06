// The plan operation's fields as findings name them (`PlanWarning.field`): which tab holds a field
// (the Feeds tab holds the feeds-and-speeds fields, the Cut tab every other) and its label, so a
// finding can name and reveal its field (S5, docs/conventions/inspector-layout.md#per-inspector-target-layout).
import type { FeedField } from '../../../../core/plan/plan.dto'
import { planMessages } from '../../messages/plan'

const m = planMessages
const t = m.inspector

/** The feeds-and-speeds fields (the Feeds tab); every other field is on the Cut tab. */
export const FEED_FIELDS: ReadonlySet<string> = new Set<FeedField>([
  'spindleSpeed',
  'feedRate',
  'plungeRate',
  'stepdown',
  'stepover',
])

/** The label of a plan operation field a finding names, if the inspector shows it. */
export function fieldLabel(field: string): string | undefined {
  if (field === 'tool') return t.tool
  if (field === 'presetName') return t.preset
  if (field === 'stickout') return t.stickout
  if (field === 'zRef') return m.toolChanges.zFrom
  if (FEED_FIELDS.has(field)) return t.feeds[field as FeedField]
  if (field.startsWith('strategy.'))
    return (t.strategy.labels as Record<string, string | undefined>)[
      field.slice('strategy.'.length)
    ]
  return undefined
}
