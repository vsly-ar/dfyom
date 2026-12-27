// Pick edges of an edge break (proposal-edge-finishes.md EB3, § Pick edges mode), pure: the loops
// the 3D view offers, each one pickable edge (a whole loop of a pocket's rim or a profile's outline,
// a drilling's mouth, one wall of a groove, a through edge's bottom loop on the opposite face) with
// its chip ("Pocket 2 · Island 1", "Profile 1 · outline · bottom", "Line 1 · groove · Left") and
// state: picked (a target of the edge break), free, dimmed (on another face than the edge break's,
// EBQ2: not pickable) or taken (another chamfer breaks it: not pickable, the chip names it). A
// click toggles a loop in or out of the targets (`toggledTargets`). "Chamfer all edges" of a face
// (EBQ5 a, a snapshot) is `faceTargets`. EB3b: each side of a stock face's outline is a loop of its
// own ("Stock top · front"), toggled in or out of its target's `sides`. EB5: a Clones copy's loop
// is picked with its source (a click toggles the source's target, so every copy). EB3d: each side
// (element) of a cut loop is a loop of its own too ("Profile 1 · outline · side 2", `narrow`: the
// 3D view snaps to it with Alt held), toggled in or out of its loop's target's `sides`. EB3c:
// each vertical stock corner is a loop too ("Stock · front-left corner"), toggled in or out of
// the edge break's corners target (Stock top's).
// Doc: docs/conventions/ui.md#pick-edges-eb3, docs/plans/proposal-edge-finishes.md#pick-edges-mode
import { None, Some } from '../../../../shared/result'
import { flippedSides } from '../../../../core/design/clones/mirror'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { Operation } from '../../../../core/design/operation'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { faceEdges, NEW_CHAMFER_ANGLE } from '../../../../core/design/face-edges'
import { STOCK_TOP } from '../../../../core/design/surfaces'
import { isDisabled } from '../../../../core/design/disabled'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import type { Direction } from '../../../../core/geometry/face'
import type { StepEdges } from '../../../../core/geometry/step-edges'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { chamferMessages } from '../../messages/chamfer'
import type { PickLoop } from '../../viewport'
import type { Vec3 } from '../../viewport/mesh'
import {
  bottomEdgeFaceDto,
  farEdgeFaceDto,
  edgeLabel,
  edgeSideNames,
  isChamferEdge,
  isFilletEdge,
  isLoopEdge,
  isWallEdge,
  loopLabelsOf,
} from './chamfer-view'
import { grooveWalls } from './edge-side'
import {
  isStockEdge,
  targetFaceOf,
  targetsOf,
  type TargetArg,
  type OfferedEdge,
  type TargetDTO,
} from './edge-break-view'
import {
  edgesOnPart,
  onPart,
  refusedEdges,
  sameRun,
  tooSteep,
  type EdgeLine,
  type NominalEdge,
  type RunAt,
  type RunLike,
} from './edge-runs'
import { laterOperations } from './feature-view'
import { disabledOf, itemName, quantityOf, type DesignPart } from './model'
import {
  bottomEdgeLoops,
  cutEdgeSideLines,
  edgeLoops,
  stockCornerLines,
  stockSideLines,
  stockSize,
  type ShapeContext,
} from './outline'
import { stockSidesLeft } from '../../../../core/design/geometry-input'
import type { Clones } from '../../../../core/design/clones/clones'
import {
  copyFlips,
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
  /** DF1271: the far edge of a blind cut: its target names the face it is cut from. */
  readonly far?: true
  /** A groove's wall (`edgeSide`). */
  readonly side?: 'left' | 'right' | undefined
  /** EB3b: one side (0–3: front, right, back, left) of a stock face's outline (`sides`). */
  readonly stockSide?: number | undefined
  /** EB3c: a vertical stock corner (0–3: front-left, front-right, back-right, back-left). */
  readonly stockCorner?: number | undefined
  /**
   * EB3d: one side of a cut loop: the loop's index (as `loops`), the side's (its element's, from
   * the loop's start point) and the loop's element count (`sideCount`).
   */
  readonly cutSide?:
    { readonly loop: number; readonly side: number; readonly count: number } | undefined
  /**
   * EB5: a Clones copy's loop as its source's (`clones1_3_hole1_counterbore` →
   * `hole1_counterbore`, a mirrored copy's groove on the other wall): a click picks the source,
   * so every copy (EBQ6), unless the copy itself is a target (that copy only).
   */
  readonly source?: EdgeCandidate | undefined
  /** RE5: one run of a loop or side that has several (`at`), and its other ones. */
  readonly at?: RunAt | undefined
  readonly others?: readonly RunAt[] | undefined
}

export interface PickCandidate extends EdgeCandidate {
  readonly points: readonly Vec3[]
  readonly open: boolean
  /** RE5: its other stretches, where cuts divide it. */
  readonly more?: readonly EdgeLine[] | undefined
  readonly label: string
  readonly state: PickLoop['state']
  /** A taken loop: what breaks it already. */
  readonly owner?: string | undefined
  /** EB3d: a cut loop's single side (`PickLoop.narrow`). */
  readonly narrow?: boolean | undefined
  /** UXD-07: its operation comes after the edge break, which a click moves below it. */
  readonly moves?: boolean | undefined
}

