/**
 * Scratch outline (SO1–SO2): a shallow witness line cut with the tool in the spindle so the
 * operator sees where the program thinks the stock (or the part) is. The loops: the stock outline
 * at the setup's up face with the groove's outer edge `gap` inside every edge, and the part
 * outline (the through `outside` profiles still to cut, `partOutlineLoops`) offset outward into
 * the waste with the groove's inner edge `gap` outside the part, merged where two parts' offsets
 * meet and clipped to the stock top. Tool-centre paths, counter-clockwise seen from above, each
 * from the point nearest the spindle. `scratchOutlineSpec` turns them into the quick cut of kind
 * `outline` (quick-cuts.ts), `scratchFeeds` caps the calculator's feeds at the tool's preset.
 * Pure and headless; mm, work coordinates (G54 X/Y, the setup frame less its work zero).
 * Doc: docs/plans/proposal-scratch-outline.md, docs/modes/run-quick-cuts.md#scratch-an-outline
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { line, regionLoops, reverseLoop, signedArea, type Loop } from '../geometry/2d/model'
import { flattenLoop } from '../geometry/prism'
import type { Vec2 } from '../geometry/model'
import { partOutlineLoops } from '../plan/aids'
import { cutTest } from '../plan/cut'
import { planOperationLabel } from '../plan/labels'
import type { LoadedPlan } from '../plan/plan'
import type { SetupDTO } from '../plan/plan.dto'
import {
  mmText,
  OUTLINE_DEPTH,
  toolGrooveWidth,
  type QuickCutSpecInput,
  type QuickCutTool,
} from './quick-cuts'
import type { PlanStock } from './xy-zero'

/** A point in the work X/Y plane (mm). */
export type XY = readonly [number, number]

export const SCRATCH = {
  /** The groove's edge this far (mm) inside the stock's edges / outside the part (SOQ3). */
  gap: 1,
  /** The depth in a mm Run unit (mm, SOQ4). */
  depth: 0.1,
  /** The depth in an inch Run unit: 0.004 in (mm, SOQ4). */
  depthInch: 0.1016,
  /** The inset stock loop must be at least this long on each side (mm, `tooNarrow`). */
  minSide: 1,
  /** A run clipped at the stock's edges shorter than this (mm) is dropped. */
  minRun: 2,
} as const

export type ScratchOutlineChoice = 'stock' | 'part' | 'both'

/** One tool-centre path of the scratch (work X/Y, mm), counter-clockwise, from its start. */
export interface ScratchLoop {
  readonly source: 'stock' | 'part'
  readonly points: readonly XY[]
  /** A whole loop (back to its start); false: a run clipped at the stock's edges. */
  readonly closed: boolean
}

/** What the scratch leaves out or where its line goes, shown with the summary. */
export interface ScratchNote {
  readonly rule: 'outlineCut' | 'offStock' | 'inKerf'
  readonly message: string
  readonly params: Readonly<Record<string, number | string>>
}

export interface ScratchOutline {
  readonly loops: readonly ScratchLoop[]
  readonly notes: readonly ScratchNote[]
  /** The groove's width at the face at the depth (mm). */
  readonly groove: number
  readonly gap: number
  readonly depth: number
}

/** A through outside profile's loop seen in the setup (setup frame X/Y, before the work zero). */
export interface PartProfile {
  /** The design operation (the profile). */
  readonly operationId: string
  /** Its plan operation's label ("Profile 1"). */
  readonly label: string
  readonly points: readonly Vec2[]
  /** Cut already: in an earlier setup, or marked cut. */
  readonly cut: boolean
  /** The profile's tool Ø (mm), when the plan has it: its kerf may take the scratch. */
  readonly toolDiameter?: number
}

const WHERE = 'scratchOutline'

function refuse(path: (string | number)[], rule: string, message: string): AppResult<never> {
  return fail('input.malformed', message, { where: WHERE, issues: [{ path, rule, message }] })
}

/** The default depth in the Run unit's system (mm): 0.1 mm or 0.004 in. */
export const scratchDepth = (units: 'mm' | 'inch'): number =>
  units === 'inch' ? SCRATCH.depthInch : SCRATCH.depth

const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1])

/**
 * The index of the point nearest `spindle`; ties (within 1 µm) to the one nearest the work zero
 * (0, 0), then the first. Without a spindle position: nearest the work zero.
 */
function nearestIndex(points: readonly XY[], spindle: XY | undefined): number {
  let best = 0
  const key = (p: XY): [number, number] => [
    spindle === undefined ? 0 : dist(p, spindle),
    dist(p, [0, 0]),
  ]
  let bk = key(points[0]!)
  for (let i = 1; i < points.length; i++) {
    const k = key(points[i]!)
    if (k[0] < bk[0] - 1e-6 || (Math.abs(k[0] - bk[0]) <= 1e-6 && k[1] < bk[1] - 1e-6)) {
      best = i
      bk = k
    }
  }
  return best
}

