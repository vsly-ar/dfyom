// One feeds-and-speeds field of a plan operation (the Feeds tab): the resolved value, where it
// comes from (preset, calculator, strategy default, or the user's override), the lock and the way
// back to the recommendation. Docs: docs/modes/plan-v0.1.md#feeds-and-speeds,
// docs/modes/plan-v0.1.md#locks-and-auto-mode
import type { PlanWarning } from '../../../../core/plan/checks'
import type { FeedField as FeedFieldName } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { planMessages } from '../../messages/plan'
import { PLAN_ARTICLES } from '../../messages/plan-help'
import {
  FieldIcon,
  QuantityInput,
  type ActiveView,
  type FieldIconName,
  type FieldMessage,
  type StepKind,
} from '../../ui'
import { fieldMessages } from './fieldMessages'
import { enteredQuantity, FEED_KIND, feedQuantity, feedUnit, type PlanOperationView } from './model'
import type { FlatOperation } from '../../../../core/plan/passes/persisted'

const t = planMessages.inspector

/** Adjust steps per feeds field (inspector-layout.md § Step assignment per field). */
const FEED_STEP: Record<FeedFieldName, StepKind> = {
  spindleSpeed: 'rpm',
  feedRate: 'feed',
  plungeRate: 'feed',
  stepdown: 'stepdown',
  stepover: 'small',
}
const FEED_ICON: Record<FeedFieldName, FieldIconName> = {
  spindleSpeed: 'spindle',
  feedRate: 'feed',
  plungeRate: 'plunge',
  stepdown: 'stepdown',
  stepover: 'stepover',
}

/**
 * One feeds-and-speeds field: the resolved value and where it comes from. In auto mode a field
 * is Recommended, Entered (with "Use <recommendation>") or Locked; the lock is shown only where
 * the list offers one (docs/modes/plan-v0.1.md#locks-and-auto-mode). Typing never locks.
 */
export function FeedField({
  field,
  op,
  view,
  units,
  readOnly,
  findings,
  onSet,
  onLock,
  onCancelGesture,
  toolDiameter,
  views,
}: {
  field: FeedFieldName
  op: FlatOperation
  view: PlanOperationView
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  onSet: (source: string | null, gesture?: string) => void
  onLock: (locked: boolean) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
  /** DF258: the tool's diameter (mm): a stepover entered as "40%" is that share of it. */
  toolDiameter?: number | undefined
  /** PW16: the field's sketch views (the stepover's scallop). */
  views?: readonly ActiveView[] | undefined
}): React.JSX.Element {
  const override = op.overrides[field]
  const resolved = view.feeds[field]
  const value =
    override !== undefined
      ? enteredQuantity(field, override, units)
      : resolved !== null
        ? feedQuantity(field, resolved.value, units)
        : undefined
  const source = override !== undefined ? 'override' : resolved?.source
  const locked = resolved?.locked ?? false
  const recommended =
    resolved?.recommended != null
      ? feedQuantity(field, resolved.recommended.value, units)?.source
      : undefined
  // provenance (preset, calculator, strategy default) is a tag on the title row; unresolved,
  // locked and entered values keep their line (a state or a way back, inspector-layout.md § Info tips)
  const tag =
    source !== undefined && source !== 'override' && !locked
      ? { text: t.sourceTag[source], title: t.source(source, view.presetName) }
      : undefined
  const sourceMessage = (): FieldMessage | undefined => {
    if (source === undefined) return { id: 'source', severity: 'note', text: t.unresolved }
    if (locked) return { id: 'source', severity: 'note', text: t.locked }
    // RL10: the entered note is short ("Entered", "Entered · recommended …") with its way back
    if (source !== 'override') return undefined
    // entered: back to the recommendation (auto mode) or to the preset/strategy value
    const clear = () => onSet(null)
    return recommended !== undefined
      ? {
          id: 'source',
          severity: 'note',
          text: t.entered(recommended),
          // DF897: the text names the value, so the button says "Use" (its name the full label)
          ...(readOnly
            ? {}
            : { fix: { label: t.useRecommended(recommended), short: t.use, onApply: clear } }),
        }
      : {
          id: 'source',
          severity: 'note',
          text: t.sourceTag.override,
          ...(readOnly ? {} : { fix: { label: t.reset, onApply: clear } }),
        }
  }
  const fromFindings: FieldMessage[] = fieldMessages(findings, field, units).map((m) =>
    m.id.startsWith('feeds.lockInactive:') && !readOnly
      ? { ...m, fix: { label: t.unlock, onApply: () => onLock(false) } }
      : m,
  )
  const note = sourceMessage()
  // Only the top message shows its fix: a warning about the entered value (chip load, power)
  // carries the way back ("Use …", "Reset") when it has no fix of its own.
  const host = note?.fix
    ? fromFindings.findIndex((m) => m.fix === undefined && m.severity !== 'error')
    : -1
  const messages: FieldMessage[] =
    note === undefined
      ? fromFindings
      : host < 0
        ? [...fromFindings, note]
        : [
            // the way back on a warning names its value ("Use 1.445 mm"): no short label there
            ...fromFindings.map((m, i) =>
              i === host
                ? { ...m, fix: { label: note.fix!.label, onApply: note.fix!.onApply } }
                : m,
            ),
            { id: note.id, severity: note.severity, text: note.text },
          ]
  const lock = resolved?.lock
  return (
    <QuantityInput
      label={t.feeds[field]}
      kind={FEED_KIND[field]}
      stepKind={FEED_STEP[field]}
      stepKey={`plan.${field}`}
      {...(tag !== undefined ? { tag } : {})}
      defaultUnit={feedUnit(field, units)}
      percentOf={field === 'stepover' ? toolDiameter : undefined}
      value={value}
      illustration={<FieldIcon name={FEED_ICON[field]} />}
      views={views}
      viewsId={`plan.param.${field}`}
      readOnly={readOnly}
      messages={messages}
      // HL5: the field's help tip; why there is no value, or what the lock does, joins it (RL10)
      info={
        source === undefined
          ? { ...t.tips[field], why: t.unresolvedHint, more: PLAN_ARTICLES.feedSource }
          : locked
            ? { ...t.tips[field], why: t.lockedHint, more: PLAN_ARTICLES.locks }
            : t.tips[field]
      }
      {...(lock !== undefined && lock.state !== 'hidden' && !readOnly
        ? {
            lock: {
              locked,
              onLockedChange: onLock,
              name: `Lock ${t.feeds[field]}`,
              // a pressed lock can always be released; only pressing it can be refused
              disabledReason: lock.state === 'unavailable' && !locked ? lock.reason : undefined,
            },
          }
        : {})}
      onCommit={(q, gesture) => onSet(q.source, gesture)}
      onCancelGesture={onCancelGesture}
    />
  )
}