const keyOf = (c: Omit<EdgeCandidate, 'key' | 'loopCount'>): string =>
  [
    c.edgeOf,
    c.face,
    c.loop ?? '-',
    c.side ?? '-',
    c.stockSide ?? '-',
    ...(c.cutSide === undefined ? [] : [`${c.cutSide.loop}:${c.cutSide.side}`]),
    ...(c.stockCorner === undefined ? [] : [`corner${c.stockCorner}`]),
    ...(c.at === undefined ? [] : [c.at.face, ...(c.at.ends ?? [])]),
  ].join('|')

interface TargetLike {
  readonly edgeOf: string
  readonly loops?: readonly number[] | undefined
  readonly edgeSide?: 'left' | 'right' | undefined
  readonly sides?: readonly number[] | undefined
  readonly corners?: readonly number[] | undefined
  readonly at?: RunLike | undefined
}

/** EB3d: the loops a target of a cut edge holds (`sides` without `loops`: loop 0). */
const loopsHeld = (x: TargetLike, count: number): readonly number[] =>
  x.loops ?? (x.sides !== undefined ? [0] : Array.from({ length: count }, (_, k) => k))

/**
 * Whether target `x` covers candidate `c` (same edge and side; its loops include c's loop). EB3d:
 * single sides of a cut loop cover those sides, not the whole loop.
 */
const covers = (x: TargetLike, c: EdgeCandidate) => {
  if (x.edgeOf !== c.edgeOf || (x.edgeSide ?? undefined) !== c.side) return false
  // RE5: a target of one run covers that run only
  if (x.at !== undefined) return c.at !== undefined && sameRun(x.at, c.at)
  // EB3c: a corners target covers its corners, nothing else; nothing else covers a corner
  if (c.stockCorner !== undefined) return x.corners?.includes(c.stockCorner) === true
  if (x.corners !== undefined) return false
  if (c.stockSide !== undefined) return x.sides === undefined || x.sides.includes(c.stockSide)
  if (c.cutSide !== undefined)
    return (
      loopsHeld(x, c.loopCount).includes(c.cutSide.loop) &&
      (x.sides === undefined || x.sides.includes(c.cutSide.side))
    )
  return (
    x.sides === undefined &&
    (c.loop === undefined || x.loops === undefined || x.loops.includes(c.loop))
  )
}

/**
 * Whether target `x` breaks some of candidate `c`: covers it, or (EB3d) holds single sides of its
 * cut loop (another chamfer's sides take the whole loop).
 */
const touches = (x: TargetLike, c: EdgeCandidate): boolean =>
  covers(x, c) ||
  // RE5: one run of the loop or the side
  (x.at !== undefined && c.at === undefined && runOf(x, c)) ||
  (c.stockSide === undefined &&
    c.stockCorner === undefined &&
    c.cutSide === undefined &&
    x.sides !== undefined &&
    x.edgeOf === c.edgeOf &&
    x.edgeSide === undefined &&
    c.side === undefined &&
    loopsHeld(x, c.loopCount).includes(c.loop ?? 0))

/** RE5: whether single-run target `x` names a run of candidate `c` (a loop, a side). */
const runOf = (x: TargetLike, c: EdgeCandidate): boolean =>
  x.edgeOf === c.edgeOf &&
  (x.edgeSide ?? undefined) === c.side &&
  c.stockCorner === undefined &&
  (c.stockSide === undefined
    ? loopsHeld(x, c.loopCount).includes(c.cutSide?.loop ?? c.loop ?? 0) &&
      (c.cutSide === undefined || x.sides === undefined || x.sides.includes(c.cutSide.side))
    : x.sides === undefined || x.sides.includes(c.stockSide))

/**
 * EB5: a copy's candidate as its source's (`EdgeCandidate.source`), undefined for any other loop
 * and for a copy whose source the part no longer has.
 */
function copyMapper(
  part: DesignPart,
  port: Region2dPort | undefined,
): (c: Omit<EdgeCandidate, 'key'>) => EdgeCandidate | undefined {
  const loaded = part.loaded
  if (loaded === undefined) return () => undefined
  let flips: ((copy: CloneCopy) => boolean) | undefined
  let turns: ReturnType<typeof copyFlips> | undefined
  const clones = () =>
    loaded.features.filter((f) => f.spec.kind === 'clones').map((f) => f.feature as Clones)
  const operation = (id: string) => loaded.part.operations.find((o) => o.id === id)
  // DF1134: a mirrored copy numbers its loops anew: the source's loop whose mirror image it is
  const loopOf = (src: Operation, op: Operation, loop: number, count: number): number => {
    turns ??= copyFlips(clones(), loaded.part.operations, part.dto.shapes ?? [])
    const flip = turns(instancePath(op.id))
    const env = { shapes: loaded.part.shapes, port }
    for (let i = 0; i < count; i++) {
      const picked = { loops: Some([i]), sides: None, sideCount: None }
      const image = flippedSides(src, op, flip, picked, env)
      if (image === undefined) return loop
      if (image.loops.unwrapOr([]).includes(loop)) return i
    }
    return loop
  }
  return (c) => {
    const src = copySource(c.edgeOf)
    if (src === undefined || !part.dto.operations.some((o) => o.id === src)) return undefined
    const op = operation(c.edgeOf)
    if (op === undefined) return undefined
    const source = operation(src)
    const prefix = c.edgeOf.slice(0, c.edgeOf.length - src.length)
    const face = c.face.startsWith(prefix) ? c.face.slice(prefix.length) : c.face
    flips ??= copySideFlips(clones(), loaded.part.operations, part.dto.shapes ?? [])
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
      ...(c.loop === undefined
        ? {}
        : {
            loop: source === undefined ? c.loop : loopOf(source, op, c.loop, c.loopCount),
          }),
      ...(c.far === undefined ? {} : { far: c.far }),
      ...(side === undefined ? {} : { side }),
    }
    return { ...base, key: keyOf(base) }
  }
}

