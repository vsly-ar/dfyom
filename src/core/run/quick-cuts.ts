/**
 * Quick cuts (hardening DF219): small operations run straight from Run mode without a plan:
 * surface a rectangle, drill one hole (peck or helical boring), cut one straight line, scratch an
 * outline (SO2: one shallow pass along given paths; `scratch-outline.ts` builds them). A spec of a
 * few fields becomes a `MachiningProgram` for the tool in the spindle, posted by the GRBL post, so
 * the header, modes, spin-up, end retract and `M30` are the plan exports'. `quickCutGuard` checks
 * the program's path against a setup's workholding with the jog guard.
 * Doc: docs/modes/run-quick-cuts.md, docs/plans/proposal-scratch-outline.md (the `outline` kind)
 *
 * SO6: an `outline` may follow the setup's stock map (`QuickCutContext.heightMap`,
 * `applyHeightMap` between the blocks and the post, as the run export), so a 0.1 mm scratch stays
 * 0.1 mm deep on a warped top.
 *
 * Pure and headless; mm and mm/min in work coordinates (G54, Z0 = the surface Z was zeroed on).
 */
import { z } from 'zod'
import type { Issue } from '../../shared/errors/app-error'
import { fail, Ok, type AppResult } from '../../shared/result'
import { grooveWidth } from '../geometry/line'
import { DEFAULT_SPIN_UP_SECONDS, postGrblLines } from '../post/grbl/post'
import { applyHeightMap, type HeightMap, type SurfaceSummary } from '../post/height-map'
import type { Block, MachiningProgram } from '../post/program'
import { PECK_CLEARANCE } from '../toolpath/stats'
import type { FeedRole, RapidRole, Vec3 } from '../toolpath/model'
import { jogGuard, type JogContact, type JogGuardInput } from './jog-guard'

export const QUICK_CUT_KINDS = ['surface', 'drill', 'line', 'outline'] as const
export type QuickCutKind = (typeof QUICK_CUT_KINDS)[number]

/**
 * The tool types a quick cut takes; a V-bit (chamfer mill) and a tapered ball only for the
 * `outline` kind (`OUTLINE_ONLY_TOOL_TYPES`, SO2), the other kinds refuse them (`toolType`).
 */
export const QUICK_CUT_TOOL_TYPES = [
  'flatEndMill',
  'bullNoseEndMill',
  'ballEndMill',
  'drill',
  'chamferMill',
  'taperedBallEndMill',
] as const
export const OUTLINE_ONLY_TOOL_TYPES: readonly (typeof QUICK_CUT_TOOL_TYPES)[number][] = [
  'chamferMill',
  'taperedBallEndMill',
]

/** Default safe height above Z0 (mm). */
export const QUICK_CUT_SAFE_Z = 5
/** Retract (R plane) above Z0 before a plunge, and above the last level cut (mm). */
export const QUICK_CUT_RETRACT = 1
/** The lowest safe height the machine's top may leave (mm above Z0). */
export const MIN_CLEARANCE = 1
/** A ramp steeper than this (dz per mm along) goes at the plunge rate. */
export const RAMP_SLOPE = 0.1
/** Default helix pitch (mm per turn). */
export const DEFAULT_PITCH = 0.5
/** A helix hole must exceed the tool Ø by at least this (mm). */
export const MIN_HELIX_EXCESS = 0.1
/** Programs longer than this are refused (`tooLong`). */
export const MAX_LINES = 200_000
/** Arcs are checked by the guard as chords within this sagitta (mm). */
export const GUARD_CHORD = 0.05

/** The `outline` kind's depth range (mm, proposal-scratch-outline.md § Depth and Z). */
export const OUTLINE_DEPTH = { min: 0.02, max: 1 } as const
/** At most this many paths, and points per path, in an `outline` spec. */
export const OUTLINE_MAX_PATHS = 200
export const OUTLINE_MAX_POINTS = 20_000

const Coord = z.number().finite().min(-10_000).max(10_000)
const Point = z.tuple([Coord, Coord]).readonly()
const Depth = z.number().finite().positive().max(100)

export const QuickCutToolSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  /** Cutting Ø (mm). */
  diameter: z.number().finite().min(0.1).max(50),
  type: z.enum(QUICK_CUT_TOOL_TYPES).optional().describe('Absent: flat end mill'),
  /** Length of cut (mm): a deeper cut is refused. */
  fluteLength: z.number().finite().positive().max(300).optional(),
  /** Chamfer mill (V-bit): the included angle (degrees). */
  angle: z.number().finite().min(1).max(179).optional(),
  /** Chamfer mill: the flat tip's Ø (absent: pointed); tapered ball: the ball's Ø (mm). */
  tipDiameter: z.number().finite().min(0).max(50).optional(),
  /** Tapered ball: the angle per side (degrees). */
  taperAngle: z.number().finite().min(0.1).max(45).optional(),
  /** Bull nose: the corner radius (mm); absent: counted as a flat end mill. */
  cornerRadius: z.number().finite().min(0).max(25).optional(),
})
export type QuickCutTool = z.output<typeof QuickCutToolSchema>

