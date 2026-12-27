/**
 * Adaptive seeding (stock model SM-8, adaptive clearing AC5): the passes that read the truth and
 * the seed they read. An adaptive pocket clearing after a rest (`restAfter`: a larger roughing
 * tool, DF122, or the region a recut's as-cut pocket cleared, DF246) opts in (STQ2 (a)); every
 * other request is left alone (claims stay the default input, its toolpath byte for byte).
 *
 * The seed of each roughing level z of an opted-in input is the region stack at depth −z read in
 * the pass's region of interest (ROI: its region grown by the tool radius, all the generator's
 * raster can see):
 * - the truth's contours: the rays cleared down to the level (this plan's earlier operations
 *   exact, earlier runs less `REWORK_MARGIN`, DF246) shrunk by one cell, contoured over a window
 *   of cells round the ROI (outside the window: material), so an edit outside it changes no loop;
 * - united with the pass's own claim (`restAfter`: what the roughing tool cleared, P3, or the
 *   as-cut region) where the truth confirms it (every ray centre inside it shrunk by one cell
 *   cleared to its floor) and the level lies at or above its floor; a refuted claim is left out
 *   (the truth wins, STQ3);
 * - clipped to the ROI and quantised to 1 µm (`SEED_QUANTUM`).
 *
 * DF995: the rest of a pocket on both sides of an earlier cut (`across`) reads the truth too, for
 * the part of that cut the tool may cross at depth (`crossable`).
 *
 * The seeded request is what the generator reads, so its hash is the pass's early-cutoff key
 * (`roiHash`): an upstream edit that leaves the seed alone keeps the cache hit.
 * Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
 *
 * Pure, headless.
 */
import { Err, Ok, type AppResult } from '../../shared/result'
import type { ArcElement, Element, Loop, Region } from '../geometry/2d/model'
import { chainBounds, POSITION_EPSILON } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { localStock, type Direction } from '../geometry/face'
import type { Vec2 } from '../geometry/model'
import { rectangle, REWORK_MARGIN } from '../geometry/through-depth'
import { truthSeedFlag } from '../plan/flags'
import {
  regionPocketLevels,
  roughCleared,
  type AdaptiveSeed,
  type RegionPocketInput,
  type RegionPocketOperation,
} from '../toolpath/region-pocket'
import type { GeneratorRequest, SingleRequest } from '../toolpath/request'
import { Z_STEP } from '../toolpath/simulate'
import { faceSetupFrame, type HeightField, type StockBox } from './query'
import type { TruthBefore } from './region-stack'
import { maskLoops } from './region-stack'

/** The seed's coordinates are rounded to this (mm): the proposal's 1 µm. */
export const SEED_QUANTUM = 1e-3
/** Cells of the truth's window round the ROI's box (its erosion's ring and one more). */
const WINDOW_CELLS = 2

/**
 * Whether a region pocket input reads the truth (SM-8's opt-in: adaptive after a rest; PF7: an
 * adaptive pocket opened into the waste, whose seed holds the waste earlier cuts cleared).
 */
export function opts(input: RegionPocketInput): boolean {
  return (
    truthSeedFlag.adaptive &&
    input.strategy.clearing === 'adaptive' &&
    (input.operation.restAfter !== undefined ||
      input.operation.entryFrom !== undefined ||
      input.operation.partly !== undefined)
  )
}

/**
 * DF995: whether an input crosses an earlier cut, which the truth has to confirm; SE-e: or enters
 * its rest from one beside it (`beside`).
 */
const crosses = (input: RegionPocketInput): boolean =>
  input.operation.across !== undefined || input.operation.beside !== undefined

const reads = (input: RegionPocketInput): boolean => opts(input) || crosses(input)

const singleReads = (r: SingleRequest): boolean => r.kind === 'regionPocket' && r.inputs.some(reads)