/**
 * The chamfer (by its feature's name, else its own) other than `feature`'s breaking `c` (EB4
 * without a feature: any chamfer).
 */
function takenBy(
  part: DesignPart,
  feature: FeatureDTO | undefined,
  c: EdgeCandidate,
): string | undefined {
  const other = part.dto.operations.find(
    (o) =>
      // EB3c: a corner another edge break cuts (its corner pocket)
      (c.stockCorner !== undefined &&
        o.kind === 'pocket' &&
        o.stockCorner?.corner === c.stockCorner &&
        (feature === undefined || o.featureId !== feature.id)) ||
      (o.kind === 'chamfer' &&
        (feature === undefined || o.featureId !== feature.id) &&
        (o.on ?? STOCK_TOP) === c.face &&
        touches(o, c)),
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
  real: boolean,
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
  // DF1271: also a blind cut's, which is there only where the solid has it
  const sure = bottomEdgeFaceDto(edge, part.dto.operations)
  const bottomFace = real ? farEdgeFaceDto(edge, part.dto.operations) : sure
  const bottoms = bottomFace === undefined ? [] : bottomEdgeLoops(op, loaded.stock, part.table, ctx)
  const at = (face: string, list: typeof loops, bottom: boolean) =>
    list.slice(0, shown.length).map((points, i) => ({
      edgeOf: edge.id,
      face,
      ...(several ? { loop: i } : {}),
      loopCount: shown.length,
      points,
      open: points.open === true,
      ...(bottom && sure === undefined ? { far: true as const } : {}),
      label: t.pickLoop(
        several && labels[i] !== undefined ? `${edge.name} · ${labels[i]!.toLowerCase()}` : name,
        bottom ? t.bottom : undefined,
      ),
    }))
  // EB3d: each loop's sides on its own face (a bottom edge's are not offered: refused; nor a
  // Clones copy's: its source's sides are the copy's)
  const sides =
    copySource(edge.id) === undefined
      ? (cutEdgeSideLines(op, loaded.stock, part.table, ctx) ?? [])
      : []
  const loopName = (i: number) =>
    several && labels[i] !== undefined ? `${edge.name} · ${labels[i]!.toLowerCase()}` : name
  const sideLines = sides.slice(0, shown.length).flatMap((lines, i) =>
    lines.length < 2
      ? []
      : lines.map((points, k) => ({
          edgeOf: edge.id,
          face: top,
          cutSide: { loop: i, side: k, count: lines.length },
          loopCount: shown.length,
          points,
          open: true,
          narrow: true,
          label: t.pickLoop(loopName(i), t.cutSides([k])),
        })),
  )
  return [
    ...at(top, shown, false),
    ...(bottomFace === undefined ? [] : at(bottomFace, bottoms, true)),
    ...sideLines,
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
    const outline = sides.map((k) => ({
      edgeOf: face,
      face,
      stockSide: k,
      loopCount: 1,
      points: lines[k]!,
      open: true,
      label: t.pickLoop(t.stockFace[face]!, t.stockSides[k]),
    }))
    if (face !== 'stock.top') return outline
    // EB3c: the vertical corners, cut from the top: those with a side beside them left
    const corners = stockCornerLines(loaded.stock, part.table!)
    const kept = [0, 1, 2, 3].filter((k) => sides.includes(k) || sides.includes((k + 3) % 4))
    return [
      ...outline,
      ...kept.map((k) => ({
        edgeOf: face,
        face,
        stockCorner: k,
        loopCount: 1,
        points: corners[k]!,
        open: true,
        label: t.stockCorner(k),
      })),
    ]
  })
}

/** Every loop either mode offers (not `except`'s own chamfers, not an item that is off). */
function partLoops(
  part: DesignPart,
  port: Region2dPort | undefined,
  /** The part's edges are read: the far edges of blind cuts too (DF1271). */
  real: boolean,
  except?: string,
): (Omit<PickCandidate, 'state' | 'key' | 'owner'> & { key?: never })[] {
  const off = disabledOf(part)
  return part.dto.operations
    .filter(
      (o) =>
        isChamferEdge(o) &&
        (except === undefined || o.featureId !== except) &&
        !isDisabled(off, o.id),
    )
    .flatMap((o) => edgeCandidates(part, o, port, real))
    .concat(stockCandidates(part, port))
}

/** A loop with its key, its canonical key and, for a Clones copy, its source (EB5). */
type Keyed = Omit<PickCandidate, 'state' | 'owner'> & {
  readonly canon: string
  /** RE5: too steep for the V-bit: its chip says so. */
  readonly steep?: string
}

/**
 * RE5: the part's edges at the step the picker works on: before the edge break, or at the end of
 * the design. `angle`: the V-bit's included angle (degrees); undefined for a fillet.
 */
export interface RealEdges {
  readonly edges: StepEdges
  readonly angle: number | undefined
}

function keyed(
  part: DesignPart,
  loops: ReturnType<typeof partLoops>,
  port: Region2dPort | undefined,
  real?: RealEdges,
): Keyed[] {
  const toSource = copyMapper(part, port)
  return onRuns(part, loops, real).map((c) => {
    const key = keyOf(c)
    const source = c.at === undefined ? toSource(c) : undefined
    return { ...c, key, canon: source?.key ?? key, ...(source === undefined ? {} : { source }) }
  })
}

