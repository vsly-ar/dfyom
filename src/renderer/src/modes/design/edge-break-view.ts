// Pure helpers of the edge break UI (proposal-edge-finishes.md EB2): an edge break's Edges list
// (one row per target, named by its edge, "Pocket 2 · rim"), the operations its Add edge
// dropdown offers (eligible edges on its face that no chamfer breaks yet), the edge breaks a row's
// "Add to ▸" lists, the args that add one more target, and the args that turn a plain chamfer
// into an edge break (Make edge break).
// Doc: docs/conventions/ui.md#edge-break-inspector-eb2, docs/plans/proposal-edge-finishes.md#ui
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationDTO, PartDTO } from '../../../../core/design/part.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { copySource } from '../../../../core/design/clones/copies'
import { STOCK_TOP } from '../../../../core/design/surfaces'
import { chamferMessages } from '../../messages/chamfer'
import {
  bottomEdgeFaceDto,
  farEdgeFaceDto,
  edgeLabel,
  edgeSideNames,
  isChamferEdge,
  isFilletEdge,
  isWallEdge,
} from './chamfer-view'
import { itemName } from './model'

type ChamferDTO = Extract<OperationDTO, { kind: 'chamfer' }>

/** One stored target (`edgeBreak.ts` `EdgeBreakTarget`) as the record holds it. */
export interface TargetDTO {
  readonly n: number
  readonly edgeOf: string
  readonly loops?: readonly number[]
  readonly edgeSide?: 'left' | 'right'
  /**
   * EB3b: a stock outline's chosen sides (0–3: front, right, back, left); absent: all. EB3d: a cut
   * loop's chosen elements (one loop of `loops`).
   */
  readonly sides?: readonly number[]
  /** EB3d: the cut loop's element count when its sides were picked. */
  readonly sideCount?: number
  /** EB3c: the vertical stock corners (0–3: front-left, front-right, back-right, back-left). */
  readonly corners?: readonly number[]
  /** DF669: the face its chamfer is cut from when not the edge break's (a bottom edge). */
  readonly on?: string
  /** RE3: only the run on this face, between these two end surfaces. */
  readonly at?: { readonly face: string; readonly ends?: readonly [string, string] }
}

/** DF669: the face target `t` of an edge break on `face` is cut from. */
export const targetFaceOf = (t: { readonly on?: string | undefined }, face: string): string =>
  t.on ?? face

/** The target as `design.edgeBreak.update { targets }` takes it (the list is replaced). */
export type TargetArg = Omit<TargetDTO, 'n'>

export const isEdgeBreak = (f: FeatureDTO | undefined): f is FeatureDTO => f?.kind === 'edgeBreak'

/** The stored targets of an edge break. */
export const targetsOf = (f: FeatureDTO): readonly TargetDTO[] =>
  (f['targets'] as TargetDTO[] | undefined) ?? []

/** The targets as update args, without their numbers (the core keeps them per edge). */
export const targetArgs = (targets: readonly TargetDTO[]): TargetArg[] =>
  targets.map(({ n: _n, ...t }) => t)

/** EB3b: whether `edgeOf` is a stock face's outline (`stock.top`, `stock.bottom`). */
export const isStockEdge = (edgeOf: string): boolean =>
  edgeOf === 'stock.top' || edgeOf === 'stock.bottom'

/** EB3b: "Stock top · outline", "Stock top · front, right". */
export function stockEdgeLabel(edgeOf: string, sides?: readonly number[]): string {
  const t = chamferMessages.edgeBreak
  const face = t.stockFace[edgeOf] ?? edgeOf
  return t.pickLoop(
    face,
    sides === undefined || sides.length === 4
      ? t.outline
      : sides.map((k) => t.stockSides[k]).join(', '),
  )
}

/** The faces an operation's edge lies on: its own, and a through profile's bottom (E4b). */
export function edgeFaces(edge: OperationDTO, ops: readonly OperationDTO[]): string[] {
  const bottom = bottomEdgeFaceDto(edge, ops)
  return [edge.on ?? STOCK_TOP, ...(bottom === undefined ? [] : [bottom])]
}

