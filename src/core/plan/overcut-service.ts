/**
 * The host's answers of the overcut check (`Services.overcut`), kept by exactly their inputs.
 * Doc: docs/architecture/stock-model.md#overcut-check
 *
 * Headless.
 */
import type { AsyncAppResult } from '../../shared/result'
import {
  createKeptAnswers,
  type KeptAnswers,
  type KeptAsk,
  type KeptState,
} from '../commands/kept-answers'
import type { OvercutInput, OvercutResult } from '../stock/overcut'

export type OvercutAsk = KeptAsk<OvercutInput>
export type OvercutState = KeptState<OvercutResult>
export type OvercutService = KeptAnswers<OvercutInput, OvercutResult>

/** Answers kept (the setups of a few plans, some undo steps each). */
export const OVERCUT_KEPT = 32

/** The service over `run` (the compute worker's `plan.overcut`). */
export const createOvercutService = (
  run: (input: OvercutInput, signal: AbortSignal) => AsyncAppResult<OvercutResult>,
  kept = OVERCUT_KEPT,
): OvercutService => createKeptAnswers(run, kept, 'plan.overcut')