type Unkeyed = Omit<Keyed, 'key' | 'canon'>

/**
 * RE5: the loops where the part has them: along their runs, at their height, divided where cuts
 * divide them; a loop without a run is left out, one another chamfer took is drawn where that has
 * it. A loop or side of several runs also has each run as a side of its own (`at`). A vertical
 * stock corner and an edge on a user plane have no runs and stay as they are.
 */
function onRuns(
  part: DesignPart,
  loops: ReturnType<typeof partLoops>,
  real: RealEdges | undefined,
): Unkeyed[] {
  const { table, loaded } = part
  if (real === undefined || table === undefined || loaded === undefined) return loops
  const stock = stockSize(loaded.stock)
  const directionOf = (c: EdgeLike) =>
    c.stockCorner !== undefined
      ? undefined
      : table
          .get(c.face)
          .mapOr<Direction | undefined>(undefined, (e) =>
            e.plane === undefined ? e.direction : undefined,
          )
  const read = loops.flatMap((c) => {
    const direction = directionOf(c)
    return direction === undefined ? [] : [{ c, direction }]
  })
  const index = new Map(read.map(({ c }, i) => [c, i]))
  const nominal = read.map(({ c, direction }): NominalEdge => {
    const whole = (x: EdgeLike) =>
      x.edgeOf === c.edgeOf &&
      x.face === c.face &&
      x.cutSide === undefined &&
      (x.loop ?? 0) === c.cutSide?.loop
    return {
      points: c.points,
      open: c.open,
      owner: isStockEdge(c.edgeOf) ? 'stock' : c.edgeOf,
      direction,
      group: c.cutSide !== undefined ? 'side' : c.side !== undefined ? 'wall' : 'whole',
      stockSide: c.stockSide,
      of: c.cutSide === undefined ? undefined : read.findIndex((x) => whole(x.c)),
    }
  })
  const now = edgesOnPart(nominal, real.edges.runs, stock)
  // what an earlier chamfer took is gone from the solid
  const taken = edgesOnPart(
    nominal,
    real.edges.broken.flatMap((b) => b.runs),
    stock,
  )
  return loops.flatMap((c): Unkeyed[] => {
    const i = index.get(c)
    if (i === undefined) return [c]
    const edge = now[i] ?? taken[i]
    if (edge === undefined) return []
    const steep = real.angle === undefined ? undefined : tooSteep(edge.runs, real.angle)
    const label = steep === undefined ? undefined : t.pickSteep(c.label, steep.slope, steep.widest)
    const own: Unkeyed = {
      ...c,
      ...linesIn(edge.lines),
      ...(label === undefined ? {} : { steep: label }),
    }
    // a loop with sides of its own has its runs there; a copy is picked with its source
    const sided = c.cutSide === undefined && read.some((x, k) => nominal[k]!.of === i && x.c !== c)
    if (edge.parts.length < 2 || sided || copySource(c.edgeOf) !== undefined) return [own]
    const runs = edge.parts.map((p, k): Unkeyed => {
      const on = onPart(p.runs, stock)
      const tilt = real.angle === undefined ? undefined : tooSteep(p.runs, real.angle)
      const name = t.pickLoop(c.label, t.run(k))
      return {
        ...c,
        ...linesIn(on.lines),
        narrow: true,
        at: p.at,
        others: edge.parts.filter((x) => x !== p).map((x) => x.at),
        label: name,
        ...(tilt === undefined ? {} : { steep: t.pickSteep(name, tilt.slope, tilt.widest) }),
      }
    })
    // a side of several runs: with Alt its runs, without it the whole loop
    return c.cutSide === undefined ? [own, ...runs] : runs
  })
}

type EdgeLike = ReturnType<typeof partLoops>[number]

const linesIn = ([first, ...more]: readonly EdgeLine[]) => ({
  points: first!.points,
  open: first!.open,
  ...(more.length === 0 ? {} : { more }),
})

/**
 * RE5: the part's edges no candidate stands for, dimmed: their chips say why no chamfer takes them.
 */
function refused(
  part: DesignPart,
  offered: readonly PickCandidate[],
  real: RealEdges | undefined,
): PickCandidate[] {
  const { table, loaded } = part
  if (real === undefined || table === undefined || loaded === undefined) return []
  const ops = new Map(part.dto.operations.map((o) => [o.id, o]))
  const lines = offered.flatMap((c) => [c, ...(c.more ?? [])])
  const list = refusedEdges(
    real.edges,
    lines,
    (id) => {
      const op = ops.get(id)
      return op === undefined
        ? undefined
        : table
            .get(op.on ?? STOCK_TOP)
            .mapOr<Direction | undefined>(undefined, (e) =>
              e.plane === undefined ? e.direction : undefined,
            )
    },
    (id) => isChamferEdge(ops.get(id)!),
    stockSize(loaded.stock),
  )
  return list.map(({ key, line, owners, reason }) => ({
    key,
    edgeOf: owners[0]!,
    face: '',
    loopCount: 1,
    points: line.points,
    open: line.open,
    state: 'dimmed',
    label: t.pickRefused[reason](owners.map((id) => itemName(part.dto, id)).join(' · ')),
  }))
}

/**
 * EB5 review: how many loops one click picks, by canonical key (a Clones source's edge and its
 * copies are picked together: "· all 4" on their chips).
 */
function countByCanon(list: readonly Keyed[]): Map<string, number> {
  const n = new Map<string, number>()
  for (const c of list) n.set(c.canon, (n.get(c.canon) ?? 0) + 1)
  return n
}

