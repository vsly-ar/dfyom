/**
 * A plan whose own copy of the design holds mirrored copies in the wrong place (placed by an
 * earlier version, design/clones/misplaced.ts). The overcut comparison cannot see it: the plan cuts
 * its copy of the part as it is stored. So the program stops as with an overcut, from the documents
 * alone. Also a plan taken before the design was put right, until it is updated.
 * Doc: docs/modes/clones-mirror.md#copies-placed-by-an-earlier-version
 */
import type { AppResult } from '../../shared/result'
import { hasCentreRows, readsNewCentre, type Clones } from '../design/clones/clones'
import { misplacedCopies, misplacedInPart, samePlace } from '../design/clones/misplaced'
import { loadFeatures } from '../design/feature'
import { partFromDTO } from '../design/operation'
import type { PartDTO } from '../design/part.dto'
import { partBoxStock } from '../design/workpiece'
import type { Region2dPort } from '../geometry/2d/port'
import { Snapshot } from '../library/snapshot'
import { Stock } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import type { PlanWarning } from './checks'
import { PART_ID_STEP, renamePartIds } from './plan-parts'
import type { PlanDTO, SetupDTO } from './plan.dto'

interface Wrong {
  /** Names of the Clones. */
  readonly clones: readonly string[]
  /** The design has them right: only the plan's copy is old. */
  readonly update: boolean
}

/** What setup `setup` says of the plan's copies; none where every one is in its place. */
export function misplacedCopyFindings(
  /** The document as stored: a plan as it is machined leaves the laser's operations out. */
  doc: ProjectDoc,
  planId: string,
  setup: Pick<SetupDTO, 'id' | 'name'>,
  region2d: Region2dPort | undefined,
): PlanWarning[] {
  const plan = Object.hasOwn(doc.plans, planId) ? doc.plans[planId] : undefined
  if (plan === undefined) return []
  const { design } = plan
  const cut = new Set(design.part.operations.map((o) => o.id))
  const parts = design.parts ?? [{ id: design.partId, taken: design.taken }]
  return parts.flatMap(({ id, taken }, i) => {
    const wrong = wrongIn(doc, plan, id, taken, i, cut, region2d)
    if (wrong === undefined) return []
    const clones = wrong.clones.join(', ')
    const fix = wrong.update
      ? 'the design has them right: update the plan from the design'
      : `send the rows again in the design (design.clones.update) and update the plan`
    return [
      {
        code: 'plan.overcut' as const,
        severity: 'error' as const,
        message: `${setup.name}: mirrored copies of ${clones} (${taken.name}) are not where the design puts them: ${fix}`,
        rule: 'misplacedCopies',
        params: { setupId: setup.id, clones, part: taken.name, update: wrong.update ? 1 : 0 },
      },
    ]
  })
}

function wrongIn(
  doc: ProjectDoc,
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
  partId: string,
  taken: PartDTO,
  index: number,
  cut: ReadonlySet<string>,
  region2d: Region2dPort | undefined,
): Wrong | undefined {
  const from = taken.derivedFrom
  // the ids as the plan's part has them (a plan of several parts renames them)
  const planned = renamePartIds(taken, index * PART_ID_STEP).operations
  const isCut = new Set(taken.operations.flatMap((o, i) => (cut.has(planned[i]!.id) ? [o.id] : [])))
  const isCutHere = (ids: readonly string[]) => ids.some((id) => isCut.has(id))
  const designPart = from?.partId ?? partId
  const inDesign = misplacedInPart(doc, designPart, region2d)
  // what the copy cannot tell alone: a piece holds the copies of its source without the Clones, and
  // a plan leaves out an item that is switched off, which a mirror line may run through
  const alone = (id: string) => from === undefined && judgesItself(taken, id)
  const same = inDesign.filter((m) => !alone(m.featureId) && isCutHere(m.operations))
  if (same.length > 0) return { clones: same.map((m) => m.name), update: false }
  const judgedOwn = from === undefined ? judged(plan, taken, doc, region2d) : []
  const wrong = judgedOwn.filter((m) => isCutHere(m.operations)).map((m) => m.name)
  if (wrong.length > 0) return { clones: wrong, update: inDesign.length === 0 }
  // the design is right: its copies as they are now are the measure
  const older = olderThanDesign(doc, partId, taken, isCut)
  return older.length === 0 ? undefined : { clones: older, update: true }
}

