/**
 * The region stack's truth side (stock model SM-7, Q195 option 3): contours of a truth snapshot
 * along a face's tool axis, the claims that truth confirms or refutes, and the `RegionStackSource`
 * the material bands read behind the region-stack flag (`src/core/plan/through.ts`). The stack's
 * layers and readers are in `src/core/geometry/region-stack.ts`.
 *
 * Rules (docs/architecture/stock-model.md#the-region-stack-sm-7):
 * - a ray is cleared down to depth d when the truth's material top along the face's axis lies at
 *   or below −d + `Z_STEP` (the truth is never too deep, at most `Z_STEP` high: the sweep's own
 *   tolerance);
 * - a contour is the union of the cells whose ray and eight neighbours are cleared (the cleared
 *   rays shrunk by one cell; outside the grid is air), so it never reaches a material ray;
 * - a claim is confirmed when every ray centre inside its region shrunk by one cell is cleared down
 *   to its bottom (the corpus invariant's tolerance, `plan/stock-consistency.test.ts` (a));
 * - layers are only asked at the cut's own band depths (its start, floor and the claims'
 *   bottoms), so the truth never adds a band edge of its own (slivers at band edges);
 * - what an earlier run cut (`runs`) counts down to its floor less `REWORK_MARGIN` (DF246), as its
 *   as-cut claims do; what this plan's earlier operations cut (`plan`) counts to its floor.
 *
 * Pure, headless.
 */
import { regionContains } from '../geometry/2d/measure'
import { line, type Loop, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { localStock, type Direction } from '../geometry/face'
import type { OperationGeometry, Vec2 } from '../geometry/model'
import type { RegionLayer, RegionStackSource } from '../geometry/region-stack'
import { rectangle, REWORK_MARGIN } from '../geometry/through-depth'
import { Z_STEP } from '../toolpath/simulate'
import { faceSetupFrame, type HeightField, type StockBox, type StockQuery } from './query'

/**
 * The truth before a cut, split by where its material went: `plan` this plan's earlier operations
 * swept (exact), `runs` what earlier runs cut (DF246's rework margin applies). Either may be
 * absent; both share the stock and the cell.
 */
export interface TruthBefore {
  readonly plan?: StockQuery
  readonly runs?: StockQuery
}

/**
 * Per cell of `field`, 1 where the material top lies at or below depth `depth` (mm below the face)
 * within `Z_STEP`.
 */
export function clearedMask(field: HeightField, depth: number): Uint8Array {
  const out = new Uint8Array(field.nu * field.nv)
  const level = -depth + Z_STEP
  for (let k = 0; k < out.length; k++) if (field.h[k]! <= level) out[k] = 1
  return out
}

/** `mask` shrunk by one cell: a cell stays when it and its eight neighbours are set (outside: set). */
export function erodeMask(mask: Uint8Array, nu: number, nv: number): Uint8Array {
  const out = new Uint8Array(mask.length)
  const at = (i: number, j: number) =>
    i < 0 || j < 0 || i >= nu || j >= nv || mask[j * nu + i] === 1
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      if (mask[j * nu + i] !== 1) continue
      let all = true
      for (let dj = -1; dj <= 1 && all; dj++)
        for (let di = -1; di <= 1 && all; di++) if (!at(i + di, j + dj)) all = false
      if (all) out[j * nu + i] = 1
    }
  return out
}

/**
 * The loops around the set cells of `mask` (cell squares of `cell` from `origin`): counter-clockwise
 * around set cells, clockwise around holes; cells touching at a corner stay apart (a left turn is
 * taken first). Collinear steps merged.
 */
export function maskLoops(
  mask: Uint8Array,
  nu: number,
  nv: number,
  cell: number,
  origin: readonly [number, number],
): Loop[] {
  const set = (i: number, j: number) =>
    i >= 0 && j >= 0 && i < nu && j < nv && mask[j * nu + i] === 1
  const W = nu + 1
  // boundary edges with the set cells on their left: start vertex and direction (0 +x, 1 +y,
  // 2 −x, 3 −y); `from` lists them per start vertex
  const ei: number[] = []
  const ej: number[] = []
  const ed: number[] = []
  const from = new Map<number, number[]>()
  const add = (i: number, j: number, d: number) => {
    const e = ed.length
    ei.push(i)
    ej.push(j)
    ed.push(d)
    const k = j * W + i
    const l = from.get(k)
    if (l === undefined) from.set(k, [e])
    else l.push(e)
  }
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      if (!set(i, j)) continue
      if (!set(i, j - 1)) add(i, j, 0)
      if (!set(i + 1, j)) add(i + 1, j, 1)
      if (!set(i, j + 1)) add(i + 1, j + 1, 2)
      if (!set(i - 1, j)) add(i, j + 1, 3)
    }
  const DI = [1, 0, -1, 0]
  const DJ = [0, 1, 0, -1]
  // each edge's successor: at its end the left turn first, then straight on, then the right turn
  // (at a corner where two set cells touch, each keeps its own loop)
  const next = (e: number): number => {
    const d = ed[e]!
    const l = from.get((ej[e]! + DJ[d]!) * W + ei[e]! + DI[d]!) ?? []
    for (const want of [(d + 1) % 4, d, (d + 3) % 4]) {
      const n = l.find((x) => ed[x] === want)
      if (n !== undefined) return n
    }
    return -1
  }
  const used = new Uint8Array(ed.length)
  const pt = (i: number, j: number): Vec2 => [origin[0] + i * cell, origin[1] + j * cell]
  const loops: Loop[] = []
  for (let s = 0; s < ed.length; s++) {
    if (used[s] === 1) continue
    const corners: Vec2[] = []
    let e = s
    let ok = true
    do {
      used[e] = 1
      const n = next(e)
      if (n < 0) {
        ok = false
        break
      }
      if (ed[n] !== ed[e]) corners.push(pt(ei[n]!, ej[n]!))
      e = n
    } while (e !== s)
    if (!ok || corners.length < 4) continue
    loops.push({
      elements: corners.map((c, n) => line(c, corners[(n + 1) % corners.length]!)),
    })
  }
  return loops
}

