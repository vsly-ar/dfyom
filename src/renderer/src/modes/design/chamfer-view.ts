// Pure helpers of the chamfer UI (v0.4 task U4): which operations can be a chamfer's edge (a
// drilling, a pocket of any shape or an outside/inside profile; edge chamfers E1/E2 widened the
// circular edges of v0.4 to general loops), the edge the Add menu's Chamfer uses (the selected one, else the
// last in design order, else disabled with the reason), the Edge field's options ("Drilling 2 ·
// Ø 3.4 mm", earlier operations only), the derived diameter and depth (D45: a chamfer stores its
// width) and the section illustration's values from the part.
// Doc: docs/conventions/ui.md#feature-rows-and-add, #chamfer-inspector;
// docs/modes/design-v0.4.md#implementation-c2
import { derivedLength } from '../../../../core/design/hole'
import { placeShape } from '../../../../core/design/placement'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import type { OperationDTO, PartDTO } from '../../../../core/design/part.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { Quantity } from '../../../../core/quantity/quantity'
import { chamferMessages } from '../../messages/chamfer'
import { lengthSource } from '../../messages/dfm'
import type {
  ChamferSectionValues,
  WallChamferSectionValues,
  WallFilletSectionValues,
} from '../../viewport/chamfer-section'
import { itemName, quantityOf, type DesignPart } from './model'
import { cornerPoints, isOpenNamed } from './operation-shape'
import type { DfmWarning } from '../../../../core/geometry/model'
import { operationFace } from './outline'

type ChamferDTO = Extract<OperationDTO, { kind: 'chamfer' }>

/**
 * The edge's diameter DTO: a drilling's, a circle pocket's, an inside circle profile's (core
 * `circularEdgeDiameter`); undefined for any other operation.
 */
function edgeDiameterDto(op: OperationDTO) {
  if (op.kind === 'drilling') return op.diameter
  if (op.kind === 'pocket' && op.shape.kind === 'circle') return op.shape.diameter
  if (op.kind === 'profile' && op.side === 'inside' && op.shape.kind === 'circle')
    return op.shape.diameter
  return undefined
}

/**
 * Whether a chamfer can break this operation's edge (design-v0.4.md rule `chamferEdge`, widened
 * by edge-chamfers.md E1/E2): a drilling, any pocket, any outside or inside profile.
 */
export const isChamferEdge = (op: OperationDTO): boolean =>
  !isStockCornerPocket(op) &&
  (edgeDiameterDto(op) !== undefined || isLoopEdge(op) || isWallEdge(op))

/** EB3c: an edge break's corner pocket (a vertical stock corner's cut): no edge of its own. */
export const isStockCornerPocket = (op: OperationDTO): boolean =>
  op.kind === 'pocket' && op.stockCorner !== undefined

/**
 * EB6/EB7: whether a fillet rounds `op`'s edge (core `filletEdge`): a pocket's rim, an inside or
 * outside profile's edge; not a drilling's mouth or a groove's wall. A stock face's outline is
 * `isStockEdge` (edge-break-view.ts).
 */
export const isFilletEdge = (op: OperationDTO): boolean =>
  (op.kind === 'pocket' && !isStockCornerPocket(op)) || (op.kind === 'profile' && op.side !== 'on')

/**
 * DF147 SL4: a groove whose chamfer bevels the wall on the side that stays (`edgeSide`, core
 * `chamferEdgeKind` 'wall'): a Line along one Straight / Arc (through, or a constant or start → end
 * depth) or a profile `on`.
 */
export const isWallEdge = (op: OperationDTO): boolean => {
  if (op.kind === 'profile') return op.side === 'on'
  if (op.kind !== 'line' || op.paths.length !== 1) return false
  const p = op.paths[0]!
  const d = op.depth as unknown
  const levels = typeof d === 'object' && d !== null && 'min' in d
  return ('segment' in p || 'arc' in p) && !levels
}

/**
 * DF147 SL4: how the side that stays is named on `edge`: Inside / Outside along a profile `on`'s
 * closed loop (left of the counter-clockwise loop is inside), Left / Right of an open path.
 */
