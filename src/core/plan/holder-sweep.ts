/**
 * The sweep behind the holder check (stock model SM-9, holder-stock.ts), from plain data
 * (`HolderRequest`) and in pieces (`Stepped`): the toolpath lane runs it on a copy, the export and
 * Plan's own answer run it at once, one function.
 * Doc: docs/modes/tool-holder.md#holder-against-the-stock,
 * docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5
 *
 * Pure, headless.
 */
import { localStock, type StockSize } from '../geometry/face'
import type { TiltGeometry } from '../geometry/plane'
import {
  CLEARANCE_TOL,
  HOLDER_STOCK_MARGIN,
  lowestPart,
  sweepChecked,
  type ClearanceHit,
  type ClearanceSegment,
  type IndexedHit,
} from '../stock/clearance'
import { stampSurface } from '../stock/z-dexel'
import type { Move, Toolpath, ToolpathTool, Vec3 } from '../toolpath/model'
import type { SetupFrameInput } from '../toolpath/setup-frame'
import { CutGrid, toFace } from '../toolpath/simulate'
import { moveEnd } from '../toolpath/stats'
import { MOVES_PER_STEP } from '../toolpath/stock-heights'
import { groundTopOver, tiltGround, type TiltTruth } from '../toolpath/tilt'
import { toolProfile } from '../toolpath/tool-profile'
import { fromWcs, setupWcs } from '../toolpath/wcs'
import type { Stepped } from '../workers/steps'
import type { AsCutStamp } from './in-process-stock'
import {
  MODULE_CELL,
  MODULE_MARGIN,
  ModuleWatch,
  tiltedModuleHit,
  type ModuleHit,
  type ModulePose,
} from './module-watch'
import { CHECKED_PER_STEP } from './workholding/check'
import { maxOf } from '../../shared/long-arrays'

/** The truth's cell for the check (mm): fine enough under the 1 mm margin, coarser past 1 M cells. */
export const HOLDER_CELL = 0.25
const HOLDER_CELLS_MAX = 1_000_000

/** The check's cell for a face (`HOLDER_CELL`, coarser so the face holds at most 1 M cells). */
export function holderCell(face: StockSize): number {
  const fit = Math.sqrt((face.length * face.width) / HOLDER_CELLS_MAX)
  return Math.max(HOLDER_CELL, Math.ceil(fit * 20) / 20)
}

/** An operation of the face as the sweep takes it: its toolpath in its setup's WCS. */
export interface HolderOperation {
  readonly planOperationId: string
  readonly setup: Pick<SetupFrameInput, 'direction' | 'rotation' | 'zero'>
  /** Already cut: it lies before the program and only cuts the truth. */
  readonly cut: boolean
  /** Checked: an operation of the setup's program; else it only cuts the truth. */
  readonly check: boolean
  readonly tool: ToolpathTool
  readonly toolpath: Toolpath
  readonly stickout: number
  /** What of its tool, nut and body is checked (`operationEnvelope`); empty when not checked. */
  readonly envelope: readonly ClearanceSegment[]
  /** Where the laser module hangs beside it; absent: none, or not checked. */
  readonly pose?: ModulePose
}

/** What `holderStockCheck` sweeps. */
export interface HolderRequest {
  readonly stock: StockSize
  /** In machining order: the earlier setups' first, then the setup's own. */
  readonly entries: readonly HolderOperation[]
  readonly stamps: readonly AsCutStamp[]
  /** SM-10c: a tilted setup's frame; SM-10h: the truth after the earlier setups in it. */
  readonly tilt?: TiltGeometry
  readonly truth?: TiltTruth
}

/** One operation's hits: the worst move, how many moves hit, the stickout that clears them. */
export interface HolderStockHit extends ClearanceHit {
  readonly planOperationId: string
  /** The worst move's end in the WCS (mm). */
  readonly at: readonly [number, number]
  readonly moveIndex: number
  readonly moves: number
  /**
   * The stickout that lifts the nut and body clear of every hit (mm, not rounded): the highest
   * material over the tip less the part's height above the nut face; absent for a shank hit
   * (a longer stickout does not lift the shank).
   */
  readonly neededStickout?: number
}

export interface HolderStockResult {
  readonly hits: readonly HolderStockHit[]
  /**
   * The operations checked against the truth (they have a nut or a wider shank).
   */
  readonly checked: ReadonlySet<string>
  /** The truth was swept (some part went below the face); false: the plane rule cleared all. */
  readonly swept: boolean
  /** What the laser module meets of the stock (docs/modes/module-clearance.md). */
  readonly module: readonly ModuleHit[]
}

