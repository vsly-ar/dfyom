// Which of the suggested operations a part has already (hardening DF1612): each row of a
// recognition against the part's own operations, by face, outline, depth and holes, so recreating
// from a changed model replaces what changed and never cuts the same place twice. Pure.
// Doc: docs/modes/import.md#operations-the-part-has-already-df1612
import { localStock, STOCK_FACE, type Direction } from '../geometry/face'
import { regionArea } from '../geometry/2d/model'
import type { OperationGeometry, StockGeometry, Vec2 } from '../geometry/model'
import { shapeOutline } from '../geometry/outline'
import type { Region2dPort } from '../geometry/2d/port'
import type { LoadedPart } from './load'
import { toGeometryInput } from './geometry-input'
import { depthRange, outline } from './placed'
import type { FeatureOwner, Operation } from './operation'
import type { HoleGroupIn, RecognisedOperation } from './reference-operations'
import { partFaceShift } from './workpiece'

/** What a row stands for on the part. */
export interface ExistingOperation {
  /** `same`: nothing to do. `changed`: the row is what the model has there now. */
  readonly status: 'same' | 'changed'
  readonly operationId: string
  readonly name: string
  /**
   * `update`: the operation (and its Clones) takes the row's values, its id, name and settings
   * stay. `remake`: another kind of operation; the old ones go, the name stays. Absent on a
   * changed one: others build on it, so it is for the user to change.
   */
  readonly replace?: 'update' | 'remake'
  /** `update`: its surface, its named shape, its feature (a hole) and its Clones. */
  readonly on?: string
  readonly shapeId?: string
  readonly featureId?: string
  readonly clonesId?: string
  /** `remake`: what goes, in the order to remove it. */
  readonly remove?: readonly { readonly kind: 'operation' | 'feature'; readonly id: string }[]
}

/** mm: a side of an outline or a depth that differs less is the same. */
const SAME = 0.05
/** Diameters (mm). */
const SAME_DIAMETER = 0.02
/** Outlines that share this much of their boxes are one place that changed. */
const OVERLAP = 0.3

type Box = readonly [Vec2, Vec2]

interface Cut {
  readonly op: Operation
  readonly kind: OperationGeometry['kind']
  readonly direction: Direction
  readonly box: Box
  readonly area: number
  /** Below the stock face of `direction`; `through` ignores it. */
  readonly bottom: number
  readonly through: boolean
  readonly side?: string
  readonly circle?: { readonly at: Vec2; readonly diameter: number }
  readonly slope?: string
}

const near = (a: number, b: number, tolerance = SAME) => Math.abs(a - b) <= tolerance
const sameBox = (a: Box, b: Box) =>
  [0, 1].every((i) => [0, 1].every((k) => near(a[i]![k]!, b[i]![k]!)))
const size = (b: Box): Vec2 => [b[1][0] - b[0][0], b[1][1] - b[0][1]]
const boxArea = (b: Box) => Math.max(0, size(b)[0]) * Math.max(0, size(b)[1])
function overlap(a: Box, b: Box): number {
  const w = Math.min(a[1][0], b[1][0]) - Math.max(a[0][0], b[0][0])
  const h = Math.min(a[1][1], b[1][1]) - Math.max(a[0][1], b[0][1])
  if (w <= 0 || h <= 0) return 0
  return (w * h) / (boxArea(a) + boxArea(b) - w * h)
}
/** Two outlines in the same box: their areas, by what a wall `SAME` off would change. */
const sameArea = (a: number, b: number, box: Box) =>
  Math.abs(a - b) <= SAME * (size(box)[0] + size(box)[1]) + 0.1

const directionOf = (face: string): Direction | undefined =>
  (Object.keys(STOCK_FACE) as Direction[]).find((d) => STOCK_FACE[d] === face)

const ownerOf = (op: Operation) => op.owner.mapOr<FeatureOwner | undefined>(undefined, (o) => o)

/** The part's own cuts in the frames its operations are stored in. */
function cutsOf(l: LoadedPart, port: Region2dPort | undefined): Cut[] {
  const input = toGeometryInput(l.part, l.stock, port)
  if (input.isErr()) return []
  const { operations, stock } = input.unwrap()
  return operations.flatMap((g) => {
    const op = l.part.operations.find((o) => o.id === g.id)
    if (op === undefined || g.plane !== undefined || op.kind !== g.kind) return []
    if (g.kind === 'chamfer' || g.kind === 'line' || g.kind === 'mark') return []
    if (g.kind === 'surfaceFinish') return []
    if ((g.kind === 'pocket' || g.kind === 'profile') && g.roughing === true) return []
    return [cutOf(op, g, stock, partFaceShift(l, g.direction ?? '+z'))]
  })
}