const common = {
  tool: QuickCutToolSchema,
  /** rpm */
  spindleSpeed: z.number().finite().positive().max(100_000),
  /** mm/min */
  feedRate: z.number().finite().positive().max(100_000),
  plungeRate: z.number().finite().positive().max(100_000),
  /** Safe height above Z0 (mm); absent: `QUICK_CUT_SAFE_Z`. Clamped to the machine's top. */
  safeZ: z.number().finite().min(0).max(300).optional(),
}

export const QuickCutSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('surface'),
    ...common,
    /** Two opposite corners of the rectangle the tool's edge covers. */
    corners: z.tuple([Point, Point]).readonly(),
    depth: Depth,
    stepdown: Depth,
    /** % of the tool Ø. */
    stepover: z.number().finite().min(10).max(90),
    pattern: z.enum(['x', 'y', 'spiral']),
    direction: z.enum(['climb', 'conventional', 'both']),
  }),
  z.object({
    kind: z.literal('drill'),
    ...common,
    at: Point,
    depth: Depth,
    method: z.enum(['peck', 'helix']),
    /** Peck: depth per peck (mm); absent: the tool Ø. */
    peck: Depth.optional(),
    /** R plane above Z0 (mm); absent: `QUICK_CUT_RETRACT`. */
    retract: z.number().finite().min(0).max(50).optional(),
    /** Helix: the hole's Ø (mm). */
    holeDiameter: z.number().finite().positive().max(500).optional(),
    /** Helix: mm per turn; absent: `DEFAULT_PITCH`. */
    pitch: z.number().finite().positive().max(25).optional(),
    direction: z.enum(['climb', 'conventional']).optional(),
  }),
  z.object({
    kind: z.literal('line'),
    ...common,
    from: Point,
    to: Point,
    depth: Depth,
    stepdown: Depth,
    ramp: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('outline'),
    ...common,
    /** Tool-centre paths in work X/Y, cut in order at `depth`; a closed one returns to its start. */
    paths: z
      .array(
        z.object({
          points: z.array(Point).min(2).max(OUTLINE_MAX_POINTS),
          closed: z.boolean(),
        }),
      )
      .min(1)
      .max(OUTLINE_MAX_PATHS),
    /** One pass this deep below the stock top (mm). */
    depth: z.number().finite().min(OUTLINE_DEPTH.min).max(OUTLINE_DEPTH.max),
    /**
     * The stock top's work Z (mm; SO4): Z0 on a lower surface (the spoilboard) puts it at
     * `−zeroLevel`; the cut lands at `top − depth`, the retract and the safe height count from it.
     * Absent: 0 (Z0 on the stock top).
     */
    top: z.number().finite().min(-300).max(300).optional(),
  }),
])
export type QuickCutSpec = z.output<typeof QuickCutSpecSchema>
export type QuickCutSpecInput = z.input<typeof QuickCutSpecSchema>

/** What the program is built against: the live machine when known. */
export interface QuickCutContext {
  /** Generator string for the header (`programGenerator`). */
  readonly generator: string
  /** The connection's machine's `spindle.control`; absent: `gcode`. */
  readonly spindleControl?: 'gcode' | 'manual' | undefined
  /** The machine's reachable top in work Z (mm): `machineTopZ(envelope) − G54 Z`. */
  readonly topZ?: number | undefined
  /** The machine's max rates (mm/min) for the rapids' time; absent: rapids not timed. */
  readonly maxFeedRate?: Vec3 | undefined
  /** The shown setup's stock thickness (mm), for the `throughStock` warning. */
  readonly stockThickness?: number | undefined
  readonly spinUpSeconds?: number | undefined
  /**
   * SO6: the setup's stock map to follow (`outline` only; another kind is refused `outlineOnly`):
   * the program's moves below the safe height follow it, anchored at the work zero X0 Y0 (a quick
   * cut has no touch-off spot), as the run export's (docs/modes/run-surface.md#following-the-map).
   */
  readonly heightMap?: { readonly map: HeightMap; readonly maxRange?: number } | undefined
}

/** One straight or arc move of the path (work coordinates), for the guard and the time. */
export interface QuickCutSegment {
  readonly kind: 'rapid' | 'feed' | 'arc'
  readonly from: Vec3
  readonly to: Vec3
  readonly feed?: number
  /** Arcs: the centre (X, Y) and the turn. */
  readonly center?: readonly [number, number]
  readonly cw?: boolean
}

export interface QuickCutWarning {
  readonly rule: 'safeZClamped' | 'core' | 'throughStock'
  readonly message: string
  readonly params: Readonly<Record<string, number>>
}

export interface QuickCutSummary {
  readonly kind: QuickCutKind
  /** "surface 120 x 80 mm", "hole dia 8 mm, 12 mm deep, helix", "line 40 mm" (mm, the header's). */
  readonly title: string
  /** The tool's reach in work X/Y (its edge), mm. */
  readonly extent: { readonly x: readonly [number, number]; readonly y: readonly [number, number] }
  /** The lowest Z of the tool tip (mm, work Z; below the outline's stock top). */
  readonly bottom: number
  /** The safe height used (mm, work Z), after the clamp. */
  readonly safeZ: number
  /** Depth levels (surface, line), pecks (peck drilling), helix turns (rounded up), paths (outline). */
  readonly passes: number
  /** Outline: the groove's width at the face at the depth (mm, `toolGrooveWidth`). */
  readonly groove?: number
  /** SO6: the stock map followed (its largest |dz|, range and the moves split). */
  readonly surface?: SurfaceSummary
  readonly lines: number
  /** Feeds, rapids (when the max rates are known) and the spin-up dwell. */
  readonly seconds: number
}

