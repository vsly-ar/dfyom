// Plan findings as warning-list rows (`WarningList`): the shared labels and the view of one
// finding (title, its sentence, the operation or setup it is about, its repeat group), used by the
// plan summary, the operation's Checks block, the setup inspector, the status bar and export.
// Docs: docs/conventions/ui.md#plan-mode-task-37, docs/modes/features.md#findings-of-clone-groups-hardening-df182
import type { PlanWarning } from '../../../../core/plan/checks'
import { dismissible, findingKey } from '../../../../core/plan/finding-key'
import { cloneGroupOf, groupInstances } from '../../../../core/plan/labels'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { vBitPair, vBitPairFinding } from '../../../../core/plan/vbit-angle'
import { dfmMessages } from '../../messages/dfm'
import { findingText, findingTitle, planMessages, type FindingNames } from '../../messages/plan'
import {
  groupRows,
  type MoreFix,
  type WarningListLabels,
  type WarningTier,
  type WarningView,
} from '../../ui'
import { causeKey, sentences, withSourceFinding } from './fieldMessages'
import { passField, passLabel } from './operation-fields'
import { findingFix, groupFix, type FindingEdit, type FindingFix } from './finding-fixes'
import { allPlanOperations, findingNames, planOperationName, type PlanOperationView } from './model'

const m = planMessages

export const planWarningLabels: WarningListLabels = {
  list: m.warnings.title,
  dismiss: 'Dismiss',
  dismissed: (n: number) => `${n} dismissed`,
  restore: 'Restore',
  show: 'Show',
  hide: 'Hide',
  tier: m.warnings.severity,
  about: m.about,
  group: { ...dfmMessages.group, operations: m.warnings.operations },
}

const TIER: Record<PlanWarning['severity'], WarningTier> = {
  error: 'error',
  warning: 'hard',
  info: 'soft',
}

const SEVERITY_ORDER: Record<PlanWarning['severity'], number> = { error: 0, warning: 1, info: 2 }

/**
 * The findings errors first, then warnings, then notes, each tier in the core's order (a stable
 * sort): every plan list reads alike (the operation's Checks since DF67; U9: the plan's list and
 * the status bar's, where an error came after the notes). Pure.
 */