function cutOf(
  op: Operation,
  g: Exclude<OperationGeometry, { kind: 'chamfer' | 'line' | 'mark' | 'surfaceFinish' }>,
  stock: StockGeometry,
  [du, dv]: Vec2,
): Cut {
  const b = outline(g, stock)
  const box: Box = [
    [b.min[0] - du, b.min[1] - dv],
    [b.max[0] - du, b.max[1] - dv],
  ]
  const shape = g.kind === 'pocket' || g.kind === 'profile' ? g.shape : undefined
  const o = shape === undefined ? undefined : shapeOutline(shape)
  const round =
    g.kind === 'drilling'
      ? { at: g.center, diameter: g.diameter }
      : g.kind !== 'facing' && shape?.contour.kind === 'circle'
        ? { at: shape.center, diameter: shape.contour.radius * 2 }
        : undefined
  const slope = op.kind === 'pocket' ? op.slope : undefined
  return {
    op,
    kind: g.kind,
    direction: g.direction ?? '+z',
    box,
    area: o?.kind === 'region' ? Math.abs(regionArea(o.region)) : boxArea(box),
    // a sloped floor's depth is read at its shallowest point, as a row gives it
    bottom: g.kind === 'pocket' && slope !== undefined ? g.depth - g.onZ : -depthRange(g, stock)[0],
    through:
      g.kind === 'drilling'
        ? g.bottom.kind === 'through'
        : g.kind === 'pocket'
          ? g.through === true
          : g.kind === 'profile' && g.depth === undefined,
    ...(g.kind === 'profile' ? { side: g.side } : {}),
    ...(round === undefined
      ? {}
      : { circle: { at: [round.at[0] - du, round.at[1] - dv], diameter: round.diameter } }),
    ...(slope === undefined ? {} : { slope }),
  }
}

/** The part's cuts, and what hangs together: a feature's operations, Clones and their source. */
class Present {
  readonly cuts: readonly Cut[]
  private readonly used = new Set<string>()

  constructor(
    readonly l: LoadedPart,
    port: Region2dPort | undefined,
  ) {
    this.cuts = cutsOf(l, port)
  }

  free(c: Cut): boolean {
    return !this.used.has(c.op.id)
  }
  take(ids: Iterable<string>): void {
    for (const id of ids) this.used.add(id)
  }

  private feature(id: string | undefined) {
    return this.l.dto.features?.find((f) => f.id === id)
  }

  /** The operation (or hole feature) the user made, for one of its operations or its clones. */
  rootOf(op: Operation): string {
    const owner = ownerOf(op)
    const f = this.feature(owner?.featureId)
    if (f === undefined) return op.id
    if (f.kind !== 'clones') return f.id
    const source = (f as unknown as { source: { operationIds?: string[]; featureId?: string } })
      .source
    if (source.featureId !== undefined) return source.featureId
    const ids = source.operationIds ?? []
    return ids.find((id) => owner?.role.endsWith(`_${id}`)) ?? ids[0] ?? f.id
  }

  /** The operations of a root: itself, its feature's, its clones'. */
  operationsOf(root: string): Operation[] {
    return this.l.part.operations.filter((o) => this.rootOf(o) === root)
  }

  clonesOf(root: string): { id: string; alone: boolean }[] {
    return (this.l.dto.features ?? []).flatMap((f) => {
      if (f.kind !== 'clones') return []
      const s = (f as unknown as { source: { operationIds?: string[]; featureId?: string } }).source
      const ids = s.featureId === undefined ? (s.operationIds ?? []) : [s.featureId]
      return ids.includes(root) ? [{ id: f.id, alone: ids.length === 1 }] : []
    })
  }

  isFeature(root: string): boolean {
    return this.feature(root) !== undefined
  }
  kindOf(root: string): string | undefined {
    return this.feature(root)?.kind ?? this.l.part.operations.find((o) => o.id === root)?.kind
  }
  nameOf(root: string): string {
    return (
      this.feature(root)?.name ?? this.l.part.operations.find((o) => o.id === root)?.name ?? root
    )
  }

  /** Whether something outside `roots` stands on them: a floor, an edge, a chamfer. */
  buildsOn(roots: readonly string[]): boolean {
    const own = new Set(roots.flatMap((r) => this.operationsOf(r).map((o) => o.id)))
    return this.l.dto.operations.some((o) => {
      if (own.has(o.id)) return false
      const text = JSON.stringify(o)
      return [...own].some((id) => text.includes(`"${id}"`) || text.includes(`"${id}.`))
    })
  }