export interface QuickCutProgram {
  readonly spec: QuickCutSpec
  /** The posted program (SO6: with the stock map followed when given). */
  readonly program: MachiningProgram
  readonly lines: readonly string[]
  /**
   * The planned path, before a stock map (the guard and the time read it; the map moves Z by at
   * most its follow limit, below the guard's margin, as the run export's check).
   */
  readonly path: readonly QuickCutSegment[]
  readonly summary: QuickCutSummary
  readonly warnings: readonly QuickCutWarning[]
}

const WHERE = 'quickCutProgram'

function refuse(path: (string | number)[], rule: string, message: string): AppResult<never> {
  return fail('input.malformed', message, { where: WHERE, issues: [{ path, rule, message }] })
}

/** Lengths in the header and messages: mm, at most 3 decimals. */
export const mmText = (v: number): string => String(Number(v.toFixed(3)))

/** The levels of a cut `depth` deep in steps of `step`: −step, −2 step, …, −depth. */
export function passLevels(depth: number, step: number): number[] {
  const n = Math.max(1, Math.ceil(depth / step - 1e-9))
  return Array.from({ length: n }, (_, k) => (k === n - 1 ? -depth : -(k + 1) * step))
}

/** `n + 1` values from `a` to `b` evenly, `n` = the fewest steps of at most `step`. */
function spread(a: number, b: number, step: number): number[] {
  const n = Math.ceil((b - a) / step - 1e-9)
  if (n <= 0) return [a]
  return Array.from({ length: n + 1 }, (_, k) => (k === n ? b : a + ((b - a) * k) / n))
}

/**
 * The path as blocks and segments, tracking the position. Each move states its role (DF225 R2,
 * docs/modes/plan-v0.1.md#move-roles); the whole quick cut is operation 0.
 */
class Path {
  readonly blocks: Block[] = []
  readonly segments: QuickCutSegment[] = []
  private pos: Vec3 | undefined

  constructor(readonly clear: number) {}

  get at(): Vec3 | undefined {
    return this.pos
  }

  rapid(to: Vec3, role: RapidRole): void {
    this.blocks.push({ kind: 'rapid', to, role, op: 0 })
    this.push({ kind: 'rapid', to })
  }

  feed(to: Vec3, feed: number, role: FeedRole): void {
    this.blocks.push({ kind: 'feed', to, feed, role, op: 0 })
    this.push({ kind: 'feed', to, feed })
  }

  arc(
    to: Vec3,
    center: readonly [number, number],
    cw: boolean,
    feed: number,
    role: FeedRole,
  ): void {
    const from = this.pos!
    this.blocks.push({
      kind: 'arc',
      to,
      i: center[0] - from[0],
      j: center[1] - from[1],
      cw,
      feed,
      role,
      op: 0,
    })
    this.push({ kind: 'arc', to, feed, center, cw })
  }

  /** Up to the safe height, across, then down to `z` by rapid (never below a level + retract). */
  over(x: number, y: number, z: number): void {
    const p = this.pos
    if (p !== undefined && p[2] < this.clear - 1e-9) this.rapid([p[0], p[1], this.clear], 'retract')
    this.rapid([x, y, this.clear], 'traverse')
    if (z < this.clear - 1e-9) this.rapid([x, y, z], 'approach')
  }

  private push(s: Omit<QuickCutSegment, 'from'>): void {
    const from = this.pos
    this.pos = s.to
    if (from === undefined) return
    if (s.kind !== 'arc' && s.to.every((v, i) => Math.abs(v - from[i]!) < 1e-12)) return
    this.segments.push({ ...s, from })
  }
}

interface Built {
  readonly title: string
  readonly extent: QuickCutSummary['extent']
  readonly passes: number
  readonly warnings: QuickCutWarning[]
  readonly groove?: number
}

/**
 * The groove's width at the face a tool cuts `depth` deep (mm): `grooveWidth` of the line cutter
 * (V-bit `dt + 2d·tan(α/2)`, ball `2√(d(D − d))`, flat `D`, tapered ball), a bull nose its flat
 * plus the corner's chord `D − 2r + 2√(d(2r − d))` (absent `r`: `D`). A drill cuts no groove
 * (`notEndMill`); a V-bit needs its angle, a tapered ball its ball Ø and taper (`toolShape`).
 */
