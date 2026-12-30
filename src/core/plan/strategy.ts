/**
 * Pass strategy parameters per operation kind: which keys a kind takes, parsing them as
 * entered, their defaults (resolved on evaluation, never stored) and their constraints.
 * Doc: docs/modes/plan-v0.1.md#pass-strategies-v01
 *
 * Resolved values are float64 in canonical units (mm, °), as the toolpath generators use them.
 */
import { z } from 'zod'
import type { Issue } from '../../shared/errors/app-error'
import { collect, fail, None, type AppResult, type Option } from '../../shared/result'
import {
  flatDepth,
  chamferDiameter,
  fieldContext,
  isGeneralShape,
  isLoopChamferOp,
  lineDeepest,
  type Operation,
  type Part,
} from '../design/operation'
import type { OperationKind } from '../design/part.dto'
import { SPOT_ANGLE, spotDepth } from '../design/spot'
import { chamferEdge } from '../design/geometry-input'
import { chamferTipLimit } from '../design/chamfer-tip-limit'
import {
  recessDrop,
  recessShift,
  TIP_FLOOR_GAP,
  tipFloorGap,
  tipOffsetOf,
  tipWithin,
  type ChamferRecess,
  type TipOffset,
  type TipOffsetLimit,
} from '../geometry/chamfer-recess'
import type { TipRooms } from './tip-room'
import { SurfaceTable } from '../design/surfaces'
import { SIZE_ADJUSTMENT_MAX } from '../design/cut-size'
import type { DfmTool } from '../geometry/dfm'
import { chamferFit, wallsRefuse, type ChamferFitInput, type ToolUnfit } from '../geometry/tool-fit'
import { chamferDepth, chamferTerraces, loopChamferDepth, type Vec2 } from '../geometry/model'
import type { MaterialClass } from '../library/item'
import { LASER_PASSES_MAX } from '../library/laser.dto'
import type { Stock } from '../library/stock'
import type { CuttingPreset, Tool } from '../library/tool'
import type { UnitSystem } from '../project/document'
import { MAX_SOURCE_LENGTH } from '../quantity/parse'
import { Quantity, type ParseContext } from '../quantity/quantity'
import { defaultCornerRadius } from '../toolpath/corner-rounding'
import { helixPlunges } from '../toolpath/drilling'
import { edgeChamferPasses, FILLET_SCALLOP } from '../toolpath/edge-chamfer'
import type { SlotLimit } from '../toolpath/slot-levels'
import {
  COVER_LEAVE,
  COVER_MORPH,
  COVER_MORPH_RANGE,
  coverIssues,
  CROSS_ANGLE,
  isCoverPattern,
  type CoverPattern,
} from './passes/cover'
import {
  DIRECTIONS,
  DRILL_CYCLES,
  FACING_AXES,
  FACING_PATTERNS,
  FLOOR_PATTERNS,
  ENTRIES,
  OFF_ON,
  SPOT_DWELL_MOST,
  SPOT_MOTIONS,
  SPRING_PASS,
  CLEARINGS,
  BOTH_WAYS,
  WORK_AREA_CLIPS,
  LEADS,
  CUT_ORDERS,
  MARGIN_SIDES,
  type FloorPattern,
  type StrategyDTO,
} from './plan.dto'
import { QuantityArg, replyText } from '../quantity/reply'

export type StrategyKey = keyof StrategyDTO

/** DF234 LZ4: the keys of every laser pass (plan/laser-marks.ts). */
const LASER_KEYS = ['laserPreset', 'power', 'speed', 'passes', 'zStepPerPass'] as const
/** LZ6: a laser fill's beside `angle` and `bothWays` (docs/modes/laser-passes.md#parameters). */
const LASER_FILL_KEYS = [...LASER_KEYS, 'lineInterval', 'overscan', 'outline', 'toolOut'] as const

/** Strategy parameters each operation kind accepts. */
export const STRATEGY_KEYS: Readonly<Record<OperationKind, readonly StrategyKey[]>> = {
  facing: [
    'direction',
    'pattern',
    'axis',
    'overshoot',
    'workAreaClip',
    'floorAllowance',
    // DF1002: the floor pass's own pattern
    'floorPattern',
    // FP1: a covering floor pattern's rows one way or both
    'bothWays',
    // PW14: a decorative pass's (passes/decor.ts)
    'depthMax',
    'depthMin',
    'pitch',
    'scallop',
    'angle',
    'angle2',
    'strokeLength',
    'strokeMin',
    'overlap',
    'variation',
    'boundaryOffset',
    'seed',
    // PW15 (passes/decor.ts)
    'centreX',
    'centreY',
    // FP3: outline rings
    'morph',
    'waves',
    'hub',
    'spot',
    'spotMotion',
    'dwell',
    'ramp',
    // DF891: a slope finish's margin (passes/decor.ts)
    'margin',
    'marginSides',
    ...LASER_FILL_KEYS,
  ],
  pocket: [
    // AC1: first, the Passes tab's Strategy select heads the clearing pass
    'clearing',
    // AC4b: adaptive's both-ways passes (shown with adaptive clearing only)
    'bothWays',
    'direction',
    'entry',
    'helixDiameter',
    'rampAngle',
    // PW13: the entry helix's own angle, the order over separate regions
    'helixAngle',
    'order',
    'finishAllowance',
    'finishStepdown',
    'springPass',
    // PW13: the walls pass's direction and leads
    'finishDirection',
    'lead',
    'leadRadius',
    // FR1: the walls' size adjustment (docs/modes/fits.md)
    'sizeAdjustment',
    'floorAllowance',
    // FP6: a covering floor pattern (docs/modes/covering-finish.md#on-a-pockets-floor)
    'floorPattern',
    'morph',
    'cornerRadius',
    'breakthrough',
    // PW8: the roughing pass's (passes/fields.ts)
    'stockRadial',
    'stockAxial',
    // PW14: a decorative pass's (passes/decor.ts)
    'depthMax',
    'depthMin',
    'pitch',
    'scallop',
    'angle',
    'angle2',
    'strokeLength',
    'strokeMin',
    'overlap',
    'variation',
    'boundaryOffset',
    'seed',
    // PW15 (passes/decor.ts)
    'centreX',
    'centreY',
    'waves',
    'hub',
    'spot',
    'spotMotion',
    'dwell',
    'ramp',
    // DF891: a slope finish's margin (passes/decor.ts)
    'margin',
    'marginSides',
    ...LASER_FILL_KEYS,
  ],
  drilling: [
    'cycle',
    'peckDepth',
    'peckDecrement',
    'minPeck',
    'chipBreakBack',
    'helixPitch',
    'rampAngle',
    'breakthrough',
    // FR2: a helical bore's walls pass (docs/modes/fits.md#bores-fr2)
    'finishAllowance',
    'finishStepdown',
    'sizeAdjustment',
  ],
  profile: [
    // AC7: the slot's clearing band, adaptive as a pocket's (docs/plans/proposal-adaptive-clearing.md#ac7-implementation-notes)
    'clearing',
    'bothWays',
    'direction',
    'entry',
    'rampAngle',
    'breakthrough',
    'finishAllowance',
    'finishStepdown',
    'springPass',
    // PW13: the walls pass's direction and leads
    'finishDirection',
    'lead',
    'leadRadius',
    'sizeAdjustment',
    'cornerRadius',
    'stockRadial',
    'stockAxial',
    ...LASER_KEYS,
    'toolOut',
  ],
  // plan-v0.4.md § Chamfer toolpath; a chamfer's dwell is later; DF601: a bevel
  // roughing's stock to leave, normal to the bevel (its `rough` pass's)
  // EB7: a fillet's ball end mill rings' scallop (resolved only then)
  // DF886: a V-bit's tip offset below the bevel
  chamfer: ['entry', 'rampAngle', 'stockAxial', 'scallop', 'tipOffset', ...LASER_KEYS],
  // Line (engraved-patterns.md § Toolpath): ramp-back (default) or plunge (V-bits, tapered balls)
  line: ['entry', 'rampAngle', 'breakthrough', ...LASER_KEYS, 'toolOut'],
  // DF234 LZ7: a mark has only its laser pass's keys (docs/modes/design-mark.md#plan)
  mark: [...LASER_FILL_KEYS, 'angle', 'bothWays'],
  // DF1359: its pass's (docs/modes/surface-finish.md#plan)
  surfaceFinish: [
    'depthMax',
    'spot',
    'spotMotion',
    'dwell',
    'pitch',
    'angle',
    'boundaryOffset',
    // DF1360: a brush's
    'press',
    'spacing',
    'pattern',
    'testStrip',
  ],
}

const LENGTH_KEYS = [
  'overshoot',
  'helixDiameter',
  'finishAllowance',
  'finishStepdown',
  'floorAllowance',
  'cornerRadius',
  'peckDepth',
  'peckDecrement',
  'minPeck',
  'chipBreakBack',
  'helixPitch',
  'breakthrough',
  'stockRadial',
  'stockAxial',
  'leadRadius',
  'sizeAdjustment',
  'depthMax',
  'pitch',
  'scallop',
  'tipOffset',
  'strokeLength',
  'boundaryOffset',
  'margin',
  'centreX',
  'centreY',
  'hub',
  'spot',
  'press',
  'spacing',
  'ramp',
  'zStepPerPass',
  'lineInterval',
  'overscan',
] as const
type LengthKey = (typeof LENGTH_KEYS)[number]

/** Strategy parameters entered as an angle (°). */
const ANGLE_KEYS: ReadonlySet<StrategyKey> = new Set(['rampAngle', 'helixAngle', 'angle', 'angle2'])

/**
 * PW14: strategy parameters entered as plain numbers (percent, a seed): their range, and whether
 * only whole numbers are taken.
 */
