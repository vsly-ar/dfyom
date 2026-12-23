/**
 * Scratch outline (SO1–SO2): a shallow witness line cut with the tool in the spindle so the
 * operator sees where the program thinks the stock (or the part) is. The loops: the stock outline
 * at the setup's up face with the groove's outer edge `gap` inside every edge, and the part
 * outline (the through `outside` profiles still to cut, `partOutlineLoops`) offset outward into
 * the waste with the groove's inner edge `gap` outside the part, merged where two parts' offsets
 * meet and clipped to the stock top. Tool-centre paths, counter-clockwise seen from above, each
 * from the point nearest the spindle. `scratchOutlineSpec` turns them into the quick cut of kind
 * `outline` (quick-cuts.ts), `scratchFeeds` caps the calculator's feeds at the tool's preset.
 * SO6: `scratchTraceMoves`, the dialog's Trace first: Trace outline's jogs along the scratch's
 * paths at the trace height, spindle off.
 * Pure and headless; mm, work coordinates (G54 X/Y, the setup frame less its work zero).
 * Doc: docs/plans/proposal-scratch-outline.md, docs/modes/run-quick-cuts.md#scratch-an-outline
 */
import { Err, fail, Ok, type AppResult, type Option } from '../../shared/result'
import type { Tool } from '../library/tool'
import type { Region2dPort } from '../geometry/2d/port'
import { isRegion2dTrap } from '../geometry/2d/traps'
import {
  line,
  regionLoops,
  reverseLoop,
  signedArea,
  type Loop,
  type Region,
} from '../geometry/2d/model'
import { flattenLoop } from '../geometry/prism'
import type { Vec2 } from '../geometry/model'
import type { EnvelopeSegment } from '../plan/workholding/envelope'
import { segmentDistance, type Prism } from '../plan/workholding/obstacles'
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
import { goToMoves, stepsViolation, type MoveLimits, type Vec3 } from './goto'
import { OUTLINE_TRACE, traceZ, type TraceStep } from './outline-trace'
import type { PlanStock } from './xy-zero'
import { pushAll } from '../../shared/long-arrays'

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
  /** A run clipped at the stock's edges or left between keep-outs, under this (mm): dropped. */
  minRun: 2,
  /** A loop's start corner begins a straight stretch at least this long (mm). */
  straight: 1,
  /** The keep-out split samples each piece at most this far apart (mm), then bisects to `edge`. */
  sample: 0.2,
  edge: 0.005,
  /** Trace first (SO6): a path's points within this (mm) of a straight jog are left out. */
  traceTolerance: 0.05,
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
  readonly rule: 'outlineCut' | 'offStock' | 'inKerf' | 'skipped'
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
  return nearestOf(
    points,
    points.map((_, i) => i),
    spindle,
  )
}

function nearestOf(points: readonly XY[], candidates: readonly number[], spindle?: XY): number {
  let best = candidates[0]!
  const key = (p: XY): [number, number] => [
    spindle === undefined ? 0 : dist(p, spindle),
    dist(p, [0, 0]),
  ]
  let bk = key(points[best]!)
  for (const i of candidates.slice(1)) {
    const k = key(points[i]!)
    if (k[0] < bk[0] - 1e-6 || (Math.abs(k[0] - bk[0]) <= 1e-6 && k[1] < bk[1] - 1e-6)) {
      best = i
      bk = k
    }
  }
  return best
}

/**
 * A closed loop's start (SO4): among its **corners**, the vertices that begin a straight stretch
 * of at least `SCRATCH.straight` (a sharp corner, or where a rounded join ends), the one nearest
 * the spindle, ties and no spindle to the one nearest the work zero; a loop of short pieces only
 * (a circle) from any vertex. The plunge lands at a corner the operator can find, not mid-arc.
 */
