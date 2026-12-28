// Design's DFM warnings as warning-list rows: the view of one (`warningView`), the views of a list
// (`designWarningViews`: hard ones first, one card per cause with one fix for all, UXD-15) and the
// one count of them (`designWarningCount`), used by the status bar, the part's Warnings, the
// viewport summary and the recreate result.
// Doc: docs/conventions/ui.md#warnings-and-dfm
import { createElement, useCallback } from 'react'
import { SPLIT_CODE } from '../../../../core/design/split/pieces'
import type { DfmWarning } from '../../../../core/geometry/model'
import { modelDiffersKey, restored } from '../../../../core/plan/finding-key'
import { plansPart } from '../../../../core/plan/plan-parts'
import { cloneGroupOf, withSourceIds } from '../../../../core/plan/labels'
import { applyMessages } from '../../messages/apply'
import { designMessages } from '../../messages/design'
import { dfmMessages } from '../../messages/dfm'
import { infoMessages } from '../../messages/info'
import { planMessages } from '../../messages/plan'
import {
  groupRows,
  newGestureId,
  type WarningDismissal,
  type WarningTier,
  type WarningView,
} from '../../ui'
import styles from './Design.module.css'
import { featureOfWarning } from './feature-view'
import type { FixIn } from './FeatureInspector'
import { dfmNames, pendingApply, updateArgs, type DesignPart } from './model'
import { useCommand } from './useDesign'

export const warningLabels = {
  list: dfmMessages.listTitle,
  dismiss: dfmMessages.dismiss,
  dismissed: dfmMessages.dismissed,
  restore: dfmMessages.restore,
  show: dfmMessages.show,
  hide: dfmMessages.hide,
  tier: dfmMessages.severity,
  // DF228 RL10: a card's title (i) ("About Sharp inside corner")
  about: infoMessages.about,
  group: { ...dfmMessages.group, operations: planMessages.warnings.operations },
}

const MODEL_CODE: DfmWarning['code'] = 'dfm.modelDiffers'

const plansOf = (part: DesignPart) =>
  Object.values(part.doc.plans).filter((p) => p.status !== 'archived' && plansPart(p, part.dto.id))
/** A dismissal is kept by the part's plans: without one there is nowhere to keep it. */
const hasPlan = (part: DesignPart): boolean => plansOf(part).length > 0

/**
 * The dismissed differences from the model, kept by the part's plans (one undo step for all).
 * Doc: docs/modes/reference-model.md#dismissing-a-wanted-difference
 */
export function useDesignDismissal(
  part: DesignPart | undefined,
  dismissed: readonly DfmWarning[] | undefined,
): WarningDismissal | undefined {
  const call = useCommand()
  if (part === undefined || !hasPlan(part)) return undefined
  const set = (next: (was: readonly string[]) => readonly string[]) => {
    const gesture = { gesture: newGestureId() }
    void (async () => {
      for (const p of plansOf(part)) {
        const was = p.dismissed ?? []
        const now = next(was)
        if (now.length === was.length) continue
        const r = await call('plan.update', { planId: p.id, dismissed: [...now] }, gesture)
        if (!r.ok) break
      }
    })()
  }
  return {
    items: designWarningViews(dismissed ?? [], part),
    onDismiss: (keys) => set((was) => [...was, ...keys.filter((k) => !was.includes(k))]),
    onRestore: (keys) => set((was) => restored(was, keys)),
  }
}