export function edgeSideNames(part: Pick<PartDTO, 'shapes'>, edge: OperationDTO): 'loop' | 'path' {
  if (edge.kind !== 'profile') return 'path'
  if (edge.shape.kind !== 'named') return 'loop'
  const id = edge.shape.shapeId
  return isOpenNamed(part.shapes?.find((x) => x.id === id)) ? 'path' : 'loop'
}

/** DF147 SL4: a groove's role in the Edge field: a through Line's cut-off, else a groove. */
export const wallEdgeRole = (op: OperationDTO): 'cutOff' | 'groove' =>
  op.kind === 'line' && op.depth === 'through' ? 'cutOff' : 'groove'

/**
 * A general edge (edge-chamfers.md E1/E2): a pocket or inside profile that is not round, or any
 * outside profile.
 */
export const isLoopEdge = (op: OperationDTO): boolean =>
  edgeDiameterDto(op) === undefined &&
  (op.kind === 'pocket' || (op.kind === 'profile' && op.side !== 'on'))

/** Stock face ids opposite each other (a flip, edge-chamfers.md E4b). */
const OPPOSITE: Readonly<Record<string, string>> = {
  'stock.top': 'stock.bottom',
  'stock.bottom': 'stock.top',
  'stock.side[0]': 'stock.side[2]',
  'stock.side[2]': 'stock.side[0]',
  'stock.side[1]': 'stock.side[3]',
  'stock.side[3]': 'stock.side[1]',
}

/**
 * The face a bottom chamfer of `op` sits on (E4b, the core's `bottomEdgeFace`): the stock face
 * opposite a through, non-round outside/inside profile's or (patterns P5) a through pocket's;
 * undefined for any other edge.
 */
export function bottomEdgeFaceDto(
  op: OperationDTO | undefined,
  ops: readonly OperationDTO[],
): string | undefined {
  // patterns P5: a through pocket (a pattern's through cells) has one too
  const through =
    op?.kind === 'pocket'
      ? op.through === true
      : op?.kind === 'profile' && op.depth === undefined && isLoopEdge(op)
  return through ? farEdgeFaceDto(op, ops) : undefined
}

/**
 * DF1271: the face the far edge of `op` is cut from, blind or through (the core's `farEdgeFace`);
 * undefined for a groove and an operation without edges. Only the solid knows whether it is there.
 */
export function farEdgeFaceDto(
  op: OperationDTO | undefined,
  ops: readonly OperationDTO[],
): string | undefined {
  if (op === undefined || !(isLoopEdge(op) || edgeDiameterDto(op) !== undefined)) return undefined
  // RE3: a cut that starts on an earlier floor: under the stock face that floor was cut from
  let face = op.on ?? 'stock.top'
  for (let i = 0; i < ops.length && face.endsWith('.floor'); i++) {
    const owner = ops.find((o) => `${o.id}.floor` === face)
    if (owner === undefined) break
    face = owner.on ?? 'stock.top'
  }
  return OPPOSITE[face]
}

/**
 * Which edge a general edge is, for its Edge option (E3): a pocket's rim, an inside profile's
 * opening, an outside profile's outline.
 */
export const loopEdgeRole = (op: OperationDTO): 'rim' | 'opening' | 'outline' =>
  op.kind === 'profile' ? (op.side === 'outside' ? 'outline' : 'opening') : 'rim'

/** The edge's diameter in mm (NaN when not round or not loadable). */
export function edgeDiameter(op: OperationDTO): number {
  const dto = edgeDiameterDto(op)
  return dto === undefined ? Number.NaN : (quantityOf(dto)?.canonical ?? Number.NaN)
}

/**
 * The chamfer's diameter at the face, edge Ø + 2 × width (core `chamferDiameter`), exact and
 * shown in the project's units; undefined while the edge or the width doesn't load.
 */
export function chamferDiameter(
  part: Pick<PartDTO, 'operations'>,
  chamfer: ChamferDTO,
  units: UnitSystem,
): Quantity | undefined {
  const edge = part.operations.find((o) => o.id === chamfer.edgeOf)
  const edgeDto = edge === undefined ? undefined : edgeDiameterDto(edge)
  const edgeQ = edgeDto === undefined ? undefined : quantityOf(edgeDto)
  const width = quantityOf(chamfer.width)
  if (edgeQ === undefined || width === undefined) return undefined
  const d = derivedLength(edgeQ.exact.add(width.exact).add(width.exact), units)
  return d.isOk() ? d.unwrap() : undefined
}