export function toolGrooveWidth(tool: QuickCutTool, depth: number): AppResult<number> {
  const D = tool.diameter
  const shape = (what: string) =>
    refuse(['tool'], 'toolShape', `the tool's ${what} is needed for the groove's width`)
  switch (tool.type ?? 'flatEndMill') {
    case 'drill':
      return refuse(
        ['tool', 'type'],
        'notEndMill',
        'a drill cannot cut sideways: use an end mill or a V-bit',
      )
    case 'flatEndMill':
      return Ok(grooveWidth({ kind: 'flat', diameter: D }, depth))
    case 'ballEndMill':
      return Ok(grooveWidth({ kind: 'ball', diameter: D }, depth))
    case 'bullNoseEndMill': {
      const r = Math.min(tool.cornerRadius ?? 0, D / 2)
      if (r <= 0 || depth >= r) return Ok(D)
      return Ok(D - 2 * r + 2 * Math.sqrt(depth * (2 * r - depth)))
    }
    case 'chamferMill':
      if (tool.angle === undefined) return shape('angle')
      return Ok(
        grooveWidth(
          { kind: 'vBit', diameter: D, angle: tool.angle, tipDiameter: tool.tipDiameter ?? 0 },
          depth,
        ),
      )
    case 'taperedBallEndMill':
      if (tool.tipDiameter === undefined || tool.taperAngle === undefined)
        return shape('ball Ø and taper angle')
      return Ok(
        grooveWidth(
          {
            kind: 'taperedBall',
            diameter: D,
            tipDiameter: tool.tipDiameter,
            taperAngle: tool.taperAngle,
          },
          depth,
        ),
      )
  }
}

const TOOL_WORD: Record<NonNullable<QuickCutTool['type']>, string> = {
  flatEndMill: 'end mill',
  bullNoseEndMill: 'end mill',
  ballEndMill: 'end mill',
  drill: 'drill',
  chamferMill: 'V-bit',
  taperedBallEndMill: 'tapered ball',
}

/**
 * The quick cut's program: validated, generated and posted. Refusals are `input.malformed` with
 * one issue (path, rule, message); warnings come with the program.
 */
export function quickCutProgram(
  input: QuickCutSpecInput,
  ctx: QuickCutContext,
): AppResult<QuickCutProgram> {
  const parsed = QuickCutSpecSchema.safeParse(input)
  if (!parsed.success) {
    const issues: Issue[] = parsed.error.issues.map((i) => ({
      path: i.path.map((p) => (typeof p === 'number' ? p : String(p))),
      rule: 'range',
      message: i.message,
    }))
    return fail('input.malformed', `${issues.length} invalid quick cut value(s)`, {
      where: WHERE,
      issues,
    })
  }
  const spec = parsed.data
  const tool = spec.tool
  if (tool.fluteLength !== undefined && spec.depth > tool.fluteLength + 1e-9)
    return refuse(
      ['depth'],
      'fluteLength',
      `${mmText(spec.depth)} mm is deeper than the tool's flutes (${mmText(tool.fluteLength)} mm)`,
    )
  if (
    spec.kind !== 'outline' &&
    tool.type !== undefined &&
    OUTLINE_ONLY_TOOL_TYPES.includes(tool.type)
  )
    return refuse(
      ['tool', 'type'],
      'toolType',
      'a V-bit or tapered ball only scratches an outline: use an end mill or a drill',
    )
  const warnings: QuickCutWarning[] = []
  // the surface the heights count from: Z0, or the outline's stock top (SO4)
  const base = spec.kind === 'outline' ? (spec.top ?? 0) : 0
  const wanted = base + (spec.safeZ ?? QUICK_CUT_SAFE_Z)
  let clear = wanted
  if (ctx.topZ !== undefined && ctx.topZ < wanted) {
    if (ctx.topZ < base + MIN_CLEARANCE - 1e-9)
      return refuse(
        ['safeZ'],
        'noClearance',
        `the spindle cannot rise ${MIN_CLEARANCE} mm above Z0 here (its top is Z ${mmText(ctx.topZ)}): raise the Z zero or shorten the tool`,
      )
    clear = ctx.topZ
    warnings.push({
      rule: 'safeZClamped',
      message: `Safe Z lowered to ${mmText(clear)} mm: the machine's top`,
      params: { safeZ: clear, wanted },
    })
  }
  if (clear < base + MIN_CLEARANCE - 1e-9)
    return refuse(['safeZ'], 'noClearance', `the safe height must be at least ${MIN_CLEARANCE} mm`)
  const path = new Path(clear)
  path.blocks.push({
    kind: 'toolChange',
    number: 1,
    tool: {
      name: tool.name ?? `${mmText(tool.diameter)} mm ${TOOL_WORD[tool.type ?? 'flatEndMill']}`,
      diameter: tool.diameter,
      type: tool.type ?? 'flatEndMill',
      ...(tool.type === 'taperedBallEndMill' &&
      tool.tipDiameter !== undefined &&
      tool.taperAngle !== undefined
        ? { tipDiameter: tool.tipDiameter, taperAngle: tool.taperAngle }
        : {}),
    },
  })
  path.blocks.push({ kind: 'spindle', rpm: spec.spindleSpeed })
  const built =
    spec.kind === 'surface'
      ? surface(spec, path)
      : spec.kind === 'drill'
        ? drill(spec, path)
        : spec.kind === 'line'
          ? line(spec, path)
          : outline(spec, path)
  if (built.isErr()) return built
  const b = built.unwrap()
  warnings.push(...b.warnings)
  const at = path.at
  if (at !== undefined && at[2] < clear - 1e-9) path.rapid([at[0], at[1], clear], 'retract')
  if (ctx.stockThickness !== undefined && spec.depth > ctx.stockThickness + 1e-9)
    warnings.push({
      rule: 'throughStock',
      message: `Cuts ${mmText(spec.depth - ctx.stockThickness)} mm into the spoilboard (stock ${mmText(ctx.stockThickness)} mm)`,
      params: { into: spec.depth - ctx.stockThickness, stock: ctx.stockThickness },
    })
  const planned: MachiningProgram = {
    name: `Quick cut: ${b.title}`,
    setupName: 'Run mode quick cut',
    units: 'mm',
    spindleControl: ctx.spindleControl ?? 'gcode',
    clearanceZ: clear,
    blocks: path.blocks,
  }
  // SO6: the stock map, between the blocks and the post (the run export's order)
  let program = planned
  let mapped: SurfaceSummary | undefined
  if (ctx.heightMap !== undefined) {
    if (spec.kind !== 'outline') {
      const message = 'Only a scratch outline follows the surface map.'
      return fail('run.surfaceMap', message, {
        where: WHERE,
        issues: [{ path: ['surfaceMap'], rule: 'outlineOnly', message }],
      })
    }
    const followed = applyHeightMap(
      planned,
      ctx.heightMap.map,
      ctx.heightMap.maxRange === undefined ? {} : { maxRange: ctx.heightMap.maxRange },
    )
    if (followed.isErr()) return followed
    program = followed.unwrap().program
    mapped = followed.unwrap().surface
  }
  const posted = postGrblLines(program, {
    generator: ctx.generator,
    firstToolLoaded: true,
    ...(ctx.spinUpSeconds === undefined ? {} : { spinUpSeconds: ctx.spinUpSeconds }),
  })
  if (posted.isErr()) return posted
  const lines = posted.unwrap()
  if (lines.length > MAX_LINES) return tooLong()
  const dwell =
    (ctx.spindleControl ?? 'gcode') === 'gcode' ? (ctx.spinUpSeconds ?? DEFAULT_SPIN_UP_SECONDS) : 0
  return Ok({
    spec,
    program,
    lines,
    path: path.segments,
    warnings,
    summary: {
      kind: spec.kind,
      title: b.title,
      extent: b.extent,
      bottom: base - spec.depth,
      safeZ: clear,
      passes: b.passes,
      ...(b.groove === undefined ? {} : { groove: b.groove }),
      ...(mapped === undefined ? {} : { surface: mapped }),
      lines: lines.length,
      seconds: pathSeconds(path.segments, ctx.maxFeedRate) + dwell,
    },
  })
}

