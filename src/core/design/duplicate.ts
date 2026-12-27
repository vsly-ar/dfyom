/**
 * `design.duplicate` (QoL DF365): an independent copy of an operation or of a feature placed by a
 * `center` (a hole), at the end of the part, named "<name> copy" (then "copy 2", …) and placed
 * beside the original (beside.ts) unless `offset` is given; an outside profile (FR5) one slot width
 * of stock beyond its slot. One undo step; no link to the original (that is Clones). Facings and
 * chamfers (bound to their edge) and features without a centre (patterns, engravings, Clones,
 * joints) are refused.
 * Doc: docs/modes/design.md#duplicate-df365
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { collect, Err, fail, type AppResult } from '../../shared/result'
import { defineCommand, type AnyCommand } from '../commands/define'
import { NAME_MAX } from '../library/item'
import type { ProjectDoc } from '../project/document'
import { QuantityDtoSchema } from '../quantity/quantity.dto'
import { besideOffset } from './beside'
import { translatedOperation, translatedQuantityDto } from './clones/clones'
import {
  findOperation,
  load,
  PartArg,
  refuseOwned,
  settle,
  shapeEnv,
  Warnings,
  withWarnings,
  writeOperations,
} from './commands'
import { featureKind, ownerOf } from './feature'
import { finish, refuseNestedFeature } from './feature-commands'
import type { FeatureDTO } from './feature.dto'
import { nextIdNumber } from './last-ids'
import type { LoadedPart } from './load'
import { ID_PREFIX, type Operation } from './operation'

/**
 * "<name> copy", else "<name> copy 2", … (a name that already ends in "copy N" counts on from
 * its base); at most NAME_MAX characters.
 */
export function copyName(name: string, taken: ReadonlySet<string>): string {
  const base = name.replace(/ copy( \d+)?$/, '')
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? ' copy' : ` copy ${n}`
    const candidate = base.slice(0, NAME_MAX - suffix.length) + suffix
    if (!taken.has(candidate)) return candidate
  }
}

const refuse = (id: string, message: string, where: string): AppResult<never> =>
  fail('input.malformed', `${id}: ${message}`, {
    issues: [{ path: ['id'], rule: 'notDuplicable', message }],
    where,
  })

/** DF1533: the copy has the original's note (docs/modes/notes.md). */
function copyNote(draft: Draft<ProjectDoc>, partId: string, from: string, to: string): void {
  const notes = draft.parts[partId]?.notes
  const note = notes?.[from]
  if (notes !== undefined && note !== undefined) notes[to] = note
}

const namesOf = (l: LoadedPart): Set<string> =>
  new Set([...l.part.operations.map((o) => o.name), ...l.features.map((f) => f.feature.name)])

const QuantityPair = z.tuple([QuantityDtoSchema, QuantityDtoSchema])

const duplicate = defineCommand({
  kind: 'document',
  name: 'design.duplicate',
  summary: 'Copy an operation or hole to the end of the part, independent of it.',
  title: () => 'Duplicate',
  machine: false,
  args: z.object({
    ...PartArg,
    id: z.string().min(1).max(64).describe('Operation or feature id'),
    offset: z.tuple([z.number(), z.number()]).optional().describe('[u, v] mm; default beside it'),
  }),
  result: z.object({ id: z.string(), warnings: Warnings }),
  run(draft, args, ctx) {
    const where = 'design.duplicate'
    const loaded = load(draft, args.partId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const ops = l.part.operations
    // an owned operation stands for its feature (as Make Clones… takes it)
    const owned = ops.find((o) => o.id === args.id)
    const featureId = owned === undefined ? args.id : ownerOf(owned)
    const loadedFeature = l.features.find((f) => f.feature.id === featureId)
    if (loadedFeature !== undefined) {
      const nested = refuseNestedFeature(l, loadedFeature.feature.id, where)
      if (nested.isErr()) return nested
      const dto = l.dto.features?.find((f) => f.id === featureId)
      const spec = featureKind(loadedFeature.feature.kind)
      const center = QuantityPair.safeParse(dto?.['center'])
      if (dto === undefined || spec.isNone() || !center.success)
        return refuse(args.id, `a ${loadedFeature.feature.kind} cannot be duplicated`, where)
      const ids = ops.filter((o) => ownerOf(o) === featureId).map((o) => o.id)
      const offset =
        args.offset ?? besideOffset(l.part, l.stock, ids, l.units, ctx.services.region2d)
      const moved = collect(center.data.map((q, i) => translatedQuantityDto(q, offset[i]!)))
      if (moved.isErr()) return Err(moved.unwrapErr().withContext(where))
      const k = spec.unwrap()
      const copy: FeatureDTO = {
        ...(JSON.parse(JSON.stringify(dto)) as FeatureDTO),
        id: `${k.idPrefix}${nextIdNumber(draft, args.partId, k.idPrefix)}`,
        name: copyName(dto.name, namesOf(l)),
        center: moved.unwrap(),
      }
      const feature = k.fromDTO(copy)
      if (feature.isErr()) return Err(feature.unwrapErr().withContext(where))
      return finish(draft, args.partId, l, k, feature.unwrap(), undefined, where, ctx).map((r) => {
        copyNote(draft, args.partId, dto.id, r.featureId)
        return { id: r.featureId, warnings: r.warnings }
      })
    }
    const index = findOperation(l.part, args.id, undefined, where)
    if (index.isErr()) return Err(index.unwrapErr())
    const nestedOrOwned = refuseOwned(l, index.unwrap(), where)
    if (nestedOrOwned.isErr()) return nestedOrOwned
    const op = ops[index.unwrap()]!
    if (op.kind === 'facing' || op.kind === 'chamfer')
      return refuse(args.id, `a ${op.kind} cannot be duplicated`, where)
    const offset =
      args.offset ?? besideOffset(l.part, l.stock, [op.id], l.units, ctx.services.region2d)
    const moved = translatedOperation(op, offset)
    if (moved.isErr()) return Err(moved.unwrapErr().withContext(where))
    const id = `${ID_PREFIX[op.kind]}${nextIdNumber(draft, args.partId, ID_PREFIX[op.kind])}`
    const copy = { ...moved.unwrap(), id, name: copyName(op.name, namesOf(l)) } as Operation
    const env = shapeEnv(l, ctx.services.region2d)
    const settled = settle([...ops, copy], l.stock, id, false, where, env, ops)
    if (settled.isErr()) return settled
    writeOperations(draft, args.partId, settled.unwrap())
    copyNote(draft, args.partId, op.id, id)
    return withWarnings({ id }, l, settled.unwrap(), ctx, where)
  },
})

export const DUPLICATE_COMMANDS: readonly AnyCommand[] = [duplicate]