const NUMBER_KEYS: Readonly<Partial<Record<StrategyKey, readonly [number, number, boolean?]>>> = {
  depthMin: [0, 100],
  strokeMin: [0, 100],
  overlap: [0, 90],
  variation: [0, 100],
  seed: [0, 999_999, true],
  waves: [0, 72, true],
  // DF1359: seconds
  dwell: [0, SPOT_DWELL_MOST],
  morph: COVER_MORPH_RANGE,
  // a laser mark's: % of full power, how often it runs over the mark
  power: [0, 100],
  passes: [1, LASER_PASSES_MAX, true],
}

/** Strategy parameters entered as a feed rate. */
const FEED_KEYS: ReadonlySet<StrategyKey> = new Set(['speed'])

const Src = QuantityArg
const clear = <S extends z.ZodType>(s: S) => s.nullable().optional()

/** `strategy` arg of `plan.operation.update`: values as entered; `null` clears (default). */
export const StrategyArgSchema = z
  .object({
    direction: clear(z.enum(DIRECTIONS)).describe('Default climb'),
    pattern: clear(z.enum(FACING_PATTERNS)).describe('Facing; default zigzag (brush: oneWay)'),
    axis: clear(z.enum(FACING_AXES)).describe("Facing: rows' machine axis; default along length"),
    overshoot: clear(Src).describe('Facing: tool edge past the stock edge; default 1 mm / 0.04"'),
    workAreaClip: clear(z.enum(WORK_AREA_CLIPS)).describe(
      'Facing: clip the toolpath to the work area on machine x, y or xy (a placed axis: its reach; else centred on the stock); default off',
    ),
    entry: clear(z.enum(ENTRIES)).describe(
      'Pocket: helix (default), ramp or plunge; profile/line: ramp (default) or plunge; chamfer: plunge or contour (default plunge if DC ≥ the chamfer Ø)',
    ),
    helixDiameter: clear(Src).describe('Pocket: default 0.8 D'),
    rampAngle: clear(Src).describe('0.5°–30°; default 3°, line 10°'),
    finishAllowance: clear(Src).describe(
      'Pocket/profile/bore: default 0.2 mm / 0.008" (wood 0.5 mm / 0.02"); 0 = none',
    ),
    finishStepdown: clear(Src).describe(
      'Pocket/profile/bore: default the depth, ≤ flute length (wood ≤ 2 D)',
    ),
    springPass: clear(z.enum(SPRING_PASS)).describe(
      'Walls: on repeats the last finishing level once; default off',
    ),
    finishDirection: clear(z.enum(DIRECTIONS)).describe("Walls: default the cut's direction"),
    lead: clear(z.enum(LEADS)).describe(
      'Walls lead-in/out: arc (default; else line, else none), line (straight only) or none',
    ),
    leadRadius: clear(Src).describe('Walls: lead arc radius; default D/2'),
    sizeAdjustment: clear(Src).describe(
      'Walls: cut size = middle of the written limits + this, wanted − measured; ≤ ±0.5 mm; default 0',
    ),
    order: clear(z.enum(CUT_ORDERS)).describe(
      'Pocket clearing: depth (default: all regions per level) or region (each to its floor first)',
    ),
    helixAngle: clear(Src).describe('Pocket entry helix: 0.5°–30°; default the ramp angle'),
    floorAllowance: clear(Src).describe(
      'Floor pass (pocket/facing): floor stock the cut leaves for it; default 0.2 mm / 0.008"',
    ),
    floorPattern: clear(z.enum(FLOOR_PATTERNS)).describe(
      "Floor pass's pattern (pocket: not zigzag/oneWay); default the clearing's",
    ),
    cornerRadius: clear(Src).describe('Rough ring corners: default D/4; 0 = sharp'),
    clearing: clear(z.enum(CLEARINGS)).describe(
      'Pocket/profile clearing: offset (default) or adaptive (engagement held at the stepover)',
    ),
    bothWays: clear(z.enum(BOTH_WAYS)).describe(
      'Adaptive clearing: on cuts back conventional at half the optimal load where a pass ends instead of linking back (faster in narrow channels and round islands); default off (climb only). Laser fill: lines in both directions; default on',
    ),
    cycle: clear(z.enum(DRILL_CYCLES)).describe(
      'Drilling; helix with an end mill, the rest a drill',
    ),
    peckDepth: clear(Src).describe('Drilling: first peck; default DC'),
    peckDecrement: clear(Src).describe('Drilling: each peck this much shorter; default 0'),
    minPeck: clear(Src).describe('Drilling: shortest peck with a decrement; default 0.25 DC'),
    chipBreakBack: clear(Src).describe('Drilling: default 0.5 mm / 0.02"'),
    helixPitch: clear(Src).describe(
      'Drilling (helix): default preset stepdown, else 0.25 DC (auto, metal: ≤ 2 × slot stepdown)',
    ),
    breakthrough: clear(Src).describe('Through cuts: default 0.5 mm / 0.02"'),
    tipOffset: clear(Src).describe('Chamfer V-bit: tip below the bevel, in air; default 0.5 mm'),
    stockRadial: clear(Src).describe(
      'Roughing: stock to leave on the walls; default the finishing allowance',
    ),
    stockAxial: clear(Src).describe(
      'Roughing: stock to leave on the floor; default 0 (a through profile: a 0.5 mm skin)',
    ),
    // PW14: decorative passes (texture, raster, crosshatch); described in plan.pass.types only
    depthMax: clear(Src).describe(
      'Decorative: deepest cut below the surface; default texture 0.5, crosshatch/radial 0.4, raster/spiral 0.3, perlée 0.1, fluting 1 mm',
    ),
    depthMin: clear(Src).describe(
      'Decorative: shallowest cut, % of the max depth; default texture 60, spiral with waves 50, else 100 (no jitter)',
    ),
    pitch: clear(Src).describe(
      'Decorative: distance between rows (radial: rays at the rim, perlée: spots); default from the scallop, texture 1.3 × the contact radius, perlée ½ spot, fluting 1.5 × flute width',
    ),
    scallop: clear(Src).describe(
      'Raster/crosshatch/spiral/radial: target scallop height, sets the pitch when no pitch; default 50 % (crosshatch, radial 80 %) of max depth. Fillet with a ball end mill: between its rings, default 0.02 mm',
    ),
    angle: clear(Src).describe(
      'Decorative, laser fill: row angle from machine X (spiral: its start, radial: the first ray); default 0° (laser: the preset), crosshatch 45°',
    ),
    angle2: clear(Src).describe('Crosshatch: second angle; default angle + 90°'),
    strokeLength: clear(Src).describe('Texture: longest stroke; default 5 × contact radius'),
    strokeMin: clear(Src).describe('Texture: shortest stroke, % of the longest; default 70'),
    overlap: clear(Src).describe('Texture: stroke overlap along a row, %; default 40'),
    variation: clear(Src).describe('Texture: random turn and shift of strokes, %; default 30'),
    boundaryOffset: clear(Src).describe(
      'Decorative: margin kept from the walls beyond the tool radius; default 0',
    ),
    // DF891: described in plan.pass.types only (docs/plans/proposal-pass-margins.md#agent-api)
    margin: clear(Src).describe(
      'Slope: the tool stops this far short of the marginSides; default 0',
    ),
    marginSides: clear(
      // a read returns the list
      z.union([
        z.string().max(MAX_SOURCE_LENGTH),
        z.array(z.enum(MARGIN_SIDES)).transform((l) => l.join(',')),
      ]),
    ).describe(
      'Slope: sides of the region the margin applies to, comma-separated uMin, uMax, vMin, vMax (face frame: left, right, front, back); default none',
    ),
    seed: clear(Src).describe(
      'Decorative: random seed 0–999999; default from the pass id (same seed, same toolpath)',
    ),
    // PW15: spiral, radial, perlée, fluting; described in plan.pass.types only
    centreX: clear(Src).describe('Spiral/radial: centre machine X from the area centre; default 0'),
    centreY: clear(Src).describe('Spiral/radial: centre machine Y from the area centre; default 0'),
    // FP3: described in plan.pass.types only
    morph: clear(Src).describe('Outline rings: how long they stay round, 0.5–4; default 2'),
    waves: clear(Src).describe('Spiral: depth waves per turn 0–72; default 0 (none)'),
    hub: clear(Src).describe('Radial: radius the longest rays start at; default 0'),
    spot: clear(Src).describe('Perlée: spot Ø; default 2 × tool Ø'),
    // DF1359: described in plan.pass.types only
    spotMotion: clear(z.enum(SPOT_MOTIONS)).describe(
      'Perlée: swirl (default) or touch: straight down, dwell, up; a spot is the tool Ø wide, depthMax 0.005–0.05 mm (default 0.02), pitch 0.3–1 × the spot (default ½). A change clears depthMax, spot and pitch unless given',
    ),
    dwell: clear(Src).describe('Perlée, touch: seconds at depth, 0–2; default 0.3'),
    // DF1360: described in plan.pass.types only
    press: clear(Src).describe(
      'Brush: how far the bristles are pressed onto the face, 0.5 mm to 25 % of their length; default 10 %, at least 1 mm',
    ),
    spacing: clear(Src).describe('Brush: between rows; default ½ brush Ø'),
    testStrip: clear(z.enum(OFF_ON)).describe(
      'Brush: on brushes only one short row per press, 1 mm up to the most; default off',
    ),
    ramp: clear(Src).describe(
      'Fluting: ramp in/out length at each flute end; default 3 × flute width',
    ),
    laserPreset: clear(z.string().min(1).max(MAX_SOURCE_LENGTH)).describe(
      "Laser: preset name of the machine's laser",
    ),
    power: clear(Src).describe('Laser: % of full power; default the preset'),
    speed: clear(Src).describe('Laser: feed rate; default the preset'),
    passes: clear(Src).describe('Laser: runs over the work; default the preset, else 1'),
    zStepPerPass: clear(Src).describe('Laser: focus lowered per run; default the preset, 0'),
    lineInterval: clear(Src).describe(
      "Laser fill: between lines; default the preset, else the laser's spot size",
    ),
    overscan: clear(Src).describe('Laser fill: dark run past each line end; default 1 mm'),
    outline: clear(z.enum(OFF_ON)).describe('Laser fill: the outline drawn too; default off'),
    toolOut: clear(z.enum(OFF_ON)).describe(
      'Laser: the program stops for the tool to be taken out first; default off',
    ),
  })
  .describe('Pass strategy parameters; omitted keys stay, null resets to the default')
