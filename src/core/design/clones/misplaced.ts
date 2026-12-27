/**
 * Mirrored copies stored where their rows do not put them: a version before the centres of
 * engraved patterns, marks and finishes were read placed a mirror row's copies `about` such an item,
 * or `keep` copies of one, about another line. Commands write the copies and nothing compares their
 * places on load, so the design says it (`dfm.cloneMisplaced`), and a plan whose own copy of the
 * design holds such copies stops its program (`plan.overcut`, rule `misplacedCopies`).
 * Doc: docs/modes/clones-mirror.md#copies-placed-by-an-earlier-version
 */
import type { Region2dPort } from '../../geometry/2d/port'
import type { DfmWarning } from '../../geometry/model'
import type { Stock } from '../../library/stock'
import type { ProjectDoc, UnitSystem } from '../../project/document'
import { disabledState } from '../disabled'
import { featureSpan, ownedOperationId, type LoadedFeature } from '../feature'
import { loadPart } from '../load'
import { quantityParams, type Operation, type Part } from '../operation'
import type { ShapeDTO } from '../shape.dto'
import { partBoxStock } from '../workpiece'
import { expandClones, hasCentreRows, positionAxis, sourceOperations, type Clones } from './clones'

/** Two places closer than this (mm) are one: twice the resolution positions are rounded to. */
const SAME_PLACE = 0.002

/** A Clones feature with copies stored elsewhere than its rows put them. */
export interface MisplacedCopies {
  readonly featureId: string
  readonly name: string
  /** The numbers of those copies: stored elsewhere, missing, or stored though the rows give none. */
  readonly numbers: readonly number[]
  /** The operations to look for in a plan: the stored ones, and the source of missing ones. */
  readonly operations: readonly string[]
}

/** The positions of an operation, by parameter path. */
function placesOf(op: Operation): Map<string, number> {
  return new Map(
    quantityParams(op).flatMap(({ path, value }) =>
      positionAxis(path) === undefined ? [] : [[path, value.canonical] as const],
    ),
  )
}

/** Whether two versions of one operation stand at the same place. */
export function samePlace(a: Operation, b: Operation): boolean {
  const have = placesOf(a)
  const want = placesOf(b)
  return (
    have.size === want.size &&
    [...want].every(([path, x]) => Math.abs((have.get(path) ?? Infinity) - x) <= SAME_PLACE)
  )
}

const cloneNumber = (role: string): number => Number(/^\d+/.exec(role)?.[0] ?? 0)

/**
 * The Clones of a part, as stored, whose copies stand elsewhere than their rows put them; only
 * those with an `about` or `keep` mirror row are asked. The part must hold its disabled items
 * (a mirror line may be one's); without the 2D layer a centre cannot be told: none.
 */
export function misplacedCopies(
  o: {
    readonly part: Pick<Part, 'operations' | 'planes'>
    readonly features: readonly LoadedFeature[]
    readonly shapes: readonly ShapeDTO[]
    /** The block the part fills (`partBoxStock`). */
    readonly stock: Stock
    readonly units: UnitSystem
  },
  region2d: Region2dPort | undefined,
): MisplacedCopies[] {
  if (region2d === undefined) return []
  const ops = o.part.operations
  return o.features.flatMap((lf) => {
    if (lf.feature.kind !== 'clones') return []
    const feature = lf.feature as Clones
    if (!hasCentreRows(feature)) return []
    const { ownedStart: start, end } = featureSpan(ops, lf)
    const fresh = expandClones(feature, {
      units: o.units,
      stock: o.stock,
      before: ops.slice(0, start),
      ownedId: (role) => ownedOperationId(feature.id, role),
      shapes: o.shapes,
      region2d,
      after: ops.slice(end),
      planes: o.part.planes,
    })
    // rows that make nothing now (their reference is switched off in this copy) cannot be judged
    if (fresh.isErr()) return []
    const want = new Map(fresh.unwrap().map((e) => [ownedOperationId(feature.id, e.role), e]))
    const stored = ops.slice(start, end)
    const have = new Set(stored.map((op) => op.id))
    const wrong = stored.filter((op) => {
      const e = want.get(op.id)
      return e === undefined || !samePlace(op, e.operation as Operation)
    })
    const missing = [...want].filter(([id]) => !have.has(id))
    const numbers = new Set([
      ...wrong.map((op) => cloneNumber(op.id.slice(feature.id.length + 1))),
      ...missing.map(([, e]) => cloneNumber(e.role)),
    ])
    if (numbers.size === 0) return []
    return [
      {
        featureId: feature.id,
        name: feature.name,
        numbers: [...numbers].sort((a, b) => a - b),
        operations: [
          ...wrong.map((op) => op.id),
          ...(missing.length === 0 ? [] : sourceOperations(feature.source, ops).map((x) => x.id)),
        ],
      },
    ]
  })
}

/** `misplacedCopies` of part `partId` of the document; none for a part that does not load. */
export function misplacedInPart(
  doc: ProjectDoc,
  partId: string,
  region2d: Region2dPort | undefined,
): MisplacedCopies[] {
  const features = Object.hasOwn(doc.parts, partId) ? doc.parts[partId]?.features : undefined
  if (features?.some((f) => f.kind === 'clones') !== true) return []
  return loadPart(doc, partId, 'misplacedCopies').mapOr([], (l) =>
    misplacedCopies(
      {
        part: l.part,
        features: l.features,
        shapes: l.dto.shapes ?? [],
        stock: partBoxStock(l.stock, l.part.frame),
        units: l.units,
      },
      region2d,
    ),
  )
}

/**
 * The findings of a stored part (`design.warning.list`, `design.part.evaluate`): never of a
 * command's result, whose copies follow right after it (`design.clonesFollow`).
 */
export function misplacedWarnings(
  doc: ProjectDoc,
  partId: string,
  region2d: Region2dPort | undefined,
): DfmWarning[] {
  const found = misplacedInPart(doc, partId, region2d)
  if (found.length === 0) return []
  const off = disabledState(doc.parts[partId]!)
  return found.flatMap(({ featureId, name, numbers }) =>
    off.features.has(featureId)
      ? []
      : [
          {
            code: 'dfm.cloneMisplaced' as const,
            severity: 'warning' as const,
            message: `${name}: copies ${numbers.join(', ')} are not where its mirror rows put them (placed by an earlier version): send its rows again with design.clones.update`,
            operation: featureId,
            parameter: 'rows',
            params: { count: numbers.length, numbers: [...numbers] },
          },
        ],
  )
}