/** Whether a request has a pass that reads the truth (its generation waits for the ones before). */
export function readsTruth(request: GeneratorRequest): boolean {
  return request.kind === 'group' ? request.parts.some(singleReads) : singleReads(request)
}

/** Whether a request has an adaptive pass seeded from the truth (SM-8's early cutoff is for it). */
export function readsSeed(request: GeneratorRequest): boolean {
  const own = (r: SingleRequest) => r.kind === 'regionPocket' && r.inputs.some(opts)
  return request.kind === 'group' ? request.parts.some(own) : own(request)
}

export interface SeedContext {
  readonly port: Region2dPort
  /** The truth before the operation (stock frame, the part's stock). */
  readonly truth: TruthBefore
  /** The part's stock and the setup's face (the request's face frame). */
  readonly stock: StockBox
  readonly direction: Direction
}

/** `request` with every opted-in input's seed (`RegionPocketOperation.seed`). */
export function seedRequest(
  request: GeneratorRequest,
  o: SeedContext,
): AppResult<GeneratorRequest> {
  const field = truthField(o)
  if (request.kind === 'group') {
    const parts: SingleRequest[] = []
    for (const p of request.parts) {
      const got = seedSingle(p, o, field)
      if (got.isErr()) return Err(got.unwrapErr())
      parts.push(got.unwrap())
    }
    return Ok({ ...request, parts })
  }
  return seedSingle(request, o, field)
}

function seedSingle(
  request: SingleRequest,
  o: SeedContext,
  field: HeightField | undefined,
): AppResult<SingleRequest> {
  if (request.kind !== 'regionPocket' || !request.inputs.some(reads)) return Ok(request)
  const inputs: RegionPocketInput[] = []
  for (const input of request.inputs) {
    if (crosses(input)) {
      const cleared = crossable(input, o.port, field)
      if (cleared.isErr()) return Err(cleared.unwrapErr())
      const key = input.operation.across !== undefined ? 'across' : 'beside'
      const cut = { claim: input.operation[key]!.claim, cleared: cleared.unwrap() }
      inputs.push({ ...input, operation: { ...input.operation, [key]: cut } })
      continue
    }
    if (!opts(input)) {
      inputs.push(input)
      continue
    }
    const seed = inputSeed(input, o, field)
    if (seed.isErr()) return Err(seed.unwrapErr())
    inputs.push({ ...input, operation: { ...input.operation, seed: seed.unwrap() } })
  }
  return Ok({ ...request, inputs })
}

/**
 * The truth's material top along the face's axis, per ray: the lower of this plan's sweeps and
 * the runs' plus `REWORK_MARGIN` (a run's cut counts that much higher, DF246); undefined when
 * neither has cut along this axis.
 */
export function truthField(
  o: Pick<SeedContext, 'truth' | 'stock' | 'direction'>,
): HeightField | undefined {
  const frame = faceSetupFrame(o.direction, o.stock)
  const plan = o.truth.plan?.heightField(frame, { mode: 'sample' })
  const runs = o.truth.runs?.heightField(frame, { mode: 'sample' })
  const p = plan?.raw === false ? plan : undefined
  const r = runs?.raw === false ? runs : undefined
  if (p === undefined && r === undefined) return undefined
  const base = (p ?? r)!
  const h = new Float64Array(base.nu * base.nv)
  for (let k = 0; k < h.length; k++)
    h[k] = Math.min(p?.h[k] ?? Infinity, r === undefined ? Infinity : r.h[k]! + REWORK_MARGIN)
  return { ...base, h, raw: false }
}

/** Cells of `field` whose centres lie in the box grown by `WINDOW_CELLS` cells: [i0, i1) × [j0, j1). */
function windowOf(field: HeightField, box: { min: Vec2; max: Vec2 }) {
  const c = field.cell
  const clamp = (v: number, n: number) => Math.max(0, Math.min(n, v))
  return {
    i0: clamp(Math.floor((box.min[0] - field.origin[0]) / c) - WINDOW_CELLS, field.nu),
    i1: clamp(Math.ceil((box.max[0] - field.origin[0]) / c) + WINDOW_CELLS, field.nu),
    j0: clamp(Math.floor((box.min[1] - field.origin[1]) / c) - WINDOW_CELLS, field.nv),
    j1: clamp(Math.ceil((box.max[1] - field.origin[1]) / c) + WINDOW_CELLS, field.nv),
  }
}