export type StrategyArgs = z.output<typeof StrategyArgSchema>

/**
 * The stored strategy after applying `args` (as entered) for an operation of `kind`. Keys of
 * another kind are `input.malformed` (rule `notForKind`); values are parsed in the project's unit
 * system. Constraints are checked separately (`strategyIssues`).
 */
export function applyStrategyArgs(
  kind: OperationKind,
  current: StrategyDTO,
  args: StrategyArgs,
  units: UnitSystem,
): AppResult<StrategyDTO> {
  const allowed = STRATEGY_KEYS[kind]
  const issues: Issue[] = []
  const next: Record<string, unknown> = { ...current }
  const parsed: AppResult<unknown>[] = []
  for (const [key, given] of Object.entries(args) as [StrategyKey, unknown][]) {
    if (given === undefined) continue
    // only lengths, angles and feeds are quantities: the others keep a returned number as it is
    const quantity =
      ANGLE_KEYS.has(key) || FEED_KEYS.has(key) || (LENGTH_KEYS as readonly string[]).includes(key)
    const value = typeof given === 'string' && !quantity ? replyText(given) : given
    if (!allowed.includes(key)) {
      issues.push({
        path: ['strategy', key],
        rule: 'notForKind',
        message: `not a strategy parameter of a ${kind} operation`,
      })
      continue
    }
    const range = NUMBER_KEYS[key]
    if (value === null) delete next[key]
    else if (key === 'marginSides') {
      // DF891: "uMin,vMax" (or an empty text: none), each side once, in their order
      const given = String(value)
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x !== '')
      const bad = given.filter((x) => !(MARGIN_SIDES as readonly string[]).includes(x))
      if (bad.length > 0)
        issues.push({
          path: ['strategy', key],
          rule: 'notASide',
          message: `not a side: ${bad.join(', ')} (uMin, uMax, vMin, vMax)`,
          params: { allowed: MARGIN_SIDES.join(',') },
        })
      else next[key] = MARGIN_SIDES.filter((x) => given.includes(x))
    } else if (range !== undefined) {
      const n = Number(String(value).trim().replace(/%$/, ''))
      const [min, max, whole] = range
      if (!Number.isFinite(n) || n < min || n > max || (whole === true && !Number.isInteger(n)))
        issues.push({
          path: ['strategy', key],
          rule: 'range',
          message: `must be ${whole === true ? 'a whole number ' : ''}from ${min} to ${max}`,
          params: { min, max },
        })
      else next[key] = n
    } else if (quantity) {
      const context: ParseContext = FEED_KEYS.has(key)
        ? { kind: 'feedRate', defaultUnit: units === 'mm' ? 'mm/min' : 'in/min' }
        : fieldContext(ANGLE_KEYS.has(key) ? 'angle' : 'length', units)
      const q = Quantity.parse(value as string, context).mapErr((e) =>
        e.prefixIssues('strategy', key),
      )
      parsed.push(q)
      if (q.isOk()) next[key] = q.unwrap().toDTO()
    } else next[key] = value
  }
  if (issues.length > 0)
    return fail(
      'input.malformed',
      issues.every((i) => i.rule === 'notForKind')
        ? `${issues.length} strategy parameter(s) not for a ${kind}`
        : `${issues.length} strategy parameter(s) invalid for a ${kind}`,
      {
        issues,
        where: 'plan.operation.update',
      },
    )
  return collect(parsed).map(() => next as StrategyDTO)
}

// ── resolution ───────────────────────────────────────────────────────────────────────────

/** Metric / inch defaults in mm (0.04″ = 1.016 mm). */
const DEF = {
  overshoot: { mm: 1, inch: 1.016 },
  finishAllowance: { mm: 0.2, inch: 0.2032 },
  /** Softwood and hardwood stock (DF76): 0.5 mm / 0.02″. */
  woodFinishAllowance: { mm: 0.5, inch: 0.508 },
  chipBreakBack: { mm: 0.5, inch: 0.508 },
  floorAllowance: { mm: 0.2, inch: 0.2032 },
  breakthrough: { mm: 0.5, inch: 0.508 },
  /** DF886: a chamfer's V-bit point below the bevel, 0.5 mm / 0.02″. */
  tipOffset: { mm: 0.5, inch: 0.508 },
} as const
const RAMP_ANGLE = 3
/** A Line's default ramp angle (engraved-patterns.md § Line operation, the chamfer's range). */
export const LINE_RAMP_ANGLE = 10

type Direction = (typeof DIRECTIONS)[number]

export type ResolvedStrategy =
  /** DF234 LZ7: a mark has no milling strategy (its laser pass resolves its own keys). */
  | { readonly kind: 'mark' }
  /** DF1359: nor a surface finish (its decorative pass resolves its own). */
  | { readonly kind: 'surfaceFinish' }
  | {
      readonly kind: 'line'
      /** Ramp-back entry (default) or a straight plunge (V-bits and tapered balls only). */
      readonly entry: 'ramp' | 'plunge'
      readonly rampAngle: number
      /** The deepest point of the groove (mm): F10's `depth` for a V-bit's feeds. */
      readonly cutDepth: number
      /** A through Line's (DF147 SL3) only; absent on a groove. */
      readonly breakthrough?: number
    }
  | {
      readonly kind: 'chamfer'
      /**
       * `auto` (absent) resolved: plunge when DC covers the chamfer and the tip stays in the edge;
       * `stepped` for a chamfer with a stepdown (F7, never stored).
       */
      readonly entry: 'plunge' | 'contour' | 'stepped'
      readonly rampAngle: number
      /** The cut's depth below the tool tip (mm): F10's `depth` for the feeds (P-D). */
      readonly cutDepth: number
      /**
       * DF157: the deepest one pass cuts (mm): `cutDepth` / the number of levels of a contour cut in
       * levels (DF142, E4a), else `cutDepth`; F6's `ap` for the feeds' power (De stays at
       * `cutDepth`).
       */
      readonly passDepth: number
      /**
       * EB7: a fillet cut by a ball end mill: the target scallop between its constant-Z rings (mm,
       * default `FILLET_SCALLOP`); absent for any other chamfer or tool.
       */
      readonly scallop?: number
      /**
       * DF886: a contour with a chamfer mill: the tip offset entered (mm; by default the one used,
       * 0.5 mm / 0.02″ or less where the air needs it), the one the first chamfer runs with
       * (`tipOffsetOf`) and why it is smaller than asked; absent for a
       * plunge, a stepped chamfer, a fillet or a witness mark.
       */
      readonly tipOffset?: number
      /** DF886: the offset asked (entered or the default), which each chamfer clamps for itself. */
      readonly tipOffsetAsked?: number
      readonly tipOffsetUsed?: number
      readonly tipOffsetLimit?: TipOffsetLimit
      /**
       * DF1168: the round chamfers cut along the part's real edges, as a general edge is: the mouth
       * lies on a slope or over a step, or a wall is in the way of a part of it. Absent: none.
       */
      readonly alongEdges?: readonly string[]
      /**
       * DF1338: its groove is still solid: what bounds each pass. Absent: its usual passes.
       * Doc: docs/architecture/feeds-speeds.md#a-chamfer-in-a-solid-slot-hardening-df1338
       */
      readonly slot?: SlotLimit
    }
  | {
      readonly kind: 'facing'
      readonly direction: Direction
      readonly pattern: 'zigzag' | 'oneWay'
      readonly axis: 'x' | 'y'
      readonly overshoot: number
      /** DF256: the machine axes the toolpath is clipped to the work area on; absent: off. */
      readonly workAreaClip?: 'x' | 'y' | 'xy'
      /** PW6: with a floor pass, the stock the facing leaves for it (mm); absent without one. */
      readonly floorAllowance?: number
      /**
       * DF1002: with a floor pass, its level's pattern when set; absent: `pattern`.
       * Doc: docs/modes/plan-v0.1.md#the-floor-levels-own-pattern-df1002
       */
      readonly floorPattern?: FloorPattern
      /**
       * FP1: a covering floor pattern's row directions (degrees, in the setup's frame) and whether
       * its rows run both ways. Doc: docs/modes/covering-finish.md#crosshatch
       */
      readonly angle?: number
      readonly angle2?: number
      readonly bothWays?: 'on' | 'off'
      /** FP2: the rings' centre from the middle of the face (mm, machine axes). */
      readonly centreX?: number
      readonly centreY?: number
      /** FP3: how long outline rings stay round. */
      readonly morph?: number
    }
  | {
      readonly kind: 'pocket'
      readonly direction: Direction
      readonly entry: 'helix' | 'ramp' | 'plunge'
      readonly helixDiameter: number
      readonly rampAngle: number
      readonly finishAllowance: number
      readonly finishStepdown: number
      /** PW6: the walls pass repeats its last level (absent: off). */
      readonly springPass?: 'on'
      /** PW13: the walls pass's own direction, leads and lead radius (absent: today's). */
      readonly finishDirection?: Direction
      readonly lead?: 'line' | 'none'
      readonly leadRadius?: number
      /** FR1: the walls' size adjustment (mm, wanted − measured); absent: 0 (docs/modes/fits.md). */
      readonly sizeAdjustment?: number
      /** PW6: with a floor pass, the stock the cut leaves on the floor (mm); absent without one. */
      readonly floorAllowance?: number
      /** FP6: with a floor pass, its covering pattern and that pattern's own params. */
      readonly floorPattern?: CoverPattern
      readonly angle?: number
      readonly angle2?: number
      readonly centreX?: number
      readonly centreY?: number
      readonly morph?: number
      /** PW13: the entry helix's slope (°); absent: `rampAngle`. */
      readonly helixAngle?: number
      /** PW13: each separate region down to its floor before the next; absent: by depth. */
      readonly order?: 'region'
      /** DF220 A1: corner radius of the roughing rings (default D/4 = 0.5 R; 0 = sharp). */
      readonly cornerRadius: number
      /** AC1: adaptive clearing; absent: offset rings (the default). */
      readonly clearing?: 'adaptive'
      /** AC4b: adaptive passes both ways (adaptive clearing only; absent: one way). */
      readonly bothWays?: 'on'
      /** A through pocket's (patterns P4) only; absent on a blind pocket. */
      readonly breakthrough?: number
    }
  | {
      readonly kind: 'drilling'
      readonly cycle: 'simple' | 'peck' | 'chipBreak' | 'helix'
      readonly peckDepth: number
      /**
       * PW6 peck schedule: each peck this much shorter than the one before, down to `minPeck`
       * (both absent without a decrement).
       */
      readonly peckDecrement?: number
      readonly minPeck?: number
      readonly chipBreakBack: number
      readonly helixPitch: number
      /** Steepest helix slope (`helix` only), as the pocket's. */
      readonly rampAngle: number
      /** Helix direction (`helix` only); not settable in v0.1, always `climb`. */
      readonly direction: Direction
      readonly breakthrough: number
      /**
       * FR2: with an enabled walls pass (a helical bore's lap), the stock the roughing helix leaves
       * on the wall and the lap's descent per turn (mm); both absent without one.
       */
      readonly finishAllowance?: number
      readonly finishStepdown?: number
      /** FR1/FR2: the bore's size adjustment (mm, wanted − measured); absent: 0. */
      readonly sizeAdjustment?: number
    }
  | {
      readonly kind: 'profile'
      readonly direction: Direction
      readonly entry: 'ramp' | 'plunge'
      readonly rampAngle: number
      readonly breakthrough: number
      readonly finishAllowance: number
      readonly finishStepdown: number
      /** PW6: the walls pass repeats its last level (absent: off). */
      readonly springPass?: 'on'
      /** PW13: the walls pass's own direction, leads and lead radius (absent: today's). */
      readonly finishDirection?: Direction
      readonly lead?: 'line' | 'none'
      readonly leadRadius?: number
      /** FR1: as the pocket's. */
      readonly sizeAdjustment?: number
      /** DF220 A1: corner radius of the rough passes, as the pocket's. */
      readonly cornerRadius: number
      /** AC7: the slot cleared adaptively; absent: its offset passes (the default). */
      readonly clearing?: 'adaptive'
      /** AC4b/AC7: adaptive passes both ways (adaptive clearing only; absent: one way). */
      readonly bothWays?: 'on'
    }