  /** Removes `roots` whole, or nothing when something else needs them. */
  remake(roots: readonly string[]): Pick<ExistingOperation, 'replace' | 'remove'> {
    const clones = roots.flatMap((r) => this.clonesOf(r))
    if (clones.some((c) => !c.alone) || this.buildsOn(roots)) return {}
    return {
      replace: 'remake',
      remove: [
        ...clones.map((c) => ({ kind: 'feature' as const, id: c.id })),
        ...roots.map((id) => ({
          kind: this.isFeature(id) ? ('feature' as const) : ('operation' as const),
          id,
        })),
      ],
    }
  }
}

/** A row's outline in its own face frame, and its depth below the stock face there. */
interface RowCut {
  readonly direction: Direction
  readonly box: Box
  readonly area: number
  readonly bottom?: number
}

function rowCut(
  rows: readonly RecognisedOperation[],
  i: number,
  l: LoadedPart,
): RowCut | undefined {
  const row = rows[i]!
  const direction = directionOf(row.face)
  if (direction === undefined) return undefined
  const start = row.onRow === undefined ? 0 : (rowCut(rows, row.onRow, l)?.bottom ?? 0)
  const face = localStock(direction, {
    length: l.stock.length.canonical,
    width: l.stock.width.canonical,
    thickness: l.stock.thickness.canonical,
  })
  const own = row.cut ?? row.shape
  return {
    direction,
    box: own?.bounds ?? [
      [0, 0],
      [face.length, face.width],
    ],
    area: own?.area ?? face.length * face.width,
    ...(row.depth === undefined ? {} : { bottom: start + row.depth }),
  }
}

/** The operations of the same family as a row: only those can be it, or have become it. */
function mayBe(row: RecognisedOperation, c: Cut): boolean {
  if (c.slope !== undefined || row.role === 'slope')
    return c.slope !== undefined && row.role === 'slope'
  switch (row.role) {
    case 'facing':
      return c.kind === 'facing'
    case 'outline':
      return c.kind === 'profile' && c.side === 'outside'
    case 'opening':
      return (c.kind === 'profile' && c.side === 'inside') || c.kind === 'pocket'
    case 'pocket':
    case 'step':
      return c.kind === 'pocket' || c.kind === 'profile'
    default:
      return false
  }
}

const commandKind = (row: RecognisedOperation) => row.suggest.command.split('.')[1]!

/** Rows with an outline: facings, profiles, pockets, slopes. */
function matchOutline(
  row: RecognisedOperation,
  want: RowCut,
  p: Present,
  exact: boolean,
): ExistingOperation | undefined {
  const plane = row.suggest.args['slope']
  const isSame = (c: Cut) =>
    (row.role === 'facing' ||
      (sameBox(c.box, want.box) && sameArea(c.area, want.area, want.box))) &&
    (want.bottom === undefined ? c.through : !c.through && near(c.bottom, want.bottom)) &&
    c.slope === plane
  let best: { c: Cut; share: number } | undefined
  for (const c of p.cuts) {
    if (!p.free(c) || c.direction !== want.direction || !mayBe(row, c)) continue
    if (exact) {
      if (isSame(c)) return { status: 'same', operationId: c.op.id, name: c.op.name }
      continue
    }
    const share = overlap(c.box, want.box)
    if (share >= OVERLAP && share > (best?.share ?? 0)) best = { c, share }
  }
  if (best === undefined) return undefined
  const { c } = best
  const head = { status: 'changed' as const, operationId: c.op.id, name: c.op.name }
  const root = p.rootOf(c.op)
  if (root !== c.op.id || ownerOf(c.op) !== undefined) return head // a feature makes it
  const kept =
    commandKind(row) === c.kind &&
    c.through === (want.bottom === undefined) &&
    (c.op.kind === 'pocket' || c.op.kind === 'profile' || c.op.kind === 'facing')
  if (!kept) return { ...head, ...p.remake([root]) }
  const shape = c.op.kind === 'facing' ? undefined : c.op.shape
  return {
    ...head,
    replace: 'update',
    on: c.op.on,
    ...(shape?.kind === 'named' && shape.shapeId !== undefined ? { shapeId: shape.shapeId } : {}),
  }
}

/** A hole on an axis: every round cut there. */
function holeCuts(p: Present, direction: Direction, at: Vec2, reach: number): Cut[] {
  return p.cuts.filter(
    (c) =>
      c.circle !== undefined &&
      c.direction === direction &&
      Math.hypot(c.circle.at[0] - at[0], c.circle.at[1] - at[1]) <= reach,
  )
}