const tooLong = () =>
  refuse(
    ['stepover'],
    'tooLong',
    `the program would exceed ${MAX_LINES} lines: a larger stepover or stepdown, or a smaller area`,
  )

// ── Surface ─────────────────────────────────────────────────────────────────────────────

function surface(spec: Extract<QuickCutSpec, { kind: 'surface' }>, path: Path): AppResult<Built> {
  const r = spec.tool.diameter / 2
  const [[ax, ay], [bx, by]] = spec.corners
  const x0 = Math.min(ax, bx)
  const x1 = Math.max(ax, bx)
  const y0 = Math.min(ay, by)
  const y1 = Math.max(ay, by)
  const tooNarrow = (axis: 'x' | 'y', size: number) =>
    refuse(
      ['corners'],
      'tooNarrow',
      `the area is ${mmText(size)} mm along ${axis.toUpperCase()}, narrower than the tool (${mmText(spec.tool.diameter)} mm)`,
    )
  if (x1 - x0 < 2 * r - 1e-9) return tooNarrow('x', x1 - x0)
  if (y1 - y0 < 2 * r - 1e-9) return tooNarrow('y', y1 - y0)
  // the centre path: the rectangle inset by the radius (the edge covers the rectangle)
  const ix: [number, number] = [x0 + r, Math.max(x0 + r, x1 - r)]
  const iy: [number, number] = [y0 + r, Math.max(y0 + r, y1 - r)]
  const step = (spec.stepover / 100) * spec.tool.diameter
  const levels = passLevels(spec.depth, spec.stepdown)
  const rows = Math.ceil(
    (spec.pattern === 'x'
      ? iy[1] - iy[0]
      : spec.pattern === 'y'
        ? ix[1] - ix[0]
        : Math.min(ix[1] - ix[0], iy[1] - iy[0])) / step,
  )
  if ((rows + 1) * levels.length * 4 > MAX_LINES) return tooLong()
  const f = spec.feedRate
  const p = spec.plungeRate
  let top = 0
  for (const z of levels) {
    const above = Math.min(top + QUICK_CUT_RETRACT, path.clear)
    if (spec.pattern === 'spiral') spiralLevel(path, ix, iy, step, z, above, spec.direction, f, p)
    else rasterLevel(path, spec.pattern, ix, iy, step, z, above, spec.direction, f, p)
    top = z
  }
  return Ok({
    title: `surface ${mmText(x1 - x0)} x ${mmText(y1 - y0)} mm`,
    extent: { x: [x0, x1], y: [y0, y1] },
    passes: levels.length,
    warnings: [],
  })
}

/**
 * One level of a raster: rows along `axis` (X: rows at Y values stepping +Y; Y: columns at X
 * values stepping +X). Climb keeps the uncut side on the cutter's right (M3): X rows go −X, Y
 * columns +Y; conventional the other way; both: zigzag.
 */
