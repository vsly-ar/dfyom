// Pick edges of an edge break (proposal-edge-finishes.md EB3, § Pick edges mode), pure: the loops
// the 3D view offers, each one pickable edge (a whole loop of a pocket's rim or a profile's outline,
// a drilling's mouth, one wall of a groove, a through edge's bottom loop on the opposite face) with
// its chip ("Pocket 2 · Island 1", "Profile 1 · outline · bottom", "Line 1 · groove · Left") and
// state: picked (a target of the edge break), free, dimmed (on another face than the edge break's,
// EBQ2: not pickable) or taken (another chamfer breaks it: not pickable, the chip names it). A
// click toggles a loop in or out of the targets (`toggledTargets`). "Chamfer all edges" of a face
// (EBQ5 a, a snapshot) is `faceTargets`. EB3b: each side of a stock face's outline is a loop of its
// own ("Stock top · front"), toggled in or out of its target's `sides`. EB5: a Clones copy's loop
// is picked with its source (a click toggles the source's target, so every copy).
// Doc: docs/conventions/ui.md#pick-edges-eb3, docs/plans/proposal-edge-finishes.md#pick-edges-mode
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { STOCK_TOP } from '../../../../core/design/surfaces'
import { isDisabled } from '../../../../core/design/disabled'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { chamferMessages } from '../../messages/chamfer'
import type { PickLoop } from '../../viewport'
import type { Vec3 } from '../../viewport/mesh'
import {
  bottomEdgeFaceDto,
  edgeLabel,
  edgeSideNames,
  isChamferEdge,
  isLoopEdge,
  isWallEdge,
  loopLabelsOf,
} from './chamfer-view'
import { grooveWalls } from './edge-side'
import { edgeFaces, targetsOf, type TargetArg, type TargetDTO } from './edge-break-view'
import { disabledOf, type DesignPart } from './model'
import { bottomEdgeLoops, edgeLoops, stockSideLines, type ShapeContext } from './outline'
import { stockSidesLeft } from '../../../../core/design/geometry-input'
import type { Clones } from '../../../../core/design/clones/clones'
import {
  copySideFlips,
  copySource,
  instancePath,
  type CloneCopy,
} from '../../../../core/design/clones/copies'

const t = chamferMessages.edgeBreak

/** What a pickable loop is in the edge break's terms. */
export interface EdgeCandidate {
  readonly key: string
  readonly edgeOf: string
  /** The face its edge lies on (a through edge's bottom loop: the opposite stock face). */
  readonly face: string
  /** A loop index of a general edge with several loops (E4a `loops`); undefined: the whole edge. */
  readonly loop?: number | undefined
  /** How many loops the edge has (a general edge's; 1 for every other edge). */
  readonly loopCount: number
  /** A groove's wall (`edgeSide`). */
  readonly side?: 'left' | 'right' | undefined
  /** EB3b: one side (0–3: front, right, back, left) of a stock face's outline (`sides`). */
  readonly stockSide?: number | undefined
  /**
   * EB5: a Clones copy's loop as its source's (`clones1_3_hole1_counterbore` →
   * `hole1_counterbore`, a mirrored copy's groove on the other wall): a click picks the source,
   * so every copy (EBQ6), unless the copy itself is a target (that copy only).
   */
  readonly source?: EdgeCandidate | undefined
}

export interface PickCandidate extends EdgeCandidate {
  readonly points: readonly Vec3[]
  readonly open: boolean
  readonly label: string
  readonly state: PickLoop['state']
  /** A taken loop: what breaks it already. */
  readonly owner?: string | undefined
}

const keyOf = (c: Omit<EdgeCandidate, 'key' | 'loopCount'>): string =>
  [c.edgeOf, c.face, c.loop ?? '-', c.side ?? '-', c.stockSide ?? '-'].join('|')

/** Whether target `x` covers candidate `c` (same edge and side; its loops include c's loop). */
const covers = (
  x: {
    readonly edgeOf: string
    readonly loops?: readonly number[] | undefined
    readonly edgeSide?: 'left' | 'right' | undefined
    readonly sides?: readonly number[] | undefined
  },
  c: EdgeCandidate,
) =>
  x.edgeOf === c.edgeOf &&
  (x.edgeSide ?? undefined) === c.side &&
  (c.loop === undefined || x.loops === undefined || x.loops.includes(c.loop)) &&
  (c.stockSide === undefined || x.sides === undefined || x.sides.includes(c.stockSide))