/**
 * Stock classes with the wood finishing defaults (DF76): grain that tears at the top edge.
 * Doc: docs/modes/plan-v0.1.md#finishing-defaults-hardening-df75-df76
 */
export const WOOD_CLASSES: ReadonlySet<MaterialClass> = new Set(['softwood', 'hardwood'])
/** The metal stock classes (the calculator's machining rows). */
export const METALS: ReadonlySet<string> = new Set(['aluminum', 'brass', 'steel'])

/**
 * The default finishing allowance in mm (0.2 mm / 0.008″, wood 0.5 mm / 0.02″, DF76): what an
 * unset `finishAllowance` resolves to, and the default wall margin of a roughing pass (DF122,
 * shown as "Auto · 0.5 mm" in the design inspector). Doc: docs/modes/plan-v0.1.md#pass-strategies-v01
 */
export const defaultFinishAllowance = (material: MaterialClass, units: UnitSystem): number =>
  (WOOD_CLASSES.has(material) ? DEF.woodFinishAllowance : DEF.finishAllowance)[units]

/**
 * Default finish stepdown (DF75, DF76): the cut depth, at most the flute length and, in wood,
 * at most 2 × D; without a tool the depth. The levels split the depth equally (`levels`).
 */
function finishStepdownDefault(depth: number, tool: Option<Tool>, wood: boolean): number {
  return tool.mapOr(depth, (t) =>
    Math.min(depth, t.fluteLength.canonical, wood ? 2 * t.diameter.canonical : Infinity),
  )
}

/**
 * TP1: a hole of `ops` barely wider than end mill `tool`, so that it is pecked instead of bored
 * along a helix. Doc: docs/modes/plan-v0.1.md#a-bore-barely-wider-than-its-tool-tp1
 */
export const peckedBore = (ops: readonly Operation[], tool: Tool): boolean =>
  ops.some(
    (o) => o.kind === 'drilling' && helixPlunges(o.diameter.canonical, tool.diameter.canonical),
  )

export interface StrategyContext {
  readonly ops: readonly Operation[]
  readonly allOps: readonly Operation[]
  readonly stock: Stock
  /** DF406: the part's user planes (through depths on a plane). */
  readonly planes?: Part['planes']
  readonly units: UnitSystem
  readonly tool: Option<Tool>
  readonly preset: Option<CuttingPreset>
  /**
   * DF166 R2: a machining (metal) row in auto mode or for a pecked bore (TP1): the default helix
   * pitch's cap, 2 × the calculator's slot stepdown (`helixPitchCap`); absent elsewhere.
   */
  readonly helixPitchCap?: number
  /** PW6: the operation has an enabled floor pass (its `floorAllowance` resolves). */
  readonly floor?: boolean
  /**
   * FR2: a drilling with an enabled walls pass (a helical bore's lap): its `finishAllowance` and
   * `finishStepdown` resolve (docs/modes/fits.md#bores-fr2).
   */
  readonly walls?: boolean
  /**
   * DF671: the setup's turn on the machine (absent: 0): a facing's default rows run along the
   * machine axis the stock's length lies on.
   */
  readonly rotation?: 0 | 90 | 180 | 270
  /** DF679: the walls around the part's chamfers (`planRecesses`). */
  readonly recesses?: ChamferRecesses
  /** DF886: what the cuts before the part's chamfers leave their tips (`planTipRooms`). */
  readonly tipRooms?: TipRooms
  /** DF601: chamfers cut twice, by a flat end mill's terraces and the V-bit after them. */
  readonly bevelRough?: 'rough' | 'finish'
  /** DF1168: the chamfers whose real edges are known, and whether their loops give the same bevel. */
  readonly edges?: ChamferEdgesKnown
}

/** DF1168: per chamfer with known edges whether they are its loops', at one height. */
export type ChamferEdgesKnown = ReadonlyMap<string, 'loops' | 'runs'>

/** The walls around chamfers, by design operation id; one without walls is absent. */
export type ChamferRecesses = ReadonlyMap<string, ChamferRecess>

const mm = (
  dto: StrategyDTO[LengthKey] | StrategyDTO['rampAngle'] | StrategyDTO['helixAngle'],
): Option<number> =>
  dto === undefined
    ? None
    : Quantity.fromDTO(dto)
        .ok()
        .map((q) => q.canonical)

/** Depth below the operation's `on` surface to the hole/floor bottom (mm), for drilling cycles. */
export function holeDepth(
  op: Extract<Operation, { kind: 'drilling' }>,
  allOps: readonly Operation[],
  stock: Stock,
  /** DF406: the part's user planes (a hole on one goes through to the skin under its disc). */
  planes?: Part['planes'],
): number {
  if (op.bottom !== 'through' && op.depth.isSome()) return op.depth.unwrap().canonical
  // DF1294: a spot goes as deep as its cone
  if (op.bottom === 'spot')
    return spotDepth(
      op.diameter.canonical,
      op.pointAngle.mapOr(SPOT_ANGLE, (q) => q.canonical),
    )
  const [x, y] = [op.center[0].canonical, op.center[1].canonical]
  const r = op.diameter.canonical / 2
  return materialBelow(op.on, allOps, stock, planes, [
    [x - r, y - r],
    [x + r, y + r],
  ])
}

/**
 * The material below the surface `on` along its normal (mm; the stock thickness on the top). On
 * a user plane (DF406, with `planes`) the most material below it over the (u, v) box `over`
 * (a through cut's opposite skin), the whole plane's without one.
 */
export function materialBelow(
  on: string,
  allOps: readonly Operation[],
  stock: Stock,
  planes?: Part['planes'],
  over?: readonly [Vec2, Vec2],
): number {
  const table = SurfaceTable.of(allOps, stock, planes)
  return table
    .get(on)
    .mapOr(stock.thickness.canonical, (e) =>
      e.faceZ
        .add(
          e.plane === undefined
            ? table.extent(e.direction)
            : over === undefined
              ? table.extentOf(e)
              : table.extentThrough(e, over[0], over[1]),
        )
        .toNumber(),
    )
}

/** The helix pitch a bore takes without an entered one (mm); D: the tool's Ø. */
export function defaultHelixPitch(
  c: Pick<StrategyContext, 'preset' | 'tool' | 'ops' | 'helixPitchCap'>,
  D: number,
): number {
  const preset = c.preset.andThen((p) => p.stepdown).map((q) => q.canonical)
  return Math.min(
    preset.unwrapOr(0.25 * D),
    preset.isSome() && !c.tool.mapOr(false, (t) => peckedBore(c.ops, t))
      ? Infinity
      : (c.helixPitchCap ?? Infinity),
  )
}

