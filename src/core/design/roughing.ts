/**
 * Roughing operations in the plan's machining view (hardening DF122, slices R1, R4; PW8): since
 * PW8 roughing is a Plan pass (`rough`, plan/passes/roughing.ts builds the `<id>_roughing`
 * operation in memory); Design holds no roughing. What the machining view's readers share lives
 * here: the through profile's skin and the owned-roughing test.
 * Doc: docs/modes/roughing.md#model, docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
import type { UnitSystem } from '../project/document'
import type { Operation, Pocket, Profile } from './operation'

/** DF122 R4 (Q142): a through profile's default skin under its roughing: 0.5 mm / 0.02″. */
export const DEFAULT_SKIN: Readonly<Record<UnitSystem, number>> = { mm: 0.5, inch: 0.508 }

/**
 * How far above its floor a roughing profile stops (mm): its `leave.floor`, by default 0 for a
 * step and the skin (`DEFAULT_SKIN`) for a through profile. A through profile with tabs stops at
 * least at the tabs' top, so the owner's tabs keep their thickness and stay the only tabs (nothing
 * comes loose before they exist); `tabLift` as in `tabHeight` (DF953) and `skinHeight` (DF964). Doc: docs/modes/roughing.md#implementation-r4
 */
export function roughingSkin(op: Profile, units: UnitSystem, tabLift = 0): number {
  const set = op.leave?.floor?.canonical
  if (op.depth.isSome()) return set ?? 0
  // an onion skin stays whole under the roughing, as tabs do
  if (op.skin !== undefined)
    return Math.max(set ?? DEFAULT_SKIN[units], op.skin.thickness.canonical + tabLift)
  const tabs = op.tabs.positions.isSome()
    ? op.tabs.positions.unwrap().length > 0
    : op.tabs.count.canonical > 0
  const skin = set ?? DEFAULT_SKIN[units]
  return tabs ? Math.max(skin, op.tabs.thickness.canonical + tabLift) : skin
}

/** A roughing pocket or profile owned by `roughingOf` (not by a feature). */
export const isOwnedRoughing = (op: Operation): boolean =>
  (op.kind === 'pocket' || op.kind === 'profile') &&
  op.roughing === true &&
  op.roughingOf !== undefined &&
  op.owner.isNone()

/** The kinds that take a roughing pass. */
export type Roughable = Pocket | Profile