/**
 * The truth's region cleared down to `depth` inside the window (SM-7's rule, `truthRegion`, on a
 * window: the cleared rays shrunk by one cell, outside the window material), contoured.
 */
export function windowRegion(
  port: Region2dPort,
  field: HeightField,
  depth: number,
  w: ReturnType<typeof windowOf>,
): AppResult<Region> {
  const nu = w.i1 - w.i0
  const nv = w.j1 - w.j0
  if (nu <= 0 || nv <= 0) return Ok({ pieces: [] })
  const level = -depth + Z_STEP
  const cleared = new Uint8Array(nu * nv)
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++)
      if (field.h[(j + w.j0) * field.nu + i + w.i0]! <= level) cleared[j * nu + i] = 1
  const eroded = new Uint8Array(nu * nv)
  // past the stock's edge: air (as `erodeMask`); past the window's: material
  const at = (i: number, j: number) => {
    const gi = i + w.i0
    const gj = j + w.j0
    if (gi < 0 || gj < 0 || gi >= field.nu || gj >= field.nv) return true
    return i >= 0 && j >= 0 && i < nu && j < nv && cleared[j * nu + i] === 1
  }
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      let all = at(i, j)
      for (let dj = -1; dj <= 1 && all; dj++)
        for (let di = -1; di <= 1 && all; di++) if (!at(i + di, j + dj)) all = false
      if (all) eroded[j * nu + i] = 1
    }
  const origin: [number, number] = [
    field.origin[0] + w.i0 * field.cell,
    field.origin[1] + w.j0 * field.cell,
  ]
  const loops = maskLoops(eroded, nu, nv, field.cell, origin)
  return loops.length === 0 ? Ok({ pieces: [] }) : port.normalise(loops)
}

/**
 * Whether the truth confirms the claim `region` cleared down to `depth` (SM-7's rule,
 * `confirmsClaim`, on the claim's box): every ray centre inside the claim shrunk by one cell is
 * cleared to it within `Z_STEP`.
 */
export function confirms(
  port: Region2dPort,
  field: HeightField,
  region: Region,
  depth: number,
): AppResult<boolean> {
  const c = field.cell
  const box = chainBounds(region.pieces.flatMap((p) => p.outer.elements))
  if (box === undefined) return Ok(true)
  const shrunk = port.offset(region, c)
  if (shrunk.isErr()) return Err(shrunk.unwrapErr())
  const inside = shrunk.unwrap()
  if (inside.pieces.length === 0) return Ok(true)
  const level = -depth + Z_STEP
  const w = windowOf(field, box)
  for (let j = w.j0; j < w.j1; j++)
    for (let i = w.i0; i < w.i1; i++) {
      if (field.h[j * field.nu + i]! <= level) continue
      const p: Vec2 = [field.origin[0] + (i + 0.5) * c, field.origin[1] + (j + 0.5) * c]
      if (port.contains(inside, p)) return Ok(false)
    }
  return Ok(true)
}

/**
 * DF995: what the truth confirms of the earlier cut between a rest's pieces, down to the
 * operation's floor: the whole claim (its exact outline), else the truth's contours inside it (a
 * cell short), nothing without a cut.
 * Doc: docs/modes/plan-v0.3.md#across-an-earlier-cut-df995
 */