function rasterLevel(
  path: Path,
  axis: 'x' | 'y',
  ix: readonly [number, number],
  iy: readonly [number, number],
  step: number,
  z: number,
  above: number,
  direction: 'climb' | 'conventional' | 'both',
  f: number,
  p: number,
): void {
  const along = axis === 'x' ? ix : iy
  const across = spread(...(axis === 'x' ? iy : ix), step)
  const at = (u: number, v: number): Vec3 => (axis === 'x' ? [u, v, z] : [v, u, z])
  // climb: X rows run −X (from the high end), Y columns +Y (from the low end)
  const climbForward = axis === 'y'
  const forward = direction === 'conventional' ? !climbForward : climbForward
  across.forEach((v, k) => {
    const fwd = direction === 'both' ? k % 2 === 0 : forward
    const [s, e] = fwd ? [along[0], along[1]] : [along[1], along[0]]
    if (k === 0) {
      const start = at(s, v)
      path.over(start[0], start[1], above)
      path.feed(start, p, 'plunge')
    } else if (direction === 'both') {
      path.feed(at(s, v), f, 'link')
    } else {
      // one way: back above the uncut material, then down at the plunge rate
      const here = path.at!
      path.rapid([here[0], here[1], above], 'retract')
      const start = at(s, v)
      path.rapid([start[0], start[1], above], 'traverse')
      path.feed(start, p, 'plunge')
    }
    path.feed(at(e, v), f, 'cut')
  })
}

/**
 * One level of a rectangular spiral, outside in: loops inset by an even step of at most
 * `step`, each closed, clockwise for climb (the uncut centre on the cutter's right), then the
 * centre line.
 */
function spiralLevel(
  path: Path,
  ix: readonly [number, number],
  iy: readonly [number, number],
  step: number,
  z: number,
  above: number,
  direction: 'climb' | 'conventional' | 'both',
  f: number,
  p: number,
): void {
  const w = ix[1] - ix[0]
  const h = iy[1] - iy[0]
  const m = Math.min(w, h) / 2
  const n = m <= 1e-9 ? 0 : Math.ceil(m / step - 1e-9)
  const s = n === 0 ? 0 : m / n
  const cw = direction !== 'conventional'
  path.over(ix[0], iy[0], above)
  path.feed([ix[0], iy[0], z], p, 'plunge')
  for (let k = 0; k < n; k++) {
    const a0 = ix[0] + k * s
    const a1 = ix[1] - k * s
    const b0 = iy[0] + k * s
    const b1 = iy[1] - k * s
    if (k > 0) path.feed([a0, b0, z], f, 'link')
    const corners: [number, number][] = cw
      ? [
          [a0, b1],
          [a1, b1],
          [a1, b0],
          [a0, b0],
        ]
      : [
          [a1, b0],
          [a1, b1],
          [a0, b1],
          [a0, b0],
        ]
    for (const [x, y] of corners) path.feed([x, y, z], f, 'cut')
  }
  // the centre: a line along the longer side (a point when square)
  const a0 = ix[0] + m
  const a1 = ix[1] - m
  const b0 = iy[0] + m
  const b1 = iy[1] - m
  if (n > 0) path.feed([a0, b0, z], f, 'link')
  if (a1 - a0 > 1e-9 || b1 - b0 > 1e-9) path.feed([a1, b1, z], f, 'cut')
}

// ── Drill ───────────────────────────────────────────────────────────────────────────────