/** One row of the Edges list. */
export interface EdgeRow {
  readonly n: number
  readonly edgeOf: string
  /** "Pocket 2 · rim"; an operation the part no longer has: its last name or "Unknown operation". */
  readonly label: string
  /** The owned chamfer cutting it; undefined while the target expands to nothing. */
  readonly chamferId: string | undefined
}

/**
 * EB5: how many edges target `n` of `feature` breaks: its own chamfer and one per Clones copy
 * (`<id>_edge<n>_clones1n3`).
 */
export function targetEdges(part: PartDTO, feature: FeatureDTO, n: number): number {
  const id = `${feature.id}_edge${n}`
  return part.operations.filter((o) => o.id === id || o.id.startsWith(`${id}_`)).length
}

/**
 * RE5: the length target `n` of `feature` breaks with its copies (mm); undefined while the part's
 * evaluation says none (a corner pocket's, a chamfer not evaluated yet).
 */
export function targetLength(
  lengths: Readonly<Record<string, number>> | undefined,
  feature: FeatureDTO,
  n: number,
): number | undefined {
  const id = `${feature.id}_edge${n}`
  const own = Object.entries(lengths ?? {}).filter(([k]) => k === id || k.startsWith(`${id}_`))
  return own.length === 0 ? undefined : own.reduce((sum, [, mm]) => sum + mm, 0)
}

/** The Edges list of `feature`, in target order; a Clones source's edge with its copies (× 4). */
export function edgeRows(part: PartDTO, feature: FeatureDTO, units: UnitSystem): EdgeRow[] {
  return targetsOf(feature).map((t) => {
    // EB3c: vertical stock corners, one corner pocket each (`<id>_edge<n>_frontLeft`)
    if (t.corners !== undefined) {
      const prefix = `${feature.id}_edge${t.n}_`
      return {
        n: t.n,
        edgeOf: t.edgeOf,
        label: chamferMessages.edgeBreak.stockCorners(t.corners),
        chamferId: part.operations.find((o) => o.id.startsWith(prefix))?.id,
      }
    }
    const edge = part.operations.find((o) => o.id === t.edgeOf)
    const chamferId = `${feature.id}_edge${t.n}`
    const count = targetEdges(part, feature, t.n)
    const label = (whole: string) => {
      // RE5: one run of the loop or side
      const name =
        t.at === undefined
          ? whole
          : chamferMessages.edgeBreak.pickLoop(whole, chamferMessages.edgeBreak.oneRun)
      return count > 1 ? chamferMessages.edgeBreak.withCopies(name, count) : name
    }
    return {
      n: t.n,
      edgeOf: t.edgeOf,
      label: label(
        isStockEdge(t.edgeOf)
          ? stockEdgeLabel(t.edgeOf, t.sides)
          : edge === undefined
            ? itemName(part, t.edgeOf)
            : t.edgeSide === undefined
              ? // EB3d: a cut loop's single sides, "Pocket 1 · rim · side 2"
                t.sides === undefined
                ? // DF669: a through edge's bottom loop, "Profile 1 · outline · bottom"
                  t.on !== undefined && t.on === farEdgeFaceDto(edge, part.operations)
                  ? chamferMessages.edgeBreak.pickLoop(
                      edgeLabel(edge, units),
                      chamferMessages.edgeBreak.bottom,
                    )
                  : edgeLabel(edge, units)
                : chamferMessages.edgeBreak.pickLoop(
                    edgeLabel(edge, units),
                    chamferMessages.edgeBreak.cutSides(t.sides),
                  )
              : // EB3: a groove's wall, "Line 1 · groove · Left"
                chamferMessages.edgeBreak.pickLoop(
                  edgeLabel(edge, units),
                  (edgeSideNames(part, edge) === 'loop'
                    ? chamferMessages.edgeSidesLoop
                    : chamferMessages.edgeSides)[t.edgeSide],
                ),
      ),
      chamferId: part.operations.some((o) => o.id === chamferId) ? chamferId : undefined,
    }
  })
}