/** The chamfer's depth below the face (mm): width / tan(angle / 2), as core `chamferDepth`. */
export function chamferDepthOf(width: number, angle: number): number {
  return width / Math.tan(((angle / 2) * Math.PI) / 180)
}

export type ChamferEdgeChoice =
  { readonly ok: true; readonly edgeOf: string } | { readonly ok: false; readonly reason: string }

/**
 * The edge "Add chamfer" breaks: the selected drilling, circle pocket or inside circle profile, else the last one in
 * design order; none in the part: disabled with the reason (ui.md § Feature rows and Add).
 */
export function chamferEdgeChoice(part: PartDTO, selected: string | null): ChamferEdgeChoice {
  const chosen = part.operations.find((o) => o.id === selected)
  if (chosen !== undefined && isChamferEdge(chosen)) return { ok: true, edgeOf: chosen.id }
  const last = part.operations.findLast(isChamferEdge)
  return last !== undefined
    ? { ok: true, edgeOf: last.id }
    : { ok: false, reason: chamferMessages.noEdge }
}

export interface EdgeOption {
  readonly value: string
  readonly label: string
}

/**
 * An edge's name and role: "Drilling 2 · Ø 3.4 mm", "Pocket 2 · rim", "Line 1 · groove" (the
 * Edge field's options, an edge break's Edges list, EB2).
 */
export function edgeLabel(o: OperationDTO, units: UnitSystem): string {
  return isWallEdge(o)
    ? chamferMessages.edgeLineOption(o.name, wallEdgeRole(o))
    : isLoopEdge(o)
      ? chamferMessages.edgeLoopOption(o.name, loopEdgeRole(o))
      : chamferMessages.edgeOption(o.name, lengthSource(edgeDiameter(o), units))
}

/**
 * The Edge field's options: the drillings, circle pockets and inside circle profiles before the chamfer in design order,
 * "Drilling 2 · Ø 3.4 mm"; the current edge is listed even when it no longer qualifies, so the
 * field never shows an empty value.
 */
export function edgeOptions(part: PartDTO, chamfer: ChamferDTO, units: UnitSystem): EdgeOption[] {
  const index = part.operations.findIndex((o) => o.id === chamfer.id)
  const before = index < 0 ? part.operations : part.operations.slice(0, index)
  const options = before
    .filter(isChamferEdge)
    .map((o) => ({ value: o.id, label: edgeLabel(o, units) }))
  if (!options.some((o) => o.value === chamfer.edgeOf))
    options.push({
      value: chamfer.edgeOf,
      label: chamferMessages.edgeMissing(itemName(part, chamfer.edgeOf)),
    })
  return options
}

/** The chamfer's depth below the face (mm) from its stored width and angle; undefined while either doesn't load. */
export function chamferDepthValue(chamfer: ChamferDTO): number | undefined {
  const width = quantityOf(chamfer.width)?.canonical
  const angle = quantityOf(chamfer.angle)?.canonical
  return width === undefined || angle === undefined ? undefined : chamferDepthOf(width, angle)
}

/**
 * The section's values from the stored chamfer and its edge (mm): the edge's depth is a pocket's
 * or blind drilling's depth, or for a through drilling the stock below its face. Undefined while
 * the part or the edge does not load.
 */
export function chamferSectionValues(
  part: DesignPart,
  chamfer: ChamferDTO,
  invalid?: ReadonlySet<string>,
): ChamferSectionValues | undefined {
  const edge = part.dto.operations.find((o) => o.id === chamfer.edgeOf)
  const width = quantityOf(chamfer.width)?.canonical
  const angle = quantityOf(chamfer.angle)?.canonical
  if (edge === undefined || width === undefined || angle === undefined) return undefined
  // a general edge draws the wall section instead (`wallSectionValues`, E3)
  const edgeD = edgeDiameter(edge)
  if (!Number.isFinite(edgeD)) return undefined
  const diameter = edgeD + 2 * width
  const { depth, through } = edgeDepth(part, edge)
  return {
    width,
    diameter,
    angle,
    edgeDiameter: edgeD,
    edgeDepth: depth,
    through,
    edgeName: edge.name,
    ...(invalid !== undefined ? { invalid } : {}),
  }
}