/**
 * The loops Pick edges offers for edge break `feature`: every chamfer edge of the part (not its
 * own chamfers, not an item that is off) and every surviving stock outline side, with its state.
 * An edge of a later operation is offered where the end of the design has it: a click moves the edge
 * break below that operation (UXD-07). While it has targets, loops on another face are dimmed (EBQ2); with none, every face's are free
 * and the first pick sets the face. A loop whose click picks a Clones source with its copies says
 * so on its chip ("· all 4").
 */
export function pickCandidates(
  part: DesignPart,
  feature: FeatureDTO,
  port: Region2dPort | undefined,
  edges?: StepEdges,
  /** UXD-07: the edges at the end of the design, where those of later operations are. */
  laterEdges?: StepEdges,
): PickCandidate[] {
  const targets = targetsOf(feature)
  const face = feature.on ?? STOCK_TOP
  const fillet = formOf(feature) === 'fillet'
  const real =
    edges === undefined ? undefined : { edges, angle: fillet ? undefined : angleOf(feature) }
  const loops = partLoops(part, port, real !== undefined, feature.id)
  const later = laterOperations(part, feature.id)
  const isLater = (c: { readonly edgeOf: string }) => real !== undefined && later.ids.has(c.edgeOf)
  const list = keyed(
    part,
    loops.filter((c) => !isLater(c)),
    port,
    real,
  ).concat(
    real === undefined || laterEdges === undefined
      ? []
      : keyed(part, loops.filter(isLater), port, { ...real, edges: laterEdges }),
  )
  const counts = countByCanon(list)
  // DF669: a target covers a loop on the face it is cut from (a through edge's top and bottom
  // loops are two targets)
  const holds = (x: TargetDTO, c: EdgeCandidate) => covers(x, c) && targetFaceOf(x, face) === c.face
  const offered = list.map(({ canon, steep, ...base }): PickCandidate => {
    const source = base.source
    // EB7: a fillet cannot round a drilling's mouth or a groove's wall (hovered, its chip says so)
    if (fillet && !roundable(part, base))
      return { ...base, state: 'dimmed', label: t.pickNotRound(base.label) }
    const owner = takenBy(part, feature, base)
    if (owner !== undefined)
      return { ...base, state: 'taken', owner, label: t.pickTaken(base.label, owner) }
    // EB5: a copy is picked with its source (every copy) or as a target of its own
    const picked = targets.some((x) => holds(x, base) || (source !== undefined && holds(x, source)))
    // RE5: no V-bit of its angle reaches it; one picked before stays removable
    if (steep !== undefined && !picked) return { ...base, state: 'dimmed', label: steep }
    // UXD-07: the edge break has to stand after it; in a Clones' source it cannot
    const moves = isLater(base) && !picked
    if (moves && later.clones !== undefined)
      return {
        ...base,
        state: 'dimmed',
        label: t.pickHeld(base.label, feature.name, later.clones),
      }
    // a copy that is a target of its own toggles that copy only
    const own = source !== undefined && targets.some((x) => x.edgeOf === base.edgeOf)
    const n = own ? 1 : (counts.get(canon) ?? 1)
    const label = n > 1 ? t.allCopies(base.label, n) : base.label
    return {
      ...base,
      label: moves ? t.pickMoves(label, feature.name) : label,
      state: picked ? 'picked' : 'free',
      ...(moves ? { moves } : {}),
    }
  })
  return [...offered, ...refused(part, offered, real)]
}

/** A candidate as the 3D view draws it. */
export const pickLoopOf = (c: PickCandidate): PickLoop => ({
  key: c.key,
  points: c.points,
  open: c.open,
  label: c.label,
  state: c.state,
  ...(c.more === undefined ? {} : { more: c.more }),
  ...(c.narrow === true ? { narrow: true } : {}),
})

/** The included angle of a chamfer's V-bit (degrees). */
function angleOf(feature: FeatureDTO): number {
  const angle = feature['angle'] as QuantityDTO | undefined
  return (angle === undefined ? undefined : quantityOf(angle)?.canonical) ?? NEW_CHAMFER_ANGLE
}
/** EB4: a loop of the Edges selection filter, with its canonical key (a copy: its source's). */
export type SelectCandidate = PickCandidate & { readonly canon: string }

/**
 * EB4 Edges selection filter (proposal-edge-finishes.md § Entry points, "Select edges first"):
 * every loop of the part with its state for the selection `keys` (canonical keys: a Clones
 * copy's loop selects its source, so every copy is drawn selected). A loop a chamfer breaks
 * already is taken (never selected); no face is dimmed (the inspector says when the selected
 * edges share none).
 */
export function selectCandidates(
  part: DesignPart,
  keys: readonly string[],
  port: Region2dPort | undefined,
  edges?: StepEdges,
): SelectCandidate[] {
  const chosen = new Set(keys)
  const real = edges === undefined ? undefined : { edges, angle: NEW_CHAMFER_ANGLE }
  const list = keyed(part, partLoops(part, port, real !== undefined), port, real)
  const counts = countByCanon(list)
  const offered = list.map(({ steep, ...c }): SelectCandidate => {
    const owner = takenBy(part, undefined, c)
    if (owner !== undefined)
      return { ...c, state: 'taken', owner, label: t.pickTaken(c.label, owner) }
    if (steep !== undefined) return { ...c, state: 'dimmed', label: steep }
    const n = counts.get(c.canon) ?? 1
    return {
      ...c,
      label: n > 1 ? t.allCopies(c.label, n) : c.label,
      state: chosen.has(c.canon) ? 'picked' : 'free',
    }
  })
  return [...offered, ...refused(part, offered, real).map((c) => ({ ...c, canon: c.key }))]
}