const rotate = <T>(xs: readonly T[], k: number): T[] => [...xs.slice(k), ...xs.slice(0, k)]

interface Rect {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

/** The stock's top in work X/Y. */
const stockRect = (stock: Pick<PlanStock, 'length' | 'width' | 'zero'>): Rect => ({
  x0: -stock.zero[0],
  y0: -stock.zero[1],
  x1: stock.length - stock.zero[0],
  y1: stock.width - stock.zero[1],
})

const inset = (r: Rect, d: number): Rect => ({
  x0: r.x0 + d,
  y0: r.y0 + d,
  x1: r.x1 - d,
  y1: r.y1 - d,
})

/**
 * The stock loop: the stock's top (seen from above in the setup frame, the work zero from its
 * front-left corner) inset by `gap + groove / 2`, so the groove's outer edge is `gap` inside every
 * edge; sharp corners, counter-clockwise, from the corner nearest the spindle. Narrower than
 * `SCRATCH.minSide` on a side: `tooNarrow`.
 */
export function stockScratchLoop(
  stock: Pick<PlanStock, 'length' | 'width' | 'zero'>,
  o: { readonly gap: number; readonly groove: number; readonly spindle?: XY | undefined },
): AppResult<ScratchLoop> {
  const r = inset(stockRect(stock), o.gap + o.groove / 2)
  const short = Math.min(r.x1 - r.x0, r.y1 - r.y0)
  if (short < SCRATCH.minSide - 1e-9)
    return refuse(
      ['gap'],
      'tooNarrow',
      `the stock is too small for a line ${mmText(o.gap)} mm inside its edges with a ${mmText(o.groove)} mm groove`,
    )
  const corners: XY[] = [
    [r.x0, r.y0],
    [r.x1, r.y0],
    [r.x1, r.y1],
    [r.x0, r.y1],
  ]
  return Ok({
    source: 'stock',
    points: rotate(corners, nearestIndex(corners, o.spindle)),
    closed: true,
  })
}

/**
 * The part's through outside profiles seen in `setup` (`partOutlineLoops`), each with its plan
 * operation's label and whether it is cut already: its plan operation sits in an earlier setup
 * than `setup`, or is marked cut. Profiles the plan does not machine are left out.
 */
export function partScratchProfiles(
  plan: LoadedPlan,
  setup: SetupDTO,
  port?: Region2dPort,
): PartProfile[] {
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  const isCut = cutTest(plan.dto.design.part)
  const out: PartProfile[] = []
  for (const l of partOutlineLoops(plan, setup, port)) {
    const k = plan.setups.findIndex((s) =>
      s.operations.some((op) => op.designOperationIds.includes(l.operationId)),
    )
    if (k < 0) continue
    const op = plan.setups[k]!.operations.find((o) => o.designOperationIds.includes(l.operationId))!
    const d = op.tool === undefined ? undefined : plan.tools.get(op.tool)?.diameter.canonical
    out.push({
      operationId: l.operationId,
      label: planOperationLabel(plan.dto.design.part, op.designOperationIds),
      points: l.points,
      cut: (index >= 0 && k < index) || isCut(op),
      ...(d === undefined ? {} : { toolDiameter: d }),
    })
  }
  return out
}

/** A closed polygon as a loop of lines, counter-clockwise. */
function ccwLoop(points: readonly XY[]): Loop {
  const elements = points.map((p, i) => line([p[0], p[1]], [...points[(i + 1) % points.length]!]))
  const l: Loop = { elements }
  return signedArea(l) < 0 ? reverseLoop(l) : l
}

/**
 * A closed polygon clipped to `r`: the runs inside, in the loop's order, none crossing its start
 * (the loop starts where it leaves `r`). All inside: undefined.
 */
function clipLoop(points: readonly XY[], r: Rect): XY[][] | undefined {
  const inside = (p: XY) =>
    p[0] >= r.x0 - 1e-9 && p[0] <= r.x1 + 1e-9 && p[1] >= r.y0 - 1e-9 && p[1] <= r.y1 + 1e-9
  const out = points.findIndex((p) => !inside(p))
  if (out < 0) return undefined
  const ring = [...rotate(points, out), points[out]!]
  const runs: XY[][] = []
  let run: XY[] | undefined
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = ring[i]!
    const b = ring[i + 1]!
    const seg = clipSegment(a, b, r)
    if (seg === undefined) {
      run = undefined
      continue
    }
    const [p, q, enters, leaves] = seg
    if (run === undefined || enters) {
      run = [p]
      runs.push(run)
    }
    run.push(q)
    if (leaves) run = undefined
  }
  return runs
}

