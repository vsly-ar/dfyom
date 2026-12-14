/**
 * Holder and shank against the stock as cut (stock model SM-9): a setup's operations whose
 * collet nut, spindle body or wider shank goes below the stock face (the plane rule's `reach`)
 * are walked move by move over the truth of their face – the earlier operations of the face
 * swept in machining order, what runs cut, the recut units' as-cut stamps – so the nut may dip
 * into a cavity wide enough for it, and a wall it meets is a hit. Plan shows the hits once the
 * toolpaths are current (`currentSetupHolder`, `holderStockFindings`); the export refuses them
 * (`holderStockCheck` over the final moves). Without a holder or a toolpath the plane rule stays.
 * The laser module beside the spindle (module-clearance.ts) is checked in the same sweep.
 * Doc: docs/modes/tool-holder.md#holder-against-the-stock,
 * docs/architecture/stock-model.md#holder-and-shank-vs-stock-sm-9
 *
 * Pure, headless.
 */
import type { Region2dPort } from '../geometry/2d/port'
import { localStock, type StockSize } from '../geometry/face'
import { resolveHolder } from '../library/holder'
import {
  CLEARANCE_TOL,
  HOLDER_STOCK_MARGIN,
  lowestPart,
  sweepChecked,
  type ClearanceHit,
  type ClearancePart,
  type ClearanceSegment,
  type IndexedHit,
} from '../stock/clearance'
import { stampSurface } from '../stock/z-dexel'
import type { ToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { SetupLinks } from '../toolpath/links'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import { CutGrid, toFace } from '../toolpath/simulate'
import { moveEnd } from '../toolpath/stats'
import { toolProfile } from '../toolpath/tool-profile'
import { fromWcs, setupWcs } from '../toolpath/wcs'
import type { TiltGeometry } from '../geometry/plane'
import { groundTopOver, tiltGround, type TiltTruth } from '../toolpath/tilt'
import { tiltTruth } from './tilt-truth'
import { milledOperations, stockSizeOf } from './aids'
import { chuckAtLeastText, usableStickout, type PlanWarning } from './checks'
import { asCutStamps, type AsCutStamp } from './in-process-stock'
import type { PlanOperationInput } from './inputs'
import { LASER_CLEARANCE } from './laser-marks'
import {
  MODULE_CELL,
  modulePose,
  ModuleWatch,
  tiltedModuleHit,
  type ModuleEntry,
  type ModuleHit,
} from './module-clearance'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { stockEnvelope } from './workholding/envelope'
import { holderSizes } from './workholding/findings'

/** The truth's cell for the check (mm): fine enough under the 1 mm margin, coarser past 1 M cells. */
export const HOLDER_CELL = 0.25
const HOLDER_CELLS_MAX = 1_000_000

/** The check's cell for a face (`HOLDER_CELL`, coarser so the face holds at most 1 M cells). */
export function holderCell(face: StockSize): number {
  const fit = Math.sqrt((face.length * face.width) / HOLDER_CELLS_MAX)
  return Math.max(HOLDER_CELL, Math.ceil(fit * 20) / 20)
}

/** An operation of the face in machining order, its toolpath (its setup's WCS) and whether to check it. */
export interface HolderEntry {
  readonly input: PlanOperationInput
  readonly toolpath: Toolpath
  /** Checked: an operation of the setup's program; else it only cuts the truth. */
  readonly check: boolean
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
   * The operations checked against the truth (they have a nut or a wider shank): their plane-rule
   * `reach` gives way to the hits.
   */
  readonly checked: ReadonlySet<string>
  /** The truth was swept (some part went below the face); false: the plane rule cleared all. */
  readonly swept: boolean
  /** What the laser module meets of the stock (docs/modes/module-clearance.md). */
  readonly module: readonly ModuleHit[]
}

/** The envelope parts of an operation checked against the stock (`stockEnvelope`). */
export function operationEnvelope(input: PlanOperationInput): ClearanceSegment[] {
  const t = input.tool
  return stockEnvelope(
    {
      diameter: t.diameter.canonical,
      ...(t.shankDiameter.isSome() ? { shankDiameter: t.shankDiameter.unwrap().canonical } : {}),
      fluteLength: t.fluteLength.canonical,
    },
    input.stickout,
    resolveHolder(t, input.machine).mapOr(undefined, holderSizes),
  )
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
export function holderStockCheck(
  plan: LoadedPlan,
  entries: readonly HolderEntry[],
  stamps: readonly AsCutStamp[] = [],
): HolderStockResult {
  const envelopes = entries.map((e) => (e.check ? operationEnvelope(e.input) : []))
  const checked = new Set(
    entries.flatMap((e, i) => (envelopes[i]!.length > 0 ? [e.input.planOperationId] : [])),
  )
  // SM-10c: a tilted setup's parts against its stock box, in its frame; SM-10h: under the truth
  // after the earlier setups (the entries of other setups, every approach)
  const own = entries.at(-1)?.input.setup
  const tilt = own?.tilt
  if (own !== undefined && tilt !== undefined) {
    const earlier = entries.filter((e) => e.input.setup.id !== own.id)
    const truth = tiltTruth(own, stockSizeOf(plan), earlier)
    return tiltedHolderCheck(plan, entries, envelopes, checked, tilt, truth)
  }
  const dips = entries.map(
    (e, i) =>
      envelopes[i]!.length > 0 &&
      lowestTip(e.toolpath) + lowestPart(envelopes[i]!) < -CLEARANCE_TOL,
  )
  // DF832: the laser module beside them, where it comes near the face
  const poses = entries.map((e) => {
    const pose = e.check ? modulePose(plan, e.input) : undefined
    return pose !== undefined && lowestTip(e.toolpath) + pose.above < LASER_CLEARANCE.margin
      ? pose
      : undefined
  })
  const last = entries.findLastIndex((_, i) => dips[i] === true || poses[i] !== undefined)
  const first = entries[0]
  if (last < 0 || first === undefined) return { hits: [], checked, swept: false, module: [] }
  const direction = first.input.setup.direction
  const size = stockSizeOf(plan)
  const face = localStock(direction, size)
  // the wide module alone is read on larger cells: the sweep is most of the time
  const cell = dips.includes(true) ? holderCell(face) : Math.max(MODULE_CELL, holderCell(face))
  const grid = new CutGrid(face.length, face.width, cell)
  for (const st of stamps)
    if (st.direction === direction) stampSurface(grid, face.thickness, [0, 0], st)
  const ctx = { face: 0, floor: -face.thickness, margin: HOLDER_STOCK_MARGIN }
  // the moves of an entry in the face frame, beside its own (WCS) for the messages
  const facePasses = (e: HolderEntry): { wcs: readonly Move[]; face: readonly Move[] }[] => {
    const s = e.input.setup
    const wcs = setupWcs(s.direction, s.rotation, size, s.zero)
    return e.toolpath.passes.map((p) => ({
      wcs: p.moves,
      face: wcs === undefined ? p.moves : toFace(p.moves, (q) => fromWcs(q, wcs)),
    }))
  }
  const cut = (e: HolderEntry) => {
    const profile = toolProfile(toolpathTool(e.input.tool, e.input.toolSnapshotId))
    let at: Vec3 | undefined
    for (const p of facePasses(e)) at = grid.cut(profile, at, p.face)
  }
  // what runs cut lies before this program
  for (const e of entries) if (e.input.cut === true) cut(e)
  const hits: HolderStockHit[] = []
  const module: ModuleHit[] = []
  for (let i = 0; i <= last; i++) {
    const e = entries[i]!
    if (e.input.cut === true) continue
    const pose = poses[i]
    if (!dips[i] && pose === undefined) {
      cut(e)
      continue
    }
    const profile = toolProfile(toolpathTool(e.input.tool, e.input.toolSnapshotId))
    const own: { hit: IndexedHit; end: readonly [number, number] }[] = []
    const watch = pose === undefined ? undefined : new ModuleWatch(grid, ctx.floor, e.input, pose)
    const envelope = dips[i] ? envelopes[i]! : []
    let at: Vec3 | undefined
    let index = 0
    for (const p of facePasses(e)) {
      const swept = sweepChecked(
        grid,
        profile,
        at,
        p.face,
        envelope,
        ctx,
        index,
        watch === undefined ? undefined : (from, m, k) => watch.see(from, m, moveEnd(p.wcs[k]!)),
      )
      for (const h of swept.hits) {
        const end = moveEnd(p.wcs[h.index - index]!)
        own.push({ hit: h, end: [end[0], end[1]] })
      }
      at = swept.at
      index += p.face.length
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
  e: HolderEntry,
  own: readonly { hit: IndexedHit; end: readonly [number, number] }[],
): HolderStockHit {
  {
    const worst = own.reduce((a, b) => (b.hit.hit.depth > a.hit.hit.depth ? b : a))
    // the stickout that lifts every nut and body hit clear: material − tip − part above the nut face
    const stickout = e.input.stickout
    const lifts = own
      .filter((o) => o.hit.hit.part !== 'shank')
      .map(
        (o) => o.hit.hit.material - o.hit.hit.tipZ - (o.hit.hit.partZ - o.hit.hit.tipZ - stickout),
      )
    return {
      ...worst.hit.hit,
      planOperationId: e.input.planOperationId,
      at: worst.end,
      moveIndex: worst.hit.index,
      moves: own.length,
      ...(lifts.length === 0 ? {} : { neededStickout: Math.max(...lifts) }),
    }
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
function tiltedHolderCheck(
  plan: LoadedPlan,
  entries: readonly HolderEntry[],
  envelopes: readonly ClearanceSegment[][],
  checked: ReadonlySet<string>,
  tilt: TiltGeometry,
  truth: TiltTruth | undefined,
): HolderStockResult {
  const hits: HolderStockHit[] = []
  const module: ModuleHit[] = []
  let swept = false
  for (const [i, e] of entries.entries()) {
    const env = envelopes[i]!
    if (!e.check || e.input.cut === true) continue
    const s = e.input.setup
    const g = tiltGround(tilt, s.rotation, s.zero, truth)
    const pose = modulePose(plan, e.input)
    const met =
      pose === undefined
        ? undefined
        : tiltedModuleHit(e.input, e.toolpath, pose, tilt.top, (lo, hi) => groundTopOver(g, lo, hi))
    if (met !== undefined) module.push(met)
    if (env.length === 0) continue
    const own: { hit: IndexedHit; end: readonly [number, number] }[] = []
    let at: Vec3 | undefined
    let index = 0
    for (const p of e.toolpath.passes)
      for (const m of p.moves) {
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

// ── Plan findings ─────────────────────────────────────────────────────────────────────────

/** The check's result with the operations of the program it walked. */
export interface CurrentSetupHolder extends HolderStockResult {
  readonly program: readonly ModuleEntry[]
}

const CACHE_SIZE = 16
const cache = new Map<string, { paths: readonly Toolpath[]; result: HolderStockResult }>()

/**
 * What a setup's check walks for Plan, from the toolpath cache and the setup's current links
 * (undefined with full retraction): the earlier setups of its face, then its own operations as the
 * program runs them. Undefined while one of their toolpaths is not current.
 */
function setupEntries(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
): HolderEntry[] | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  if (own.length === 0 || own.length !== milledOperations(setup).length) return undefined
  const direction = own[0]!.setup.direction
  const plane = own[0]!.setup.tilt?.plane.id
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  const earlierIds = new Set(plan.setups.slice(0, Math.max(0, index)).map((s) => s.id))
  const entries: HolderEntry[] = []
  for (const input of inputs) {
    // SM-10h: a tilted setup reads every earlier setup (its truth)
    if (
      !earlierIds.has(input.setup.id) ||
      (plane === undefined &&
        (input.setup.direction !== direction || input.setup.tilt !== undefined))
    )
      continue
    const tp = toolpaths.get(input.inputHash)
    if (tp === undefined) return undefined
    entries.push({ input, toolpath: tp, check: false })
  }
  for (const [i, input] of own.entries()) {
    const tp = toolpaths.get(input.inputHash)
    if (tp === undefined) return undefined
    // as the export: cut operations and those empty in a tile are not in the program
    const program = input.cut !== true && (input.tileClip === undefined || tp.passes.length > 0)
    entries.push({
      input,
      toolpath: program ? (links?.toolpaths[i] ?? tp) : tp,
      check: program,
    })
  }
  return entries
}

/**
 * The check of a setup for Plan's findings (`setupEntries`); undefined when it did not run (the
 * plane rule's warning stays). Cached by the toolpath objects, like the material check.
 */
export function currentSetupHolder(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
  port?: Region2dPort,
): CurrentSetupHolder | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  const poses = own.map((i) => modulePose(plan, i))
  // nothing to check: no operation has a nut, a wider shank or a laser module beside it
  if (own.every((i, k) => poses[k] === undefined && operationEnvelope(i).length === 0))
    return undefined
  const entries = setupEntries(plan, inputs, toolpaths, setup, links)
  if (entries === undefined) return undefined
  const program = entries.filter((e) => e.check)
  const stamps = asCutStamps(plan, port)
  const key = JSON.stringify([
    setup.id,
    entries.map((e) => [e.input.inputHash, e.check]),
    stamps.length === 0 ? null : JSON.stringify(stamps),
    poses,
  ])
  const objects = entries.map((e) => e.toolpath)
  const hit = cache.get(key)
  if (hit !== undefined && hit.paths.every((t, i) => t === objects[i])) {
    cache.delete(key)
    cache.set(key, hit)
    return { ...hit.result, program }
  }
  const result = holderStockCheck(plan, entries, stamps)
  cache.delete(key)
  cache.set(key, { paths: objects, result })
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  return { ...result, program }
}

const mm = (v: number): string => String(Math.round(v * 100) / 100 || 0)
const PART_WORD: Readonly<Record<ClearancePart, string>> = {
  shank: 'shank',
  nut: 'collet nut',
  body: 'spindle body',
}

/** A hit's message, without the operation's name (WCS, mm). */
export function holderStockMessage(h: HolderStockHit, input: PlanOperationInput): string {
  const more = h.moves > 1 ? ` (and ${h.moves - 1} more move${h.moves === 2 ? '' : 's'})` : ''
  const where = `near X${mm(h.at[0])} Y${mm(h.at[1])}`
  const met = `material up to Z${mm(h.material)} lies within ${HOLDER_STOCK_MARGIN} mm of it (tip Z${mm(h.tipZ)})${more}`
  if (h.part === 'shank') {
    const shank = input.tool.shankDiameter.mapOr(0, (q) => q.canonical)
    return `the Ø${mm(shank)} shank above the ${mm(input.tool.fluteLength.canonical)} mm flutes reaches Z${mm(h.partZ)} and meets the stock as cut ${where}: ${met}; use a tool with longer flutes or a slimmer shank, or widen the cut`
  }
  const holder = resolveHolder(input.tool, input.machine).mapOr(undefined, holderSizes)
  const size = h.part === 'nut' ? holder?.nutDiameter : holder?.bodyDiameter
  const what = [holder?.name, size === undefined ? undefined : `Ø${mm(size)}`]
    .filter((x) => x !== undefined)
    .join(', ')
  return `the ${PART_WORD[h.part]}${what === '' ? '' : ` (${what})`} dips to Z${mm(h.partZ)} and meets the stock as cut ${where}: ${met}; ${chuckAtLeastText(h.neededStickout ?? 0, usableStickout(input.tool))}, or cut it in a wider cavity`
}

/** Plan's error per hit operation: `plan.check`, rule `holderStock` (the export refuses it). */
export function holderStockFindings(
  setupId: string,
  own: readonly PlanOperationInput[],
  result: HolderStockResult,
): PlanWarning[] {
  return result.hits.flatMap((h): PlanWarning[] => {
    const input = own.find((i) => i.planOperationId === h.planOperationId)
    if (input === undefined) return []
    return [
      {
        code: 'plan.check',
        severity: 'error',
        message: holderStockMessage(h, input),
        planOperationId: h.planOperationId,
        field: h.part === 'shank' ? 'tool' : 'stickout',
        rule: 'holderStock',
        params: {
          setupId,
          part: h.part,
          x: round(h.at[0]),
          y: round(h.at[1]),
          z: round(h.tipZ),
          partZ: round(h.partZ),
          material: round(h.material),
          depth: round(h.depth),
          moveIndex: h.moveIndex,
          moves: h.moves,
          ...(h.neededStickout === undefined ? {} : { neededStickout: h.neededStickout }),
        },
      },
    ]
  })
}

const round = (v: number) => Math.round(v * 1000) / 1000 || 0

/**
 * The plane rule's `reach` finding of an operation the truth decides (`reachPending`: a nut or a
 * wider shank, depth past the stickout), dropped where the check ran (`checked`). In place.
 */
export function dropCheckedReach(findings: PlanWarning[], checked: ReadonlySet<string>): void {
  const keep = findings.filter(
    (f) => !(reachPending(f) && f.planOperationId !== undefined && checked.has(f.planOperationId)),
  )
  findings.splice(0, findings.length, ...keep)
}

/** The plane rule's `reach` finding waiting for the truth (a warning with `params.stock`). */
export function reachPending(f: PlanWarning): boolean {
  return f.code === 'plan.check' && f.rule === 'reach' && f.params['stock'] === 'pending'
}
