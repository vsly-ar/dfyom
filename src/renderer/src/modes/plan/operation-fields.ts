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

/**
 * DF880: a field of one of the operation's passes as its findings name it
 * (`passes.<type>.<field>`: an own-tool pass's, `ownerFindings`): the pass type and its field
 * (a feeds field, `tool`, else a param).
 */
export function passField(
  field: string,
): { readonly type: string; readonly field: string } | undefined {
  const match = /^passes\.([A-Za-z]+)\.(.+)$/.exec(field)
  return match === null ? undefined : { type: match[1]!, field: match[2]! }
}

/** DF880: a pass type's name (`passes.<type>.…`), as the Passes tab lists it. */
export const passLabel = (type: string): string | undefined =>
  (m.workbench.passTypes as Record<string, string | undefined>)[type]

/** The label of a plan operation field a finding names, if the inspector shows it. */
export function fieldLabel(field: string): string | undefined {
  // DF880: a pass's field after its pass ("Slope finish · Spindle speed")
  const pass = passField(field)
  if (pass !== undefined) {
    const own = fieldLabel(pass.field) ?? fieldLabel(`strategy.${pass.field}`)
    const name = passLabel(pass.type)
    return own === undefined ? undefined : name === undefined ? own : `${name} · ${own}`
  }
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