/**
 * Liang–Barsky: the part of `a → b` inside `r`, whether it starts after `a` (enters) and ends
 * before `b` (leaves); undefined when none of it is inside.
 */
function clipSegment(a: XY, b: XY, r: Rect): [XY, XY, boolean, boolean] | undefined {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  let t0 = 0
  let t1 = 1
  const edges: [number, number][] = [
    [-dx, a[0] - r.x0],
    [dx, r.x1 - a[0]],
    [-dy, a[1] - r.y0],
    [dy, r.y1 - a[1]],
  ]
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-15) {
      if (q < -1e-9) return undefined
      continue
    }
    const t = q / p
    if (p < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
  }
  if (t1 - t0 < 1e-12) return undefined
  const at = (t: number): XY => [a[0] + dx * t, a[1] + dy * t]
  return [at(t0), at(t1), t0 > 1e-12, t1 < 1 - 1e-12]
}

const runLength = (pts: readonly XY[]) =>
  pts.reduce((s, p, i) => (i === 0 ? 0 : s + dist(pts[i - 1]!, p)), 0)

const loopLength = (pts: readonly XY[]) => runLength([...pts, pts[0]!])

/**
 * The part loops: the profiles still to cut (a cut one: an `outlineCut` note; all cut: refused)
 * moved into work X/Y, united and offset outward by `gap + groove / 2` (round joins), so the
 * groove's inner edge is `gap` outside the part; two parts closer than `2·gap + groove` merge into
 * one loop. Each loop counter-clockwise from its vertex nearest the spindle, clipped where its
 * groove would come closer than `gap` to a stock edge (the runs inside, `offStock` note; a run
 * under `SCRATCH.minRun` dropped). A profile whose tool is at least `gap + groove` wide takes the
 * line with its kerf (`inKerf` note).
 */
export function partScratchLoops(
  profiles: readonly PartProfile[],
  stock: Pick<PlanStock, 'length' | 'width' | 'zero'>,
  o: { readonly gap: number; readonly groove: number; readonly spindle?: XY | undefined },
  port: Region2dPort,
): AppResult<{ loops: ScratchLoop[]; notes: ScratchNote[] }> {
  if (profiles.length === 0)
    return refuse(['outline'], 'noPartOutline', 'the setup has no through outside profile')
  const notes: ScratchNote[] = []
  for (const p of profiles.filter((q) => q.cut))
    notes.push({
      rule: 'outlineCut',
      message: `${p.label} is already cut: its edge shows the part`,
      params: { operation: p.label },
    })
  const live = profiles.filter((p) => !p.cut)
  if (live.length === 0)
    return refuse(
      ['outline'],
      'outlineCut',
      'every profile is already cut: its edge shows the part',
    )
  for (const p of live)
    if (p.toolDiameter !== undefined && p.toolDiameter >= o.gap + o.groove - 1e-9)
      notes.push({
        rule: 'inKerf',
        message: `${p.label}'s kerf takes the line (its tool is ${mmText(p.toolDiameter)} mm)`,
        params: { operation: p.label, toolDiameter: p.toolDiameter },
      })
  const [zx, zy] = stock.zero
  const loops = live.map((p) => ccwLoop(p.points.map((q): XY => [q[0] - zx, q[1] - zy])))
  const region = port.normalise(loops).andThen((r) => port.offset(r, -(o.gap + o.groove / 2)))
  if (region.isErr()) return region
  const clip = inset(stockRect(stock), o.gap + o.groove / 2)
  const out: ScratchLoop[] = []
  let skipped = 0
  for (const l of regionLoops(region.unwrap())) {
    const ccw = signedArea(l) < 0 ? reverseLoop(l) : l
    const ring = flattenLoop(ccw, 'grow').points.map((p): XY => [p[0], p[1]])
    const total = loopLength(ring)
    const runs = clipLoop(ring, clip)
    if (runs === undefined) {
      out.push({
        source: 'part',
        points: rotate(ring, nearestIndex(ring, o.spindle)),
        closed: true,
      })
      continue
    }
    const kept = runs.filter((r) => runLength(r) >= SCRATCH.minRun - 1e-9)
    skipped += total - kept.reduce((s, r) => s + runLength(r), 0)
    if (kept.length === 0) continue
    const first = nearestIndex(
      kept.map((r) => r[0]!),
      o.spindle,
    )
    for (const r of rotate(kept, first)) out.push({ source: 'part', points: r, closed: false })
  }
  if (skipped > 1e-6)
    notes.push({
      rule: 'offStock',
      message: `Skips ${mmText(Math.round(skipped))} mm off the stock`,
      params: { length: skipped },
    })
  if (out.length === 0)
    return refuse(['outline'], 'offStock', 'the part outline lies off the stock top')
  return Ok({ loops: out, notes })
}

