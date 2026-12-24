/**
 * PW14 decorative passes (`texture`, `raster`, `crosshatch`; PW15 `spiral`, `radial`, `perlee`,
 * `flute`): their defaults (resolved on
 * evaluation, never stored), the tool rules and the checks of their params. A decorative pass is
 * machined as a plan operation of its own in the machining view (`<op>_<type>`, passes/roughing.ts
 * `machiningDTO`), with its own tool; its generator is `toolpath/decorative.ts`.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14,
 * docs/plans/proposal-plan-workbench.md#implementation-pw15
 */
import type { LibraryItem } from '../../library/library-item'
import { Tool } from '../../library/tool'
import { Quantity } from '../../quantity/quantity'
import {
  contactRadius,
  seedOf,
  type DecorPattern,
  type DecorStrategy,
} from '../../toolpath/decorative'
import type { ToolpathTool, ToolpathToolType } from '../../toolpath/model'
import type { StrategyDTO } from '../plan.dto'
import { brushStrategyView, resolveBrush } from './brush'
import type { DecorType } from './model'
import { SLOPE_LEAVE, SLOPE_SCALLOP, SLOPE_TOOLS, slopeIssues } from './slope'

/**
 * The tool types each decorative type takes (proposal § Decorative finishes): a ball (a core box
 * bit is modelled as one) or a tapered ball for all; a bull nose for a raster; a V-bit for a
 * crosshatch. A flat end mill is refused: it leaves square steps, not a finish. PW15: a spiral,
 * a radial and fluting a ball, a tapered ball or a V-bit; perlée (spot facing) a flat end mill
 * first, also a bull nose, a ball or a V-bit (an engraving tool's rings).
 */
export const DECOR_TOOLS: Readonly<Record<DecorType, readonly ToolpathToolType[]>> = {
  texture: ['ballEndMill', 'taperedBallEndMill'],
  raster: ['ballEndMill', 'taperedBallEndMill', 'bullNoseEndMill'],
  crosshatch: ['ballEndMill', 'taperedBallEndMill', 'chamferMill'],
  spiral: ['ballEndMill', 'taperedBallEndMill', 'chamferMill'],
  radial: ['ballEndMill', 'taperedBallEndMill', 'chamferMill'],
  perlee: ['flatEndMill', 'bullNoseEndMill', 'ballEndMill', 'chamferMill'],
  flute: ['ballEndMill', 'chamferMill', 'taperedBallEndMill'],
  // DF1360: a brush alone (passes/brush.ts)
  brush: ['brush'],
  // DF280: the slope finish (passes/slope.ts)
  slope: SLOPE_TOOLS,
}

/**
 * The default max depth (mm): a texture 0.5, a crosshatch and a radial 0.4, a raster and a spiral
 * 0.3, perlée 0.1 (engine turning is barely below the surface), fluting 1.
 */
export const decorDepthDefault = (type: DecorType): number =>
  ({
    texture: 0.5,
    raster: 0.3,
    crosshatch: 0.4,
    spiral: 0.3,
    radial: 0.4,
    perlee: 0.1,
    flute: 1,
    brush: 0,
    slope: 0,
  })[type]

/** PW15: fluting's default pitch and ramp, × the flute's width at its depth. */
export const FLUTE_PITCH = 1.5
export const FLUTE_RAMP = 3
/** PW15: perlée's default spot Ø with a flat end mill, × the tool Ø (its pitch half the spot). */
export const PERLEE_SPOT = 2
/**
 * PW15b: perlée's default spot Ø with another tool (a ball, a bull nose, a V-bit), × its contact
 * radius ρ at the max depth (at least half the tool Ø): the tool goes down at the spot's centre,
 * swirls out once and rounds its rim (orbit ρ), so each spot reads as one clean dimple with its
 * ring of marks, not a stack of swirl grooves.
 */
export const PERLEE_SPOT_ROUND = 4

/**
 * DF1359: touch spots: depth (mm), pitch (× the spot) and dwell (s), with their limits.
 * Doc: docs/modes/surface-finish.md#touch-spots
 */