/** The lowest tip Z of a toolpath's moves (its WCS, mm). */
function lowestTip(tp: Toolpath): number {
  let low = Number.POSITIVE_INFINITY
  for (const p of tp.passes)
    for (const m of p.moves) low = Math.min(low, m.kind === 'drill' ? m.bottom : m.to[2])
  return low
}

/**
 * The check over one face's operations (`entries`, every one of the same direction, in machining
 * order: the earlier setups' first, cut ones anywhere) with the plan's as-cut `stamps`. Only
 * entries with a part going below the face are walked move by move; the rest only cut the truth
 * (cut ones first: they ran before this program). Nothing is swept when no part goes below the
 * face.
 */
export function* sweepingHolder(r: HolderRequest): Stepped<HolderStockResult> {
  const { entries, stock: size } = r
  const checked = new Set(
    entries.flatMap((e) => (e.envelope.length > 0 ? [e.planOperationId] : [])),
  )
  // SM-10c: a tilted setup's parts against its stock box, in its frame; SM-10h: under the truth
  // after the earlier setups (the entries of other setups, every approach)
  if (r.tilt !== undefined) return yield* tiltedHolderCheck(entries, checked, r.tilt, r.truth)
  const dips = entries.map(
    (e) => e.envelope.length > 0 && lowestTip(e.toolpath) + lowestPart(e.envelope) < -CLEARANCE_TOL,
  )
  // DF832: the laser module beside them, where it comes near the face
  const poses = entries.map((e) => {
    const { pose } = e
    return pose !== undefined && lowestTip(e.toolpath) + pose.above < MODULE_MARGIN
      ? pose
      : undefined
  })
  const last = entries.findLastIndex((_, i) => dips[i] === true || poses[i] !== undefined)
  const first = entries[0]
  if (last < 0 || first === undefined) return { hits: [], checked, swept: false, module: [] }
  const direction = first.setup.direction
  const face = localStock(direction, size)
  // the wide module alone is read on larger cells: the sweep is most of the time
  const cell = dips.includes(true) ? holderCell(face) : Math.max(MODULE_CELL, holderCell(face))
  const grid = new CutGrid(face.length, face.width, cell)
  for (const st of r.stamps)
    if (st.direction === direction) stampSurface(grid, face.thickness, [0, 0], st)
  const ctx = { face: 0, floor: -face.thickness, margin: HOLDER_STOCK_MARGIN }
  // the moves of an entry in the face frame, beside its own (WCS) for the messages
  const facePasses = (e: HolderOperation): { wcs: readonly Move[]; face: readonly Move[] }[] => {
    const s = e.setup
    const wcs = setupWcs(s.direction, s.rotation, size, s.zero)
    return e.toolpath.passes.map((p) => ({
      wcs: p.moves,
      face: wcs === undefined ? p.moves : toFace(p.moves, (q) => fromWcs(q, wcs)),
    }))
  }
  const cut = function* (e: HolderOperation): Stepped<void> {
    const profile = toolProfile(e.tool)
    let at: Vec3 | undefined
    for (const p of facePasses(e))
      for (let k = 0; k < p.face.length; k += MOVES_PER_STEP) {
        at = grid.cut(profile, at, p.face.slice(k, k + MOVES_PER_STEP))
        yield
      }
  }
  // what runs cut lies before this program
  for (const e of entries) if (e.cut) yield* cut(e)
  const hits: HolderStockHit[] = []
  const module: ModuleHit[] = []
  for (let i = 0; i <= last; i++) {
    const e = entries[i]!
    if (e.cut) continue
    const pose = poses[i]
    if (!dips[i] && pose === undefined) {
      yield* cut(e)
      continue
    }
    const profile = toolProfile(e.tool)
    const own: { hit: IndexedHit; end: readonly [number, number] }[] = []
    const watch = pose === undefined ? undefined : new ModuleWatch(grid, ctx.floor, e, pose)
    const envelope = dips[i] ? e.envelope : []
    let at: Vec3 | undefined
    let index = 0
    for (const p of facePasses(e))
      for (let k = 0; k < p.face.length; k += MOVES_PER_STEP) {
        const [face, wcs] = [p.face, p.wcs].map((ms) => ms.slice(k, k + MOVES_PER_STEP))
        const swept = sweepChecked(
          grid,
          profile,
          at,
          face!,
          envelope,
          ctx,
          index,
          watch === undefined ? undefined : (from, m, n) => watch.see(from, m, moveEnd(wcs![n]!)),
        )
        for (const h of swept.hits) {
          const end = moveEnd(wcs![h.index - index]!)
          own.push({ hit: h, end: [end[0], end[1]] })
        }
        at = swept.at
        index += face!.length
        yield
      }
    const met = watch?.hit()
    if (met !== undefined) module.push(met)
    if (own.length === 0) continue
    hits.push(operationHit(e, own))
  }
  return { hits, checked, swept: true, module }
}