/** The plan's copy judged by its own rows. */
function judged(
  plan: Pick<PlanDTO, 'design' | 'snapshots'>,
  taken: PartDTO,
  doc: ProjectDoc,
  region2d: Region2dPort | undefined,
) {
  if (taken.features?.some((f) => f.kind === 'clones') !== true) return []
  const { design } = plan
  const dto = design.stock ?? plan.snapshots.find((s) => s.id === design.part.stock)
  const stock = dto === undefined ? undefined : read(Snapshot.fromDTO(dto))?.values
  const part = read(partFromDTO(taken))
  const features = read(loadFeatures(taken))
  if (!(stock instanceof Stock) || part === undefined || features === undefined) return []
  return misplacedCopies(
    {
      part,
      features,
      shapes: taken.shapes ?? [],
      stock: partBoxStock(stock, part.frame),
      units: doc.unitSystem,
    },
    region2d,
  )
}

/**
 * The Clones whose copies stand elsewhere in the plan's copy than in the design now, of those an
 * earlier version misplaced (`readsNewCentre`) that the copy cannot judge itself.
 */
function olderThanDesign(
  doc: ProjectDoc,
  partId: string,
  taken: PartDTO,
  isCut: ReadonlySet<string>,
): string[] {
  const from = taken.derivedFrom
  const source = own(doc, from?.partId ?? partId)
  const now =
    from === undefined
      ? source
      : Object.values(doc.parts).find(
          (p) => p.derivedFrom?.partId === from.partId && p.derivedFrom.index === from.index,
        )
  if (source?.features === undefined || now === undefined) return []
  const model = read(partFromDTO(source))
  const features = loadFeatures(source).unwrapOr([])
  const before = read(partFromDTO(taken))
  const after = read(partFromDTO(now))
  if (model === undefined || before === undefined || after === undefined) return []
  return features.flatMap(({ feature }) => {
    if (feature.kind !== 'clones') return []
    const c = feature as Clones
    if (!hasCentreRows(c) || !readsNewCentre(c, model.operations, source.shapes ?? [])) return []
    if (from === undefined && judgesItself(taken, c.id)) return []
    const copies = (ops: typeof before.operations) =>
      new Map(ops.filter((o) => o.id.startsWith(`${c.id}_`)).map((o) => [o.id, o]))
    const then = copies(before.operations)
    const there = copies(after.operations)
    const moved = [...then].some(([id, o]) => {
      const x = there.get(id)
      return isCut.has(id) && (x === undefined || !samePlace(o, x))
    })
    return moved ? [c.name] : []
  })
}

/** A record that does not read is the plan's own refusal, before any program. */
const read = <T>(r: AppResult<T>): T | undefined => (r.isOk() ? r.unwrap() : undefined)

/** Whether `taken` holds Clones `id` with every item its mirror rows run through. */
function judgesItself(taken: PartDTO, id: string): boolean {
  const c = read(loadFeatures(taken))?.find((lf) => lf.feature.id === id)?.feature
  const has = new Set(taken.operations.flatMap((o) => [o.id, o.featureId ?? o.id]))
  return (
    c !== undefined &&
    (c as Clones).rows.every(
      (r) => r.kind !== 'mirror' || r.about === undefined || has.has(r.about),
    )
  )
}

const own = (doc: ProjectDoc, id: string): PartDTO | undefined =>
  Object.hasOwn(doc.parts, id) ? doc.parts[id] : undefined
