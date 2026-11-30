/**
 * STEP into references (v0.6 IM6): the prepared input of `design.reference.import` for a `.step` /
 * `.stp` file. The file is copied into the project as an asset (the source of truth), converted in
 * the short-lived import worker (`step.import`, ADR 0022), and each chosen body is stored as a
 * binary STL asset, so every reference tool reads it as an imported STL.
 * Doc: docs/modes/import.md#conversion
 */
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { CommandContext } from '../commands/context'
import { STEP_LIMITS, stlBytes, type Box3, type StepBody } from '../import/step/step'
import { stepImportTask } from '../import/step/task'
import type { AssetRef } from '../project/assets'

/** `.step` / `.stp`, any case. */
export const isStepPath = (path: string): boolean => /\.(step|stp)$/i.test(path)

/** One body of the file, its mesh stored. */
export interface PreparedBody {
  readonly name: string
  /** Position in the file (0-based). */
  readonly index: number
  readonly asset: AssetRef
  readonly triangles: number
  /** mm, as stored in the STL (float32). */
  readonly bounds: Box3
  readonly volume: number
  readonly closed: boolean
  /** The mesh (mm) and its B-rep face ranges, for orientation (IM7); not stored in the record. */
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly faces: Uint32Array
}

export interface PreparedStep {
  readonly kind: 'step'
  readonly step: AssetRef
  readonly fileUnit?: string
  /** Every body of the file, in file order (for the result's list). */
  readonly all: readonly { readonly name: string; readonly triangles: number; bounds: Box3 }[]
  /** The chosen bodies. */
  readonly bodies: readonly PreparedBody[]
}

/** The bodies `names` asks for (all without it); `unknownBody` names the file's bodies. */
export function chooseBodies(
  bodies: readonly StepBody[],
  names: readonly string[] | undefined,
  where: string,
): AppResult<{ body: StepBody; index: number }[]> {
  const indexed = bodies.map((body, index) => ({ body, index }))
  if (names === undefined) return Ok(indexed)
  const out: { body: StepBody; index: number }[] = []
  for (const [i, name] of names.entries()) {
    const hit = indexed.find((x) => x.body.name === name)
    if (hit === undefined)
      return fail('input.malformed', `${name}: no such body in the file`, {
        issues: [
          {
            path: ['bodies', i],
            rule: 'unknownBody',
            message: `the file's bodies: ${bodies.map((b) => b.name).join(', ')}`,
          },
        ],
        where,
      })
    if (!out.includes(hit)) out.push(hit)
  }
  return Ok(out)
}

/**
 * Copies the STEP into the project, converts it in the import worker and stores the chosen
 * bodies' meshes. Nothing is recorded yet (the command's `run` writes the records).
 */
export async function prepareStep(
  path: string,
  bodies: readonly string[] | undefined,
  ctx: CommandContext,
  where: string,
): AsyncAppResult<PreparedStep> {
  const session = ctx.services.project
  if (session === undefined)
    return fail('internal.unexpected', 'no project session configured', { where })
  const stored = await session.importAsset(path, {
    maxBytes: STEP_LIMITS.maxBytes,
    format: 'step',
  })
  if (stored.isErr()) return Err(stored.unwrapErr().withContext(where))
  const step = stored.unwrap()
  const file = session.assetFile(step.path)
  if (file.isErr()) return Err(file.unwrapErr().withContext(where))
  const read = await ctx.services.workers.run(
    stepImportTask,
    { path: file.unwrap() },
    { signal: new AbortController().signal, progress: () => undefined },
  )
  if (read.isErr()) return Err(read.unwrapErr().withContext(where, { path }))
  const { bodies: all, fileUnit } = read.unwrap()
  const chosen = chooseBodies(all, bodies, where)
  if (chosen.isErr()) return chosen
  const prepared: PreparedBody[] = []
  for (const { body, index } of chosen.unwrap()) {
    const asset = await session.storeAsset(stlBytes(body), 'stl')
    if (asset.isErr()) return Err(asset.unwrapErr().withContext(where, { body: body.name }))
    prepared.push({
      name: body.name,
      index,
      asset: asset.unwrap(),
      triangles: body.triangles,
      bounds: body.bounds,
      volume: body.volume,
      closed: body.closed,
      positions: body.positions,
      indices: body.indices,
      faces: body.faces,
    })
  }
  return Ok({
    kind: 'step' as const,
    step,
    ...(fileUnit === undefined ? {} : { fileUnit }),
    all: all.map((b) => ({ name: b.name, triangles: b.triangles, bounds: b.bounds })),
    bodies: prepared,
  })
}
