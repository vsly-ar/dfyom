// Sending recognised operations (v0.6 IM8/IM9): a row's `suggest.from` first, then its command
// with the placeholders filled – `$from` = the shape `from` made, `$placeAt` = that call's placed
// centre, `$op:<n>` = the operation made for row n – then its `also` rows and clones. Shared by
// the "Recreate operations…" dialog and the tests, so the UI sends exactly what an agent is told
// to send.
// Doc: docs/modes/import.md#recognition-from-a-model-to-operations
import { Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { RecognisedOperation } from './reference-operations'

/** What earlier calls of the same recreation gave. */
export interface SuggestionFill {
  /** `shapeIds[0]` of the row's `design.shape.import { from }`. */
  readonly shapeId?: string | undefined
  /** `section.shapes[0].placeAt.center` of that call (face frame, mm). */
  readonly center?: readonly number[] | undefined
  /** The operation (or feature) id made per row, by row index. */
  readonly opIds: readonly (string | undefined)[]
}

/** `value` with every placeholder replaced (one without a value stays as written). */
export function fillSuggestion(value: unknown, fill: SuggestionFill): unknown {
  if (value === '$from') return fill.shapeId ?? value
  if (value === '$placeAt') return fill.center === undefined ? value : fill.center.map(String)
  if (typeof value === 'string' && value.startsWith('$op:'))
    return fill.opIds[Number(value.slice(4))] ?? value
  if (Array.isArray(value)) return value.map((v) => fillSuggestion(v, fill))
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillSuggestion(v, fill)]))
  return value
}

/** The rows a row's args point at (`$op:<n>`): it can only be sent with them. */
export function rowNeeds(row: RecognisedOperation): number[] {
  const out = new Set<number>()
  const walk = (v: unknown): void => {
    if (typeof v === 'string' && v.startsWith('$op:')) out.add(Number(v.slice(4)))
    else if (Array.isArray(v)) v.forEach(walk)
    else if (typeof v === 'object' && v !== null) Object.values(v).forEach(walk)
  }
  walk(row.suggest.args)
  return [...out]
}

/** Sends one command: the window's `call`, a test's dispatcher. */
export type SendCall = (
  command: string,
  args: Record<string, unknown>,
) => Promise<AppResult<unknown>>

interface Made {
  readonly operationId?: string
  readonly featureId?: string
}

/**
 * Sends the chosen rows (indices into `rows`) in cut order, each as an agent would. Stops at the
 * first refusal; returns how many rows were added.
 */
export async function recreateOperations(
  rows: readonly RecognisedOperation[],
  chosen: ReadonlySet<number>,
  partId: string,
  send: SendCall,
): AsyncAppResult<number> {
  const opIds: (string | undefined)[] = []
  let added = 0
  for (const [i, row] of rows.entries()) {
    if (!chosen.has(i)) continue
    let shapeId: string | undefined
    let center: readonly number[] | undefined
    if (row.suggest.from !== undefined) {
      const shaped = await send('design.shape.import', { partId, from: row.suggest.from })
      if (shaped.isErr()) return shaped
      const v = shaped.unwrap() as {
        shapeIds?: string[]
        section?: { shapes?: { placeAt?: { center?: number[] } }[] }
      }
      shapeId = v.shapeIds?.[0]
      center = v.section?.shapes?.[0]?.placeAt?.center
    }
    const r = await send(row.suggest.command, {
      partId,
      ...(fillSuggestion(row.suggest.args, { shapeId, center, opIds }) as object),
    })
    if (r.isErr()) return r
    const made = r.unwrap() as Made
    opIds[i] = made.operationId ?? made.featureId
    for (const a of row.suggest.also ?? []) {
      const also = await send(row.suggest.command, { partId, ...a })
      if (also.isErr()) return also
    }
    if (row.suggest.clones !== undefined) {
      const c = await send('design.clones.add', {
        partId,
        source:
          made.featureId === undefined
            ? { operationIds: [made.operationId] }
            : { featureId: made.featureId },
        ...row.suggest.clones,
      })
      if (c.isErr()) return c
    }
    added++
  }
  return Ok(added)
}