/** EB5: whether one of `feature`'s own chamfers breaks `edge` (a copy of a target's edge). */
const brokenBy = (part: PartDTO, edge: string, feature: string): boolean =>
  part.operations.some((o) => o.kind === 'chamfer' && o.edgeOf === edge && o.featureId === feature)

/** Whether a chamfer other than `feature`'s already breaks `edge` on `face`. */
function brokenElsewhere(part: PartDTO, edge: string, face: string, feature?: string): boolean {
  return part.operations.some(
    (o) =>
      o.kind === 'chamfer' &&
      o.edgeOf === edge &&
      (o.on ?? STOCK_TOP) === face &&
      (feature === undefined || o.featureId !== feature),
  )
}

/** What Pick edges says of a whole edge: free (of a groove, on which wall), or why not. */
export type OfferedEdge =
  | {
      readonly side?: 'left' | 'right'
      /** The far edge of a blind cut (DF1271). */
      readonly far?: true
      /** UXD-07: taking it moves the edge break below its operation. */
      readonly moves?: true
      readonly refused?: undefined
    }
  /** Its chip there ("Pocket 2 · rim · 45° · V-bit up to 81°"). */
  | { readonly refused: string }

/**
 * The operations the Add edge dropdown offers (EB2): every chamfer edge (a drilling, pocket,
 * outside / inside profile, groove) on the edge break's face, not its own chamfers, not a target
 * already and not broken by another chamfer there; an edge break without targets takes edges of
 * any face (its first one sets the face). In design order, labelled as the Edge field does.
 * DF1272: of those only what Pick edges offers (`offered`); one it dims is disabled, with its reason.
 */
export function edgeCandidates(
  part: PartDTO,
  feature: FeatureDTO,
  units: UnitSystem,
  /** Absent (the edges are not read): every edge an operation surely has. */
  onPart?: (edgeOf: string, face: string) => OfferedEdge | undefined,
): EdgeCandidateOption[] {
  const offered = (edgeOf: string, face: string): OfferedEdge | undefined =>
    onPart === undefined ? {} : onPart(edgeOf, face)
  const targets = targetsOf(feature)
  // EB3c: a corners target leaves the stock top's outline free
  const taken = new Set(targets.filter((t) => t.corners === undefined).map((t) => t.edgeOf))
  const optionOf = (edgeOf: string, face: string, label: string) => {
    const o = offered(edgeOf, face)
    if (o?.refused !== undefined)
      return { value: edgeOf, label: o.refused, disabled: true as const }
    const far = o?.far === true
    const name = far
      ? chamferMessages.edgeBreak.pickLoop(label, chamferMessages.edgeBreak.bottom)
      : label
    return {
      value: edgeOf,
      label: o?.moves === true ? chamferMessages.edgeBreak.pickMoves(name, feature.name) : name,
      ...(o?.side === undefined ? {} : { side: o.side }),
      ...(far ? { on: face } : {}),
    }
  }
  // EB3b: first the stock face's outline (whole), when no chamfer breaks any of it yet
  const stock = (targets.length === 0 ? ['stock.top', 'stock.bottom'] : [feature.on ?? STOCK_TOP])
    .filter((face) => isStockEdge(face) && !taken.has(face) && offered(face, face) !== undefined)
    .filter((face) => !brokenElsewhere(part, face, face, feature.id))
    .map((face) => ({ ...optionOf(face, face, stockEdgeLabel(face)), top: face === STOCK_TOP }))
  const faceOf = (o: OperationDTO) =>
    targets.length === 0 ? (o.on ?? STOCK_TOP) : (feature.on ?? STOCK_TOP)
  const ops = part.operations.filter((o) => {
    if (!isChamferEdge(o) || o.featureId === feature.id || taken.has(o.id)) return false
    // EB7: a fillet's: pockets and inside or outside profiles only
    if (feature['form'] === 'fillet' && !isFilletEdge(o)) return false
    // EB5: a copy its own chamfers already break (its source is a target)
    if (brokenBy(part, o.id, feature.id)) return false
    const face = faceOf(o)
    const far = onPart !== undefined && farEdgeFaceDto(o, part.operations) === face
    if (!far && !edgeFaces(o, part.operations).includes(face)) return false
    if (brokenElsewhere(part, o.id, face, feature.id)) return false
    return offered(o.id, face) !== undefined
  })
  // QoL Q6: a Clones source's edge is one entry with its copies ("… × 4"), as one 3D pick makes
  // it one target (EB5); its single copies follow under their own heading
  const listed = new Set(ops.map((o) => o.id))
  const sourceOfCopy = (o: OperationDTO) => {
    const src = copySource(o.id)
    return src !== undefined && listed.has(src) ? src : undefined
  }
  const copies = new Map<string, number>()
  for (const o of ops) {
    const src = sourceOfCopy(o)
    if (src !== undefined) copies.set(src, (copies.get(src) ?? 0) + 1)
  }
  const main: EdgeCandidateOption[] = []
  const single: EdgeCandidateOption[] = []
  for (const o of ops) {
    const label = edgeLabel(o, units)
    if (sourceOfCopy(o) !== undefined)
      single.push({
        ...optionOf(o.id, faceOf(o), label),
        group: chamferMessages.edgeBreak.singleCopies,
      })
    else {
      const n = copies.get(o.id)
      main.push({
        ...optionOf(
          o.id,
          faceOf(o),
          n === undefined ? label : chamferMessages.edgeBreak.withCopies(label, n + 1),
        ),
        top: faceOf(o) === STOCK_TOP,
      })
    }
  }
  const options = [...stock, ...main]
  // QoL Q6: "All top edges" first, while two or more top edges are listed
  const all =
    options.filter(isFreeTop).length > 1
      ? [{ value: ALL_TOP_EDGES, label: chamferMessages.edgeBreak.allTopEdges }]
      : []
  return [...all, ...options, ...single]
}

