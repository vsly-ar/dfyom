/**
 * Hardening DF93: the messages between a Run window and its file worker, which prepares an
 * external gCode file off the main thread (`analyseGcodeFile`, ≈ 0.6 s at 148 k lines). Envelopes
 * are Zod-checked on receipt; the analysis inside is the worker's own output (checking 148 k lines
 * again would cost the main thread what the worker saves). Results cross as `ResultWire`.
 * Doc: docs/modes/run.md#run-an-external-g-code-file-df93 (Large files, D10)
 */
import { z } from 'zod'
import { analyseGcodeFile, type GcodeFileAnalysis } from '../../../../core/run/gcode-file-analysis'
import { ResultWireSchema } from '../../../../shared/errors/schema'
import { parseWith } from '../../../../shared/parse'
import {
  ctx,
  toDataWire,
  tryCatch,
  type AppResult,
  type ResultWire,
} from '../../../../shared/result'

/** Window → worker: prepare `text`; `id` matches the answer to its request. */
export const FilePrepareRequestSchema = z.object({
  type: z.literal('prepare'),
  id: z.number().int().nonnegative(),
  text: z.string(),
})
export type FilePrepareRequest = z.infer<typeof FilePrepareRequestSchema>

/** Worker → window: the analysis of request `id`, or why it failed. */
export const FilePrepareResponseSchema = z.object({
  type: z.literal('prepared'),
  id: z.number().int().nonnegative(),
  result: ResultWireSchema,
})
export interface FilePrepareResponse {
  readonly type: 'prepared'
  readonly id: number
  readonly result: ResultWire<GcodeFileAnalysis>
}

/**
 * The worker's side: one message in, its answer and the buffers to transfer (the preview's moves)
 * out. A malformed message or a throw in the analysis (a bug) comes back as an error.
 */
export function handleFilePrepare(raw: unknown): {
  readonly response: FilePrepareResponse
  readonly transfer: Transferable[]
} {
  // the request's id where it has one; 0 (never a request's: they start at 1) otherwise
  const id =
    typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'number'
      ? raw.id
      : -1
  const parsed = parseWith(FilePrepareRequestSchema, raw, 'run.fileWorker')
  const result: AppResult<GcodeFileAnalysis> = parsed.isErr()
    ? parsed
    : tryCatch(
        () => analyseGcodeFile(parsed.unwrap().text),
        'internal.unexpected',
        'Preparing the gCode file failed.',
      ).mapErr(ctx('run.fileWorker.prepare', { bytes: parsed.unwrap().text.length }))
  const transfer: Transferable[] = result.isOk()
    ? [result.unwrap().moves.positions.buffer, result.unwrap().moves.rapid.buffer]
    : []
  return {
    response: { type: 'prepared', id: Math.max(id, 0), result: toDataWire(result) },
    transfer,
  }
}