/** Every parameter with its default (docs/modes/plan-v0.1.md#pass-strategies-v01). */
export function resolveStrategy(
  kind: OperationKind,
  s: StrategyDTO,
  c: StrategyContext,
): ResolvedStrategy {
  const D = c.tool.mapOr(0, (t) => t.diameter.canonical)
  const u = c.units
  const direction = s.direction ?? 'climb'
  const rampAngle = mm(s.rampAngle).unwrapOr(RAMP_ANGLE)
  const wood = WOOD_CLASSES.has(c.stock.material.class)
  const finishAllowance = mm(s.finishAllowance).unwrapOr(
    defaultFinishAllowance(c.stock.material.class, u),
  )
  const breakthrough = mm(s.breakthrough).unwrapOr(DEF.breakthrough[u])
  // DF220 A1 (proposal-arcs.md AQ2): half the tool radius
  const cornerRadius = mm(s.cornerRadius).unwrapOr(defaultCornerRadius(D))
  // PW6: only with their pass (absent keys keep today's resolved strategy and requests)
  // FP1: a covering pattern has its own leave
  const cover =
    (kind === 'facing' || kind === 'pocket') && c.floor === true && isCoverPattern(s.floorPattern)
  const floor =
    c.floor === true
      ? {
          floorAllowance: mm(s.floorAllowance).unwrapOr(
            (cover ? COVER_LEAVE : DEF.floorAllowance)[u],
          ),
        }
      : {}
  const angle = mm(s.angle).unwrapOr(CROSS_ANGLE)
  const pattern = {
    ...(cover && s.floorPattern === 'rings'
      ? { centreX: mm(s.centreX).unwrapOr(0), centreY: mm(s.centreY).unwrapOr(0) }
      : {}),
    ...(cover && s.floorPattern === 'outlineRings' ? { morph: s.morph ?? COVER_MORPH } : {}),
    ...(cover && s.floorPattern === 'crosshatch'
      ? { angle, angle2: mm(s.angle2).unwrapOr(angle + 90) }
      : {}),
  }
  const spring = s.springPass === 'on' ? { springPass: 'on' as const } : {}
  // PW13: the walls pass's options, only when set (absent keys keep today's strategy and requests)
  const walls = {
    ...spring,
    ...(s.finishDirection === undefined ? {} : { finishDirection: s.finishDirection }),
    ...(s.lead === 'line' || s.lead === 'none' ? { lead: s.lead } : {}),
    ...mm(s.leadRadius).mapOr<{ leadRadius?: number }>({}, (leadRadius) => ({ leadRadius })),
    // FR1: only when not 0 (absent keeps today's strategy and hashes)
    ...mm(s.sizeAdjustment).mapOr<{ sizeAdjustment?: number }>({}, (a) =>
      a === 0 ? {} : { sizeAdjustment: a },
    ),
  }
  switch (kind) {
    case 'facing':
      return {
        kind,
        direction,
        pattern: s.pattern ?? 'zigzag',
        // DF671: `axis` is the machine's; by default the rows follow the stock's length
        axis: s.axis ?? (c.rotation === 90 || c.rotation === 270 ? 'y' : 'x'),
        overshoot: mm(s.overshoot).unwrapOr(DEF.overshoot[u]),
        ...(s.workAreaClip === undefined || s.workAreaClip === 'off'
          ? {}
          : { workAreaClip: s.workAreaClip }),
        ...floor,
        ...(c.floor === true && s.floorPattern !== undefined
          ? { floorPattern: s.floorPattern }
          : {}),
        ...pattern,
        ...(cover && s.floorPattern === 'crosshatch'
          ? { bothWays: s.bothWays ?? ('on' as const) }
          : {}),
      }
    case 'pocket': {
      const op = c.ops[0]
      // a through pocket (patterns P4): the material below `on` + breakthrough
      const through = op?.kind === 'pocket' && op.through === true
      const depth =
        op?.kind !== 'pocket'
          ? 0
          : through
            ? materialBelow(op.on, c.allOps, c.stock) + breakthrough
            : flatDepth(op)
      // DF180 (hex-recess.md HX-D): a pocket roughed to its wall (roughing margin exactly 0)
      // has nothing left to finish: no finishing ring unless the user sets one
      const roughedToWall =
        op?.kind === 'pocket' &&
        op.roughingPass?.wall !== undefined &&
        op.roughingPass.wall.canonical === 0
      return {
        kind,
        direction,
        entry: s.entry === 'ramp' || s.entry === 'plunge' ? s.entry : 'helix',
        helixDiameter: mm(s.helixDiameter).unwrapOr(0.8 * D),
        rampAngle,
        finishAllowance: roughedToWall && s.finishAllowance === undefined ? 0 : finishAllowance,
        // DF880: a sloped floor's walls run below its depth (the shallowest point, 0 for a
        // bevel from the face): its default is the tool's, not the depth
        finishStepdown: mm(s.finishStepdown).unwrapOr(
          finishStepdownDefault(
            op?.kind === 'pocket' && op.slope !== undefined ? Infinity : depth,
            c.tool,
            wood,
          ),
        ),
        ...walls,
        ...floor,
        ...(cover && isCoverPattern(s.floorPattern) ? { floorPattern: s.floorPattern } : {}),
        ...pattern,
        ...mm(s.helixAngle).mapOr<{ helixAngle?: number }>({}, (helixAngle) => ({ helixAngle })),
        ...(s.order === 'region' ? { order: 'region' as const } : {}),
        cornerRadius,
        // AC1: only when set (an absent key keeps today's resolved strategy and hashes)
        ...(s.clearing === 'adaptive' ? { clearing: 'adaptive' as const } : {}),
        ...(s.clearing === 'adaptive' && s.bothWays === 'on' ? { bothWays: 'on' as const } : {}),
        ...(through ? { breakthrough } : {}),
      }
    }
    case 'drilling': {
      // the deepest hole decides on pecking (DF1539): the group may start on different surfaces
      const depth = Math.max(
        0,
        ...c.ops.map((op) =>
          op.kind === 'drilling' ? holeDepth(op, c.allOps, c.stock, c.planes) : 0,
        ),
      )
      const isDrill = c.tool.mapOr(true, (t) => t.type === 'drill')
      // DF1294: a V-bit spots, one plunge
      const spots = c.tool.mapOr(false, (t) => t.type === 'chamferMill')
      const decrement = mm(s.peckDecrement).unwrapOr(0)
      return {
        kind,
        cycle:
          s.cycle ?? (spots ? 'simple' : !isDrill ? 'helix' : depth > 3 * D ? 'peck' : 'simple'),
        peckDepth: mm(s.peckDepth).unwrapOr(D),
        ...(decrement !== 0
          ? { peckDecrement: decrement, minPeck: mm(s.minPeck).unwrapOr(0.25 * D) }
          : {}),
        chipBreakBack: mm(s.chipBreakBack).unwrapOr(DEF.chipBreakBack[u]),
        // DF166 R2: in auto mode on a metal row at most 2 × the calculator's slot stepdown; TP1:
        // a preset's stepdown too where the bore is pecked
        helixPitch: mm(s.helixPitch).unwrapOr(defaultHelixPitch(c, D)),
        rampAngle,
        direction: 'climb',
        breakthrough,
        // FR2: only with its walls pass / adjustment (absent keys keep today's strategy and hashes)
        ...(c.walls === true
          ? {
              finishAllowance,
              finishStepdown: mm(s.finishStepdown).unwrapOr(
                finishStepdownDefault(depth, c.tool, wood),
              ),
            }
          : {}),
        ...(walls.sizeAdjustment === undefined ? {} : { sizeAdjustment: walls.sizeAdjustment }),
      }
    }
    case 'profile': {
      const op = c.ops[0]
      // the groove depth, else the material below `on` + breakthrough (the levels split the cut)
      const depth =
        op?.kind === 'profile'
          ? op.depth.mapOr(
              materialBelow(op.on, c.allOps, c.stock, c.planes) + breakthrough,
              (d) => d.canonical,
            )
          : 0
      return {
        kind,
        direction,
        entry: s.entry === 'plunge' ? 'plunge' : 'ramp',
        rampAngle,
        breakthrough,
        finishAllowance,
        finishStepdown: mm(s.finishStepdown).unwrapOr(finishStepdownDefault(depth, c.tool, wood)),
        ...walls,
        cornerRadius,
        // AC7: only when set (an absent key keeps today's resolved strategy and hashes)
        ...(s.clearing === 'adaptive' ? { clearing: 'adaptive' as const } : {}),
        ...(s.clearing === 'adaptive' && s.bothWays === 'on' ? { bothWays: 'on' as const } : {}),
      }
    }
    case 'mark':
    case 'surfaceFinish':
      return { kind }
    case 'line': {
      // DF147 SL3: a through Line cuts the material below `on` + breakthrough
      const through = c.ops.some((op) => op.kind === 'line' && op.depth.kind === 'through')
      return {
        kind,
        entry: s.entry === 'plunge' ? 'plunge' : 'ramp',
        rampAngle: mm(s.rampAngle).unwrapOr(LINE_RAMP_ANGLE),
        cutDepth: c.ops.reduce((m, op) => {
          if (op.kind !== 'line') return m
          return Math.max(
            m,
            lineDeepest(op.depth, materialBelow(op.on, c.allOps, c.stock) + breakthrough),
          )
        }, 0),
        ...(through ? { breakthrough } : {}),
      }
    }
    case 'chamfer': {
      const tool = c.tool.isSome() ? c.tool.unwrap() : undefined
      const plunge = c.ops.every((op) => {
        if (op.kind !== 'chamfer' || tool === undefined) return false
        const cut = chamferCuts(op, c.allOps, c.stock, tool, c.planes, c.recesses)
        return (
          cut !== undefined &&
          cut.plungeFits &&
          cut.plungeDepth <= cut.edgeDepth + EPS &&
          tipWithin(cut, cut.plungeDepth) &&
          !contourOffFloor(op, c, tool, cut)
        )
      })
      // DF1168: a round mouth no plunge or level ring follows
      const along = alongEdges(
        c,
        tool,
        s.entry === 'plunge' || s.entry === 'contour' ? s.entry : plunge ? 'plunge' : 'contour',
      )
      const op = c.ops[0]
      // F7: terraces by a flat end mill; the feeds see one terrace's height
      const terraces =
        op?.kind === 'chamfer' && op.stepdown.isSome() ? steppedTerraces(op, c.allOps) : null
      // a general edge (edge-chamfers.md E1) enters in the air beside the edge: `contour` only
      const loop = op?.kind === 'chamfer' && isLoopChamferOp(op, c.allOps)
      const entry =
        terraces !== null
          ? 'stepped'
          : loop || along.length > 0
            ? 'contour'
            : s.entry === 'plunge' || s.entry === 'contour'
              ? s.entry
              : plunge
                ? 'plunge'
                : 'contour'
      const cut =
        op?.kind === 'chamfer' && tool !== undefined
          ? chamferCuts(op, c.allOps, c.stock, tool, c.planes, c.recesses)
          : undefined
      const cutDepth =
        terraces !== null
          ? (terraces?.height ?? 0)
          : loop
            ? (loopCut(op, c.allOps, c.stock, tool, c.planes, c.recesses) ?? 0)
            : cut === undefined
              ? 0
              : entry === 'plunge'
                ? cut.plungeDepth
                : cut.contourDepth
      // DF157: a contour cut in levels meets one level of the cone per pass
      const width = loop
        ? op.width.canonical
        : cut === undefined
          ? 0
          : (cut.diameter - cut.edgeDiameter) / 2
      const bevel = { width, angle: op?.kind === 'chamfer' ? op.angle.canonical : 90 }
      const walls =
        op !== undefined && tool?.type === 'chamferMill' ? c.recesses?.get(op.id) : undefined
      // RE7: walls that leave no way beside them keep their stretch of the edge sharp
      const recess =
        walls !== undefined &&
        op?.kind === 'chamfer' &&
        (loop || along.includes(op.id)) &&
        (op.edgeSide.isNone() || along.includes(op.id)) &&
        recessShift({ ...bevel, recess: walls }, coneOf(tool!)) === undefined
          ? undefined
          : walls
      const levels =
        entry === 'contour' && tool !== undefined && width > 0
          ? edgeChamferPasses(
              { ...bevel, ...(recess === undefined ? {} : { recess }) },
              coneOf(tool),
            ).map((rings) => rings[0]!.depth)
          : []
      const equal = cutDepth / Math.max(1, levels.length)
      // DF680: beside a wall the levels need not be equal: the deepest step
      const deepest = Math.max(0, ...levels.map((z, i) => z - (levels[i - 1] ?? 0)))
      const passDepth = levels.length > 1 && deepest > equal + EPS ? deepest : equal
      // EB7: a fillet's ball end mill steps its rings by the scallop
      const ballFillet =
        tool?.type === 'ballEndMill' &&
        c.ops.length > 0 &&
        c.ops.every((o) => o.kind === 'chamfer' && o.radius !== undefined)
      // DF886: a V-bit's contour runs its point below the bevel, in air already cut
      const wanted =
        entry === 'contour' &&
        tool?.type === 'chamferMill' &&
        op?.kind === 'chamfer' &&
        op.radius === undefined &&
        // single sides (EB3d) ramp out to the face at their ends: the point stays on the bevel
        op.sides.isNone()
          ? mm(s.tipOffset).unwrapOr(DEF.tipOffset[u])
          : undefined
      const tip =
        wanted === undefined || op?.kind !== 'chamfer' || tool === undefined
          ? undefined
          : chamferTipOffset(op, c, tool, wanted)
      // the point that much deeper; the cone in contact from the offset up
      const tipped =
        tip === undefined ? cutDepth : Math.max(cutDepth, bevelDepth(op, c) + tip.offset)
      return {
        kind,
        entry,
        rampAngle,
        cutDepth: tipped,
        passDepth: Math.min(passDepth, tipped - (tip?.offset ?? 0)),
        ...(along.length === 0 ? {} : { alongEdges: along }),
        ...(ballFillet ? { scallop: mm(s.scallop).unwrapOr(FILLET_SCALLOP) } : {}),
        ...(wanted === undefined
          ? {}
          : {
              // the default (0.5 mm or the safer air there) shows as used; an entered value as is
              tipOffset: s.tipOffset === undefined ? (tip?.offset ?? 0) : wanted,
              tipOffsetAsked: wanted,
              tipOffsetUsed: tip?.offset ?? 0,
              ...(tip?.limit === undefined ? {} : { tipOffsetLimit: tip.limit }),
            }),
      }
    }
  }
}