/**
 * The region of the set cells of `mask` (`maskLoops`, normalised), within the face rectangle
 * `size`; undefined when the port fails, empty without set cells.
 */
export function maskRegion(
  port: Region2dPort,
  mask: Uint8Array,
  field: Pick<HeightField, 'nu' | 'nv' | 'cell' | 'origin'>,
  size: Vec2,
): Region | undefined {
  const loops = maskLoops(mask, field.nu, field.nv, field.cell, field.origin)
  if (loops.length === 0) return { pieces: [] }
  return port
    .normalise(loops)
    .andThen((r) => port.intersect(r, rectangle(size[0], size[1])))
    .mapOr(undefined, (r) => r)
}

/**
 * The truth's region cleared from the face down to `depth`: the cleared rays shrunk by one cell
 * (`clearedMask`, `erodeMask`), contoured.
 */
export function truthRegion(
  port: Region2dPort,
  field: HeightField,
  depth: number,
  size: Vec2,
): Region | undefined {
  return maskRegion(port, erodeMask(clearedMask(field, depth), field.nu, field.nv), field, size)
}

/**
 * Whether the truth confirms a claim cleared down to `bottom` over `region` (`'face'`: the whole
 * face): every ray centre inside the region shrunk by one cell is cleared to `bottom` within
 * `Z_STEP`. A region with no ray inside is confirmed (nothing to contradict).
 */
export function confirmsClaim(
  port: Region2dPort,
  field: HeightField,
  region: Region | 'face',
  bottom: number,
  size: Vec2,
): boolean {
  const c = field.cell
  const level = -bottom + Z_STEP
  let inside: (p: Vec2) => boolean
  if (region === 'face')
    inside = (p) => p[0] >= c && p[1] >= c && p[0] <= size[0] - c && p[1] <= size[1] - c
  else {
    const r = port.offset(region, c)
    if (r.isErr()) return false
    const shrunk = r.unwrap()
    inside = (p) => regionContains(shrunk, p)
  }
  for (let j = 0; j < field.nv; j++)
    for (let i = 0; i < field.nu; i++) {
      if (field.h[j * field.nu + i]! <= level) continue
      const p: Vec2 = [field.origin[0] + (i + 0.5) * c, field.origin[1] + (j + 0.5) * c]
      if (inside(p)) return false
    }
  return true
}

/** Per cell the lower of two fields' tops (one grid): the material both sweeps leave. */
function lowerOf(a: HeightField, b: HeightField): HeightField {
  if (a.nu !== b.nu || a.nv !== b.nv || a.cell !== b.cell) return a
  const h = new Float64Array(a.h.length)
  for (let k = 0; k < h.length; k++) h[k] = Math.min(a.h[k]!, b.h[k]!)
  return { ...a, h, raw: a.raw && b.raw }
}

export interface TruthStackOptions {
  readonly port: Region2dPort
  readonly stock: StockBox
  /** The truth before `op` (undefined: none, the claims alone). */
  readonly truth: (op: OperationGeometry) => TruthBefore | undefined
  /** Told of every claim the truth refutes (the claim's id; the truth wins, STQ3). */
  readonly refuted?: (op: OperationGeometry, claim: string) => void
}

/**
 * The region stack's truth (SM-7) for the material bands: per cut, the truth's contours at the
 * cut's band depths (`plan` exact, `runs` less the rework margin) and the claims it refutes.
 */
export function truthStackSource(o: TruthStackOptions): RegionStackSource {
  return (op, claims, depths) => {
    const t = o.truth(op)
    if (t === undefined) return undefined
    const direction: Direction = op.direction ?? '+z'
    const frame = faceSetupFrame(direction, o.stock)
    const plan = t.plan?.heightField(frame, { mode: 'sample' })
    const runs = t.runs?.heightField(frame, { mode: 'sample' })
    if (plan === undefined && runs === undefined) return undefined
    const local = localStock(direction, o.stock)
    const size: Vec2 = [local.length, local.width]
    const layers: RegionLayer[] = []
    const lazy = (f: () => Region | undefined) => {
      let done = false
      let v: Region | undefined
      return () => {
        if (!done) {
          v = f()
          done = true
        }
        return v
      }
    }
    for (const d of depths) {
      if (plan !== undefined && !plan.raw)
        layers.push({
          id: `#truth@${d}`,
          top: 0,
          bottom: d,
          source: 'truth',
          region: lazy(() => truthRegion(o.port, plan, d, size)),
        })
      if (runs !== undefined && !runs.raw)
        layers.push({
          id: `#truth#asCut@${d}`,
          top: 0,
          bottom: d,
          source: 'truth',
          asCut: true,
          region: lazy(() => truthRegion(o.port, runs, d + REWORK_MARGIN, size)),
        })
    }
    const both = plan === undefined ? runs! : runs === undefined ? plan : lowerOf(plan, runs)
    const refuted = new Set<string>()
    for (const c of claims) {
      const r = c.region === 'face' ? 'face' : c.region()
      if (r === undefined) continue
      if (confirmsClaim(o.port, both, r, c.bottom, size)) continue
      refuted.add(c.id)
      o.refuted?.(op, c.id)
    }
    return { layers, refuted }
  }
}