/** View of one DFM warning for the warning lists (soft with a clock while Apply may change it). */
export function warningView(
  w: DfmWarning,
  part: DesignPart,
  apply: ((w: DfmWarning, source: string) => void) | undefined,
  onSelect?: (operationId: string) => void,
  /** v0.4 (U1): the fix of a finding on a feature or an owned operation ("Fix in Hole 1"). */
  fixIn?: FixIn,
): WarningView {
  // a finding names an operation, or a feature (F5: Clones notes carry the feature id)
  const names = dfmNames(part.dto)
  const split = w.code === SPLIT_CODE
  const source = dfmMessages.suggestionSource(w, part.units)
  const elsewhere = fixIn?.(w)
  if (elsewhere !== undefined || featureOfWarning(part, w) !== undefined) apply = undefined // an owned operation is fixed in its feature, never directly
  // DF182: the same finding on every position of a clone group is one row; its text with the
  // instances' ids read as their source's tells whether two findings are the same
  const clone = cloneGroupOf(part.dto, w.operation)
  const group =
    clone === undefined || split
      ? undefined
      : {
          key: [
            clone.key,
            w.code,
            w.parameter ?? '',
            dfmMessages.text(w, part.units, {
              item: (id) => names.item(withSourceIds(part.dto, id)),
              surface: (id) => names.surface(withSourceIds(part.dto, id)),
            }),
          ].join('\u0000'),
          of: clone.of,
          ...(onSelect ? { onSelect: () => onSelect(clone.featureId) } : {}),
        }
  return {
    // DF1405: one operation may place several shapes
    id: `${w.code}:${w.operation}:${w.parameter ?? String(w.params['shapeId'] ?? '')}`,
    tier: pendingApply(w) ? 'soft' : dfmMessages.tier(w),
    ...(pendingApply(w) ? { pendingApply: applyMessages.warningPending } : {}),
    // DF228 RL10: the title on the card, the sentence behind its (i)
    title: dfmMessages.title(w),
    text: dfmMessages.text(w, part.units, names),
    // a split finding names the split, not an operation (design review U9: was "Unknown operation")
    subject: split
      ? designMessages.split.title
      : w.code === MODEL_CODE
        ? String(w.params['reference'])
        : names.item(w.operation),
    ...(w.code === MODEL_CODE && hasPlan(part) ? { dismissKey: modelDiffersKey(w.params) } : {}),
    // a shape that no operation uses is not in the operation list (DF1405)
    ...(onSelect && w.operation !== 'stock' && w.operation !== w.params['shapeId'] && !split
      ? { onSelect: () => onSelect(w.operation) }
      : {}),
    ...(apply && source !== undefined && w.suggestion
      ? {
          fix: {
            label: dfmMessages.useValue(w.suggestion.relation, source),
            onApply: () => apply(w, source),
          },
        }
      : elsewhere !== undefined
        ? { fix: elsewhere }
        : {}),
    ...(group === undefined ? {} : { group }),
  }
}

const ORDER: Record<WarningTier, number> = { error: 0, hard: 1, soft: 2 }

export interface DesignWarningViewOptions {
  /** Takes over the suggested value of every one of these warnings, as one undo step. */
  readonly apply?: ((fixes: readonly SuggestedFix[]) => void) | undefined
  readonly onSelect?: ((operationId: string) => void) | undefined
  readonly fixIn?: FixIn | undefined
  /** UXP13: the row with its way to Plan (`design-plan-link.tsx`). */
  readonly link?: ((view: WarningView, w: DfmWarning) => WarningView) | undefined
}

/** A warning's suggested value, as `warningView` hands it to its fix. */
export interface SuggestedFix {
  readonly w: DfmWarning
  readonly source: string
}

/**
 * UXD-15: the rows of a list of Design warnings, in Plan's order and grouping (`planWarningViews`):
 * hard ones first, then notes, each tier in the core's order; one cause on several operations is
 * one card naming them, with one fix for all when each has the same. A clone group (DF182) stays
 * its own card.
 */