function crossable(
  input: RegionPocketInput,
  port: Region2dPort,
  field: HeightField | undefined,
): AppResult<Region> {
  const op = input.operation
  if (op.across === undefined) return besideCleared(input, port, field)
  const claim = op.across.claim
  const depth = op.depth - op.onZ
  const box = chainBounds(claim.pieces.flatMap((p) => p.outer.elements))
  if (field === undefined || box === undefined) return Ok({ pieces: [] })
  return confirms(port, field, claim, depth).andThen((ok) =>
    ok
      ? Ok(claim)
      : windowRegion(port, field, depth, windowOf(field, box)).andThen((r) =>
          r.pieces.length === 0 ? Ok(r) : port.intersect(r, claim),
        ),
  )
}

/**
 * SE-e: what the truth holds cleared down to the operation's floor round a rest beside an earlier
 * cut (`beside`): its contours (a cell short; past the stock's edge, air) over the box of the
 * region and the claim grown by 2 R + the allowance + 1 mm, where a way in from it can start;
 * nothing without a cut.
 * Doc: docs/plans/proposal-side-entry.md#se-e-implementation-notes
 */
function besideCleared(
  input: RegionPocketInput,
  port: Region2dPort,
  field: HeightField | undefined,
): AppResult<Region> {
  const op = input.operation
  const depth = op.depth - op.onZ
  const box = chainBounds(
    [...op.region.pieces, ...op.beside!.claim.pieces].flatMap((p) => p.outer.elements),
  )
  if (field === undefined || box === undefined) return Ok({ pieces: [] })
  const g = input.tool.diameter + input.strategy.finishAllowance + 1
  const grown = {
    min: [box.min[0] - g, box.min[1] - g] as Vec2,
    max: [box.max[0] + g, box.max[1] + g] as Vec2,
  }
  return windowRegion(port, field, depth, windowOf(field, grown)).map(quantise)
}

/** The claim a rest pass makes (`restAfter`): the region and the depth it is cleared to. */
function claimOf(
  port: Region2dPort,
  op: RegionPocketOperation,
): AppResult<{ region: Region; depth: number } | undefined> {
  const rest = op.restAfter
  if (op.partly !== undefined)
    return Ok({ region: op.partly.claim, depth: -(op.onZ - op.partly.floorDepth) })
  if (rest === undefined) return Ok(undefined)
  const depth = -(op.onZ - rest.floorDepth)
  return roughCleared(port, op.region, rest).map((region) =>
    region.pieces.length === 0 ? undefined : { region, depth },
  )
}

/** The seed of one opted-in input: per roughing level, the stack's region in the ROI. */
function inputSeed(
  input: RegionPocketInput,
  o: SeedContext,
  field: HeightField | undefined,
): AppResult<AdaptiveSeed> {
  const { port } = o
  const op = input.operation
  const R = input.tool.diameter / 2
  const roiR = port.offset(op.region, -R)
  if (roiR.isErr()) return Err(roiR.unwrapErr())
  const roi = roiR.unwrap()
  const box = chainBounds(roi.pieces.flatMap((p) => p.outer.elements))
  const levels = regionPocketLevels(input)
  if (box === undefined) return Ok({ levels: levels.map((z) => ({ z, cleared: { pieces: [] } })) })
  const claimR = claimOf(port, op)
  if (claimR.isErr()) return Err(claimR.unwrapErr())
  const claim = claimR.unwrap()
  let kept = claim
  if (claim !== undefined) {
    // no truth: nothing was cut, which refutes any claim (the truth wins, STQ3)
    const ok = field === undefined ? Ok(false) : confirms(port, field, claim.region, claim.depth)
    if (ok.isErr()) return Err(ok.unwrapErr())
    if (!ok.unwrap()) kept = undefined
  }
  const w = field === undefined ? undefined : windowOf(field, box)
  const size = localStock(o.direction, o.stock)
  const face: Region = rectangle(size.length, size.width)
  const memo = new Map<string, Region>()
  const out: { z: number; cleared: Region }[] = []
  for (const z of levels) {
    const depth = -z
    const truth =
      field === undefined || w === undefined
        ? Ok<Region>({ pieces: [] })
        : windowRegion(port, field, depth, w)
    if (truth.isErr()) return Err(truth.unwrapErr())
    const withClaim = kept !== undefined && depth <= kept.depth + 1e-9
    const key = `${JSON.stringify(truth.unwrap())}|${withClaim}`
    let cleared = memo.get(key)
    if (cleared === undefined) {
      let r: Region = truth.unwrap()
      if (withClaim && kept !== undefined) {
        const u = r.pieces.length === 0 ? Ok(kept.region) : port.union(r, kept.region)
        if (u.isErr()) return Err(u.unwrapErr())
        r = u.unwrap()
      }
      if (r.pieces.length > 0) {
        const clipped = port.intersect(r, roi).andThen((x) => port.intersect(x, face))
        if (clipped.isErr()) return Err(clipped.unwrapErr())
        r = quantise(clipped.unwrap())
      }
      cleared = r
      memo.set(key, cleared)
    }
    out.push({ z, cleared })
  }
  return Ok({ levels: out })
}