/**
 * EB4: the selection after a click on the loop of canonical key `canon` (undefined: on no loop).
 * `extend` (Shift, Cmd or Ctrl) toggles it in or out; a plain click selects it alone, a plain
 * click on no loop clears.
 */
export function clickedSelection(
  keys: readonly string[],
  canon: string | undefined,
  extend: boolean,
): readonly string[] {
  if (canon === undefined) return extend ? keys : []
  if (!extend) return [canon]
  return keys.includes(canon) ? keys.filter((k) => k !== canon) : [...keys, canon]
}

const edgeOnly = (c: EdgeCandidate): EdgeCandidate => ({
  key: c.key,
  edgeOf: c.edgeOf,
  face: c.face,
  loopCount: c.loopCount,
  ...(c.loop === undefined ? {} : { loop: c.loop }),
  ...(c.far === undefined ? {} : { far: c.far }),
  ...(c.side === undefined ? {} : { side: c.side }),
  ...(c.stockSide === undefined ? {} : { stockSide: c.stockSide }),
  ...(c.cutSide === undefined ? {} : { cutSide: c.cutSide }),
  ...(c.stockCorner === undefined ? {} : { stockCorner: c.stockCorner }),
  ...(c.at === undefined ? {} : { at: c.at, others: c.others }),
})

/** EB4: one selected edge (its source's for a copy) and how many loops it stands for. */
export interface SelectedEdge {
  readonly edge: EdgeCandidate
  /** "Pocket 2 · rim" (a copy's source's name). */
  readonly label: string
  /** Its loops: the source and every copy (EB5), else 1. */
  readonly loops: number
}

/**
 * EB4: the selected edges in selection order (keys no loop has any more, or a taken one, left
 * out), each as its source's for a Clones copy.
 */
export function selectedEdges(
  candidates: readonly SelectCandidate[],
  keys: readonly string[],
): SelectedEdge[] {
  return keys.flatMap((k) => {
    const all = candidates.filter((c) => c.canon === k && c.state === 'picked')
    const own = all.find((c) => c.key === k)
    const first = own ?? all[0]
    if (first === undefined) return []
    const edge = edgeOnly(first.source ?? first)
    // the source's own loop names it; a copy's chip names the copy
    const label = own === undefined ? first.label : own.label
    return [{ edge, label: stripAll(label, all.length), loops: all.length }]
  })
}

const stripAll = (label: string, n: number): string => {
  const tail = t.allCopies('', n)
  return n > 1 && label.endsWith(tail) ? label.slice(0, label.length - tail.length) : label
}

/**
 * EB4: the face every selected edge lies on (the one-face rule, EBQ2); undefined when they lie
 * on several, or none is selected.
 */
export function sharedFace(edges: readonly EdgeCandidate[]): string | undefined {
  const faces = new Set(edges.map((c) => c.face))
  return faces.size === 1 ? [...faces][0] : undefined
}

/**
 * EB4: `targets` with every edge of `edges` added that none covers yet (a loop into its target's
 * `loops`, a stock side into its `sides`); targets already there stay as they are.
 */
export function addedTargets(
  targets: readonly TargetArg[],
  edges: readonly EdgeCandidate[],
): TargetArg[] {
  return edges.reduce<TargetArg[]>(
    (list, c) =>
      list.some((x) => covers(x, c))
        ? list
        : toggledTargets(
            list.map((x, n) => ({ ...x, n })),
            c,
          ),
    [...targets],
  )
}

/**
 * EB4 Chamfer of the selected edges: the `design.edgeBreak.add` args (their face, unless every
 * edge is a groove's wall: the core finds a groove's face, DF155).
 */
export function chamferArgs(
  edges: readonly EdgeCandidate[],
  form: 'chamfer' | 'fillet' = 'chamfer',
): Record<string, unknown> {
  const face = sharedFace(edges)
  return {
    ...(form === 'fillet' ? { form } : {}),
    ...(face === undefined || edges.every((c) => c.side !== undefined) ? {} : { on: face }),
    targets: addedTargets([], edges),
  }
}

/**
 * EB7: whether a fillet rounds edge candidate `c` (core `filletEdge`): a stock outline's side, a
 * pocket's or an inside or outside profile's loop; not a drilling's mouth or a groove's wall.
 */
export function roundable(part: DesignPart, c: EdgeCandidate): boolean {
  const edge = (c.source ?? c).edgeOf
  if (edge === 'stock.top' || edge === 'stock.bottom') return true
  const op = part.dto.operations.find((o) => o.id === edge)
  return op !== undefined && isFilletEdge(op)
}

/** EB7: the edge break's form ('chamfer' unless it is a fillet). */
export const formOf = (f: FeatureDTO): 'chamfer' | 'fillet' =>
  f['form'] === 'fillet' ? 'fillet' : 'chamfer'

/**
 * EB4 Add to ▸: the edge breaks the selected edges may join: those on their face (or with no
 * targets yet) that do not break all of them already. None while the edges share no face.
 */
export function addToBreaks(part: DesignPart, edges: readonly EdgeCandidate[]): FeatureDTO[] {
  const face = sharedFace(edges)
  if (face === undefined) return []
  return (part.dto.features ?? []).filter((f) => {
    if (f.kind !== 'edgeBreak') return false
    const targets = targetsOf(f)
    if (targets.length > 0 && (f.on ?? STOCK_TOP) !== face) return false
    // EB7: a fillet takes only edges it can round
    if (formOf(f) === 'fillet' && !edges.every((c) => roundable(part, c))) return false
    return !edges.every((c) => targets.some((x) => covers(x, c)))
  })
}

