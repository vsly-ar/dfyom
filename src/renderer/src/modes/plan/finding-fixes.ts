// Hardening DF293 (UX audit 2026-12-08 #3, #5): one-click fixes of plan findings where the fix is
// unambiguous, as edits of the operations they are about (pure, so the warning lists and their
// tests share them):
// - `plan.machine` `spindleRange`: the spindle speed clamped to the machine's range ("Use 12000 rpm");
// - `feeds.rubbing` on the feed rate (auto mode): the recommended feed, when it is higher;
// - `plan.check` `slopeSteps`: a slope finish (its automatic tool, `plan.operation.update`).
// A group's fix sends one command per operation as one gesture (one undo step).
// Doc: docs/conventions/ui.md#warnings-and-dfm, docs/modes/sloped-floor.md#finishing-the-slope-pass
import type { PlanWarning } from '../../../../core/plan/checks'
import type { FlatEdit, PassArg } from '../../../../core/plan/passes/edit'
import type { UnitSystem } from '../../../../core/project/document'
import { planMessages } from '../../messages/plan'
import { feedQuantity, type PlanOperationView } from './model'

/**
 * One operation's edit: flat feeds overrides (of the cutting pass, or with `passType` of the
 * operation's pass of that type: a slope finish's or a decorative pass's own feeds), or explicit
 * pass edits.
 */
export type FindingEdit =
  | {
      readonly planOperationId: string
      readonly overrides: NonNullable<FlatEdit['overrides']>
      readonly passType?: string
    }
  | { readonly planOperationId: string; readonly passes: readonly PassArg[] }

export interface FindingFix {
  readonly label: string
  /** The kind of fix: a group's members share one fix only when their kinds match. */
  readonly kind: 'spindle' | 'feed' | 'slope'
  readonly edits: readonly FindingEdit[]
}

const f = planMessages.warnings.fixes

/** The fix of finding `w`, if it has an unambiguous one. */
export function findingFix(
  w: PlanWarning,
  ops: readonly PlanOperationView[] | undefined,
  units: UnitSystem,
): FindingFix | undefined {
  const id = w.planOperationId
  if (id === undefined) return undefined
  const p = w.params as Readonly<Record<string, unknown>>
  if (w.code === 'plan.machine' && w.rule === 'spindleRange') {
    const value = p['spindleSpeed']
    const min = p['min']
    const max = p['max']
    if (typeof value !== 'number' || typeof max !== 'number' || typeof min !== 'number')
      return undefined
    const q = feedQuantity('spindleSpeed', value > max ? max : min, units)
    if (q === undefined) return undefined
    // an own-tool pass's finding names its field `passes.<type>.spindleSpeed` (ownerFindings)
    const pass = /^passes\.([a-z]+)\.spindleSpeed$/.exec(w.field ?? '')?.[1]
    if (w.field !== 'spindleSpeed' && pass === undefined) return undefined
    return {
      label: f.spindle(q.source),
      kind: 'spindle',
      edits: [
        {
          planOperationId: id,
          overrides: { spindleSpeed: q.source },
          ...(pass === undefined ? {} : { passType: pass }),
        },
      ],
    }
  }
  if (w.code === 'feeds.rubbing' && w.field === 'feedRate') {
    const feed = ops?.find((o) => o.id === id)?.feeds.feedRate
    const rec = feed?.recommended
    if (feed === undefined || feed === null || rec === null || rec === undefined) return undefined
    if (rec.value <= feed.value) return undefined
    const q = feedQuantity('feedRate', rec.value, units)
    if (q === undefined) return undefined
    return {
      label: f.feed,
      kind: 'feed',
      edits: [{ planOperationId: id, overrides: { feedRate: q.source } }],
    }
  }
  if (w.code === 'plan.check' && w.rule === 'slopeSteps')
    return {
      label: f.slope,
      kind: 'slope',
      edits: [{ planOperationId: id, passes: [{ type: 'slope' }] }],
    }
  return undefined
}

/**
 * The fix of a group's members: their edits together when every member has a fix of one kind
 * (the label is the first's: a spindle clamp names the limit, which the members share when the
 * group is one cause; else none).
 */
export function groupFix(fixes: readonly (FindingFix | undefined)[]): FindingFix | undefined {
  const first = fixes[0]
  if (first === undefined) return undefined
  if (fixes.some((x) => x === undefined || x.kind !== first.kind || x.label !== first.label))
    return undefined
  const seen = new Set<string>()
  const edits = fixes
    .flatMap((x) => x!.edits)
    .filter((e) => {
      const key = `${e.planOperationId}:${JSON.stringify(e)}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  return { ...first, edits }
}