export const TOUCH_DEPTH = 0.02
const TOUCH_DEPTHS = [0.005, 0.05] as const
const TOUCH_PITCH = 0.5
const TOUCH_PITCH_LEAST = 0.3
export const TOUCH_DWELL = 0.3
/** The tools whose end is flat, so that a touch leaves a mark as wide as it. */
const TOUCH_TOOLS: readonly ToolpathToolType[] = ['flatEndMill', 'bullNoseEndMill']
/** The least dish of an end mill's end (°): deeper than it, the uncut centre meets the metal. */
const DISH_LEAST = 1

/** PW15b: perlée's default spot Ø (mm) for `tool` at `depthMax`. */
export function perleeSpot(tool: ToolpathTool, depthMax: number): number {
  return tool.type === 'flatEndMill'
    ? PERLEE_SPOT * tool.diameter
    : Math.max(PERLEE_SPOT_ROUND * contactRadius(tool, depthMax), tool.diameter / 2)
}

/**
 * PW14b: a texture's default shape from the tool's contact radius ρ at the max depth (the half
 * width of the deepest scoop): rows 1.3 ρ apart, scoops 5 ρ long (2.5 × their width) overlapping
 * 40 %, laid like bricks: the scoops cover the floor (no flat spot left at the default min depth).
 */
export const TEXTURE_PITCH = 1.3
export const TEXTURE_LENGTH = 5

const mm = (dto: StrategyDTO['depthMax'] | StrategyDTO['angle']): number | undefined =>
  dto === undefined
    ? undefined
    : Quantity.fromDTO(dto)
        .ok()
        .mapOr<number | undefined>(undefined, (q) => q.canonical)

/**
 * A decorative pass's resolved params from its stored ones: `passId` (the stored pass's id)
 * seeds it unless a seed is set. The pitch: the one entered, else (raster, crosshatch) the stepover
 * of the scallop entered or of half (a crosshatch: 80 % of) the max depth, (texture)
 * `TEXTURE_PITCH` × the contact radius at the max depth; never under 0.05 mm.
 */