/** EB4: the `design.edgeBreak.update` args adding the selected edges to `feature`. */
export function addToArgs(
  feature: FeatureDTO,
  edges: readonly EdgeCandidate[],
): Record<string, unknown> {
  const targets = targetsOf(feature)
  const next = addedTargets(
    targets.map(({ n: _n, ...x }) => x),
    edges,
  )
  const face = sharedFace(edges)
  return targets.length === 0 && face !== undefined && edges.some((c) => c.side === undefined)
    ? { on: face, targets: next }
    : { targets: next }
}

/**
 * The targets after a click on `c` (one `design.edgeBreak.update`): a groove's wall, a whole edge
 * (a drilling's mouth, an outline, a single loop) in or out; a loop of an edge with several in or
 * out of its target's `loops` (all of them: no `loops`; none left: the target goes).
 */
export function toggledTargets(
  targets: readonly TargetDTO[],
  picked: EdgeCandidate,
  face?: string,
): TargetArg[] {
  const all = targets.map(({ n: _n, ...x }): TargetArg => x)
  // EB5: a copy's loop toggles its source (every copy), unless the copy is a target of its own
  const c =
    picked.source !== undefined && !all.some((x) => x.edgeOf === picked.edgeOf)
      ? picked.source
      : picked
  // DF669: on an edge break on `face`, a loop on another face is a target of that face (`on`);
  // only targets of the loop's face are toggled
  if (face === undefined && c.far === true)
    return toggledOnFace(all, c).map((x) =>
      x.edgeOf === c.edgeOf && x.on === undefined ? { ...x, on: c.face } : x,
    )
  if (face === undefined || isStockEdge(c.edgeOf) || c.side !== undefined)
    return toggledOnFace(all, c)
  const mine = (x: TargetArg) => targetFaceOf(x, face) === c.face
  const others = all.filter((x) => !mine(x))
  const toggled = toggledOnFace(all.filter(mine), c).map((x): TargetArg =>
    (c.face === face && c.far !== true) || x.on !== undefined ? x : { ...x, on: c.face },
  )
  // the targets keep their order: the toggled face's where its first was, else at the end
  const at = all.findIndex(mine)
  return at < 0
    ? [...others, ...toggled]
    : [
        ...all.slice(0, at).filter((x) => !mine(x)),
        ...toggled,
        ...all.slice(at).filter((x) => !mine(x)),
      ]
}

/**
 * The targets of one face after a click on `c` (`toggledTargets`). RE5: single runs are targets of
 * their own; the loop or side they are part of, picked whole, replaces them.
 */
function toggledOnFace(list: readonly TargetArg[], c: EdgeCandidate): TargetArg[] {
  if (c.at !== undefined) return toggledRun(list, c, c.at)
  const runs = list.filter((x) => x.at !== undefined)
  if (runs.length === 0) return toggledWhole(list, c)
  return [
    ...toggledWhole(
      list.filter((x) => x.at === undefined),
      c,
    ),
    ...runs.filter((x) => !runOf(x, c)),
  ]
}

/**
 * RE5: a click on one run: in or out; the last missing one makes the loop or side whole, one of a
 * whole loop or side leaves the others.
 */
function toggledRun(list: readonly TargetArg[], c: EdgeCandidate, at: RunAt): TargetArg[] {
  const { at: _at, others = [], ...whole } = c
  const target = (run: RunAt): TargetArg => ({
    edgeOf: c.edgeOf,
    ...(c.side === undefined ? {} : { edgeSide: c.side }),
    ...(c.stockSide === undefined ? {} : { sides: [c.stockSide] }),
    ...(c.cutSide !== undefined
      ? { loops: [c.cutSide.loop], sides: [c.cutSide.side], sideCount: c.cutSide.count }
      : c.loop !== undefined && c.loopCount > 1
        ? { loops: [c.loop] }
        : {}),
    at: run,
  })
  const holds = (run: RunAt) => (x: TargetArg) =>
    x.edgeOf === c.edgeOf && x.at !== undefined && sameRun(x.at, run)
  if (list.some(holds(at))) return list.filter((x) => !holds(at)(x))
  if (list.some((x) => x.at === undefined && covers(x, whole)))
    return [...toggledOnFace(list, whole), ...others.map(target)]
  if (others.every((run) => list.some(holds(run)))) return toggledOnFace(list, whole)
  return [...list, target(at)]
}

