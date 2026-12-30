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
  /** DF1186: the operator says everything before the start is cut (`piece: 'cut'`). */
  readonly all?: true | undefined
  /**
   * DF1121: operations finished by another toolpath than the plan's now, with the same inputs (an
   * earlier version of the app): not in `proven`; the refusal says so.
   */
  readonly changed?: ReadonlySet<string>
  /**
   * DF1629: operations finished that the plan cuts otherwise since (`run/edited-cuts.ts`): not in
   * `proven`; the refusal says so.
   */
  readonly edited?: ReadonlySet<string>
  /** DF1692: what the piece may have been cut by, for the place where Z is touched off. */
  readonly here?: CutHere
  /** DF1692: the user says at this start that the piece is new: a spot can be called uncut. */
  readonly newPiece?: true
}

/** What a real machine's record says the piece's up face was cut by (`run/cut-here.ts`). */
export interface CutHere {
  /** Operations cut as the plan has them, by id with their names. */
  readonly same: ReadonlyMap<string, string>
  /** Names of what cut it otherwise: where is not known. */
  readonly other: readonly string[]
  /** No record says anything of it, or the X/Y zero moved since: no spot can be named. */
  readonly unknown?: true
}

/** Whether a plan operation of an earlier setup is proven finished, or said to be. */
export const operationProven = (id: string, cuts: EarlierCuts): boolean =>
  cuts.all === true || cuts.proven.has(id)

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