/**
 * EB5: a copy's candidate as its source's (`EdgeCandidate.source`), undefined for any other loop
 * and for a copy whose source the part no longer has.
 */
function copyMapper(
  part: DesignPart,
): (c: Omit<EdgeCandidate, 'key'>) => EdgeCandidate | undefined {
  const loaded = part.loaded
  if (loaded === undefined) return () => undefined
  let flips: ((copy: CloneCopy) => boolean) | undefined
  return (c) => {
    const src = copySource(c.edgeOf)
    if (src === undefined || !part.dto.operations.some((o) => o.id === src)) return undefined
    const op = loaded.part.operations.find((o) => o.id === c.edgeOf)
    if (op === undefined) return undefined
    const prefix = c.edgeOf.slice(0, c.edgeOf.length - src.length)
    const face = c.face.startsWith(prefix) ? c.face.slice(prefix.length) : c.face
    flips ??= copySideFlips(
      loaded.features.filter((f) => f.spec.kind === 'clones').map((f) => f.feature as Clones),
      loaded.part.operations,
      part.dto.shapes ?? [],
    )
    const side =
      c.side !== undefined && flips({ op, path: instancePath(c.edgeOf) })
        ? c.side === 'left'
          ? 'right'
          : 'left'
        : c.side
    const base = {
      edgeOf: src,
      face,
      loopCount: c.loopCount,
      ...(c.loop === undefined ? {} : { loop: c.loop }),
      ...(side === undefined ? {} : { side }),
    }
    return { ...base, key: keyOf(base) }
  }
}

/** The chamfer (by its feature's name, else its own) other than `feature`'s breaking `c`. */
function takenBy(part: DesignPart, feature: FeatureDTO, c: EdgeCandidate): string | undefined {
  const other = part.dto.operations.find(
    (o) =>
      o.kind === 'chamfer' &&
      o.featureId !== feature.id &&
      (o.on ?? STOCK_TOP) === c.face &&
      covers(o, c),
  )
  if (other === undefined) return undefined
  const owner = part.dto.features?.find((f) => f.id === other.featureId)
  return owner?.name ?? other.name
}

/** The loops of `edge` Pick edges offers, before their state. */
function edgeCandidates(
  part: DesignPart,
  edge: OperationDTO,
  port: Region2dPort | undefined,
): (Omit<PickCandidate, 'state' | 'key' | 'owner'> & { key?: never })[] {
  const loaded = part.loaded
  const op = loaded?.part.operations.find((o) => o.id === edge.id)
  if (loaded === undefined || part.table === undefined || op === undefined) return []
  const ctx: ShapeContext | undefined =
    port === undefined ? undefined : { port, shapes: loaded.part.shapes }
  const top = edge.on ?? STOCK_TOP
  const name = edgeLabel(edge, part.units)
  if (isWallEdge(edge)) {
    const walls = grooveWalls(part, edge.id, port)
    if (walls === undefined) return []
    const names =
      edgeSideNames(part.dto, edge) === 'loop'
        ? chamferMessages.edgeSidesLoop
        : chamferMessages.edgeSides
    return (['left', 'right'] as const).map((side) => ({
      edgeOf: edge.id,
      face: top,
      side,
      loopCount: 1,
      points: walls[side],
      open: !walls.closed,
      label: t.pickLoop(name, names[side]),
    }))
  }
  const loops = edgeLoops(op, loaded.stock, part.table, ctx).filter((l) => l.length >= 2)
  // an outside profile's edge is one loop (its outline), whatever its shape's islands
  const general = isLoopEdge(edge) && !(edge.kind === 'profile' && edge.side === 'outside')
  const shown = general ? loops : loops.slice(0, 1)
  const labels = general ? loopLabelsOf(part, edge, port) : []
  const several = shown.length > 1
  const bottomFace = bottomEdgeFaceDto(edge)
  const bottoms = bottomFace === undefined ? [] : bottomEdgeLoops(op, loaded.stock, part.table, ctx)
  const at = (face: string, list: typeof loops, bottom: boolean) =>
    list.slice(0, shown.length).map((points, i) => ({
      edgeOf: edge.id,
      face,
      ...(several ? { loop: i } : {}),
      loopCount: shown.length,
      points,
      open: points.open === true,
      label: t.pickLoop(
        several && labels[i] !== undefined ? `${edge.name} · ${labels[i]!.toLowerCase()}` : name,
        bottom ? t.bottom : undefined,
      ),
    }))
  return [
    ...at(top, shown, false),
    ...(bottomFace === undefined ? [] : at(bottomFace, bottoms, true)),
  ]
}