/** What `scratchLoops` builds from. */
export interface ScratchInput {
  readonly outline: ScratchOutlineChoice
  /** The setup's stock seen from above (or Check alignment's plan-less fields). */
  readonly stock: Pick<PlanStock, 'length' | 'width' | 'zero'>
  /** `partScratchProfiles` of the setup (part and both). */
  readonly profiles?: readonly PartProfile[]
  readonly tool: QuickCutTool
  /** mm; absent: `SCRATCH.gap`. */
  readonly gap?: number
  /** mm; absent: `SCRATCH.depth`. */
  readonly depth?: number
  /** The spindle's work X/Y: each loop starts nearest it. */
  readonly spindle?: XY
}

/**
 * The scratch's loops (SO1): the groove width of the tool at the depth decides the offsets; the
 * stock loop first, then the part loops (both). Refusals `input.malformed`: `notEndMill`,
 * `toolShape`, `depth`, `gap`, `tooNarrow`, `noPartOutline`, `outlineCut`, `offStock`.
 */
export function scratchLoops(input: ScratchInput, port: Region2dPort): AppResult<ScratchOutline> {
  const depth = input.depth ?? SCRATCH.depth
  const gap = input.gap ?? SCRATCH.gap
  if (!(depth >= OUTLINE_DEPTH.min - 1e-12 && depth <= OUTLINE_DEPTH.max + 1e-12))
    return refuse(
      ['depth'],
      'depth',
      `the depth must be ${OUTLINE_DEPTH.min}–${OUTLINE_DEPTH.max} mm`,
    )
  if (!(gap >= 0 && gap <= 50)) return refuse(['gap'], 'gap', 'the gap must be 0–50 mm')
  const w = toolGrooveWidth(input.tool, depth)
  if (w.isErr()) return w
  const groove = w.unwrap()
  const o = { gap, groove, spindle: input.spindle }
  const loops: ScratchLoop[] = []
  const notes: ScratchNote[] = []
  if (input.outline !== 'part') {
    const s = stockScratchLoop(input.stock, o)
    if (s.isErr()) return s
    loops.push(s.unwrap())
  }
  if (input.outline !== 'stock') {
    const p = partScratchLoops(input.profiles ?? [], input.stock, o, port)
    if (p.isErr()) return p
    loops.push(...p.unwrap().loops)
    notes.push(...p.unwrap().notes)
  }
  return Ok({ loops, notes, groove, gap, depth })
}

/** Spindle speed and feeds (rpm, mm/min). */
export interface ScratchFeeds {
  readonly spindleSpeed: number
  readonly feedRate: number
  readonly plungeRate: number
}

/**
 * The scratch's feeds (SOQ9): the calculator's feed at the scratch's cut, capped at the tool's
 * preset feed; the preset's spindle speed and plunge rate. Without a preset: the suggestion as
 * is; without either: undefined (the user types them).
 */
export function scratchFeeds(p: {
  readonly preset?: ScratchFeeds | undefined
  readonly suggested?: ScratchFeeds | undefined
}): ScratchFeeds | undefined {
  if (p.preset === undefined) return p.suggested
  if (p.suggested === undefined) return p.preset
  return { ...p.preset, feedRate: Math.min(p.suggested.feedRate, p.preset.feedRate) }
}

/**
 * The calculator's engagement for the scratch's cut (`feedsSpeeds.suggest`): a V-bit its chamfer
 * at the depth, a tapered ball its taper at the depth, any other end mill a slot the depth deep.
 */
export function scratchEngagement(
  tool: QuickCutTool,
  depth: number,
): {
  readonly engagement: { kind: 'slot' } | { kind: 'chamfer' | 'taper'; depth: number }
  readonly locked?: { readonly stepdown: number }
} {
  if (tool.type === 'chamferMill') return { engagement: { kind: 'chamfer', depth } }
  if (tool.type === 'taperedBallEndMill') return { engagement: { kind: 'taper', depth } }
  return { engagement: { kind: 'slot' }, locked: { stepdown: depth } }
}

/** The quick cut of kind `outline` that cuts the scratch (SO2). */
export function scratchOutlineSpec(
  s: ScratchOutline,
  tool: QuickCutTool,
  feeds: ScratchFeeds,
  safeZ?: number,
): Extract<QuickCutSpecInput, { kind: 'outline' }> {
  return {
    kind: 'outline',
    tool,
    ...feeds,
    ...(safeZ === undefined ? {} : { safeZ }),
    depth: s.depth,
    paths: s.loops.map((l) => ({
      points: l.points.map((p): [number, number] => [p[0], p[1]]),
      closed: l.closed,
    })),
  }
}