/** Float slack for comparisons of derived float64 values. */
const EPS = 1e-9

/** DF954: whether a rough pass cuts chamfer `o` before its V-bit (`bevelRoughable` of its record). */
export function takesBevelRough(
  o: Extract<Operation, { kind: 'chamfer' }>,
  allOps: readonly Operation[],
): boolean {
  const edge = allOps.find((x) => x.id === o.edgeOf)
  if (o.stepdown.isSome() || edge === undefined) return false
  if (edge.kind === 'pocket' || edge.kind === 'drilling') return true
  return (
    edge.kind === 'profile' && edge.side !== 'on' && chamferEdge(allOps, o.edgeOf) === undefined
  )
}

/**
 * DF1168: the round chamfers of `c` that are cut along their real edges: those that are not one level
 * circle, and those where a wall would refuse the tool. DF1299: grooves' chamfers by the same rule.
 * DF954: and every roughed one. Else none for a
 * stepped chamfer, a hole's own countersink or a mouth on a user plane.
 * Doc: docs/modes/edge-chamfers.md#round-mouths-along-their-edges
 */
function alongEdges(
  c: StrategyContext,
  tool: Tool | undefined,
  entry: 'plunge' | 'contour',
): string[] {
  const refused = (entry: 'plunge' | 'contour') =>
    c.ops.flatMap((o) => {
      if (o.kind !== 'chamfer' || o.stepdown.isSome()) return []
      if (o.edgeSide.isSome()) return grooveAlong(o, c, tool) ? [o.id] : []
      if (isLoopChamferOp(o, c.allOps)) return []
      // DF954: a roughed one and its roughing, in the rings of a general edge
      if (c.bevelRough !== undefined && takesBevelRough(o, c.allOps)) return [o.id]
      if (c.edges?.get(o.id) === 'runs') return [o.id]
      if (tool?.type !== 'chamferMill') return []
      const cut = roundCut(o, c, tool)
      return cut?.recess?.followed === true && wallsRefuse(fitTool(tool), cut, entry) ? [o.id] : []
    })
  const first = refused(entry)
  // one of them is contoured: so are the others
  return first.length > 0 && entry === 'plunge'
    ? [...new Set([...first, ...refused('contour')])]
    : first
}

/**
 * DF1299: whether a groove's chamfer is cut along its real edges: they are known, and not level at
 * its face or beside a wall that would refuse the tool.
 */
function grooveAlong(
  o: Extract<Operation, { kind: 'chamfer' }>,
  c: StrategyContext,
  tool: Tool | undefined,
): boolean {
  const bevel = c.edges?.get(o.id)
  if (bevel === undefined || tool?.type !== 'chamferMill') return false
  if (bevel === 'runs') return true
  const recess = c.recesses?.get(o.id)
  if (recess?.followed !== true) return false
  const cut = { width: o.width.canonical, angle: o.angle.canonical, recess }
  return recessShift(cut, coneOf(tool)) === undefined
}

const fitTool = (tool: Tool): DfmTool => ({
  type: tool.type,
  diameter: tool.diameter.canonical,
  ...(tool.angle.isSome() ? { angle: tool.angle.unwrap().canonical } : {}),
  tipDiameter: tool.tipDiameterMm,
  ...(tool.shankDiameter.isSome() && { shankDiameter: tool.shankDiameter.unwrap().canonical }),
})

/** A round chamfer as the fit rule reads it; undefined: not one. */
function roundCut(
  op: Extract<Operation, { kind: 'chamfer' }>,
  c: Pick<StrategyContext, 'allOps' | 'stock' | 'planes' | 'recesses'>,
  tool: Tool,
): Extract<ChamferFitInput, { edgeDiameter: number }> | undefined {
  const cut = chamferCuts(op, c.allOps, c.stock, tool, c.planes, c.recesses)
  if (cut === undefined) return undefined
  return {
    edgeDiameter: cut.edgeDiameter,
    diameter: cut.diameter,
    angle: op.angle.canonical,
    ...(op.stepdown.isSome() ? { stepdown: op.stepdown.unwrap().canonical } : {}),
    // DF142: an inside circle profile leaves its core (no levels)
    edgeCore: c.allOps.find((o) => o.id === op.edgeOf)?.kind === 'profile',
    ...(cut.recess === undefined ? {} : { recess: cut.recess }),
    ...(cut.tipLimit === undefined ? {} : { tipLimit: cut.tipLimit }),
  }
}

/** The fit of `tool` for a round chamfer with this entry (`chamferFit`); undefined when it fits. */
export function roundChamferFit(
  op: Extract<Operation, { kind: 'chamfer' }>,
  c: Pick<StrategyContext, 'allOps' | 'stock' | 'planes' | 'recesses'>,
  tool: Tool,
  entry: 'plunge' | 'contour',
): ToolUnfit | undefined {
  const cut = roundCut(op, c, tool)
  return cut === undefined ? undefined : chamferFit(fitTool(tool), cut, entry)
}

/**
 * DF1683: whether a plunge's point would end on the edge's finished floor (within `TIP_FLOOR_GAP`)
 * and a contour cuts the same countersink with its point higher.
 * Doc: docs/modes/edge-chamfers.md#a-pointed-tip-over-a-finished-floor-df1683
 */
function contourOffFloor(
  op: Extract<Operation, { kind: 'chamfer' }>,
  c: StrategyContext,
  tool: Tool,
  cut: ChamferCuts,
): boolean {
  const { floor } = cut
  return (
    floor !== undefined &&
    floor - cut.plungeDepth < TIP_FLOOR_GAP - EPS &&
    cut.contourDepth < cut.plungeDepth - EPS &&
    roundChamferFit(op, c, tool, 'contour') === undefined
  )
}