const q = (v: number) => {
  const r = Math.round(v / SEED_QUANTUM) * SEED_QUANTUM
  // three decimals exactly (no 0.30000000000000004), and no −0
  return Number(r.toFixed(3)) + 0
}
const qp = (p: Vec2): Vec2 => [q(p[0]), q(p[1])]
/**
 * An arc rounded. Rounding its ends and centre apart can leave them up to 1.5 µm off one circle,
 * more than the 2D port takes (`checkChain`): the arc is then built again through its rounded
 * ends (DF1434). The ends stay, so the loop stays chained, and the arc moves by about the quantum.
 */
function qarc(e: ArcElement): Element {
  const [a, b, centre] = [qp(e.a), qp(e.b), qp(e.centre)]
  const ra = Math.hypot(a[0] - centre[0], a[1] - centre[1])
  const rb = Math.hypot(b[0] - centre[0], b[1] - centre[1])
  if (Math.abs(ra - rb) <= POSITION_EPSILON * Math.max(1, ra))
    return { kind: 'arc', a, b, centre, ccw: e.ccw }
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1])
  const r = (ra + rb) / 2
  // dropped with its loop's other vanished elements, or no arc left at this size
  if (chord === 0 || r <= SEED_QUANTUM) return { kind: 'line', a, b }
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const n: Vec2 = [-(b[1] - a[1]) / chord, (b[0] - a[0]) / chord]
  const off = (centre[0] - mid[0]) * n[0] + (centre[1] - mid[1]) * n[1]
  // on the ends' bisector: a long chord keeps the centre's distance from it, a short one the
  // radius; the other choice would magnify the rounding
  const d = chord >= r ? off : Math.sign(off) * Math.sqrt(r * r - (chord / 2) ** 2)
  return { kind: 'arc', a, b, centre: [mid[0] + d * n[0], mid[1] + d * n[1]], ccw: e.ccw }
}
const qe = (e: Element): Element =>
  e.kind === 'line' ? { kind: 'line', a: qp(e.a), b: qp(e.b) } : qarc(e)
/** A loop rounded, its elements shorter than the quantum dropped (undefined: too few left). */
const ql = (l: Loop): Loop | undefined => {
  const elements = l.elements.map(qe).filter((e) => e.a[0] !== e.b[0] || e.a[1] !== e.b[1])
  return elements.length < 2 ? undefined : { elements }
}

/**
 * `r` with every coordinate rounded to `SEED_QUANTUM` (loops that vanish left out); the centre of
 * an arc the rounding took off its circle is computed from the rounded points instead.
 */
export function quantise(r: Region): Region {
  const pieces: Region['pieces'][number][] = []
  for (const p of r.pieces) {
    const outer = ql(p.outer)
    if (outer === undefined) continue
    pieces.push({ outer, holes: p.holes.flatMap((h) => ql(h) ?? []) })
  }
  return { pieces }
}