/**
 * EB3b: the sides of each stock face's outline (top, bottom) the finished part still has, one
 * candidate each ("Stock top · front"); a side all in the offcut is not offered.
 */
function stockCandidates(
  part: DesignPart,
  port: Region2dPort | undefined,
): (Omit<PickCandidate, 'state' | 'key' | 'owner'> & { key?: never })[] {
  const loaded = part.loaded
  if (loaded === undefined || part.table === undefined) return []
  const off = disabledOf(part)
  const ops = loaded.part.operations.filter((o) => !isDisabled(off, o.id))
  return (['stock.top', 'stock.bottom'] as const).flatMap((face) => {
    const left = stockSidesLeft(face, ops, part.table!, loaded.part.shapes, port, loaded.stock)
    // a cut the 2D port cannot place: every side stays offered (the core decides)
    const sides = left.unwrapOr([0, 1, 2, 3])
    const lines = stockSideLines(face, loaded.stock, part.table!)
    return sides.map((k) => ({
      edgeOf: face,
      face,
      stockSide: k,
      loopCount: 1,
      points: lines[k]!,
      open: true,
      label: t.pickLoop(t.stockFace[face]!, t.stockSides[k]),
    }))
  })
}

/**
 * The loops Pick edges offers for edge break `feature`: every chamfer edge of the part (not its
 * own chamfers, not an item that is off) and every surviving stock outline side, with its state. While it has targets, loops on another
 * face are dimmed (EBQ2); with none, every face's are free and the first pick sets the face.
 */
export function pickCandidates(
  part: DesignPart,
  feature: FeatureDTO,
  port: Region2dPort | undefined,
): PickCandidate[] {
  const targets = targetsOf(feature)
  const face = targets.length === 0 ? undefined : (feature.on ?? STOCK_TOP)
  const off = disabledOf(part)
  const toSource = copyMapper(part)
  return part.dto.operations
    .filter((o) => isChamferEdge(o) && o.featureId !== feature.id && !isDisabled(off, o.id))
    .flatMap((o) => edgeCandidates(part, o, port))
    .concat(stockCandidates(part, port))
    .map((c): PickCandidate => {
      const key = keyOf(c)
      const source = toSource(c)
      const base = { ...c, key, ...(source === undefined ? {} : { source }) }
      if (face !== undefined && c.face !== face && source?.face !== face)
        return { ...base, state: 'dimmed' }
      const owner = takenBy(part, feature, base)
      if (owner !== undefined)
        return { ...base, state: 'taken', owner, label: t.pickTaken(c.label, owner) }
      // EB5: a copy is picked with its source (every copy) or as a target of its own
      const picked =
        face !== undefined &&
        targets.some((x) => covers(x, base) || (source !== undefined && covers(x, source)))
      return { ...base, state: picked ? 'picked' : 'free' }
    })
}

/**
 * The targets after a click on `c` (one `design.edgeBreak.update`): a groove's wall, a whole edge
 * (a drilling's mouth, an outline, a single loop) in or out; a loop of an edge with several in or
 * out of its target's `loops` (all of them: no `loops`; none left: the target goes).
 */
