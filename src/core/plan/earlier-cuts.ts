/**
 * What is known about the cuts made before a program starts (hardening DF691): a toolpath may
 * count on an earlier operation only when the program cuts it first or it is proven finished.
 * Pure, headless; the run's record gives it (`src/core/run/earlier-cuts.ts`).
 * Doc: docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691
 */
import type { MachiningSection } from './passes/sections'

export interface EarlierCuts {
  /** Plan operations (of any setup) and passes proven finished, by id. */
  readonly proven: ReadonlySet<string>
}

/** Nothing is known: nothing counts as cut. */
export const NOTHING_PROVEN: EarlierCuts = { proven: new Set() }

/** Whether a section (an operation's consecutive passes) is proven finished. */
export function sectionProven(
  s: MachiningSection,
  enabled: ReadonlySet<string>,
  cuts: EarlierCuts,
): boolean {
  if (cuts.proven.has(s.planOperationId)) return true
  const passes = s.passes.filter((p) => enabled.has(p.id))
  return passes.length > 0 && passes.every((p) => cuts.proven.has(p.id))
}
