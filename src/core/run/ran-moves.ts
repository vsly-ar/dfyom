/**
 * What the run record keeps of the toolpath that cut an operation (hardening DF1121); made and
 * compared in `moves-now.ts`. Pure, headless.
 * Doc: docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
 */
import { z } from 'zod'

const Key = z.string().max(100)

export const RanMovesSchema = z.object({
  /** `cutPath` as generated, before air was trimmed after the cuts before it (SM-13). */
  path: Key,
  /** `cutPath` as cut, and the key of all it was made from: comparable only while that is equal. */
  served: Key,
  from: Key,
  /** Made in a trusted setup (DF1157): the other mode enters and leaves the cut elsewhere. */
  trusted: z.literal(true).exactOptional(),
})
export type RanMoves = z.output<typeof RanMovesSchema>

/** Whether an operation was cut by the toolpath the plan has now; true when nothing is recorded. */
export type SameMoves = (operationId: string, ran: RanMoves | undefined) => boolean