export function designWarningViews(
  warnings: readonly DfmWarning[],
  part: DesignPart,
  o: DesignWarningViewOptions = {},
): WarningView[] {
  const apply = o.apply
  const ids = new Map<string, number>()
  const items = warnings
    .map((w) => {
      let fix: SuggestedFix | undefined
      const view = warningView(
        w,
        part,
        apply === undefined ? undefined : (v, source) => apply([{ w: v, source }]),
        o.onSelect,
        o.fixIn,
      )
      const source = dfmMessages.suggestionSource(w, part.units)
      // the card's own fix is the suggested value, not a way to a feature or a command of its own
      if (view.fix !== undefined && source !== undefined && o.fixIn?.(w) === undefined)
        fix = { w, source }
      // UXD-08: two warnings of one operation and parameter are two rows, never one list key
      const n = ids.get(view.id) ?? 0
      ids.set(view.id, n + 1)
      const own = n === 0 ? view : { ...view, id: `${view.id}#${n}` }
      return { w, view: o.link === undefined ? own : o.link(own, w), fix }
    })
    .sort((a, b) => ORDER[a.view.tier] - ORDER[b.view.tier])
  const repeats = new Map<string, number>()
  const repeat = (v: WarningView): string => `${v.tier}\u0000${v.group?.key ?? ''}`
  for (const { view } of items)
    if (view.group !== undefined) repeats.set(repeat(view), (repeats.get(repeat(view)) ?? 0) + 1)
  const byCause = new Map<string, number[]>()
  items.forEach(({ w, view }, i) => {
    if (view.group !== undefined && repeats.get(repeat(view))! > 1) return
    const pending = view.pendingApply === undefined ? '' : 'pending'
    const key = ['cause', view.tier, pending, w.code, view.title ?? ''].join('\u0000')
    byCause.set(key, [...(byCause.get(key) ?? []), i])
  })
  const views = items.map((x) => x.view)
  for (const [key, at] of byCause) {
    if (at.length < 2) continue
    const members = at.map((i) => views[i]!)
    const texts = members.map((m) => String(m.text))
    const fixes = at.map((i) => items[i]!.fix)
    const label = members[0]!.fix?.label
    const all =
      apply !== undefined &&
      label !== undefined &&
      fixes.every((f): f is SuggestedFix => f !== undefined) &&
      members.every((m) => m.fix?.label === label)
        ? { label, onApply: () => apply(fixes) }
        : undefined
    const text = texts.every((t) => t === texts[0])
      ? undefined
      : createElement(
          'ul',
          { className: styles['findingTexts'] },
          members.map((m, k) =>
            createElement(
              'li',
              { key: m.id },
              m.subject === undefined ? texts[k] : `${String(m.subject)}: ${texts[k]}`,
            ),
          ),
        )
    for (const i of at)
      views[i] = {
        ...views[i]!,
        group: {
          key,
          of: views[i]!.title ?? '',
          operations: true,
          ...(text === undefined ? {} : { text }),
          ...(all === undefined ? {} : { fix: all }),
        },
      }
  }
  return views
}

/** UXD-15: the one count of a list: its cards, by whether they are warnings or notes. */
export function designWarningCount(
  warnings: readonly DfmWarning[],
  part: DesignPart,
): { readonly warnings: number; readonly notes: number } {
  const rows = groupRows(designWarningViews(warnings, part), true)
  const notes = rows.filter((r) => r.item.tier === 'soft').length
  return { warnings: rows.length - notes, notes }
}

/**
 * Takes over the suggested values of warnings: one update per operation, all as one gesture (one
 * undo step). Owned operations are changed through their feature, never here.
 */
export function useSuggestedFixes(
  part: DesignPart | undefined,
): (fixes: readonly SuggestedFix[]) => void {
  const call = useCommand()
  return useCallback(
    (fixes) => {
      if (part === undefined) return
      const gesture = fixes.length > 1 ? { gesture: newGestureId() } : undefined
      void (async () => {
        for (const { w, source } of fixes) {
          const op = part.dto.operations.find((o) => o.id === w.operation)
          if (op === undefined || op.featureId !== undefined || w.parameter === undefined) continue
          const r = await call(
            `design.${op.kind}.update`,
            { partId: part.dto.id, operationId: op.id, ...updateArgs(op, w.parameter, source) },
            gesture,
          )
          if (!r.ok) break
        }
      })()
    },
    [part, call],
  )
}