function cornerIndex(ring: readonly XY[], spindle: XY | undefined): number {
  const n = ring.length
  const corners = ring
    .map((p, i) => (dist(p, ring[(i + 1) % n]!) >= SCRATCH.straight - 1e-9 ? i : -1))
    .filter((i) => i >= 0)
  return nearestOf(ring, corners.length > 0 ? corners : ring.map((_, i) => i), spindle)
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
        points: rotate(ring, cornerIndex(ring, o.spindle)),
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

/**
 * The groove's two edges on the stock top (SO5 preview): a closed path's region offset out and in
 * by half the groove, an open run's band with round ends; flattened, work X/Y. A path the 2D port
 * refuses is left out (a preview only); a 2D-library trap fails the whole preview (DF630: a
 * preview missing an edge would show the groove elsewhere than it cuts).
 */
export function scratchGrooveEdges(
  paths: readonly { readonly points: readonly XY[]; readonly closed: boolean }[],
  groove: number,
  port: Region2dPort,
): AppResult<XY[][]> {
  const half = groove / 2
  const out: XY[][] = []
  const flat = (r: Region) =>
    regionLoops(r).map((l) => flattenLoop(l, 'grow').points.map((p): XY => [p[0], p[1]]))
  // Ok(undefined): left out; Err: a trap
  const kept = (r: AppResult<Region>): AppResult<Region | undefined> =>
    r.isOk() ? r : isRegion2dTrap(r.unwrapErr()) ? Err(r.unwrapErr()) : Ok(undefined)
  for (const p of paths) {
    if (p.points.length < 2 || !(half > 0)) continue
    if (p.closed) {
      const region = kept(port.normalise([ccwLoop(p.points)]))
      if (region.isErr()) return Err(region.unwrapErr())
      if (region.unwrap() === undefined) continue
      for (const d of [-half, half]) {
        const r = kept(port.offset(region.unwrap()!, d))
        if (r.isErr()) return Err(r.unwrapErr())
        if (r.unwrap() !== undefined) pushAll(out, flat(r.unwrap()!))
      }
      continue
    }
    const path: Loop = {
      elements: p.points.slice(1).map((q, i) => line([...p.points[i]!], [q[0], q[1]])),
    }
    const r = kept(port.offsetPath(path, half))
    if (r.isErr()) return Err(r.unwrapErr())
    if (r.unwrap() !== undefined) pushAll(out, flat(r.unwrap()!))
  }
  return Ok(out)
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
 * `toolShape`, `depth`, `gap`, `tooNarrow`, `noPartOutline`, `outlineCut`, `offStock`, `noPort`
 * (a part outline without the 2D port).
 */
export function scratchLoops(
  input: ScratchInput,
  port: Region2dPort | undefined,
): AppResult<ScratchOutline> {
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
    // the stock loop needs no 2D port; the part's offset does (the renderer loads it at start)
    if (port === undefined)
      return refuse(['outline'], 'noPort', 'the 2D geometry is not loaded yet')
    const p = partScratchLoops(input.profiles ?? [], input.stock, o, port)
    if (p.isErr()) return p
    pushAll(loops, p.unwrap().loops)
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

/** The tool types a scratch takes (a drill cannot cut sideways). */
export const SCRATCH_TOOL_TYPES = [
  'flatEndMill',
  'bullNoseEndMill',
  'ballEndMill',
  'chamferMill',
  'taperedBallEndMill',
] as const

/**
 * A plan's (or library's) tool as the scratch's quick cut tool and its first preset's feeds
 * (SO4 dialog, SO7 check); undefined: a type a scratch does not take (a drill).
 */
export function scratchToolOf(
  t: Tool,
): { readonly tool: QuickCutTool; readonly preset?: ScratchFeeds } | undefined {
  const type = SCRATCH_TOOL_TYPES.find((x) => x === t.type)
  if (type === undefined) return undefined
  const num = (o: Option<{ canonical: number }>) => o.mapOr(undefined, (q) => q.canonical)
  const opt = (k: string, v: number | undefined) => (v === undefined ? {} : { [k]: v })
  const p = t.presets[0]
  return {
    tool: {
      name: t.name.slice(0, 60),
      diameter: t.diameter.canonical,
      type,
      fluteLength: t.fluteLength.canonical,
      ...opt('cornerRadius', num(t.cornerRadius)),
      ...opt('angle', num(t.angle)),
      ...opt(
        'tipDiameter',
        type === 'taperedBallEndMill' || type === 'chamferMill' ? num(t.tipDiameter) : undefined,
      ),
      ...opt('taperAngle', num(t.taperAngle)),
    },
    ...(p === undefined
      ? {}
      : {
          preset: {
            spindleSpeed: p.spindleSpeed.canonical,
            feedRate: p.feedRate.canonical,
            plungeRate: p.plungeRate.canonical,
          },
        }),
  }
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

/**
 * The quick cut of kind `outline` that cuts the scratch (SO2). `safeZ` above the stock top;
 * `top`: the stock top's work Z (SO4: `−zeroLevel` when Z0 is on a lower surface, so the cut lands
 * at `−s − depth`); absent: Z0 is the stock top.
 */
export function scratchOutlineSpec(
  s: ScratchOutline,
  tool: QuickCutTool,
  feeds: ScratchFeeds,
  safeZ?: number,
  top?: number,
): Extract<QuickCutSpecInput, { kind: 'outline' }> {
  return {
    kind: 'outline',
    tool,
    ...feeds,
    ...(safeZ === undefined ? {} : { safeZ }),
    ...(top === undefined || top === 0 ? {} : { top }),
    depth: s.depth,
    paths: s.loops.map((l) => ({
      points: l.points.map((p): [number, number] => [p[0], p[1]]),
      closed: l.closed,
    })),
  }
}

// ── Keep-outs (SO3) ─────────────────────────────────────────────────────────────────────

/** What the scratch keeps clear of: the run setup's workholding as the guard sees it. */
export interface ScratchKeepOuts {
  /** The tool's envelope (`toolEnvelope`), its tool part at least the tool's radius. */
  readonly envelope: readonly EnvelopeSegment[]
  /** The setup's prisms as Run places them (bed bolts at their hole once homed, BH5). */
  readonly prisms: readonly Prism[]
  /** The setup's `workholdingMargin` (mm). */
  readonly margin: number
  /** Item names by id ("Toe clamp 2"); absent: the id. */
  readonly names?: Readonly<Record<string, string>>
  /** The setup frame less the work coordinates in X/Y: the setup's work zero (mm). */
  readonly offset: readonly [number, number]
}

/**
 * The items whose margin the tool comes within at work X/Y `p` at the cut (the setup frame's Z
 * `−depth`, Z0 on the stock top): a part of the envelope whose bottom is under the item's top +
 * margin and whose side is nearer its footprint than the margin (`jogGuard`'s per-move test,
 * without its tolerance, so every clear point passes the guard).
 */
function blockersAt(p: XY, depth: number, k: ScratchKeepOuts): string[] {
  const q: Vec2 = [p[0] + k.offset[0], p[1] + k.offset[1]]
  const out: string[] = []
  for (const prism of k.prisms) {
    if (out.includes(prism.itemId)) continue
    for (const e of k.envelope) {
      if (!(-depth + e.zFrom < prism.zMax + k.margin)) continue
      const d = segmentDistance(prism.footprint, q, q).distance
      if (d - e.radius < k.margin) {
        out.push(prism.itemId)
        break
      }
    }
  }
  return out
}

const lerpXY = (a: XY, b: XY, t: number): XY => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]

/**
 * The keep-outs (SO3, proposal § Keep-outs): each path split where the tool at the cut would come
 * within the margin of a workholding item (a clamp, a screw, a bed bolt placed at its hole); the
 * stretch between two clear runs becomes a lift to the safe height, a rapid over and a plunge
 * (the quick cut links paths so); runs under `SCRATCH.minRun` between skips are dropped too. A
 * closed loop that is split keeps its start: its runs follow it from there. One `skipped` note
 * per item with the length skipped ("Skips 18 mm at Toe clamp 2"). Nothing left: refused
 * `keepOut`. Rapids over the gap are left to the guard on the program (`quickCutGuard`).
 */
export function skipKeepOuts(s: ScratchOutline, k: ScratchKeepOuts): AppResult<ScratchOutline> {
  if (k.prisms.length === 0) return Ok(s)
  const skipped = new Map<string, number>()
  const add = (id: string, mm: number) => skipped.set(id, (skipped.get(id) ?? 0) + mm)
  const blocked = (p: XY) => blockersAt(p, s.depth, k)
  const loops: ScratchLoop[] = []
  for (const loop of s.loops) {
    const pts = loop.closed ? [...loop.points, loop.points[0]!] : [...loop.points]
    const runs: XY[][] = []
    let run: XY[] | undefined = blocked(pts[0]!).length === 0 ? [pts[0]!] : undefined
    let split = run === undefined
    let lastItem: string | undefined
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!
      const b = pts[i + 1]!
      const len = dist(a, b)
      const n = Math.max(1, Math.ceil(len / SCRATCH.sample))
      let prevT = 0
      let prevClear = run !== undefined
      for (let j = 1; j <= n; j++) {
        const t = j / n
        const clear = blocked(lerpXY(a, b, t)).length === 0
        const mid = blocked(lerpXY(a, b, (prevT + t) / 2))
        for (const id of mid) add(id, len * (t - prevT))
        if (mid.length > 0) lastItem = mid[0]
        if (clear !== prevClear) {
          // bisect the change to `SCRATCH.edge`, keeping the clear side
          let lo = prevT
          let hi = t
          while ((hi - lo) * len > SCRATCH.edge) {
            const m = (lo + hi) / 2
            if ((blocked(lerpXY(a, b, m)).length === 0) === prevClear) lo = m
            else hi = m
          }
          if (prevClear) {
            run!.push(lerpXY(a, b, lo))
            runs.push(run!)
            run = undefined
            split = true
          } else run = [lerpXY(a, b, hi)]
        }
        prevT = t
        prevClear = clear
      }
      if (run !== undefined) run.push(b)
    }
    if (run !== undefined) runs.push(run)
    if (!split) {
      loops.push(loop)
      continue
    }
    for (const r of runs) {
      const clean = r.filter((p, i) => i === 0 || dist(p, r[i - 1]!) > 1e-9)
      if (clean.length < 2 || runLength(clean) < SCRATCH.minRun - 1e-9) {
        // a sliver between two keep-outs: dropped, counted with the item before it
        if (lastItem !== undefined) add(lastItem, runLength(clean))
        continue
      }
      loops.push({ source: loop.source, points: clean, closed: false })
    }
  }
  const notes: ScratchNote[] = [...s.notes]
  for (const [id, length] of skipped) {
    const name = k.names?.[id] ?? id
    notes.push({
      rule: 'skipped',
      message: `Skips ${mmText(Math.max(1, Math.round(length)))} mm at ${name}`,
      params: { item: name, itemId: id, length },
    })
  }
  if (loops.length === 0)
    return refuse(['outline'], 'keepOut', 'the whole line comes within the margin of workholding')
  return Ok({ ...s, loops, notes })
}

// ── Trace first (SO6) ───────────────────────────────────────────────────────────────────

/** Distance (mm) from `p` to the segment `a → b`. */
function toSegment(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  const t =
    len2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

/**
 * A polyline with the points within `tol` of the segment between their kept neighbours left out
 * (Douglas–Peucker); both ends kept.
 */
export function simplifyPath(points: readonly XY[], tol: number): XY[] {
  if (points.length <= 2) return [...points]
  const keep = points.map((_, i) => i === 0 || i === points.length - 1)
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [a, b] = stack.pop()!
    let worst = -1
    let far = 0
    for (let i = a + 1; i < b; i++) {
      const d = toSegment(points[i]!, points[a]!, points[b]!)
      if (d > far) {
        far = d
        worst = i
      }
    }
    if (worst >= 0 && far > tol) {
      keep[worst] = true
      stack.push([a, worst], [worst, b])
    }
  }
  return points.filter((_, i) => keep[i])
}

/** What `scratchTraceMoves` needs besides the paths (Trace outline's, `OutlineTraceInput`). */
export interface ScratchTraceInput {
  /** The machine position (MPos), mm. */
  readonly from: Vec3
  /** MPos − WPos of the last status, mm. */
  readonly wco: Vec3
  /** The Z reference surface's level (DF69); the stock top is WCO Z − it. */
  readonly zeroLevel?: number | undefined
  /** Above the stock top (mm), at least `OUTLINE_TRACE.minHeight`. */
  readonly height: number
  /** The machine top (machine Z, mm): the trace is capped there. */
  readonly top: number
  readonly envelope?: MoveLimits | undefined
}

/**
 * Trace first (SO6, SOQ12): the scratch's own paths traced with the spindle off, as Trace outline
 * traces a program's outline: Go to's safe order to the first path's start (the scratch's start
 * corner, where its plunge lands), then along each path at the trace height (a closed one back to
 * its start), from one path's end to the next's start at the same height (`link`). Points within
 * `SCRATCH.traceTolerance` of a straight jog are left out (a rounded part loop's arcs). Absolute
 * machine targets for `run.machine.jog { to }`, checked against the travel and the work area.
 * `Err(input.malformed)` without a path (`noCuts`) or below the minimum height (`traceHeight`);
 * `Err(run.travel)` for the first step outside.
 */
export function scratchTraceMoves(
  paths: readonly { readonly points: readonly XY[]; readonly closed: boolean }[],
  p: ScratchTraceInput,
): AppResult<TraceStep[]> {
  const where = 'scratchTraceMoves'
  const kept = paths
    .map((q) => ({ closed: q.closed, points: simplifyPath(q.points, SCRATCH.traceTolerance) }))
    .filter((q) => q.points.length > 0)
  if (kept.length === 0)
    return fail('input.malformed', 'the scratch has no path', {
      where,
      issues: [{ path: ['paths'], rule: 'noCuts', message: 'the scratch has no path' }],
    })
  if (!(p.height >= OUTLINE_TRACE.minHeight - 1e-9))
    return fail(
      'input.malformed',
      `the trace runs at least ${OUTLINE_TRACE.minHeight} mm above the stock top`,
      {
        where,
        data: { height: p.height, min: OUTLINE_TRACE.minHeight },
        issues: [{ path: ['height'], rule: 'traceHeight', message: 'too low' }],
      },
    )
  const z = traceZ({ wcoZ: p.wco[2], zeroLevel: p.zeroLevel, height: p.height, top: p.top })
  const [wx, wy] = p.wco
  const at = (v: XY): Vec3 => [v[0] + wx, v[1] + wy, z]
  const s0 = kept[0]!.points[0]!
  const approach = goToMoves({
    from: p.from,
    wco: p.wco,
    target: at(s0),
    frame: 'machine',
    mode: 'absolute',
    safeZ: z,
    lift: 'safe',
    top: p.top,
    envelope: p.envelope,
  })
  if (approach.isErr()) return approach
  const steps: TraceStep[] = approach.unwrap().map((s) => ({ ...s, leg: 'approach' as const }))
  kept.forEach((q, i) => {
    if (i > 0) steps.push({ to: at(q.points[0]!), axis: 'xy', leg: 'link' })
    for (const v of q.points.slice(1)) steps.push({ to: at(v), axis: 'xy', leg: 'around' })
    if (q.closed && q.points.length > 1)
      steps.push({ to: at(q.points[0]!), axis: 'xy', leg: 'around' })
  })
  const outside = stepsViolation(p.from, steps, p.envelope, where, 'the trace')
  return outside === undefined ? Ok(steps) : outside
}