export function resolveDecor(
  type: DecorType,
  s: StrategyDTO,
  tool: ToolpathTool,
  passId: string,
): DecorStrategy & { readonly boundaryOffset: number } {
  if (type === 'brush') return resolveBrush(s, tool)
  // DF280: the slope finish's own params (its spacing follows in the generator)
  if (type === 'slope')
    return {
      pattern: 'slope',
      depthMax: 0,
      depthMin: 1,
      pitch: 0,
      angle: mm(s.angle) ?? 0,
      scallop: mm(s.scallop) ?? SLOPE_SCALLOP,
      stockAxial: mm(s.stockAxial) ?? SLOPE_LEAVE,
      // DF891: the pass margin, as stored (absent: none)
      ...(s.margin === undefined ? {} : { margin: mm(s.margin) ?? 0 }),
      ...(s.marginSides === undefined ? {} : { marginSides: s.marginSides }),
      seed: 0,
      boundaryOffset: 0,
    }
  const touch = type === 'perlee' && s.spotMotion === 'touch'
  const depthMax = mm(s.depthMax) ?? (touch ? TOUCH_DEPTH : decorDepthDefault(type))
  const waves = type === 'spiral' ? (s.waves ?? 0) : undefined
  // PW15: a spiral with waves swings between half and the whole max depth unless set
  const depthMin =
    (s.depthMin ?? (type === 'texture' ? 60 : waves !== undefined && waves > 0 ? 50 : 100)) / 100
  // a crosshatch's and a radial's rows nearly apart (tall cusps: crisp diamonds, distinct rays at
  // the rim), a raster's and a spiral's half-way
  const scallop =
    mm(s.scallop) ?? depthMax * (type === 'crosshatch' || type === 'radial' ? 0.8 : 0.5)
  const rho = contactRadius(tool, depthMax)
  const spot = touch
    ? 2 * rho
    : type === 'perlee'
      ? (mm(s.spot) ?? perleeSpot(tool, depthMax))
      : undefined
  const pitch =
    mm(s.pitch) ??
    Math.max(
      0.05,
      type === 'texture'
        ? TEXTURE_PITCH * rho
        : type === 'perlee'
          ? spot! * (touch ? TOUCH_PITCH : 0.5)
          : type === 'flute'
            ? FLUTE_PITCH * 2 * rho
            : 2 * contactRadius(tool, Math.min(scallop, depthMax)),
    )
  const angle = mm(s.angle) ?? (type === 'crosshatch' ? 45 : 0)
  const pattern: DecorPattern = type
  return {
    pattern,
    depthMax,
    depthMin,
    pitch,
    angle,
    ...(type === 'crosshatch' ? { angle2: mm(s.angle2) ?? angle + 90 } : {}),
    ...(type === 'texture'
      ? {
          strokeLength: mm(s.strokeLength) ?? Math.max(0.1, TEXTURE_LENGTH * rho),
          strokeMin: (s.strokeMin ?? 70) / 100,
          overlap: (s.overlap ?? 40) / 100,
          variation: (s.variation ?? 30) / 100,
        }
      : {}),
    ...(type === 'spiral' || type === 'radial'
      ? { centreX: mm(s.centreX) ?? 0, centreY: mm(s.centreY) ?? 0 }
      : {}),
    ...(waves === undefined ? {} : { waves }),
    ...(type === 'radial' ? { hub: mm(s.hub) ?? 0 } : {}),
    ...(spot === undefined ? {} : { spot }),
    ...(touch ? { spotMotion: 'touch' as const, dwell: s.dwell ?? TOUCH_DWELL } : {}),
    ...(type === 'flute' ? { ramp: mm(s.ramp) ?? FLUTE_RAMP * 2 * rho } : {}),
    seed: s.seed ?? seedOf(passId),
    boundaryOffset: mm(s.boundaryOffset) ?? 0,
  }
}

/** A finding of a decorative pass's params: its field, rule, message and severity. */
export interface DecorIssue {
  readonly field: string
  readonly rule: string
  readonly message: string
  readonly severity: 'error' | 'warning' | 'info'
  readonly params: Readonly<Record<string, string | number>>
}

const fmt = (n: number) => +n.toFixed(3)

/**
 * The checks of a decorative pass (rules `decorTool`, `decorDepth`, `decorThrough`, `decorPitch`,
 * `decorGap`): a tool type it doesn't take (error, with the types it does); a max depth over the
 * tool's flute length (error) or, for a ball, its radius (warning: the cut gets vertical sides);
 * a max depth reaching through the material under the surface (error: never below the part, a
 * 0.5 mm skin kept); a pitch under 2 % of the tool Ø (error: an endless toolpath) or rows that
 * don't meet at the min depth (warning: flat bands between them). DF1359: touch spots besides:
 * `touchIssues`.
 */