export function bySeverity(warnings: readonly PlanWarning[]): PlanWarning[] {
  return [...warnings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
}

/** View of one plan finding for the warning lists. */
export function planWarningView(
  w: PlanWarning,
  plan: PlanDTO,
  onSelect?: (planOperationId: string) => void,
  index = 0,
  units: UnitSystem = 'mm',
): WarningView {
  const op = allPlanOperations(plan).find((o) => o.id === w.planOperationId)
  const names = findingNames(plan)
  const group = op === undefined ? undefined : repeatGroup(w, plan, op, units, names)
  // DF228 RL10: a setup's finding names its setup (plain text) where the title alone would not
  // say which one ("No workholding" twice in the status-bar popover); the setup's own checks drop it
  const setupId = w.params['setupId']
  const setup =
    op === undefined && typeof setupId === 'string' && plan.setups.length > 1
      ? plan.setups.find((s) => s.id === setupId)?.name
      : undefined
  return {
    id: `${w.code}:${w.planOperationId ?? ''}:${w.field ?? ''}:${w.rule}:${index}`,
    // DF893 PR2: warnings and notes are dismissed on the plan by this key; errors and
    // "stock changed" never
    ...(dismissible(w) ? { dismissKey: findingKey(w) } : {}),
    tier: TIER[w.severity],
    // DF228 RL10: a short title, the sentence behind its (i)
    title: findingTitle(w),
    text: findingText(w, units, names),
    ...(op === undefined
      ? setup === undefined
        ? {}
        : { subject: setup }
      : { subject: findingSubject(planOperationName(plan, op), w.field) }),
    ...(op !== undefined && onSelect ? { onSelect: () => onSelect(op.id) } : {}),
    ...(group === undefined
      ? {}
      : { group: { ...group, ...(op && onSelect ? { onSelect: () => onSelect(op.id) } : {}) } }),
  }
}

/**
 * Hardening DF880: a finding's subject: its operation, and the pass whose field it is about
 * ("Pocket 1 · Slope finish": an own-tool pass's `passes.<type>.<field>`), so a finding about a
 * pass the operation's own fields do not show still says where it is.
 */
export function findingSubject(operation: string, field: string | undefined): string {
  const pass = field === undefined ? undefined : passField(field)
  const name = pass === undefined ? undefined : passLabel(pass.type)
  return name === undefined ? operation : `${operation} · ${name}`
}

/**
 * Hardening DF182: the repeat group of a plan finding: the same finding about each design
 * operation of one plan operation (a clone group, DF146), or about each position of a clone
 * group planned as separate operations. Two findings are the same when their text, with every
 * Clones instance named as its source, is (docs/modes/features.md#findings-of-clone-groups-hardening-df182).
 */
function repeatGroup(
  w: PlanWarning,
  plan: PlanDTO,
  op: { readonly id: string; readonly designOperationIds: readonly string[] },
  units: UnitSystem,
  names: FindingNames,
): { key: string; of: string; instance?: string } | undefined {
  const part = plan.design.part
  const ids = op.designOperationIds
  const clone = ids.length === 1 ? cloneGroupOf(part, ids[0]!) : undefined
  if (ids.length < 2 && clone === undefined) return undefined
  const base = ids.length > 1 ? `op\u0000${op.id}` : `clone\u0000${clone!.key}`
  const of = ids.length > 1 ? groupInstances(part, ids).of : clone!.of
  const same = withSourceFinding(w, part)
  // the design operation the finding is about: the one its text or params name
  const said = [w.message, ...Object.values(w.params ?? {}).filter((v) => typeof v === 'string')]
  const about = ids.find((id) => said.some((t) => new RegExp(`\\b${id}\\b`).test(t)))
  return {
    key: [base, w.code, w.rule, w.field ?? '', findingText(same, units, names)].join('\u0000'),
    of,
    ...(about === undefined ? {} : { instance: names.design(about) }),
  }
}

/**
 * The views of one plan operation's findings (its Checks block), in their order. Hardening DF761:
 * one cause in several places of a design operation ("Material left uncut" in each letter of a
 * text) is one card with every place's sentence: the same code, rule, field and title, about the
 * same design operation (a Clones instance counts as its source). A repeat group (DF182) stays.
 */
export function operationWarningViews(
  findings: readonly PlanWarning[],
  plan: PlanDTO,
  units: UnitSystem = 'mm',
): WarningView[] {
  const views = findings.map((w, i) => planWarningView(w, plan, undefined, i, units))
  const repeated = new Set(
    groupRows(views, true).flatMap((r) => (r.members.length > 1 ? r.members : [])),
  )
  const byCause = new Map<string, number[]>()
  views.forEach((v, i) => {
    if (repeated.has(v)) return
    const key = `place\u0000${causeKey(findings[i]!, plan.design.part)}`
    byCause.set(key, [...(byCause.get(key) ?? []), i])
  })
  for (const [key, at] of byCause) {
    if (at.length < 2) continue
    const texts = new Set(at.map((i) => findingText(findings[i]!, units, findingNames(plan))))
    const text = sentences([...texts].map((t) => ({ key: t, text: t })))
    const group = { key, of: views[at[0]!]!.title ?? '', operations: true }
    for (const i of at)
      views[i] = { ...views[i]!, group: texts.size === 1 ? group : { ...group, text } }
  }
  return views
}

/** The cards `operationWarningViews` makes of these findings: a row's count (DF761). */
export const findingCards = (
  findings: readonly PlanWarning[],
  plan: PlanDTO,
  units: UnitSystem,
): number =>
  findings.length < 2
    ? findings.length
    : groupRows(operationWarningViews(findings, plan, units), true).length

/**
 * UXD-15, DF803: the one count of a list of plan findings: the cards `planWarningViews` makes of
 * them, by tier. Every number beside such a list is this one.
 */
export function planWarningCount(
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  units: UnitSystem = 'mm',
): { readonly errors: number; readonly warnings: number; readonly notes: number } {
  const rows = groupRows(planWarningViews(warnings, plan, { units }), true)
  const of = (t: WarningTier) => rows.filter((r) => r.item.tier === t).length
  return { errors: of('error'), warnings: of('hard'), notes: of('soft') }
}

export interface PlanWarningViewOptions {
  /** A subject selects its plan operation (the finding it came from, for a field to reveal). */
  readonly onSelect?: ((planOperationId: string, w: PlanWarning) => void) | undefined
  readonly units?: UnitSystem
  /** UXP13: the card with its way to Design (`design-plan-link.tsx`). */
  readonly link?: ((view: WarningView, planOperationId: string) => WarningView) | undefined
  /** The operations' views (feeds), for the fixes that read them. */
  readonly operations?: readonly PlanOperationView[] | undefined
  /** Sends a fix's edits (one command per operation, one undo step); without it, no fixes. */
  readonly apply?: ((edits: readonly FindingEdit[]) => void) | undefined
  /** DF1638: links to where a finding is solved (`useTravelWays`). */
  readonly ways?: ((w: PlanWarning) => readonly MoreFix[]) | undefined
}

/**
 * Hardening DF300 (UX audit 2026-12-08 #5): the views of a list of plan findings: each as
 * `planWarningView`, with its one-click fix (`findingFix`) where it has one, and the findings of
 * one cause on several operations (the same code and title, not already a clone group) in one
 * repeat group over operations, so the list shows one card naming them, with one fix for all
 * when each has the same (`groupFix`).
 */
export function planWarningViews(
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  o: PlanWarningViewOptions = {},
): WarningView[] {
  const units = o.units ?? 'mm'
  const apply = o.apply
  const fixes = warnings.map((w) =>
    apply === undefined ? undefined : findingFix(w, o.operations, units),
  )
  const views = warnings.map((w, i) => {
    const v = planWarningView(
      w,
      plan,
      o.onSelect === undefined ? undefined : (id) => o.onSelect!(id, w),
      i,
      units,
    )
    const fix = fixes[i]
    const fixed = fix === undefined || apply === undefined ? v : { ...v, fix: fixView(fix, apply) }
    const ways = o.ways?.(w) ?? []
    const card =
      ways.length === 0 ? fixed : { ...fixed, moreFixes: [...(fixed.moreFixes ?? []), ...ways] }
    return o.link === undefined || w.planOperationId === undefined
      ? card
      : o.link(card, w.planOperationId)
  })
  // DF654: a repeat group of one finding (one finding about a whole clone group's operation, as
  // the spindle range) collapses nothing: it joins its cause's card like any operation's finding
  // (counted per tier, as `groupRows` collapses them: a note is no repeat of a warning)
  const repeats = new Map<string, number>()
  const repeat = (v: WarningView): string => `${v.tier}\u0000${v.group?.key ?? ''}`
  for (const v of views)
    if (v.group !== undefined) repeats.set(repeat(v), (repeats.get(repeat(v)) ?? 0) + 1)
  const byCause = new Map<string, number[]>()
  views.forEach((v, i) => {
    const w = warnings[i]!
    // DF1411: with one pair of V-bits the clones of a Line are of the other operations' cause
    const pair = vBitPair(w)
    const repeated = pair === undefined && v.group !== undefined && repeats.get(repeat(v))! > 1
    if (repeated || w.planOperationId === undefined) return
    const key = ['cause', v.tier, w.code, v.title ?? w.rule, pair ?? ''].join('\u0000')
    byCause.set(key, [...(byCause.get(key) ?? []), i])
  })
  for (const [key, at] of byCause) {
    if (at.length < 2) continue
    const members = at.map((i) => views[i]!)
    const texts = members.map((m) => (typeof m.text === 'string' ? m.text : ''))
    const same = texts.every((t) => t === texts[0])
    const fix = apply === undefined ? undefined : groupFix(at.map((i) => fixes[i]))
    // DF1411: one sentence for a pair of V-bits, however many operations
    const pair = vBitPairFinding(at.map((i) => warnings[i]!))
    // each operation's own sentence when they differ ("Pocket 1: …")
    const text = same
      ? undefined
      : pair !== undefined
        ? findingText(pair, units, findingNames(plan))
        : sentences(
            members.map((m, k) => ({
              key: m.id,
              text: m.subject === undefined ? texts[k]! : `${m.subject}: ${texts[k]}`,
            })),
          )
    for (const i of at)
      views[i] = {
        ...views[i]!,
        group: {
          key,
          of: views[i]!.title ?? '',
          operations: true,
          ...(text === undefined ? {} : { text }),
          ...(fix === undefined || apply === undefined ? {} : { fix: fixView(fix, apply) }),
        },
      }
  }
  return views
}

/** A fix as the warning list shows it: its label, its edits sent, its tip (DF891). */
function fixView(
  fix: FindingFix,
  apply: (edits: readonly FindingEdit[]) => void,
): { label: string; onApply: () => void; tip?: string } {
  return {
    label: fix.label,
    onApply: () => apply(fix.edits),
    ...(fix.tip === undefined ? {} : { tip: fix.tip }),
  }
}