/**
 * The edge's depth below its face (mm): a pocket's, a blind drilling's or a blind profile's
 * depth; a through drilling or profile: the stock below its face (NaN while it does not load).
 */
function edgeDepth(part: DesignPart, edge: OperationDTO): { depth: number; through: boolean } {
  const q = (d: Parameters<typeof quantityOf>[0]) => quantityOf(d)?.canonical ?? Number.NaN
  if (edge.kind === 'pocket') return { depth: q(edge.depth), through: false }
  if (edge.kind === 'drilling' && edge.bottom !== 'through' && edge.depth !== undefined)
    return { depth: q(edge.depth), through: false }
  if (edge.kind === 'profile' && edge.depth !== undefined)
    return { depth: q(edge.depth), through: false }
  if (edge.kind !== 'drilling' && edge.kind !== 'profile')
    return { depth: Number.NaN, through: false }
  const loaded = part.loaded?.part.operations.find((o) => o.id === edge.id)
  if (loaded === undefined || part.loaded === undefined || part.table === undefined)
    return { depth: Number.NaN, through: true }
  const face = operationFace(loaded, part.loaded.stock, part.table)
  return { depth: face.w + face.local.thickness, through: true }
}

/** DF147 SL4: a Line's groove depth for the section: through, or its shallowest depth. */
function lineEdgeDepth(edge: Extract<OperationDTO, { kind: 'line' }>): {
  depth: number
  through: boolean
} {
  const d = edge.depth
  if (d === 'through') return { depth: Number.NaN, through: true }
  const q = (x: Parameters<typeof quantityOf>[0]) => quantityOf(x)?.canonical ?? Number.NaN
  if (typeof d === 'object' && d !== null && 'start' in d)
    return { depth: Math.min(q(d.start), q(d.end)), through: false }
  if (typeof d === 'object' && d !== null && 'min' in d) return { depth: q(d.min), through: false }
  return { depth: q(d as Parameters<typeof quantityOf>[0]), through: false }
}

/**
 * The wall section's values of a chamfer along a general edge (edge chamfers E3): width, angle,
 * the wall's depth and side, no diameter. Undefined for a round edge (`chamferSectionValues`) or
 * while the part or the edge does not load.
 */
export function wallSectionValues(
  part: DesignPart,
  chamfer: ChamferDTO,
  invalid?: ReadonlySet<string>,
): WallChamferSectionValues | undefined {
  const edge = part.dto.operations.find((o) => o.id === chamfer.edgeOf)
  const width = quantityOf(chamfer.width)?.canonical
  const angle = quantityOf(chamfer.angle)?.canonical
  if (
    edge === undefined ||
    width === undefined ||
    angle === undefined ||
    !(isLoopEdge(edge) || isWallEdge(edge))
  )
    return undefined
  // DF147 SL4: a through Line's slot goes through; a Line's groove is its shallowest depth
  const { depth, through } = edge.kind === 'line' ? lineEdgeDepth(edge) : edgeDepth(part, edge)
  return {
    width,
    angle,
    edgeDepth: depth,
    through,
    edgeName: edge.name,
    side: edge.kind === 'profile' && edge.side === 'outside' ? 'outside' : 'inside',
    ...(invalid !== undefined ? { invalid } : {}),
  }
}

/**
 * EB7: the section values of a fillet (its first owned chamfer with `radius`): the wall section of
 * its edge, a stock face's outline as an outside wall running on (no floor).
 */
export function filletSectionValues(
  part: DesignPart,
  chamfer: ChamferDTO,
  invalid?: ReadonlySet<string>,
): WallFilletSectionValues | undefined {
  const radius = chamfer.radius === undefined ? undefined : quantityOf(chamfer.radius)?.canonical
  if (radius === undefined) return undefined
  const stock = chamferMessages.edgeBreak.stockFace[chamfer.edgeOf]
  if (stock !== undefined)
    return {
      radius,
      edgeDepth: Number.NaN,
      through: false,
      edgeName: stock,
      side: 'outside',
      ...(invalid !== undefined ? { invalid } : {}),
    }
  const wall = wallSectionValues(part, chamfer, invalid)
  if (wall === undefined) return undefined
  const { width: _w, angle: _a, ...rest } = wall
  return { ...rest, radius }
}