export function decorIssues(
  type: DecorType,
  r: DecorStrategy,
  tool: ToolpathTool,
  below: number | undefined,
  /** DF280: the slope's angle (degrees), for the slope finish. */
  slopeAngle?: number,
): DecorIssue[] {
  if (type === 'slope') return slopeIssues(r, tool, slopeAngle)
  const out: DecorIssue[] = []
  const touch = r.spotMotion === 'touch'
  const allowed = touch ? TOUCH_TOOLS : DECOR_TOOLS[type]
  if (!allowed.includes(tool.type))
    out.push({
      field: 'tool',
      rule: 'decorTool',
      severity: 'error',
      message:
        tool.type === 'flatEndMill' && type !== 'brush'
          ? `a flat end mill leaves square steps: a ${NAME[type]} takes ${allowed.map(word).join(', ')}`
          : `a ${NAME[type]} takes ${allowed.map(word).join(', ')}`,
      params: { toolType: tool.type, allowed: allowed.join(',') },
    })
  // DF1360: the rest are the brush's own (`brushIssues`)
  if (type === 'brush') return out
  if (r.depthMax > tool.fluteLength + 1e-9)
    out.push({
      field: 'depthMax',
      rule: 'decorDepth',
      severity: 'error',
      message: `max depth ${fmt(r.depthMax)} mm is over the flute length (${fmt(tool.fluteLength)} mm)`,
      params: { depthMax: r.depthMax, fluteLength: tool.fluteLength },
    })
  else if (tool.type === 'ballEndMill' && r.depthMax > tool.diameter / 2 + 1e-9)
    out.push({
      field: 'depthMax',
      rule: 'decorDepth',
      severity: 'warning',
      message: `max depth ${fmt(r.depthMax)} mm is over the ball's radius: the cuts get vertical sides`,
      params: { depthMax: r.depthMax, radius: tool.diameter / 2 },
    })
  if (below !== undefined && r.depthMax > below - DECOR_SKIN + 1e-9)
    out.push({
      field: 'depthMax',
      rule: 'decorThrough',
      severity: 'error',
      message: `max depth ${fmt(r.depthMax)} mm leaves less than ${DECOR_SKIN} mm of the ${fmt(below)} mm under the surface`,
      params: { depthMax: r.depthMax, below, skin: DECOR_SKIN },
    })
  if (touch) return [...out, ...touchIssues(r)]
  const least = 0.02 * tool.diameter
  if (r.pitch < least - 1e-9)
    out.push({
      field: 'pitch',
      rule: 'decorPitch',
      severity: 'error',
      message: `pitch ${fmt(r.pitch)} mm is under 2 % of the tool Ø (${fmt(least)} mm)`,
      params: { pitch: r.pitch, min: least },
    })
  else if (type === 'perlee') {
    // PW15: spots further apart than their Ø leave the floor between them
    const spot = r.spot ?? 0
    if (r.pitch > spot + 1e-9)
      out.push({
        field: 'pitch',
        rule: 'decorGap',
        severity: 'warning',
        message: `pitch ${fmt(r.pitch)} mm is wider than the spot (${fmt(spot)} mm): flat floor stays between the spots`,
        params: { pitch: r.pitch, width: spot },
      })
  } else if (type !== 'texture' && type !== 'flute') {
    // fluting's lands between the flutes are its look
    const width = 2 * contactRadius(tool, r.depthMax * r.depthMin)
    if (r.pitch > width + 1e-9)
      out.push({
        field: 'pitch',
        rule: 'decorGap',
        severity: 'warning',
        message: `pitch ${fmt(r.pitch)} mm is wider than the cut at the min depth (${fmt(width)} mm): flat bands stay between the rows`,
        params: { pitch: r.pitch, width },
      })
  }
  return out
}

/**
 * DF1359: the checks of touch spots (rules `touchDepth`, `touchCentre`, `touchZ`, `decorPitch`,
 * `decorGap`; docs/modes/surface-finish.md#touch-spots).
 */