function drill(spec: Extract<QuickCutSpec, { kind: 'drill' }>, path: Path): AppResult<Built> {
  const [x, y] = spec.at
  const D = spec.tool.diameter
  const R = Math.min(spec.retract ?? QUICK_CUT_RETRACT, path.clear)
  if (spec.method === 'peck') {
    const peck = Math.min(spec.peck ?? D, spec.depth)
    const levels = passLevels(spec.depth, peck)
    if (levels.length * 3 > MAX_LINES) return tooLong()
    path.over(x, y, R)
    let last = 0
    levels.forEach((z, k) => {
      if (k > 0) {
        path.rapid([x, y, R], 'drill')
        path.rapid([x, y, Math.min(R, last + PECK_CLEARANCE)], 'drill')
      }
      path.feed([x, y, z], spec.plungeRate, 'drill')
      last = z
    })
    return Ok({
      title: `hole dia ${mmText(D)} mm, ${mmText(spec.depth)} mm deep, peck`,
      extent: { x: [x - D / 2, x + D / 2], y: [y - D / 2, y + D / 2] },
      passes: levels.length,
      warnings: [],
    })
  }
  if (spec.tool.type === 'drill')
    return refuse(['tool', 'type'], 'notEndMill', 'helical boring needs an end mill, not a drill')
  const H = spec.holeDiameter
  if (H === undefined || H < D + MIN_HELIX_EXCESS - 1e-9)
    return refuse(
      ['holeDiameter'],
      'holeTooSmall',
      `the hole must be at least ${mmText(D + MIN_HELIX_EXCESS)} mm (the tool Ø + ${MIN_HELIX_EXCESS} mm)`,
    )
  const pitch = spec.pitch ?? DEFAULT_PITCH
  if (pitch > D / 2 + 1e-9)
    return refuse(
      ['pitch'],
      'pitch',
      `the pitch must be at most half the tool Ø (${mmText(D / 2)} mm)`,
    )
  const rh = (H - D) / 2
  const halves = Math.ceil(spec.depth / (pitch / 2) - 1e-9)
  if (halves * 2 > MAX_LINES) return tooLong()
  const dz = spec.depth / halves
  // the feed at the cutting edge is the feed rate: the centre goes slower on an inside arc
  const edge = (spec.feedRate * rh) / (rh + D / 2)
  const fh = Math.max(edge, Math.min(spec.feedRate, spec.plungeRate))
  // climb in a hole: counter-clockwise (the wall on the cutter's right, M3)
  const cw = spec.direction === 'conventional'
  const c: [number, number] = [x, y]
  const pt = (k: number, z: number): Vec3 => [k % 2 === 0 ? x + rh : x - rh, y, z]
  path.over(x, y, R)
  path.feed(pt(0, R), spec.feedRate, 'leadIn')
  path.feed(pt(0, 0), spec.plungeRate, 'approach')
  for (let k = 1; k <= halves; k++)
    path.arc(pt(k, k === halves ? -spec.depth : -k * dz), c, cw, fh, 'ramp')
  // one full circle at the depth: a flat floor
  path.arc(pt(halves + 1, -spec.depth), c, cw, fh, 'cut')
  path.arc(pt(halves + 2, -spec.depth), c, cw, fh, 'cut')
  path.feed([x, y, -spec.depth], fh, 'leadOut')
  const warnings: QuickCutWarning[] =
    H > 2 * D + 1e-9
      ? [
          {
            rule: 'core',
            message: `The hole is more than twice the tool Ø: a core of dia ${mmText(H - 2 * D)} mm stays (it may break free)`,
            params: { core: H - 2 * D },
          },
        ]
      : []
  return Ok({
    title: `hole dia ${mmText(H)} mm, ${mmText(spec.depth)} mm deep, helix`,
    extent: { x: [x - H / 2, x + H / 2], y: [y - H / 2, y + H / 2] },
    passes: Math.ceil(halves / 2),
    warnings,
  })
}

// ── Line ────────────────────────────────────────────────────────────────────────────────

function line(spec: Extract<QuickCutSpec, { kind: 'line' }>, path: Path): AppResult<Built> {
  const [ax, ay] = spec.from
  const [bx, by] = spec.to
  const len = Math.hypot(bx - ax, by - ay)
  const D = spec.tool.diameter
  if (len < 0.001) return refuse(['to'], 'zeroLength', 'A and B are the same point')
  const ramp = spec.ramp === true
  if (ramp && len < D - 1e-9)
    return refuse(
      ['ramp'],
      'tooShortToRamp',
      `the line is shorter than the tool Ø (${mmText(D)} mm): plunge instead of ramping`,
    )
  const levels = passLevels(spec.depth, spec.stepdown)
  if (levels.length * 3 > MAX_LINES) return tooLong()
  const ends: [readonly [number, number], readonly [number, number]] = [spec.from, spec.to]
  const R = Math.min(QUICK_CUT_RETRACT, path.clear)
  path.over(ax, ay, R)
  let at = 0
  if (!ramp)
    for (const z of levels) {
      const p = ends[at]!
      const q = ends[1 - at]!
      path.feed([p[0], p[1], z], spec.plungeRate, 'plunge')
      path.feed([q[0], q[1], z], spec.feedRate, 'cut')
      at = 1 - at
    }
  else {
    path.feed([ax, ay, 0], spec.plungeRate, 'approach')
    let top = 0
    for (const z of levels) {
      const q = ends[1 - at]!
      const slope = (top - z) / len
      const feed = slope > RAMP_SLOPE + 1e-12 ? spec.plungeRate : spec.feedRate
      path.feed([q[0], q[1], z], feed, 'ramp')
      at = 1 - at
      top = z
    }
    // the last ramp's slope: one flat pass back at the depth
    const q = ends[1 - at]!
    path.feed([q[0], q[1], -spec.depth], spec.feedRate, 'cut')
  }
  const r = D / 2
  return Ok({
    title: `line ${mmText(len)} mm`,
    extent: {
      x: [Math.min(ax, bx) - r, Math.max(ax, bx) + r],
      y: [Math.min(ay, by) - r, Math.max(ay, by) + r],
    },
    passes: levels.length,
    warnings: [],
  })
}

// ── Outline ─────────────────────────────────────────────────────────────────────────────

/** Points of an outline path closer than this (mm) are one. */
const POINT_EPS = 1e-6

/**
 * The scratch (SO2): each path from its first point, one pass at the depth: a rapid at the safe
 * height to above it, down to the retract level, a plunge at the plunge rate, feeds along it (a
 * closed path back to its start); the next path up to the safe height, over and down again.
 */