/**
 * The loops of a general edge as the Loops checkboxes name them (edge chamfers E4a), in the
 * order of the chamfer's `loops` indices: per piece its outer loop ("Rim", "Rim 2"; "Opening",
 * "Outline"), then its islands ("Island 1" …). One loop for a v0.1 shape and an outline; a named
 * shape needs the 2D port (none without it: no Loops group).
 */
export function edgeLoopLabels(
  part: DesignPart,
  chamfer: ChamferDTO,
  port: Region2dPort | undefined,
): string[] {
  return loopLabelsOf(
    part,
    part.dto.operations.find((o) => o.id === chamfer.edgeOf),
    port,
  )
}

/** The loop names of general edge `edge` (`edgeLoopLabels`; Pick edges' chips, EB3). */
export function loopLabelsOf(
  part: DesignPart,
  edge: OperationDTO | undefined,
  port: Region2dPort | undefined,
): string[] {
  if (
    edge === undefined ||
    !isLoopEdge(edge) ||
    (edge.kind !== 'pocket' && edge.kind !== 'profile')
  )
    return []
  const role = chamferMessages.loopRole(loopEdgeRole(edge))
  if (edge.kind === 'profile' && edge.side === 'outside') return [role(1)]
  if (edge.shape.kind !== 'named') return [role(1)]
  const op = part.loaded?.part.operations.find((o) => o.id === edge.id)
  if (port === undefined || op === undefined || !('shape' in op)) return []
  const placed = placeShape(port, op.shape, part.loaded!.part.shapes)
  if (placed.isErr()) return []
  const outline = placed.unwrap().outline
  if (outline.kind !== 'region') return []
  let island = 0
  return outline.region.pieces.flatMap((p, i) => [
    role(i + 1),
    ...p.holes.map(() => chamferMessages.island(++island)),
  ])
}

/** One chamfer breaking an operation's edge, for the edge's "Chamfered by" line. */
export interface ChamferedBy {
  readonly id: string
  /** "Chamfer 1 · 0.5 mm × 45°" (width at the face × half the included angle, as drawings give it). */
  readonly label: string
}

/**
 * The chamfers whose edge is operation `edgeId`, in design order (edge-chamfers.md § UI: "Chamfered
 * by Chamfer 1 · 0.5 × 45°" in the edge operation's inspector); a bottom edge's (E4b) says so.
 */
export function chamferedBy(
  part: Pick<PartDTO, 'operations' | 'features'>,
  edgeId: string,
  units: UnitSystem,
): ChamferedBy[] {
  const edge = part.operations.find((o) => o.id === edgeId)
  const bottom = bottomEdgeFaceDto(edge, part.operations)
  return part.operations
    .filter((o): o is ChamferDTO => o.kind === 'chamfer' && o.edgeOf === edgeId)
    .map((c) => {
      const width = quantityOf(c.width)?.canonical
      const angle = quantityOf(c.angle)?.canonical
      // EB2: an edge break's chamfer is named and selected by its edge break
      const owner = part.features?.find((f) => f.id === c.featureId && f.kind === 'edgeBreak')
      return {
        id: owner?.id ?? c.id,
        label: chamferMessages.chamferedByItem({
          name: owner?.name ?? c.name,
          ...(width === undefined ? {} : { width: lengthSource(width, units) }),
          ...(angle === undefined ? {} : { halfAngle: Math.round((angle / 2) * 100) / 100 }),
          bottom: bottom !== undefined && c.on === bottom,
        }),
      }
    })
}

/** The edge chamfer findings whose markers the viewport rings (edge-chamfers.md § Implementation (E3)). */
const CHAMFER_MARKED: ReadonlySet<string> = new Set([
  'dfm.chamferMeets',
  'dfm.chamferIncomplete',
  // EB6: a fillet's
  'dfm.filletMeets',
  'dfm.filletIncomplete',
])

/**
 * The markers of a chamfer's `dfm.chamferMeets` and `dfm.chamferIncomplete` findings, flat u, v
 * pairs in its face frame (each finding's `points`, else its `at`), ringed in the viewport while
 * the chamfer is selected.
 */
export function chamferFindingPoints(warnings: readonly DfmWarning[], chamferId: string): number[] {
  return warnings
    .filter((w) => w.operation === chamferId && CHAMFER_MARKED.has(w.code))
    .flatMap((w) => cornerPoints(w).flat())
}