function toggledWhole(list: readonly TargetArg[], c: EdgeCandidate): TargetArg[] {
  // EB3c: a vertical corner in or out of the corners target (none left: the target goes)
  if (c.stockCorner !== undefined) {
    const k = c.stockCorner
    const j = list.findIndex((x) => x.edgeOf === c.edgeOf && x.corners !== undefined)
    if (j < 0) return [...list, { edgeOf: c.edgeOf, corners: [k] }]
    const had = list[j]!.corners!
    const corners = had.includes(k) ? had.filter((x) => x !== k) : [...had, k].sort((a, b) => a - b)
    if (corners.length === 0) return list.filter((_, n) => n !== j)
    return list.map((x, n) => (n === j ? { ...x, corners } : x))
  }
  const i = list.findIndex(
    (x) => x.edgeOf === c.edgeOf && (x.edgeSide ?? undefined) === c.side && x.corners === undefined,
  )
  if (c.cutSide !== undefined) return toggledSide(list, c, c.cutSide)
  // EB3d: a whole cut loop replaces its single sides
  if (c.side === undefined && c.stockSide === undefined && !isStockEdge(c.edgeOf)) {
    const L = c.loop ?? 0
    const j = list.findIndex(
      (x) =>
        x.edgeOf === c.edgeOf &&
        x.edgeSide === undefined &&
        x.sides !== undefined &&
        loopsHeld(x, c.loopCount).includes(L),
    )
    if (j >= 0) {
      const { sides: _s, sideCount: _n, loops: _l, ...rest } = list[j]!
      return list.map((x, k) => (k === j ? (c.loopCount > 1 ? { ...rest, loops: [L] } : rest) : x))
    }
  }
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

/**
 * EB3d: the targets after a click on side `s` of a cut loop: in or out of the `sides` of its loop's
 * target (all of them: the whole loop; none: the target goes); a side of a loop picked whole
 * keeps the loop's other sides (the loop leaves a target of several loops for one of its own).
 */
function toggledSide(
  list: readonly TargetArg[],
  c: EdgeCandidate,
  s: { readonly loop: number; readonly side: number; readonly count: number },
): TargetArg[] {
  const all = (n: number) => Array.from({ length: n }, (_, k) => k)
  const whole: TargetArg =
    c.loopCount > 1 ? { edgeOf: c.edgeOf, loops: [s.loop] } : { edgeOf: c.edgeOf }
  const withSides = (sides: number[]): TargetArg =>
    sides.length === s.count
      ? whole
      : { edgeOf: c.edgeOf, loops: [s.loop], sides, sideCount: s.count }
  const i = list.findIndex(
    (x) =>
      x.edgeOf === c.edgeOf &&
      x.edgeSide === undefined &&
      loopsHeld(x, c.loopCount).includes(s.loop),
  )
  if (i < 0) return [...list, withSides([s.side])]
  const x = list[i]!
  if (x.sides !== undefined) {
    const sides = x.sides.includes(s.side)
      ? x.sides.filter((k) => k !== s.side)
      : [...x.sides, s.side].sort((a, b) => a - b)
    if (sides.length === 0) return list.filter((_, k) => k !== i)
    return list.map((y, k) => (k === i ? withSides(sides) : y))
  }
  // a whole loop: its other sides stay; the edge's other loops keep their target
  const rest = loopsHeld(x, c.loopCount).filter((k) => k !== s.loop)
  const others = all(s.count).filter((k) => k !== s.side)
  const out: TargetArg[] = list.flatMap((y, k) =>
    k !== i ? [y] : rest.length === 0 ? [] : [{ ...y, loops: rest }],
  )
  return others.length === 0 ? out : [...out, withSides(others)]
}

/** The `design.edgeBreak.update` args of a click on `c` (the first edges also set the face). */
export function toggleArgs(feature: FeatureDTO, c: EdgeCandidate): Record<string, unknown> {
  const targets = targetsOf(feature)
  // a groove's face is the core's to find (a kept side on a facing floor, DF155)
  if (targets.length === 0 && c.side === undefined)
    return { on: (c.source ?? c).face, targets: toggledTargets(targets, c) }
  // DF669: an edge on another face is cut from its own
  return { targets: toggledTargets(targets, c, feature.on ?? STOCK_TOP) }
}

/**
 * "Chamfer all edges" of face `face` (EBQ5 a, a snapshot; core `faceEdges`): every whole edge the
 * part has there that no chamfer breaks yet; `edges` are those at the end of the design, without
 * them (not read yet) the operations alone decide.
 */
export function faceTargets(
  part: DesignPart,
  face: string,
  edges: StepEdges | undefined,
  form: 'chamfer' | 'fillet' = 'chamfer',
): readonly TargetArg[] {
  const { loaded, table } = part
  if (loaded === undefined || table === undefined) return []
  const off = disabledOf(part)
  const ops = loaded.part.operations.filter((o) => !isDisabled(off, o.id))
  return faceEdges(ops, table, { face, form }, edges).edges
}

/**
 * DF1272: what Add edge may offer of operation (or stock face) `edgeOf` on `face`, from the edges
 * Pick edges offers (`list`: its candidates): undefined when it offers none there.
 */
export function offeredEdge(
  list: readonly PickCandidate[],
  edgeOf: string,
  face: string,
): OfferedEdge | undefined {
  const own = list.filter(
    (c) =>
      c.edgeOf === edgeOf &&
      c.face === face &&
      c.narrow !== true &&
      c.stockCorner === undefined &&
      (c.state === 'free' || c.state === 'dimmed'),
  )
  const free = own.find((c) => c.state === 'free')
  if (free !== undefined)
    return {
      ...(free.side === undefined ? {} : { side: free.side }),
      ...(free.far === undefined ? {} : { far: free.far }),
      ...(free.moves === true ? { moves: true } : {}),
    }
  return own.length === 0 ? undefined : { refused: own[0]!.label }
}

/**
 * The banner while picking: "Pick edges for Top chamfers · Esc to finish", with "Alt for one
 * side" while a cut loop is offered (EB3d, `sides`). DF669: every face's edges are pickable (an
 * edge on another face is cut from its own), so no face is named.
 */
export function pickBanner(feature: FeatureDTO, sides = false): string {
  return [t.pickPrompt(feature.name), sides ? t.pickSide : undefined, t.pickDone]
    .filter((x) => x !== undefined)
    .join(' · ')
}