/** Whether the cuts at a hole are the hole: its bore, and a counterbore's mouth. */
function isHole(cuts: readonly Cut[], s: HoleGroupIn['size'], p: Present): boolean {
  const bore = cuts.find(
    (c) =>
      near(c.circle!.diameter, s.diameter, SAME_DIAMETER) &&
      c.through === ((s.bottom ?? 'through') === 'through') &&
      (c.through || s.depth === undefined || near(c.bottom, s.depth)),
  )
  if (bore === undefined) return false
  // a round cut there that the model does not have: another counterbore, a wider hole
  const widest = Math.max(...cuts.map((c) => c.circle!.diameter))
  const m = s.mouth
  if (m?.type === 'counterbore')
    return (
      near(widest, m.diameter, SAME_DIAMETER) &&
      cuts.some(
        (c) =>
          near(c.circle!.diameter, m.diameter, SAME_DIAMETER) &&
          (m.depth === undefined || near(c.bottom, m.depth)),
      )
    )
  if (!near(widest, Math.max(s.diameter, ...(s.steps ?? []).map((x) => x.diameter)), SAME_DIAMETER))
    return false
  const sunk = p.l.dto.features?.find((f) => f.id === p.rootOf(bore.op))
  const sinks =
    sunk?.kind === 'hole' && (sunk as unknown as { type: string }).type === 'countersink'
  return (m?.type === 'countersink') === sinks
}

/** A row of holes: every hole of it there, or the operations its places belong to. */
function matchHoles(
  row: RecognisedOperation,
  direction: Direction,
  p: Present,
  exact: boolean,
): ExistingOperation | undefined {
  const g = row.holes
  if (g === undefined) return undefined
  const found = g.at.map((at) => holeCuts(p, direction, at, exact ? SAME : g.size.diameter))
  if (exact) {
    if (!found.every((cuts) => isHole(cuts, g.size, p))) return undefined
    p.take(found.flat().map((c) => c.op.id))
    const op = found[0]![0]!.op
    const root = p.rootOf(op)
    return { status: 'same', operationId: op.id, name: p.nameOf(root) }
  }
  const cuts = found.flat().filter((c) => p.free(c))
  const roots = [...new Set(cuts.map((c) => p.rootOf(c.op)))]
  const root = roots[0]
  if (root === undefined) return undefined
  const ops = roots.flatMap((r) => p.operationsOf(r))
  p.take(ops.map((o) => o.id))
  const head = { status: 'changed' as const, operationId: cuts[0]!.op.id, name: p.nameOf(root) }
  const clones = p.clonesOf(root)
  const kept =
    roots.length === 1 &&
    commandKind(row) === p.kindOf(root) &&
    row.suggest.also === undefined &&
    clones.length === (row.suggest.clones === undefined ? 0 : 1) &&
    clones.every((c) => c.alone) &&
    cuts[0]!.through === ((g.size.bottom ?? 'through') === 'through')
  if (!kept) return { ...head, ...p.remake(roots) }
  return {
    ...head,
    replace: 'update',
    on: p.l.part.operations.find((o) => o.id === root)?.on ?? row.face,
    ...(p.isFeature(root) ? { featureId: root } : {}),
    ...(clones[0] === undefined ? {} : { clonesId: clones[0].id }),
  }
}

/** An edge chamfer: that of the operation its row's edge belongs to. */
function matchEdge(
  row: RecognisedOperation,
  edgeOf: string | undefined,
  p: Present,
): ExistingOperation | undefined {
  const op = p.l.part.operations.find((o) => o.kind === 'chamfer' && o.edgeOf === edgeOf)
  if (op?.kind !== 'chamfer') return undefined
  const head = { operationId: op.id, name: p.nameOf(p.rootOf(op)) }
  if (row.depth !== undefined && near(op.width.canonical, row.depth))
    return { status: 'same', ...head }
  return {
    status: 'changed',
    ...head,
    ...(ownerOf(op) === undefined ? { replace: 'update' as const, on: op.on } : {}),
  }
}

/** Per row what the part has of it; `undefined`: new. */
export function existingOperations(
  rows: readonly RecognisedOperation[],
  l: LoadedPart,
  port: Region2dPort | undefined,
): (ExistingOperation | undefined)[] {
  const out: (ExistingOperation | undefined)[] = rows.map(() => undefined)
  if (l.part.operations.length === 0) return out
  const p = new Present(l, port)
  // what is there already first, so a changed row cannot claim another's operation
  for (const exact of [true, false])
    for (const [i, row] of rows.entries()) {
      if (out[i] !== undefined || row.role === 'edge') continue
      const want = rowCut(rows, i, l)
      if (want === undefined) continue
      out[i] =
        row.role === 'holes'
          ? matchHoles(row, want.direction, p, exact)
          : matchOutline(row, want, p, exact)
      if (out[i] !== undefined) p.take([out[i].operationId])
    }
  for (const [i, row] of rows.entries()) {
    if (row.role !== 'edge') continue
    const at = /^\$op:(\d+)$/.exec(String(row.suggest.args['edgeOf']))?.[1]
    out[i] = matchEdge(row, at === undefined ? undefined : out[Number(at)]?.operationId, p)
  }
  return out
}