/** One operation's `HolderStockHit` from its moves' hits: the worst, the stickout that clears all. */
function operationHit(
  e: HolderOperation,
  own: readonly { hit: IndexedHit; end: readonly [number, number] }[],
): HolderStockHit {
  const worst = own.reduce((a, b) => (b.hit.hit.depth > a.hit.hit.depth ? b : a))
  // the stickout that lifts every nut and body hit clear: material − tip − part above the nut face
  const stickout = e.stickout
  const lifts = own
    .filter((o) => o.hit.hit.part !== 'shank')
    .map((o) => o.hit.hit.material - o.hit.hit.tipZ - (o.hit.hit.partZ - o.hit.hit.tipZ - stickout))
  return {
    ...worst.hit.hit,
    planOperationId: e.planOperationId,
    at: worst.end,
    moveIndex: worst.hit.index,
    moves: own.length,
    ...(lifts.length === 0 ? {} : { neededStickout: maxOf(lifts) }),
  }
}

/**
 * SM-10c: the check on a tilted setup, in its frame (WCS: Z0 on the plane, the stock rising above
 * it). Per move of an operation of the program, each part's bottom (the move's lowest tip + the
 * part's `zFrom`) against the stock box's highest w over the move's square widened by the part's
 * radius + `HOLDER_STOCK_MARGIN` (`stockWOver`, exact at a vertex), no higher than the truth after
 * the earlier setups (SM-10h, `groundTopOver`). Conservative: what this setup's own earlier
 * operations cut is not subtracted, so a nut is never let into its cavity (a hit asks for a longer
 * stickout). Doc: docs/architecture/stock-model.md#sm-10c-implemented, #sm-10h-implemented
 */
function* tiltedHolderCheck(
  entries: readonly HolderOperation[],
  checked: ReadonlySet<string>,
  tilt: TiltGeometry,
  truth: TiltTruth | undefined,
): Stepped<HolderStockResult> {
  const hits: HolderStockHit[] = []
  const module: ModuleHit[] = []
  let swept = false
  for (const e of entries) {
    const { envelope: env, pose, setup: s } = e
    if (!e.check || e.cut) continue
    yield
    const g = tiltGround(tilt, s.rotation, s.zero, truth)
    const met =
      pose === undefined
        ? undefined
        : tiltedModuleHit(e, e.toolpath, pose, tilt.top, (lo, hi) => groundTopOver(g, lo, hi))
    if (met !== undefined) module.push(met)
    if (env.length === 0) continue
    const own: { hit: IndexedHit; end: readonly [number, number] }[] = []
    let at: Vec3 | undefined
    let index = 0
    for (const p of e.toolpath.passes)
      for (const m of p.moves) {
        if (index % CHECKED_PER_STEP === 0) yield
        const end = moveEnd(m)
        const from = at ?? end
        const tip = m.kind === 'drill' ? m.bottom : Math.min(from[2], end[2])
        const xy: [number, number][] =
          m.kind === 'drill'
            ? [[m.at[0], m.at[1]]]
            : m.kind === 'arc'
              ? arcBox(from, m.to, m.center)
              : [
                  [from[0], from[1]],
                  [end[0], end[1]],
                ]
        let worst: ClearanceHit | undefined
        for (const seg of env) {
          const partZ = tip + seg.zFrom
          if (partZ >= tilt.top + CLEARANCE_TOL) continue
          swept = true
          const r = seg.radius + HOLDER_STOCK_MARGIN
          const lo: [number, number] = [
            Math.min(...xy.map((q) => q[0])) - r,
            Math.min(...xy.map((q) => q[1])) - r,
          ]
          const hi: [number, number] = [
            Math.max(...xy.map((q) => q[0])) + r,
            Math.max(...xy.map((q) => q[1])) + r,
          ]
          const top = groundTopOver(g, lo, hi)
          if (top === undefined || top - partZ <= CLEARANCE_TOL) continue
          if (worst === undefined || top - partZ > worst.depth)
            worst = { part: seg.part, depth: top - partZ, partZ, material: top, tipZ: tip }
        }
        if (worst !== undefined) own.push({ hit: { index, hit: worst }, end: [end[0], end[1]] })
        at = end
        index++
      }
    if (own.length > 0) hits.push(operationHit(e, own))
  }
  return { hits, checked, swept, module }
}

/** The corners of an arc's box (its circle's: conservative). */
function arcBox(from: Vec3, to: Vec3, c: readonly [number, number]): [number, number][] {
  const r = Math.hypot(from[0] - c[0], from[1] - c[1])
  return [
    [c[0] - r, c[1] - r],
    [c[0] + r, c[1] + r],
    [to[0], to[1]],
  ]
}