/**
 * DF1683: what would keep the point of a chamfer's V-bit off a finished floor it comes within `gap`
 * mm of, `near` being too near and `below` how far the point runs below the bevel.
 * Doc: docs/modes/edge-chamfers.md#the-warning-point-on-a-finished-floor
 */
export function tipAdvice(
  s: Extract<ResolvedStrategy, { kind: 'chamfer' }>,
  c: StrategyRoom & Pick<StrategyContext, 'ops'>,
  tool: Tool,
  { gap, below }: { readonly gap: number; readonly below: number },
  near: number,
): 'contour' | 'tipOffset' | 'wall' | 'depth' {
  const chamfers = c.ops.flatMap((o) => (o.kind === 'chamfer' ? [o] : []))
  if (s.entry === 'plunge') {
    const helps = chamfers.every((op) => {
      const cut = chamferCuts(op, c.allOps, c.stock, tool, c.planes, c.recesses)
      if (cut === undefined || roundChamferFit(op, c, tool, 'contour') !== undefined) return false
      const under = gap + cut.plungeDepth - cut.contourDepth
      return tipFloorGap(under) >= near
    })
    return helps && chamfers.length > 0 ? 'contour' : 'depth'
  }
  const used = s.tipOffsetUsed ?? 0
  // what a wall asks for, whatever is entered
  const least = Math.max(0, ...chamfers.map((op) => chamferTipOffset(op, c, tool, 1e-6).offset))
  if (used > least + EPS && gap + used - least >= near) return 'tipOffset'
  // a bevel up to a wall is deeper than that (a mesh is off by up to 0.01 mm)
  return least > 1e-6 + EPS || below > used + 0.02 ? 'wall' : 'depth'
}

/** What the fit of a chamfer's tool reads of its context. */
type StrategyRoom = Pick<StrategyContext, 'allOps' | 'stock' | 'planes' | 'recesses' | 'tipRooms'>

/** A contoured chamfer's bevel depth below its face (mm): width / tan(α/2) of the bevel or mouth. */
function bevelDepth(op: Operation | undefined, c: StrategyContext): number {
  if (op?.kind !== 'chamfer') return 0
  const bevel = chamferBevel(op, c.allOps)
  return bevel === undefined ? 0 : loopChamferDepth(bevel)
}

/** A chamfer's bevel: a loop chamfer's width, a round one's (D − d) / 2; with its angle. */
function chamferBevel(
  op: Extract<Operation, { kind: 'chamfer' }>,
  allOps: readonly Operation[],
): { readonly width: number; readonly angle: number } | undefined {
  const angle = op.angle.canonical
  if (isLoopChamferOp(op, allOps)) return { width: op.width.canonical, angle }
  const edge = chamferEdge(allOps, op.edgeOf)
  const edgeOp = allOps.find((o) => o.id === op.edgeOf)
  if (edge === undefined || edgeOp === undefined) return undefined
  return { width: (chamferDiameter(op, edgeOp)!.toNumber() - edge.diameter) / 2, angle }
}

/**
 * DF886: the tip offset chamfer `op` runs with in this plan (`tipOffsetOf` with its walls, through
 * limit and tip room); 0 without a bevel.
 * Doc: docs/modes/edge-chamfers.md#tip-offset-df886
 */
export function chamferTipOffset(
  op: Extract<Operation, { kind: 'chamfer' }>,
  c: Pick<StrategyContext, 'allOps' | 'stock' | 'planes' | 'recesses' | 'tipRooms'>,
  tool: Tool,
  wanted: number,
): TipOffset {
  const bevel = chamferBevel(op, c.allOps)
  if (bevel === undefined) return { offset: 0 }
  const room = toolRoom(op, c.allOps, c.stock, c.planes, c.recesses)
  return tipOffsetOf({ ...bevel, ...room }, coneOf(tool), wanted, c.tipRooms?.get(op.id))
}
/** Tool sizes compare within this (mm), as the fit rule (tool-fit.ts). */
const FIT_TOL = 0.01

/** A stepped chamfer's terraces (F7); undefined when its edge is not round or gives no cone. */
function steppedTerraces(
  op: Extract<Operation, { kind: 'chamfer' }>,
  allOps: readonly Operation[],
): { readonly count: number; readonly height: number } | undefined {
  const edge = chamferEdge(allOps, op.edgeOf)
  if (edge === undefined || op.stepdown.isNone()) return undefined
  return chamferTerraces(
    {
      edgeDiameter: edge.diameter,
      diameter: chamferDiameter(
        op,
        allOps.find((o) => o.id === op.edgeOf),
      )!.toNumber(),
      angle: op.angle.canonical,
    },
    op.stepdown.unwrap().canonical,
  )
}

/**
 * The tip depth below its face of a chamfer along a general edge (edge-chamfers.md E1): width /
 * tan(α / 2), whatever the tool (one ring in the air beside the edge), deeper on a recess's floor
 * when the ring keeps off its wall (DF429); undefined for a circular chamfer (`chamferCuts`).
 */
export function loopCut(
  op: Extract<Operation, { kind: 'chamfer' }>,
  allOps: readonly Operation[],
  stock: Stock,
  tool: Tool | undefined,
  planes?: Part['planes'],
  recesses?: ChamferRecesses,
): number | undefined {
  if (!isLoopChamferOp(op, allOps)) return undefined
  const bevel = { width: op.width.canonical, angle: op.angle.canonical }
  return (
    loopChamferDepth(bevel) +
    contourDrop(bevel, toolRoom(op, allOps, stock, planes, recesses), tool)
  )
}

/** Where a chamfer's tool may go: the recess around it (DF429), its tip's limit (DF678). */
export interface ToolRoom {
  readonly recess?: ChamferRecess
  readonly tipLimit?: number
}

export function toolRoom(
  op: Extract<Operation, { kind: 'chamfer' }>,
  allOps: readonly Operation[],
  stock: Stock,
  planes?: Part['planes'],
  recesses?: ChamferRecesses,
): ToolRoom {
  const recess = recesses?.get(op.id)
  const tipLimit = chamferTipLimit(op, allOps, SurfaceTable.of(allOps, stock, planes))
  return {
    ...(recess === undefined ? {} : { recess }),
    ...(tipLimit === undefined ? {} : { tipLimit }),
  }
}

/** DF429: how much deeper a contour's tip goes to keep off the recess wall (mm). */
function contourDrop(
  bevel: { readonly width: number; readonly angle: number },
  room: ToolRoom,
  tool: Tool | undefined,
): number {
  if (room.recess === undefined || tool?.type !== 'chamferMill') return 0
  return recessDrop(bevel, recessShift({ ...bevel, ...room }, coneOf(tool)) ?? 0)
}

/** The tool as the chamfer geometry reads it (`geometry/chamfer-recess.ts`). */
export const coneOf = (tool: Tool) => ({
  diameter: tool.diameter.canonical,
  tipDiameter: tool.tipDiameterMm,
  ...(tool.angle.isSome() ? { angle: tool.angle.unwrap().canonical } : {}),
  fluteLength: tool.fluteLength.canonical,
})

/** A chamfer's cuts with `tool` (mm below its face); undefined when the edge is not round. */
export interface ChamferCuts extends ToolRoom {
  readonly edgeDiameter: number
  /** The chamfer's diameter at the face: edge Ø + 2 × width (D45). */
  readonly diameter: number
  /** DC covers the chamfer Ø (within 0.01 mm): it can be plunged. */
  readonly plungeFits: boolean
  /** Plunged tip: where the tool cone has the chamfer's Ø at the face. */
  readonly plungeDepth: number
  /** Contoured tip: the chamfer's own depth, deeper to keep off a recess wall (DF429). */
  readonly contourDepth: number
  /** The edge's bottom (a pocket's or blind hole's depth; Infinity through). */
  readonly edgeDepth: number
  /** The edge's flat floor (mm below the face); absent: a drill point or a cut through. */
  readonly floor?: number
}

export function chamferCuts(
  op: Extract<Operation, { kind: 'chamfer' }>,
  allOps: readonly Operation[],
  stock: Stock,
  tool: Tool,
  planes?: Part['planes'],
  recesses?: ChamferRecesses,
): ChamferCuts | undefined {
  const edgeOp = allOps.find((o) => o.id === op.edgeOf)
  const edge = chamferEdge(allOps, op.edgeOf)
  if (edge === undefined || edgeOp === undefined) return undefined
  const D = chamferDiameter(op, edgeOp)!.toNumber()
  const angle = op.angle.canonical
  const edgeDepth =
    edgeOp.kind === 'drilling'
      ? edgeOp.bottom === 'through'
        ? Infinity
        : holeDepth(edgeOp, allOps, stock)
      : edgeOp.kind === 'pocket'
        ? flatDepth(edgeOp)
        : Infinity // an inside circle profile cuts through
  const flat =
    edgeOp.kind === 'drilling'
      ? edgeOp.bottom === 'flat'
      : edgeOp.kind === 'pocket' && edgeOp.through !== true
  const room = toolRoom(op, allOps, stock, planes, recesses)
  return {
    edgeDiameter: edge.diameter,
    diameter: D,
    plungeFits: tool.diameter.canonical + FIT_TOL >= D,
    plungeDepth: chamferDepth({ edgeDiameter: tool.tipDiameterMm, diameter: D, angle }),
    contourDepth:
      chamferDepth({ edgeDiameter: edge.diameter, diameter: D, angle }) +
      contourDrop({ width: (D - edge.diameter) / 2, angle }, room, tool),
    ...room,
    edgeDepth,
    ...(flat ? { floor: edgeDepth } : {}),
  }
}

/**
 * Constraint violations of the resolved strategy (paths `strategy.<key>`). Tool-dependent rules
 * apply only with a tool.
 */
