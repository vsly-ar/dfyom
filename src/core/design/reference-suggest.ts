// Sending recognised operations (v0.6 IM8/IM9): a row's `suggest.from` first, then its command
// with the placeholders filled – `$from` = the shape `from` made, `$placeAt` = that call's placed
// centre, `$plane` = the plane of `suggest.plane` (`design.plane.set`, sent once per equal plane),
// `$op:<n>` = the operation made for row n (`$op:<n>.floor`: its floor surface, DF188) –
// then its `also` rows and clones. Shared by
// the "Recreate operations…" dialog and the tests, so the UI sends exactly what an agent is told
// to send.
// Doc: docs/modes/import.md#recognition-from-a-model-to-operations
import { Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { ExistingOperation } from './reference-existing'
import type { RecognisedOperation } from './reference-operations'

/** What earlier calls of the same recreation gave. */
export interface SuggestionFill {
  /** `shapeIds[0]` of the row's `design.shape.import { from }`. */
  readonly shapeId?: string | undefined
  /** `section.shapes[0].placeAt.center` of that call (face frame, mm). */
  readonly center?: readonly number[] | undefined
  /** `planeId` of the row's `design.plane.set`. */
  readonly planeId?: string | undefined
  /** The operation (or feature) id made per row, by row index. */
  readonly opIds: readonly (string | undefined)[]
}

/** `$op:<n>` or `$op:<n>.<surface>`: the row and the surface suffix (with its dot, or ''). */
const OP_PLACEHOLDER = /^\$op:(\d+)(\.[A-Za-z][\w[\].]*)?$/
const opPlaceholder = (v: unknown): { row: number; surface: string } | undefined => {
  if (typeof v !== 'string') return undefined
  const m = OP_PLACEHOLDER.exec(v)
  return m === null ? undefined : { row: Number(m[1]), surface: m[2] ?? '' }
}

/**
 * `value` with every placeholder replaced (one without a value stays as written). The centre is
 * written in mm: a bare number would be inches in an inch project (DF1382).
 */
export function fillSuggestion(value: unknown, fill: SuggestionFill): unknown {
  if (value === '$from') return fill.shapeId ?? value
  if (value === '$placeAt')
    return fill.center === undefined ? value : fill.center.map((c) => `${c} mm`)
  if (value === '$plane') return fill.planeId ?? value
  const op = opPlaceholder(value)
  if (op !== undefined) {
    const id = fill.opIds[op.row]
    return id === undefined ? value : `${id}${op.surface}`
  }
  if (Array.isArray(value)) return value.map((v) => fillSuggestion(v, fill))
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillSuggestion(v, fill)]))
  return value
}

/** The rows a row's args point at (`$op:<n>`): it can only be sent with them. */
export function rowNeeds(row: RecognisedOperation): number[] {
  const out = new Set<number>()
  const walk = (v: unknown): void => {
    const op = opPlaceholder(v)
    if (op !== undefined) out.add(op.row)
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
 * first refusal (`onRefused` gets its row); returns how many rows were added.
 */
export async function recreateOperations(
  rows: readonly RecognisedOperation[],
  chosen: ReadonlySet<number>,
  partId: string,
  send: SendCall,
  onRefused?: (row: number) => void,
): AsyncAppResult<number> {
  let at = 0
  const r = await sendRows(rows, chosen, partId, send, (row) => (at = row))
  if (r.isErr()) onRefused?.(at)
  return r
}

async function sendRows(
  rows: readonly RecognisedOperation[],
  chosen: ReadonlySet<number>,
  partId: string,
  send: SendCall,
  onRow: (row: number) => void,
): AsyncAppResult<number> {
  const opIds: (string | undefined)[] = []
  const planeIds = new Map<string, string>()
  let added = 0
  // DF1612: a row the part has already is its operation, for the rows that build on it
  for (const [i, row] of rows.entries()) opIds[i] = row.existing?.operationId
  for (const [i, row] of rows.entries()) {
    if (!chosen.has(i)) continue
    onRow(i)
    const old = row.existing
    for (const gone of old?.remove ?? []) {
      const r = await send(
        gone.kind === 'feature' ? 'design.feature.remove' : 'design.operation.remove',
        {
          partId,
          ...(gone.kind === 'feature' ? { featureId: gone.id } : { operationId: gone.id }),
        },
      )
      if (r.isErr()) return r
    }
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
    let planeId: string | undefined
    if (row.suggest.plane !== undefined) {
      // slopes that share a plane share its record
      const key = JSON.stringify(row.suggest.plane)
      planeId = planeIds.get(key)
      if (planeId === undefined) {
        const made = await send('design.plane.set', { partId, ...row.suggest.plane })
        if (made.isErr()) return made
        planeId = (made.unwrap() as { planeId: string }).planeId
        planeIds.set(key, planeId)
      }
    }
    const args = fillSuggestion(row.suggest.args, { shapeId, center, planeId, opIds }) as object
    if (old?.replace === 'update') {
      const changed = await updateOperation(row, old, args, partId, send)
      if (changed.isErr()) return changed
      added++
      continue
    }
    const r = await send(row.suggest.command, {
      partId,
      ...(old?.replace === 'remake' ? { name: old.name } : {}),
      ...args,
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

/**
 * DF1612: a changed row on the operation it stands for: its id, name, tool and settings stay, what
 * the model says changes. The shape it had goes when nothing else uses it (a refusal keeps it).
 */
async function updateOperation(
  row: RecognisedOperation,
  old: ExistingOperation,
  args: object,
  partId: string,
  send: SendCall,
): AsyncAppResult<unknown> {
  // a suggestion without `on` is on the row's face, the operation may be on a floor
  const on = 'on' in args || old.on === row.face ? {} : { on: row.face }
  const r = await send(row.suggest.command.replace(/\.add$/, '.update'), {
    partId,
    ...(old.featureId === undefined
      ? { operationId: old.operationId }
      : { featureId: old.featureId }),
    ...(row.kind === 'chamfer' ? {} : on),
    ...args,
  })
  if (r.isErr()) return r
  if (old.clonesId !== undefined && row.suggest.clones !== undefined) {
    const c = await send('design.clones.update', {
      partId,
      featureId: old.clonesId,
      ...row.suggest.clones,
    })
    if (c.isErr()) return c
  }
  if (old.shapeId !== undefined && row.suggest.from !== undefined)
    await send('design.shape.remove', { partId, shapeId: old.shapeId })
  return r
}