function touchIssues(r: DecorStrategy): DecorIssue[] {
  const out: DecorIssue[] = []
  const spot = r.spot ?? 0
  const [min, max] = TOUCH_DEPTHS
  const centre = (spot / 2) * Math.tan((DISH_LEAST * Math.PI) / 180)
  if (r.depthMax < min - 1e-9 || r.depthMax > max + 1e-9)
    out.push({
      field: 'depthMax',
      rule: 'touchDepth',
      severity: 'error',
      message: `a touch spot is ${min} to ${max} mm deep, not ${fmt(r.depthMax)} mm`,
      params: { depthMax: r.depthMax, min, max },
    })
  else if (r.depthMax > centre + 1e-9)
    out.push({
      field: 'depthMax',
      rule: 'touchCentre',
      severity: 'warning',
      message: `max depth ${fmt(r.depthMax)} mm is over the hollow of the tool's end (${fmt(centre)} mm at ${DISH_LEAST}°): an end mill that does not cut at its centre rubs`,
      params: { depthMax: r.depthMax, max: centre },
    })
  else
    out.push({
      field: 'depthMax',
      rule: 'touchZ',
      severity: 'info',
      message: `${fmt(r.depthMax)} mm is about the error of a touch-off: keep the tool that cut the face, or touch off on the finished face`,
      params: { depthMax: r.depthMax },
    })
  const least = TOUCH_PITCH_LEAST * spot
  if (r.pitch < least - 1e-9)
    out.push({
      field: 'pitch',
      rule: 'decorPitch',
      severity: 'error',
      message: `pitch ${fmt(r.pitch)} mm is under ${TOUCH_PITCH_LEAST} × the spot (${fmt(least)} mm)`,
      params: { pitch: r.pitch, min: least },
    })
  else if (r.pitch > spot + 1e-9)
    out.push({
      field: 'pitch',
      rule: 'decorGap',
      severity: 'warning',
      message: `pitch ${fmt(r.pitch)} mm is wider than the spot (${fmt(spot)} mm): flat floor stays between the spots`,
      params: { pitch: r.pitch, width: spot },
    })
  return out
}

/** The material a decorative cut keeps under it at least (mm). */
export const DECOR_SKIN = 0.5

/** A decorative type's name in messages. */
const NAME: Readonly<Record<DecorType, string>> = {
  texture: 'texture',
  raster: 'raster',
  crosshatch: 'crosshatch',
  spiral: 'spiral',
  radial: 'radial',
  perlee: 'perlée',
  flute: 'fluting pass',
  brush: 'brushed finish',
  slope: 'slope finish',
}

const word = (t: ToolpathToolType): string =>
  ({
    flatEndMill: 'flat end mill',
    bullNoseEndMill: 'bull nose',
    ballEndMill: 'ball',
    drill: 'drill',
    chamferMill: 'V-bit',
    cornerRoundingMill: 'corner rounding end mill',
    brush: 'brush',
    taperedBallEndMill: 'tapered ball',
  })[t]

/** The tool Ø a decorative pass's automatic choice aims at (mm): a 1/4" ball's look. */
const DECOR_AIM = 6.35

/**
 * The library tool a new decorative pass of `type` gets: the first of its tool types in
 * `DECOR_TOOLS` order that the library has (a ball first), the Ø nearest `DECOR_AIM`, then the
 * id; undefined when none (the pass waits for one: `plan.decorNoTool`).
 */
export function decorTool(
  type: DecorType,
  library: readonly LibraryItem[],
): LibraryItem | undefined {
  const allowed = DECOR_TOOLS[type]
  const ranked = library
    .filter((i) => i.values instanceof Tool && allowed.includes(i.values.type))
    .map((i) => ({ i, t: i.values as Tool }))
    .sort(
      (a, b) =>
        allowed.indexOf(a.t.type) - allowed.indexOf(b.t.type) ||
        Math.abs(a.t.diameter.canonical - DECOR_AIM) -
          Math.abs(b.t.diameter.canonical - DECOR_AIM) ||
        a.i.id.localeCompare(b.i.id),
    )
  return ranked[0]?.i
}

/**
 * A decorative operation's resolved params as `plan.operation.list` shows them (its `strategy`):
 * lengths in mm, angles in °, the fractions as entered (percent), the seed.
 */
export function decorStrategyView(
  r: ReturnType<typeof resolveDecor>,
): Record<string, number | string> {
  if (r.pattern === 'brush') return brushStrategyView(r)
  const pct = (v: number | undefined) => (v === undefined ? {} : { pct: +(v * 100).toFixed(6) })
  const out: Record<string, number | string> = {}
  for (const [k, v] of Object.entries(r))
    if (v !== undefined) out[k] = Array.isArray(v) ? v.join(',') : (v as number | string)
  for (const k of ['depthMin', 'strokeMin', 'overlap', 'variation'] as const) {
    const p = pct(r[k]).pct
    if (p !== undefined) out[k] = p
  }
  return out
}