/** One Add edge option: `top` marks an edge on the stock top ("All top edges" takes it). */
export interface EdgeCandidateOption {
  readonly value: string
  readonly label: string
  readonly top?: boolean
  readonly group?: string
  /** Pick edges dims it: the label says why. */
  readonly disabled?: true
  /** A groove's wall that is free. */
  readonly side?: 'left' | 'right'
  /** The face the far edge of a blind cut is cut from (DF1271). */
  readonly on?: string
}

const isFreeTop = (o: EdgeCandidateOption): boolean => o.top === true && o.disabled !== true

/** The Add edge dropdown's "All top edges" entry (QoL Q6). */
export const ALL_TOP_EDGES = '*top'

/**
 * QoL Q6: the targets after "All top edges": the edge break's targets, then every listed top edge
 * (`options`: `edgeCandidates`; a Clones source's edge brings its copies, EB5), in list order.
 */
export function allTopEdgeTargets(
  part: PartDTO,
  feature: FeatureDTO,
  options: readonly EdgeCandidateOption[],
): TargetArg[] {
  const added = options.flatMap((o): TargetArg[] => {
    if (!isFreeTop(o)) return []
    if (isStockEdge(o.value)) return [{ edgeOf: o.value }]
    const edge = part.operations.find((x) => x.id === o.value)
    return edge === undefined ? [] : [targetOn(edge, o)]
  })
  return [...targetArgs(targetsOf(feature)), ...added]
}

/**
 * A new target on `edge`: a groove keeps its left side until the user picks (as the row menu's
 * Chamfer, DF147 SL4).
 */
export const targetOn = (
  edge: OperationDTO,
  { side = 'left', on }: Pick<EdgeCandidateOption, 'side' | 'on'> = {},
): TargetArg =>
  isWallEdge(edge)
    ? { edgeOf: edge.id, edgeSide: side }
    : { edgeOf: edge.id, ...(on === undefined ? {} : { on }) }

/**
 * The edge breaks a row's "Add to ▸" offers for `edge`: those on a face its edge lies on (or with
 * no targets yet) that do not break it already, when no other chamfer breaks it there.
 */
