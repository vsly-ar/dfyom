/**
 * DFM checks of a mark (DF234 LZ7): it removes nothing and has no tool, so only where it lies
 * matters: beyond the stock face (`dfm.shapeOutsideFace`), over a surface another operation cuts
 * away (`dfm.markCutAway`: the beam would be out of focus there), and fill asked of open paths
 * (`dfm.markFillOpen`). Pure, headless.
 * Doc: docs/modes/design-mark.md#checks-dfm
 */
import { Ok } from '../../shared/result'
import type { Region2dPort } from './2d/port'
import { chainBounds, type Bounds2, type Region } from './2d/model'
import { adjacentStockFaces, localStock } from './face'
import type { DfmWarning, OperationGeometry, StockGeometry } from './model'
import { pocketRegion, regionPocket, shapeOutline } from './outline'

type MarkOp = Extract<OperationGeometry, { kind: 'mark' }>

const EPS = 1e-6
/** Open paths are checked as a line this wide (mm): about a laser's spot. */
const PATH_WIDTH = 0.1

const mm = (v: number): string => `${Math.round(v * 100) / 100} mm`

const warn = (
  code: DfmWarning['code'],
  op: MarkOp,
  parameter: string,
  message: string,
  params: DfmWarning['params'],
): DfmWarning => ({
  code,
  severity: 'warning',
  message: `${op.id}: ${message}`,
  operation: op.id,
  parameter,
  params,
})

/** The bounds of what the mark draws, face frame. */
function bounds(op: MarkOp): Bounds2 | undefined {
  let b: Bounds2 | undefined
  for (const s of op.shapes) {
    const o = shapeOutline(s)
    const elements =
      o.kind === 'path' ? o.path.elements : o.region.pieces.flatMap((p) => p.outer.elements)
    const c = chainBounds(elements)
    if (c === undefined) continue
    b =
      b === undefined
        ? c
        : {
            min: [Math.min(b.min[0], c.min[0]), Math.min(b.min[1], c.min[1])],
            max: [Math.max(b.max[0], c.max[0]), Math.max(b.max[1], c.max[1])],
          }
  }
  return b
}

const apart = (a: Bounds2 | undefined, b: Bounds2 | undefined): boolean =>
  a !== undefined &&
  b !== undefined &&
  (a.max[0] < b.min[0] - PATH_WIDTH ||
    b.max[0] < a.min[0] - PATH_WIDTH ||
    a.max[1] < b.min[1] - PATH_WIDTH ||
    b.max[1] < a.min[1] - PATH_WIDTH)

/** Whether a shape of the mark lies over `region`: its area, or its path as a thin line. */
function over(s: MarkOp['shapes'][number], region: Region, port: Region2dPort): boolean {
  const o = shapeOutline(s)
  const elements =
    o.kind === 'path' ? o.path.elements : o.region.pieces.flatMap((p) => p.outer.elements)
  // DF1364: a logo has hundreds of strokes; most are nowhere near
  if (apart(chainBounds(elements), chainBounds(region.pieces.flatMap((p) => p.outer.elements))))
    return false
  const drawn = o.kind === 'path' ? port.offsetPath(o.path, PATH_WIDTH / 2) : Ok(o.region)
  return drawn.andThen((r) => port.intersect(r, region)).mapOr(false, (x) => x.pieces.length > 0)
}

/** How far bounds `b` on the face of `op` reach over its edges, and where; undefined: they do not. */
export function beyondFace(
  op: { readonly direction?: OperationGeometry['direction'] },
  b: Bounds2,
  stock: StockGeometry,
): { sides: string[]; by: number; wholly: boolean } | undefined {
  const face = localStock(op.direction ?? '+z', stock)
  const [vMin, uMax, vMax, uMin] = adjacentStockFaces(op.direction ?? '+z')
  const margins: [string, number][] = [
    [vMin, b.min[1]],
    [uMax, face.length - b.max[0]],
    [vMax, face.width - b.max[1]],
    [uMin, b.min[0]],
  ]
  const sides = margins.filter(([, m]) => m < -EPS).map(([s]) => s)
  if (sides.length === 0) return undefined
  return {
    sides,
    by: -Math.min(...margins.map(([, m]) => m)),
    wholly:
      b.max[0] <= EPS ||
      b.max[1] <= EPS ||
      b.min[0] >= face.length - EPS ||
      b.min[1] >= face.width - EPS,
  }
}

/**
 * The region and the depth range (face frame, w ≤ 0) another operation removes at the mark's face;
 * undefined when it removes nothing there that a check can tell (grooves, profiles, holes).
 */
export function removal(
  o: OperationGeometry,
  stock: StockGeometry,
): { region: Region | 'face'; top: number; floor: number } | undefined {
  if (o.kind === 'facing') {
    if (o.region === undefined) return { region: 'face', top: 0, floor: -o.depth }
    return { region: pocketRegion(regionPocket(o, o.region)).region, top: 0, floor: -o.depth }
  }
  if (o.kind === 'pocket' && o.roughing !== true) {
    const p = pocketRegion(o)
    const through = -localStock(o.direction ?? '+z', stock).thickness
    return { region: p.region, top: p.onZ, floor: o.through === true ? through : p.onZ - p.depth }
  }
  return undefined
}

export function markChecks(
  op: MarkOp,
  all: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
): DfmWarning[] {
  const out: DfmWarning[] = []
  const b = bounds(op)
  if (b !== undefined && op.plane === undefined) {
    const beyond = beyondFace(op, b, stock)
    if (beyond !== undefined) {
      const { sides, by, wholly } = beyond
      out.push(
        warn(
          'dfm.shapeOutsideFace',
          op,
          'shape.center',
          wholly
            ? `the mark lies outside the stock face (${mm(by)} beyond ${sides.join(', ')}): the laser draws nothing`
            : `the mark reaches ${mm(by)} outside the stock face at ${sides.join(', ')}: only what lies on the stock is drawn`,
          { sides, by, mark: true, ...(wholly ? { wholly: true } : {}) },
        ),
      )
    }
  }
  if (op.fillOpen === true)
    out.push(
      warn(
        'dfm.markFillOpen',
        op,
        'fill',
        'open paths have no area to fill: the laser draws nothing; trace them as an outline',
        {},
      ),
    )
  if (port !== undefined && op.plane === undefined) {
    const dir = op.direction ?? '+z'
    for (const o of all) {
      if (o.id === op.id || o.plane !== undefined || (o.direction ?? '+z') !== dir) continue
      const r = removal(o, stock)
      // the cut must start at or above the mark's surface and go below it
      if (r === undefined || r.top < op.onZ - EPS || r.floor > op.onZ - EPS) continue
      const cut = r.region
      const hit = cut === 'face' ? op.shapes.length > 0 : op.shapes.some((s) => over(s, cut, port))
      if (!hit) continue
      out.push(
        warn(
          'dfm.markCutAway',
          op,
          'on',
          `${o.id} cuts away the surface under the mark: draw it on that floor instead`,
          { by: o.id },
        ),
      )
    }
  }
  return out
}