export function toggledTargets(targets: readonly TargetDTO[], picked: EdgeCandidate): TargetArg[] {
  const list = targets.map(({ n: _n, ...x }): TargetArg => x)
  // EB5: a copy's loop toggles its source (every copy), unless the copy is a target of its own
  const c =
    picked.source !== undefined && !list.some((x) => x.edgeOf === picked.edgeOf)
      ? picked.source
      : picked
  const i = list.findIndex((x) => x.edgeOf === c.edgeOf && (x.edgeSide ?? undefined) === c.side)
  // EB3b: a stock outline's side in or out of its target's `sides` (all four: no `sides`)
  if (c.stockSide !== undefined) {
    const k = c.stockSide
    if (i < 0) return [...list, { edgeOf: c.edgeOf, sides: [k] }]
    const had = list[i]!.sides ?? [0, 1, 2, 3]
    const sides = had.includes(k) ? had.filter((x) => x !== k) : [...had, k].sort((a, b) => a - b)
    if (sides.length === 0) return list.filter((_, n) => n !== i)
    const { sides: _old, ...rest } = list[i]!
    return list.map((x, n) => (n === i ? (sides.length === 4 ? rest : { ...rest, sides }) : x))
  }
  if (i < 0) {
    const added: TargetArg =
      c.side !== undefined
        ? { edgeOf: c.edgeOf, edgeSide: c.side }
        : c.loop === undefined || c.loopCount <= 1
          ? { edgeOf: c.edgeOf }
          : { edgeOf: c.edgeOf, loops: [c.loop] }
    return [...list, added]
  }
  if (c.loop === undefined) return list.filter((_, k) => k !== i)
  const all = Array.from({ length: c.loopCount }, (_, k) => k)
  const had = list[i]!.loops ?? all
  const loops = had.includes(c.loop)
    ? had.filter((k) => k !== c.loop)
    : [...had, c.loop].sort((a, b) => a - b)
  if (loops.length === 0) return list.filter((_, k) => k !== i)
  const { loops: _old, ...rest } = list[i]!
  const next: TargetArg = all.every((k) => loops.includes(k)) ? rest : { ...rest, loops }
  return list.map((x, k) => (k === i ? next : x))
}

/** The `design.edgeBreak.update` args of a click on `c` (the first edges also set the face). */
export function toggleArgs(feature: FeatureDTO, c: EdgeCandidate): Record<string, unknown> {
  const targets = targetsOf(feature)
  const next = toggledTargets(targets, c)
  // a groove's face is the core's to find (a kept side on a facing floor, DF155)
  return targets.length === 0 && c.side === undefined
    ? { on: (c.source ?? c).face, targets: next }
    : { targets: next }
}

/**
 * EB3b: whether stock face `face` (`stock.top`, `stock.bottom`) keeps some of its outline in the
 * finished part (operations that are off left out); false for any other face. A cut the 2D port
 * cannot place counts as keeping it (the core decides).
 */
export function stockOutlineLeft(
  part: DesignPart,
  face: string,
  port: Region2dPort | undefined,
): boolean {
  const loaded = part.loaded
  if ((face !== 'stock.top' && face !== 'stock.bottom') || loaded === undefined) return false
  if (part.table === undefined) return false
  const off = disabledOf(part)
  return stockSidesLeft(
    face,
    loaded.part.operations.filter((o) => !isDisabled(off, o.id)),
    part.table,
    loaded.part.shapes,
    port,
    loaded.stock,
  ).mapOr(true, (s) => s.length > 0)
}

/**
 * "Chamfer all edges" of face `face` (EBQ5 a, a snapshot): every whole edge on it no chamfer
 * breaks there yet, in design order; grooves are left out (each needs its side picked). On a
 * stock face its outline comes first (EB3b), when the finished part keeps some of it and no
 * chamfer breaks any of it.
 */
export function faceTargets(
  part: DesignPart,
  face: string,
  port?: Region2dPort | undefined,
): TargetArg[] {
  const off = disabledOf(part)
  const outline =
    !part.dto.operations.some((c) => c.kind === 'chamfer' && c.edgeOf === face) &&
    stockOutlineLeft(part, face, port)
  const edges = part.dto.operations
    .filter(
      (o) =>
        isChamferEdge(o) &&
        !isWallEdge(o) &&
        !isDisabled(off, o.id) &&
        edgeFaces(o).includes(face) &&
        !part.dto.operations.some(
          (c) => c.kind === 'chamfer' && c.edgeOf === o.id && (c.on ?? STOCK_TOP) === face,
        ),
    )
    .map((o) => ({ edgeOf: o.id }))
  return outline ? [{ edgeOf: face }, ...edges] : edges
}

/**
 * The banner while picking: "Pick edges for Top chamfers · Esc to finish", with "Only edges on
 * Stock top" once it has edges (EBQ2).
 */
export function pickBanner(feature: FeatureDTO, faceLabel: (id: string) => string): string {
  const face = targetsOf(feature).length === 0 ? undefined : (feature.on ?? STOCK_TOP)
  return [
    t.pickPrompt(feature.name),
    face === undefined ? undefined : t.pickOnly(faceLabel(face)),
    t.pickDone,
  ]
    .filter((x) => x !== undefined)
    .join(' · ')
}