export function strategyIssues(
  kind: OperationKind,
  s: StrategyDTO,
  r: ResolvedStrategy,
  c: StrategyContext,
): Issue[] {
  const issues: Issue[] = []
  const bad = (key: string, rule: string, message: string, params?: Record<string, unknown>) =>
    issues.push({ path: ['strategy', key], rule, message, ...(params && { params }) })
  const set = (k: StrategyKey) => s[k] !== undefined
  const tool = c.tool
  if (kind === 'profile' && (s.entry === 'helix' || s.entry === 'contour'))
    bad('entry', 'notForKind', 'a profile enters by ramp or plunge')
  if (kind === 'pocket' && s.entry === 'contour')
    bad('entry', 'notForKind', 'a pocket enters by helix, ramp or plunge')
  if (kind === 'line' && (s.entry === 'helix' || s.entry === 'contour'))
    bad('entry', 'notForKind', 'a line enters by a ramp or a plunge')
  if (
    kind === 'line' &&
    s.entry === 'plunge' &&
    tool.isSome() &&
    // a tapered ball's small tip is backed by its cone (tapered-ball-nose.md#line-operation)
    tool.unwrap().type !== 'chamferMill' &&
    tool.unwrap().type !== 'taperedBallEndMill'
  )
    bad(
      'entry',
      'linePlunge',
      'only a V-bit or a tapered ball plunges into a line; ramp with a ball or flat end mill',
    )
  if (kind === 'chamfer' && (s.entry === 'helix' || s.entry === 'ramp'))
    bad('entry', 'notForKind', 'a chamfer is plunged or contoured')
  if (r.kind === 'chamfer' && r.entry === 'stepped' && s.entry !== undefined)
    bad('entry', 'stepped', 'a stepped chamfer is cut in terraces (no plunge or contour)')
  if (
    kind === 'chamfer' &&
    s.entry === 'plunge' &&
    c.ops.some(
      (op) =>
        op.kind === 'chamfer' &&
        (isLoopChamferOp(op, c.allOps) ||
          // DF1168: a round mouth on a slope or over a step; beside a wall the plunge gives way
          (op.stepdown.isNone() && c.edges?.get(op.id) === 'runs')),
    )
  )
    bad(
      'entry',
      'loopEntry',
      'a chamfer along a general edge enters in the air beside the edge (contour), not by a plunge',
    )
  if (r.kind === 'chamfer' && r.scallop !== undefined && !(r.scallop > 0))
    bad('scallop', 'positive', 'must be > 0')
  if (r.kind === 'chamfer' && r.tipOffset !== undefined && !(r.tipOffset >= 0))
    bad('tipOffset', 'nonNegative', 'must be ≥ 0')
  if ('rampAngle' in r && (r.rampAngle < 0.5 || r.rampAngle > 30))
    bad('rampAngle', 'range', 'must be 0.5° to 30°', { min: 0.5, max: 30 })
  if ('helixAngle' in r && r.helixAngle !== undefined && (r.helixAngle < 0.5 || r.helixAngle > 30))
    bad('helixAngle', 'range', 'must be 0.5° to 30°', { min: 0.5, max: 30 })
  if ('leadRadius' in r && r.leadRadius !== undefined && r.leadRadius <= 0)
    bad('leadRadius', 'positive', 'must be > 0')
  if ('finishAllowance' in r && r.finishAllowance < 0)
    bad('finishAllowance', 'nonNegative', 'must be ≥ 0')
  if (
    'sizeAdjustment' in r &&
    r.sizeAdjustment !== undefined &&
    Math.abs(r.sizeAdjustment) > SIZE_ADJUSTMENT_MAX + 1e-9
  )
    bad('sizeAdjustment', 'range', `must be within ±${SIZE_ADJUSTMENT_MAX} mm`, {
      min: -SIZE_ADJUSTMENT_MAX,
      max: SIZE_ADJUSTMENT_MAX,
    })
  if ('breakthrough' in r && (r.breakthrough ?? 0) < 0)
    bad('breakthrough', 'nonNegative', 'must be ≥ 0')
  if (r.kind === 'facing' && r.overshoot < 0) bad('overshoot', 'nonNegative', 'must be ≥ 0')
  if ((r.kind === 'facing' || r.kind === 'pocket') && (r.floorAllowance ?? 1) <= 0)
    bad('floorAllowance', 'positive', 'must be > 0')
  // FP1 (docs/modes/covering-finish.md#when-it-is-refused)
  const faced = c.ops[0]
  if (r.kind === 'pocket' && s.floorPattern !== undefined && !isCoverPattern(s.floorPattern))
    bad('floorPattern', 'notForKind', 'a pocket floor takes crosshatch, rings or outlineRings')
  if (
    (r.kind === 'facing' || r.kind === 'pocket') &&
    isCoverPattern(r.floorPattern) &&
    (faced?.kind === 'facing' || faced?.kind === 'pocket')
  )
    for (const x of coverIssues(
      {
        leave: r.floorAllowance ?? 0,
        ...(r.angle === undefined ? {} : { angle: r.angle }),
        ...(r.angle2 === undefined ? {} : { angle2: r.angle2 }),
        ...(r.centreX === undefined ? {} : { centreX: r.centreX }),
        ...(r.centreY === undefined ? {} : { centreY: r.centreY }),
      },
      faced.depth.canonical,
    ))
      bad(x.field, x.rule, x.message, x.params)
  if (r.kind === 'pocket' && r.floorAllowance !== undefined && r.breakthrough !== undefined)
    bad('floorAllowance', 'throughFloor', 'a through pocket has no floor to finish')
  if (r.kind === 'pocket' || r.kind === 'profile') {
    if (r.cornerRadius < 0) bad('cornerRadius', 'nonNegative', 'must be ≥ 0')
    if (set('finishStepdown') && r.finishStepdown <= 0)
      bad('finishStepdown', 'positive', 'must be > 0')
    tool.map((t) => {
      if (set('finishStepdown') && r.finishStepdown > t.fluteLength.canonical)
        bad('finishStepdown', 'fluteLength', 'must be at most the flute length', {
          max: t.fluteLength.canonical,
        })
    })
  }
  if (r.kind === 'pocket') {
    if (set('helixDiameter') && r.helixDiameter <= 0)
      bad('helixDiameter', 'positive', 'must be > 0')
    tool.map((t) => {
      const op = c.ops[0]
      // general shapes: the narrowest size needs the 2D layer (T3)
      if (
        op?.kind === 'pocket' &&
        op.shape.kind !== 'named' &&
        !isGeneralShape(op.shape) &&
        r.entry === 'helix' &&
        set('helixDiameter')
      ) {
        const narrowest =
          op.shape.kind === 'circle'
            ? op.shape.diameter.canonical
            : Math.min(op.shape.length.canonical, op.shape.width.canonical)
        if (r.helixDiameter + t.diameter.canonical > narrowest)
          bad('helixDiameter', 'fits', 'helix diameter + D must fit the narrowest pocket size', {
            max: narrowest - t.diameter.canonical,
          })
      }
    })
  }
  if (r.kind === 'drilling') {
    for (const k of ['peckDepth', 'chipBreakBack', 'helixPitch'] as const)
      if (set(k) && r[k] <= 0) bad(k, 'positive', 'must be > 0')
    if ((r.peckDecrement ?? 0) < 0) bad('peckDecrement', 'nonNegative', 'must be ≥ 0')
    if (r.minPeck !== undefined && r.minPeck <= 0) bad('minPeck', 'positive', 'must be > 0')
    // FR2: a helical bore's lap (docs/modes/fits.md#bores-fr2)
    if (r.finishStepdown !== undefined && r.finishStepdown <= 0)
      bad('finishStepdown', 'positive', 'must be > 0')
    if (r.cycle !== 'helix' && r.sizeAdjustment !== undefined)
      bad(
        'sizeAdjustment',
        'drillDecides',
        'the drill decides a drilled hole’s size: bore it with an end mill to adjust it',
      )
    tool.map((t) => {
      if (r.finishStepdown !== undefined && set('finishStepdown'))
        if (r.finishStepdown > t.fluteLength.canonical)
          bad('finishStepdown', 'fluteLength', 'must be at most the flute length', {
            max: t.fluteLength.canonical,
          })
      if (t.type === 'chamferMill') {
        if (r.cycle !== 'simple')
          bad('cycle', 'toolType', 'a V-bit spots with the simple cycle, one plunge')
        return
      }
      const drillCycle = r.cycle !== 'helix'
      if (drillCycle !== (t.type === 'drill'))
        bad(
          'cycle',
          'toolType',
          t.type === 'drill'
            ? 'a drill uses simple, peck or chipBreak'
            : 'an end mill bores with helix',
        )
    })
  }
  if (r.kind === 'chamfer' && r.entry !== 'stepped' && s.entry === 'plunge')
    tool.map((t) => {
      for (const op of c.ops) {
        if (op.kind !== 'chamfer') continue
        const cut = chamferCuts(op, c.allOps, c.stock, t, c.planes, c.recesses)
        if (cut === undefined) continue
        if (!cut.plungeFits)
          bad('entry', 'plungeSize', 'a plunge needs a tool diameter ≥ the chamfer diameter', {
            diameter: t.diameter.canonical,
            chamfer: cut.diameter,
          })
        else if (cut.plungeDepth > cut.edgeDepth + EPS)
          bad('entry', 'plungeDepth', "the plunged tip would go below the edge's bottom", {
            depth: cut.plungeDepth,
            edgeDepth: cut.edgeDepth,
          })
        else if (!tipWithin(cut, cut.plungeDepth))
          bad(
            'entry',
            'plungeThrough',
            'the plunged tip would go below the board, into what lies under it: set the entry to contour, or use a smaller V-bit',
            { depth: cut.plungeDepth, limit: cut.tipLimit },
          )
      }
    })
  return issues
}