function outline(spec: Extract<QuickCutSpec, { kind: 'outline' }>, path: Path): AppResult<Built> {
  const groove = toolGrooveWidth(spec.tool, spec.depth)
  if (groove.isErr()) return groove
  const paths = spec.paths.map((p) => ({
    closed: p.closed,
    points: p.points.filter(
      (q, i, all) =>
        i === 0 || Math.hypot(q[0] - all[i - 1]![0], q[1] - all[i - 1]![1]) > POINT_EPS,
    ),
  }))
  const empty = paths.findIndex((p) => p.points.length < 2)
  if (empty >= 0) return refuse(['paths', empty], 'zeroLength', `path ${empty + 1} has no length`)
  if (paths.reduce((n, p) => n + p.points.length + 4, 0) > MAX_LINES) return tooLong()
  const top = spec.top ?? 0
  const R = Math.min(top + QUICK_CUT_RETRACT, path.clear)
  const z = top - spec.depth
  for (const p of paths) {
    const [x0, y0] = p.points[0]!
    path.over(x0, y0, R)
    path.feed([x0, y0, z], spec.plungeRate, 'plunge')
    for (const [x, y] of p.points.slice(1)) path.feed([x, y, z], spec.feedRate, 'cut')
    if (p.closed) path.feed([x0, y0, z], spec.feedRate, 'cut')
  }
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const p of paths)
    for (const [x, y] of p.points) {
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x)
      y1 = Math.max(y1, y)
    }
  const r = spec.tool.diameter / 2
  return Ok({
    title: `outline ${mmText(x1 - x0)} x ${mmText(y1 - y0)} mm, ${mmText(spec.depth)} mm deep`,
    extent: { x: [x0 - r, x1 + r], y: [y0 - r, y1 + r] },
    passes: paths.length,
    warnings: [],
    groove: groove.unwrap(),
  })
}

// ── Time and guard ──────────────────────────────────────────────────────────────────────

/** The arc's signed sweep (rad, counter-clockwise > 0); equal ends are a full turn. */
function sweepOf(s: QuickCutSegment): number {
  const c = s.center!
  const a0 = Math.atan2(s.from[1] - c[1], s.from[0] - c[0])
  const a1 = Math.atan2(s.to[1] - c[1], s.to[0] - c[0])
  let d = a1 - a0
  if (s.cw === true) {
    while (d >= -1e-12) d -= 2 * Math.PI
  } else {
    while (d <= 1e-12) d += 2 * Math.PI
  }
  return d
}

/** The time of the path (s): feeds at their rate, rapids at the max rates when known. */
export function pathSeconds(path: readonly QuickCutSegment[], maxFeedRate?: Vec3): number {
  let t = 0
  for (const s of path) {
    if (s.kind === 'rapid') {
      if (maxFeedRate === undefined) continue
      t += Math.max(...[0, 1, 2].map((i) => Math.abs(s.to[i]! - s.from[i]!) / maxFeedRate[i]!)) * 60
      continue
    }
    const len =
      s.kind === 'arc'
        ? Math.hypot(
            Math.hypot(s.from[0] - s.center![0], s.from[1] - s.center![1]) * Math.abs(sweepOf(s)),
            s.to[2] - s.from[2],
          )
        : Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1], s.to[2] - s.from[2])
    t += (len / s.feed!) * 60
  }
  return t
}

/** The path as straight pieces: arcs as chords within `GUARD_CHORD`. */
export function pathPieces(path: readonly QuickCutSegment[]): { from: Vec3; to: Vec3 }[] {
  const out: { from: Vec3; to: Vec3 }[] = []
  for (const s of path) {
    if (s.kind !== 'arc') {
      out.push({ from: s.from, to: s.to })
      continue
    }
    const c = s.center!
    const r = Math.hypot(s.from[0] - c[0], s.from[1] - c[1])
    const total = sweepOf(s)
    const per = r <= GUARD_CHORD ? Math.PI : 2 * Math.acos(1 - GUARD_CHORD / r)
    const n = Math.max(1, Math.ceil(Math.abs(total) / per))
    const a0 = Math.atan2(s.from[1] - c[1], s.from[0] - c[0])
    let prev = s.from
    for (let k = 1; k <= n; k++) {
      const a = a0 + (total * k) / n
      const to: Vec3 =
        k === n
          ? s.to
          : [
              c[0] + r * Math.cos(a),
              c[1] + r * Math.sin(a),
              s.from[2] + ((s.to[2] - s.from[2]) * k) / n,
            ]
      out.push({ from: prev, to })
      prev = to
    }
  }
  return out
}

export interface QuickCutContact extends JogContact {
  /** The work point where the contact begins (work coordinates). */
  readonly work: Vec3
}

/**
 * The workholding guard on the quick cut's path (run-workholding.md § The guard): each straight
 * piece through `jogGuard` with the setup's items, in the setup frame (`offset` = setup frame −
 * work coordinates). The first contact, or undefined when the path is clear.
 */
export function quickCutGuard(
  path: readonly QuickCutSegment[],
  guard: Omit<JogGuardInput, 'from' | 'to'>,
  offset: Vec3,
): QuickCutContact | undefined {
  const toSetup = (p: Vec3): Vec3 => [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]]
  for (const piece of pathPieces(path)) {
    const r = jogGuard({ ...guard, from: toSetup(piece.from), to: toSetup(piece.to) })
    if (r.contact !== undefined) {
      const at = r.contact.at
      return {
        ...r.contact,
        work: [at[0] - offset[0], at[1] - offset[1], at[2] - offset[2]],
      }
    }
  }
  return undefined
}