export function edgeBreaksFor(part: PartDTO, edge: OperationDTO): FeatureDTO[] {
  const faces = edgeFaces(edge, part.operations)
  return (part.features ?? []).filter((f) => {
    if (!isEdgeBreak(f)) return false
    // EB7: a fillet rounds pockets and inside or outside profiles only
    if (f['form'] === 'fillet' && !isFilletEdge(edge)) return false
    const targets = targetsOf(f)
    if (targets.some((t) => t.edgeOf === edge.id)) return false
    const face = targets.length === 0 ? (edge.on ?? STOCK_TOP) : (f.on ?? STOCK_TOP)
    return faces.includes(face) && !brokenElsewhere(part, edge.id, face, f.id)
  })
}

/**
 * "Make edge break" applies to a chamfer of its own (no feature's, no pattern's), not stepped
 * (F7: an edge break has no stepdown) and not a split piece's (`sourceEdge`).
 */
export const isPlainChamfer = (op: OperationDTO): op is ChamferDTO =>
  op.kind === 'chamfer' &&
  op.featureId === undefined &&
  op.stepdown === undefined &&
  op.sourceEdge === undefined

/**
 * The `design.edgeBreak.add` args equal to plain chamfer `c` (EBQ8 Make edge break): its sizes
 * as entered (an expression stays one), corner lift, face and its edge as the one target.
 */
export function edgeBreakOfChamfer(c: ChamferDTO): Record<string, unknown> {
  return {
    width: c.width.source,
    angle: c.angle.source,
    ...(c.cornerLift === true ? { cornerLift: true } : {}),
    on: c.on ?? STOCK_TOP,
    targets: [
      {
        edgeOf: c.edgeOf,
        ...(c.loops === undefined ? {} : { loops: [...c.loops] }),
        ...(c.edgeSide === undefined ? {} : { edgeSide: c.edgeSide }),
        ...(c.sides === undefined ? {} : { sides: [...c.sides] }),
        ...(c.sideCount === undefined ? {} : { sideCount: c.sideCount }),
      },
    ],
  }
}

/**
 * The navigator row's read-out: "3 edges"; "No edges" while it has none. EB5: a Clones source's
 * target counts its copies too (`ops`: the owned chamfers, `<id>_edge<n>_clones1n3` one each).
 */
export function edgeBreakReadout(
  feature: FeatureDTO,
  ops: readonly { readonly id: string }[] = [],
): string {
  return edgeBreakCount(feature, ops) ?? chamferMessages.edgeBreak.noEdges
}

/**
 * The edges and (EB3c) vertical stock corners an edge break cuts: "3 edges", "4 corners", "2 edges ·
 * 4 corners"; undefined while it has none.
 */
export function edgeBreakCount(
  feature: FeatureDTO,
  ops: readonly { readonly id: string }[] = [],
): string | undefined {
  const t = chamferMessages.edgeBreak
  const n = edgeBreakEdges(feature, ops)
  const c = edgeBreakCorners(feature)
  const parts = [n > 0 ? t.edges(n) : undefined, c > 0 ? t.corners(c) : undefined].filter(
    (x) => x !== undefined,
  )
  return parts.length === 0 ? undefined : parts.join(' · ')
}

/** EB3c: an owned corner pocket's id (`<id>_edge2_frontLeft`). */
const CORNER_POCKET_ID = /_edge\d+_(frontLeft|frontRight|backRight|backLeft)$/

/** EB3c: how many vertical stock corners the edge break's targets hold. */
export const edgeBreakCorners = (feature: FeatureDTO): number =>
  targetsOf(feature).reduce((n, t) => n + (t.corners?.length ?? 0), 0)

/**
 * How many edges `feature` breaks: one per target and one per Clones copy (EB5); the navigator's
 * read-out and the inspector's Edges summary count alike (EB5 review).
 */
export function edgeBreakEdges(
  feature: FeatureDTO,
  ops: readonly { readonly id: string }[] = [],
): number {
  const copies = ops.filter(
    (o) =>
      o.id.startsWith(`${feature.id}_edge`) &&
      /_edge\d+_/.test(o.id) &&
      !CORNER_POCKET_ID.test(o.id),
  )
  return targetsOf(feature).filter((t) => t.corners === undefined).length + copies.length
}
