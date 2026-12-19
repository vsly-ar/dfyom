/**
 * Tool checks per operation (failing = `plan.check`) and machine checks (warnings).
 * Doc: docs/modes/plan-v0.1.md#tool-assignment-and-checks, docs/modes/plan-v0.1.md#plan-record
 *
 * Pure: inputs are models, outputs are issue lists; values in canonical mm, °, rpm, mm/min.
 */
import { z } from 'zod'
import { effectiveTolerance, lineDeepest, type Operation, type Part } from '../design/operation'
import { relievesCorners } from '../design/relief-tools'
import { materialUnder, slopeDeepest } from '../design/slope-depth'
import { operationBox, planeAbove, SurfaceTable } from '../design/surfaces'
import { SLOPE_BREAKOUT } from '../geometry/slope'
import type { Machine } from '../library/machine'
import type { Stock } from '../library/stock'
import { partFace } from '../design/workpiece'
import type { PartFrame } from '../design/operation'
import type { ToolType } from '../library/tool.dto'
import type { Tool } from '../library/tool'
import type { Quantity } from '../quantity/quantity'
import type { Option } from '../../shared/result'
import type { AppError } from '../../shared/errors/app-error'
import type { ResolvedFeeds } from './feeds'
import type { ChamferRecesses, ResolvedStrategy } from './strategy'
import { chamferCuts, holeDepth, loopCut, materialBelow, toolRoom } from './strategy'
import { chamferFit } from '../geometry/tool-fit'
import { localStock, type Direction } from '../geometry/face'
import { PLANE_ID_PATTERN } from '../geometry/plane'
import { rectangleWallCorner } from '../geometry/open-sides'
import { shapeCentre } from '../design/anchor'

export const PLAN_WARNING_CODES = [
  'plan.check',
  'plan.order',
  'plan.loosePiece',
  // docs/modes/onion-skin.md#checks-and-findings
  'plan.skinLoose',
  'plan.skinByHand',
  'plan.cutoutBeforeSetup',
  'plan.machine',
  'plan.restMaterial',
  // DF122: docs/modes/roughing.md#stock-to-leave-wall-and-floor
  'plan.roughingWallThin',
  // PW8: docs/plans/proposal-plan-workbench.md#implementation-pw8
  'plan.roughingNoTool',
  'plan.roughingNoGain',
  // FR3: docs/modes/rough-suggestion.md#when-it-is-shown
  'plan.roughSuggestion',
  // AC7b: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
  'plan.adaptiveWiden',
  // DF136 H2 (Q208): docs/modes/pattern-presets.md#implementation-h2
  'plan.thinWallFinish',
  'plan.stepoverClamped',
  // DF811: docs/modes/design.md#tabs-that-merge-df811
  'plan.tabsMerge',
  // FR5 (DF871): docs/modes/features.md#outlines-side-by-side-fr5
  'plan.neighbourSlot',
  // FR1: docs/modes/fits.md#findings
  'plan.fit.depth',
  'plan.fit.edgeBreak',
  // FR2: docs/modes/fits.md#bores-fr2
  'plan.fit.boreAllowance',
  'plan.designToolReplaced',
  'plan.designToolFailed',
  'plan.toolUnresolved',
  'plan.libraryBlocked',
  'plan.rebuildBlocked',
  // DF702: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697
  'plan.stockChanged',
  'plan.broken',
  // DF630: docs/architecture/shapes.md#traps-of-the-library
  'plan.trap',
  'plan.zRef',
  // DF135 C1: docs/modes/cut-state.md
  'plan.cutSetupOrder',
  'plan.zRefGone',
  // DF135 C2: docs/modes/cut-state.md#editing-an-already-cut-operation
  'plan.cutChanged',
  'plan.links.clampHeightUnknown',
  'plan.links.collision',
  // DF225 T1: docs/modes/safe-links.md#material-check-df224
  'plan.travel',
  'plan.travel.engagement',
  'plan.alignment',
  'plan.aid',
  // DF234 LZ4: docs/modes/alignment.md#laser-witness-marks
  'plan.laser',
  // tiling (DF184): docs/modes/tiling.md#findings
  'plan.tiling',
  'plan.workholding.none',
  'plan.workholding.clearanceLow',
  'plan.workholding.collision',
  'plan.workholding.close',
  'plan.workholding.unmachined',
  // EB3b: docs/plans/proposal-edge-finishes.md#implementation-eb3b
  'plan.workholding.edgeHeld',
  'plan.workholding.breakthrough',
  'plan.workholding.inPart',
  'plan.workholding.partLoose',
  // DF147 SL3: docs/modes/engraved-patterns.md#cutting-the-part-out-along-a-line
  'plan.workholding.cutOffLoose',
  'plan.workholding.outOfRange',
  // DF198 BH4: docs/modes/bed-hole-pattern.md#bed-bolt-a-screw-on-a-hole
  'plan.workholding.bedUnplaced',
  'plan.workholding.noBedHole',
  // DF198 BH8: docs/modes/bed-hole-pattern.md#implementation-notes-bh8
  'plan.workholding.bedInsert',
  // DF132 H2: docs/modes/tool-holder.md#findings
  'plan.holder.unknown',
  'plan.holder.shankTooLarge',
  'feeds.rpmBelowMachine',
  'feeds.feedClamped',
  'feeds.rubbing',
  'feeds.chipLoadHigh',
  'feeds.powerExceeded',
  'feeds.powerSkipped',
  'feeds.noData',
  'feeds.manyFlutes',
  'feeds.lockInactive',
  // DF877: docs/architecture/feeds-speeds.md#long-stickout-hardening-df877-df884
  'feeds.stickoutDepth',
] as const
export type PlanWarningCode = (typeof PLAN_WARNING_CODES)[number]

/**
 * One finding of `plan.warning.list`. `error` findings make toolpath generation fail with their
 * code (`plan.check`, `plan.order`); `warning`/`info` never block.
 */
export interface PlanWarning {
  readonly code: PlanWarningCode
  readonly severity: 'error' | 'warning' | 'info'
  readonly message: string
  readonly planOperationId?: string
  /** The field to change, e.g. `tool`, `stickout`, `feedRate`, `strategy.helixDiameter`. */
  readonly field?: string
  readonly rule: string
  readonly params: Readonly<Record<string, number | string>>
}

/**
 * DF630 (D-df630): the finding in place of findings computed through a 2D-library trap (they may
 * differ from the ones without it): an error, so the plan reads as unchecked, never as clean.
 * Doc: docs/architecture/shapes.md#traps-of-the-library
 */
export function trapFinding(e: AppError, planOperationId?: string): PlanWarning {
  return {
    code: 'plan.trap',
    severity: 'error',
    message: `the checks did not run: ${e.message}`,
    ...(planOperationId === undefined ? {} : { planOperationId }),
    rule: 'trap',
    params: {},
  }
}

export const PlanWarningSchema = z
  .object({
    code: z.enum(PLAN_WARNING_CODES),
    severity: z.enum(['error', 'warning', 'info']),
    message: z.string().describe('English, values in mm, rpm, mm/min'),
    planOperationId: z.string().optional(),
    field: z.string().optional().describe('Field to change, e.g. tool, stickout, feedRate'),
    rule: z.string(),
    params: z.record(z.string(), z.union([z.number(), z.string()])),
  })
  .describe('A plan finding: errors block toolpath generation, warnings never do')

/** Tool types per operation kind (drilling: a drill, or a flat end mill for helical boring). */
export const TOOL_TYPES_FOR: Readonly<Record<Operation['kind'], readonly ToolType[]>> = {
  facing: ['flatEndMill'],
  pocket: ['flatEndMill', 'bullNoseEndMill'],
  drilling: ['drill', 'flatEndMill'],
  profile: ['flatEndMill'],
  chamfer: ['chamferMill'],
  // engraved-patterns.md § Line operation: a V-bit (default), tapered ball, ball or flat end mill
  line: ['chamferMill', 'taperedBallEndMill', 'ballEndMill', 'flatEndMill'],
  // DF234 LZ7: no tool, the laser draws it (docs/modes/design-mark.md#plan)
  mark: [],
}

/** EB6: the tools of a fillet (proposal-edge-finishes.md § Toolpaths and tools). */
export const FILLET_TOOL_TYPES: readonly ToolType[] = ['cornerRoundingMill', 'ballEndMill']

/** Float slack for comparisons of derived float64 values. */
const EPS = 1e-9

/** A fit rule's values as finding params (numbers and strings only). */
function numeric(values: Readonly<Record<string, unknown>>): Record<string, number | string> {
  const out: Record<string, number | string> = {}
  for (const [k, v] of Object.entries(values))
    if (typeof v === 'number' || typeof v === 'string') out[k] = v
  return out
}

/** |actual − nominal| within the nominal's effective tolerance (exact match without one). */
function withinTolerance(actual: number, nominal: Quantity, op: Operation, part: Part): boolean {
  const d = actual - nominal.canonical
  return effectiveTolerance(nominal, op, part).mapOr(Math.abs(d) <= 1e-6, (t) => {
    return d <= t.upper.toNumber() + EPS && d >= t.lower.toNumber() - EPS
  })
}

export interface ToolCheckInput {
  readonly ops: readonly Operation[]
  readonly part: Part
  readonly stock: Stock
  /**
   * PF6: in a plan of several parts (whose `part` has no frame and holds stock positions), the
   * frame of an operation's part. Absent = `part`'s frame, positions in it.
   */
  readonly partFrameOf?: (operationId: string) => PartFrame | undefined
  /**
   * Through depth (mm) by design operation id of the through profiles (DF50), through holes
   * (DF61) and through pockets (patterns P4) over material an earlier setup cleared
   * (`planThroughDepths`); the others cut the stock thickness.
   */
  readonly throughDepths?: ReadonlyMap<string, number>
  /** DF679: the walls around the part's chamfers (`planRecesses`). */
  readonly recesses?: ChamferRecesses
  readonly tool: Tool
  /** Resolved stickout, mm. */
  readonly stickout: number
  /** Resolved stepdown (facing), mm; None when not resolved. */
  readonly stepdown?: number
  /** Resolved strategy (breakthrough of profiles and through holes). */
  readonly strategy: ResolvedStrategy
  /**
   * DF601: a loop chamfer's bevel roughing by a flat end mill (edge-chamfers.md § Roughing a wide
   * bevel); absent for every other operation.
   */
  readonly bevelRough?: 'rough' | 'finish'
}

type Finding = Omit<PlanWarning, 'code' | 'severity' | 'planOperationId'>

/**
 * The material a through profile cuts (mm): the stock thickness, or on a user plane (DF407) the
 * deepest material below the plane (stock-model.md#features-on-a-plane-df405df408).
 */
const profileMaterial = (
  op: Extract<Operation, { kind: 'profile' }>,
  part: Part,
  stock: Stock,
): number => {
  if (!PLANE_ID_PATTERN.test(op.on)) return stock.thickness.canonical
  // under the shape's disc grown by the slot (the whole plane for a named shape)
  return materialBelow(op.on, part.operations, stock, part.planes, operationBox(op))
}

/**
 * DF409: the stock above an unfaced plane the operation's tool cuts through before the plane (mm,
 * `planeAbove`; 0 off a plane or once the plane is faced).
 */
const aboveOf = (op: Operation, part: Part, table: SurfaceTable): number =>
  planeAbove(
    op,
    part.operations.findIndex((o) => o.id === op.id),
    part.operations,
    table,
  )

/** Depth of a surface below the stock face of its direction (mm, ≥ 0; the top in v0.1). */
function belowTop(table: SurfaceTable, id: string): number {
  return table.get(id).mapOr(0, (e) => -e.faceZ.toNumber())
}

/** The tool checks of the table (docs/modes/plan-v0.1.md#tool-assignment-and-checks). */
export function toolFindings(i: ToolCheckInput): Finding[] {
  const out: Finding[] = []
  const add = (field: string, rule: string, message: string, params: Finding['params'] = {}) =>
    out.push({ field, rule, message, params })
  const { tool, part, stock } = i
  const D = tool.diameter.canonical
  const kind = i.ops[0]?.kind
  if (kind === undefined) return out
  // F7: a stepped chamfer is cut by a flat end mill (plan-v0.4.md § Stepped chamfer)
  // DF601: so are a bevel's terraces
  const stepped =
    i.bevelRough === 'rough' || i.ops.some((o) => o.kind === 'chamfer' && o.stepdown.isSome())
  // EB6: a fillet is cut by a corner rounding end mill (one ring) or a ball end mill (levels)
  const fillet = i.ops.some((o) => o.kind === 'chamfer' && o.radius !== undefined)
  const types: readonly ToolType[] = stepped
    ? ['flatEndMill']
    : fillet
      ? FILLET_TOOL_TYPES
      : TOOL_TYPES_FOR[kind]
  if (!types.includes(tool.type)) {
    add(
      'tool',
      'toolType',
      `a ${i.bevelRough === 'rough' ? 'bevel roughing' : stepped ? 'stepped chamfer' : kind} needs a ${types.join(' or ')}`,
      {
        toolType: tool.type,
      },
    )
    return out
  }
  const flute = tool.fluteLength.canonical
  const oal = tool.overallLength.canonical
  if (i.stickout <= 0 || i.stickout >= oal)
    add('stickout', 'stickoutRange', 'stickout must be > 0 and < the overall length', {
      stickout: i.stickout,
      overallLength: oal,
    })
  const table = SurfaceTable.of(part.operations, stock, part.planes)
  for (const op of i.ops) {
    switch (op.kind) {
      case 'facing':
        if (i.stepdown !== undefined && i.stepdown > flute + EPS)
          add('stepdown', 'fluteLength', 'stepdown must be at most the flute length', {
            stepdown: i.stepdown,
            fluteLength: flute,
          })
        break
      case 'pocket': {
        const s = op.shape
        if (
          s.kind === 'rectangle' &&
          // a roughing pocket leaves its corners to its owner (DF122)
          op.roughing !== true &&
          // nor do relieved corners count; the rest of them only warn (shape-checks.ts)
          !relievesCorners(op) &&
          D / 2 > s.cornerRadius.canonical + EPS &&
          // corners on or beyond the stock edge are open (DF61 follow-up); PF3: on a framed
          // part's top or bottom, on or beyond the part frame (stored positions are in it)
          wallCorner(
            shapeCentre(s),
            {
              length: s.length.canonical,
              width: s.width.canonical,
              cornerRadius: s.cornerRadius.canonical,
            },
            table.get(op.on).mapOr('+z' as Direction, (e) => e.direction),
            i.partFrameOf === undefined ? part : { frame: i.partFrameOf(op.id) },
            stock,
            i.partFrameOf !== undefined,
          )
        )
          add('tool', 'cornerRadius', 'tool radius must be at most the corner radius', {
            radius: D / 2,
            cornerRadius: s.cornerRadius.canonical,
          })
        if (s.kind === 'circle' && D > s.diameter.canonical + EPS)
          add('tool', 'pocketSize', 'tool diameter must fit the pocket', {
            diameter: D,
            pocket: s.diameter.canonical,
          })
        const floorRadius = op.floorRadius.canonical
        if (floorRadius > 0) {
          const re = tool.effectiveCornerRadius.toNumber()
          if (tool.type !== 'bullNoseEndMill' || !withinTolerance(re, op.floorRadius, op, part))
            add('tool', 'floorRadius', 'a floor fillet needs a bull nose with RE = floorRadius', {
              floorRadius,
              cornerRadius: re,
            })
        } else if (tool.type !== 'flatEndMill')
          add('tool', 'floorRadius', 'a sharp floor needs a flat end mill', { floorRadius })
        const depth =
          aboveOf(op, part, table) +
          (slopedBelowTop(op, table, stock) ?? pocketFloor(op, i, table)) +
          pocketBreakthrough(op, i)
        if (depth > i.stickout + EPS)
          add('stickout', 'reach', 'pocket depth must be at most the stickout', {
            depth,
            stickout: i.stickout,
          })
        break
      }
      case 'drilling': {
        const hole = op.diameter.canonical
        const through = op.bottom === 'through'
        // a through hole over material an earlier setup cleared: what is left below `on` (DF61)
        const left = through ? i.throughDepths?.get(op.id) : undefined
        const depth =
          left === undefined
            ? holeDepth(op, part.operations, stock, part.planes)
            : left - belowTop(table, op.on)
        const breakthrough = through && i.strategy.kind === 'drilling' ? i.strategy.breakthrough : 0
        // DF409: through the stock above an unfaced plane first
        const above = aboveOf(op, part, table)
        const fromTop = above + belowTop(table, op.on) + depth + breakthrough
        if (tool.type === 'drill') {
          if (!withinTolerance(D, op.diameter, op, part))
            add('tool', 'drillDiameter', 'drill diameter must equal the hole diameter', {
              diameter: D,
              hole,
            })
          const sig = tool.pointAngle.mapOr(118, (q) => q.canonical)
          if (op.bottom === 'drillPoint' && op.pointAngle.isSome()) {
            const want = op.pointAngle.unwrap()
            if (!withinTolerance(sig, want, op, part))
              add('tool', 'pointAngle', 'drill point angle must equal the hole point angle', {
                pointAngle: sig,
                hole: want.canonical,
              })
          }
          if (op.bottom === 'flat')
            add('tool', 'flatBottom', 'a drill cannot make a flat bottom; use an end mill')
          const tip = D / 2 / Math.tan(((sig / 2) * Math.PI) / 180)
          if (above + depth + breakthrough + tip > flute + EPS)
            add('tool', 'fluteLength', 'hole depth + tip must be at most the flute length', {
              depth: above + depth + breakthrough,
              tip,
              fluteLength: flute,
            })
        } else {
          if (!(D > hole / 2 + EPS && D < hole - EPS))
            add('tool', 'helixDiameter', 'helical boring needs hole/2 < D < hole diameter', {
              diameter: D,
              hole,
            })
          if (op.bottom === 'drillPoint')
            add('tool', 'drillPoint', 'an end mill cannot make a drill point bottom')
          if (fromTop > i.stickout + EPS)
            add('stickout', 'reach', 'hole depth must be at most the stickout', {
              depth: fromTop,
              stickout: i.stickout,
            })
        }
        break
      }
      case 'profile': {
        // a blind `on` groove (v0.3) cuts to its depth below the stock face, without breakthrough
        const breakthrough = i.strategy.kind === 'profile' ? i.strategy.breakthrough : 0
        const material = i.throughDepths?.get(op.id) ?? profileMaterial(op, part, stock)
        // DF409: through the stock above an unfaced plane first
        const cut =
          aboveOf(op, part, table) + op.depth.mapOr(material + breakthrough, (d) => d.canonical)
        const what = op.depth.isSome() ? 'groove depth' : 'thickness + breakthrough'
        if (D > op.slotWidth.canonical + EPS)
          add('tool', 'slotWidth', 'tool diameter must be at most the slot width', {
            diameter: D,
            slotWidth: op.slotWidth.canonical,
          })
        if (cut > flute + EPS)
          add('tool', 'fluteLength', `${what} must be at most the flute length`, {
            depth: cut,
            fluteLength: flute,
          })
        if (cut > i.stickout + EPS)
          add('stickout', 'reach', `${what} must be at most the stickout`, {
            depth: cut,
            stickout: i.stickout,
          })
        break
      }
      case 'chamfer': {
        // plan-v0.4.md § Tool checks for chamfer mills: the design's fit row (angle, tip; shank
        // and bore when cut in levels, DF142), then reach to the tip of the resolved entry
        const loop = loopCut(op, part.operations, stock, tool, part.planes, i.recesses)
        if (loop !== undefined && i.bevelRough === 'rough') {
          // DF601: the terraces reach the bevel's depth with the flutes (BR-B)
          const depth = belowTop(table, op.on) + loop
          if (loop > flute + EPS)
            add('tool', 'fluteLength', 'chamfer depth must be at most the flute length', {
              depth: loop,
              fluteLength: flute,
            })
          if (depth > i.stickout + EPS)
            add('stickout', 'reach', 'chamfer depth must be at most the stickout', {
              depth,
              stickout: i.stickout,
            })
          break
        }
        if (loop !== undefined) {
          // a general edge (edge-chamfers.md § Tool): angle and slant (one ring), then reach
          const unfit = chamferFit(
            {
              type: tool.type,
              diameter: D,
              ...(tool.angle.isSome() ? { angle: tool.angle.unwrap().canonical } : {}),
              tipDiameter: tool.tipDiameterMm,
              ...(tool.shankDiameter.isSome() && {
                shankDiameter: tool.shankDiameter.unwrap().canonical,
              }),
              // EB6: a corner rounding end mill's radius
              ...(tool.cornerRadius.isSome() && {
                cornerRadius: tool.cornerRadius.unwrap().canonical,
              }),
            },
            {
              width: op.width.canonical,
              angle: op.angle.canonical,
              ...(op.radius === undefined ? {} : { radius: op.radius.canonical }),
              ...(i.strategy.kind === 'chamfer' && i.strategy.scallop !== undefined
                ? { scallop: i.strategy.scallop }
                : {}),
              ...toolRoom(op, part.operations, stock, part.planes, i.recesses),
            },
          )
          if (unfit !== undefined) add('tool', unfit.rule, unfit.detail, numeric(unfit.values))
          const depth = belowTop(table, op.on) + loop
          if (depth > i.stickout + EPS)
            add('stickout', 'reach', 'chamfer depth must be at most the stickout', {
              depth,
              stickout: i.stickout,
            })
          break
        }
        const cut = chamferCuts(op, part.operations, stock, tool, part.planes, i.recesses)
        if (cut === undefined) break
        const plunged = i.strategy.kind === 'chamfer' && i.strategy.entry === 'plunge'
        const unfit = chamferFit(
          {
            type: tool.type,
            diameter: D,
            ...(tool.angle.isSome() ? { angle: tool.angle.unwrap().canonical } : {}),
            tipDiameter: tool.tipDiameterMm,
            ...(tool.shankDiameter.isSome() && {
              shankDiameter: tool.shankDiameter.unwrap().canonical,
            }),
          },
          {
            edgeDiameter: cut.edgeDiameter,
            diameter: cut.diameter,
            angle: op.angle.canonical,
            ...(op.stepdown.isSome() ? { stepdown: op.stepdown.unwrap().canonical } : {}),
            // DF142: an inside circle profile leaves its core (no levels)
            edgeCore: part.operations.find((o) => o.id === op.edgeOf)?.kind === 'profile',
            ...(cut.recess === undefined ? {} : { recess: cut.recess }),
            ...(cut.tipLimit === undefined ? {} : { tipLimit: cut.tipLimit }),
          },
          plunged ? 'plunge' : 'contour',
        )
        if (unfit !== undefined) add('tool', unfit.rule, unfit.detail, numeric(unfit.values))
        const depth = belowTop(table, op.on) + (plunged ? cut.plungeDepth : cut.contourDepth)
        if (depth > i.stickout + EPS)
          add('stickout', 'reach', 'chamfer depth must be at most the stickout', {
            depth,
            stickout: i.stickout,
          })
        break
      }
    }
  }
  return out
}

/**
 * Room above the stock top the stickout needs beyond the deepest cut (mm): the collet nut
 * (research 2026-11-24 § 3: 31 mm cut + ~5 mm). Doc:
 * docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
 */
export const STICKOUT_CLEARANCE = 5

/**
 * The least shank length the collet must hold, in shank diameters (hardening DF138 F2): 3 × the
 * shank Ø (the cutting Ø without one), the common router-bit and end mill rule. A stickout
 * suggestion never goes beyond the tool's usable length, OAL − this grip.
 * Doc: docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
 */
export const MIN_GRIP_SHANKS = 3

/**
 * DF166 R3: a small tool (Ø below this, mm) warns `longStickout` when it is set out much longer
 * than the cut needs. Doc: docs/modes/plan-v0.1.md#long-stickout-of-a-small-tool-hardening-df166
 */
export const SMALL_TOOL_DIAMETER = 4

/**
 * DF166 R3: `longStickout` only for end mills, which cut with their sides (drills cut axially; a
 * chamfer mill's or tapered ball's body is thicker than its tip).
 */
const SIDE_CUTTING: ReadonlySet<string> = new Set(['flatEndMill', 'bullNoseEndMill', 'ballEndMill'])

/** DF166 R3: `longStickout` only for a slender tool: stickout above this many diameters. */
export const SLENDER_STICKOUT = 4

/**
 * DF166 R3: `longStickout` when chucking at the suggested stickout would make the tool at least this
 * many times stiffer (bending stiffness ∝ 1/stickout³).
 */
export const STIFFNESS_GAIN = 2

/**
 * Shank kept between the flutes and the collet nut face by every stickout suggestion (mm, hardening
 * DF707): a collet on the flutes grips badly and is damaged by them.
 * Doc: docs/modes/plan-v0.1.md#no-suggestion-on-the-flutes-hardening-df707
 */
export const FLUTE_COLLET_CLEARANCE = 1

/** The shortest stickout ever suggested for a tool (mm, DF707): its flutes + the clearance. */
export const shortestStickout = (fluteLength: number): number =>
  fluteLength + FLUTE_COLLET_CLEARANCE

/** What a stickout suggestion must keep to (mm, `usableStickout`). */
export interface UsableStickout {
  /** The shortest suggestion (DF707, `shortestStickout`), at most `max`. */
  readonly min: number
  /** The longest one, with `grip` in the collet (DF138 F2). */
  readonly max: number
  readonly grip: number
  readonly overallLength: number
}

/**
 * The stickouts a tool can be suggested (mm): clear of its flutes (DF707) up to the longest one
 * with `MIN_GRIP_SHANKS` in the collet; where both do not fit, the grip decides.
 */
export function usableStickout(tool: {
  readonly diameter: Quantity
  readonly shankDiameter: Option<Quantity>
  readonly fluteLength: Quantity
  readonly overallLength: Quantity
}): UsableStickout {
  const shank = tool.shankDiameter.mapOr(tool.diameter.canonical, (s) => s.canonical)
  const grip = MIN_GRIP_SHANKS * shank
  const overallLength = tool.overallLength.canonical
  const max = overallLength - grip
  return {
    min: Math.min(shortestStickout(tool.fluteLength.canonical), max),
    max,
    grip,
    overallLength,
  }
}

/**
 * The remedy of a stickout that is too short (the collet nut meets or nears something): at least
 * the needed one, never one that puts the collet on the flutes (DF707). Callers check `max` first.
 */
export function chuckAtLeastText(needed: number, usable: UsableStickout | undefined): string {
  const up = (v: number) => Math.ceil(v * 10 - 1e-6) / 10
  const min = usable?.min ?? 0
  return up(min) > up(needed)
    ? `chuck the tool with at least ${up(min)} mm out (clear of its flutes)`
    : `chuck the tool with at least ${up(needed)} mm out`
}

/**
 * The remedy text when a needed stickout is beyond the tool's usable length (DF138 F2): "the tool
 * is too short for that (75 mm long, at most 57 mm out with 18 mm (3 x shank) in the collet)".
 */
export function tooShortText(u: Omit<UsableStickout, 'min'>): string {
  const r = (v: number) => String(Math.floor(v * 10 + 1e-6) / 10)
  const g = (v: number) => String(Math.round(v * 10) / 10)
  return `the tool is too short for that (${g(u.overallLength)} mm long, at most ${r(Math.max(0, u.max))} mm out with ${g(u.grip)} mm (${MIN_GRIP_SHANKS} × shank Ø) in the collet)`
}

/** A through pocket's breakthrough (patterns P4; its floor is the opposite face); else 0. */
const pocketBreakthrough = (op: Operation, i: ToolCheckInput): number =>
  op.kind === 'pocket' && op.through === true && i.strategy.kind === 'pocket'
    ? (i.strategy.breakthrough ?? 0)
    : 0

/**
 * DF280/DF572: a sloped floor's deepest cut below the stock face (mm): its plane's deepest point
 * over the region, at most the material below `on` + `SLOPE_BREAKOUT` where the plane runs out
 * through the bottom (SF8, as the clearing cuts it); undefined when flat or not known here.
 * Doc: docs/modes/sloped-floor.md#model
 */
function slopedBelowTop(op: Operation, table: SurfaceTable, stock: Stock): number | undefined {
  if ((op.kind !== 'pocket' && op.kind !== 'facing') || op.slope === undefined) return undefined
  const deepest = slopeDeepest(op, table, stock)
  const on = table.get(op.on)
  if (deepest === undefined || on.isNone()) return undefined
  const below = Math.min(deepest, materialUnder(op, on.unwrap(), stock) + SLOPE_BREAKOUT)
  return belowTop(table, op.on) + below
}

/**
 * A pocket's floor below the stock face (mm): a through pocket's the material an earlier setup
 * left under it (`throughDepths`, DF50), else its floor surface.
 */
const pocketFloor = (op: Operation, i: ToolCheckInput, table: SurfaceTable): number =>
  (op.kind === 'pocket' && op.through === true ? i.throughDepths?.get(op.id) : undefined) ??
  belowTop(table, `${op.id}.floor`)

/**
 * The depth of each cut below the stock face the `reach` rule compares with the stickout (mm):
 * pocket floor, hole (with breakthrough), profile cut, chamfer tip, facing depth.
 */
function reachDepth(op: Operation, i: ToolCheckInput, table: SurfaceTable): number {
  const { part, stock, tool } = i
  switch (op.kind) {
    case 'facing':
      return slopedBelowTop(op, table, stock) ?? belowTop(table, op.on) + op.depth.canonical
    case 'pocket':
      return (
        aboveOf(op, part, table) +
        (slopedBelowTop(op, table, stock) ?? pocketFloor(op, i, table)) +
        pocketBreakthrough(op, i)
      )
    case 'drilling': {
      const through = op.bottom === 'through'
      const left = through ? i.throughDepths?.get(op.id) : undefined
      const depth =
        left === undefined
          ? holeDepth(op, part.operations, stock, part.planes)
          : left - belowTop(table, op.on)
      const breakthrough = through && i.strategy.kind === 'drilling' ? i.strategy.breakthrough : 0
      return aboveOf(op, part, table) + belowTop(table, op.on) + depth + breakthrough
    }
    case 'profile': {
      const breakthrough = i.strategy.kind === 'profile' ? i.strategy.breakthrough : 0
      const material = i.throughDepths?.get(op.id) ?? profileMaterial(op, part, stock)
      return aboveOf(op, part, table) + op.depth.mapOr(material + breakthrough, (d) => d.canonical)
    }
    case 'chamfer': {
      const loop = loopCut(op, part.operations, stock, tool, part.planes, i.recesses)
      if (loop !== undefined) return belowTop(table, op.on) + loop
      const cut = chamferCuts(op, part.operations, stock, tool, part.planes, i.recesses)
      if (cut === undefined) return 0
      const plunged = i.strategy.kind === 'chamfer' && i.strategy.entry === 'plunge'
      return belowTop(table, op.on) + (plunged ? cut.plungeDepth : cut.contourDepth)
    }
    case 'line': {
      // DF147 SL3: a through Line goes through the material below its face + breakthrough
      const below = table
        .get(op.on)
        .mapOr(stock.thickness.canonical, (e) => e.faceZ.add(table.extent(e.direction)).toNumber())
      const breakthrough = i.strategy.kind === 'line' ? (i.strategy.breakthrough ?? 0) : 0
      return belowTop(table, op.on) + lineDeepest(op.depth, below + breakthrough)
    }
    case 'mark':
      // DF234 LZ7: no tool reaches anywhere for it
      return 0
  }
}

/**
 * Stock model SM-9: the plane rule's `reach` finding when the holder's sizes are known – a
 * warning that waits for the truth (`params.stock` `pending`): the collet nut goes below the stock
 * face, which is right in a cavity wider than the nut, and the toolpath's check against the stock
 * as cut (`plan/holder-stock.ts`) replaces it with its hits or clears it.
 * Doc: docs/modes/tool-holder.md#holder-against-the-stock
 */
export function reachPendingOf(f: Finding): Finding {
  const depth = typeof f.params['depth'] === 'number' ? f.params['depth'] : 0
  const stickout = typeof f.params['stickout'] === 'number' ? f.params['stickout'] : 0
  const r2 = (v: number) => Math.round(v * 100) / 100
  return {
    ...f,
    message: `the cut goes ${r2(depth)} mm deep with a ${r2(stickout)} mm stickout: the collet nut dips ${r2(depth - stickout)} mm below the stock top, which is checked against the stock as cut once the toolpath is generated`,
    params: { ...f.params, stock: 'pending' },
  }
}

/**
 * The minimum stickout of a plan operation (hardening DF130, mm): its deepest cut below the stock
 * top (as the `reach` check measures it) + `STICKOUT_CLEARANCE` for the collet nut; 0 without
 * operations. Not rounded. Doc: docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
 */
export function neededStickout(i: Omit<ToolCheckInput, 'stepdown'>): number {
  if (i.ops.length === 0) return 0
  const table = SurfaceTable.of(i.part.operations, i.stock, i.part.planes)
  return Math.max(...i.ops.map((op) => reachDepth(op, i, table))) + STICKOUT_CLEARANCE
}

/**
 * The reach and rigidity warnings (hardening DF75, DF130): a pocket deeper than the flutes (the
 * shank rubs the wall) and a stickout that reaches the deepest cut but leaves the collet nut less
 * than `STICKOUT_CLEARANCE` above the stock top (`shortStickout`; shorter than the cut is the
 * `reach` error), and a small tool set out much longer than the cut and its flutes need
 * (`longStickout`, DF166 R3, DF707).
 * Warnings: they never disqualify a tool. DF73's excess stickout warning for every tool is gone
 * (DF130: the minimum stickout is a read-out instead).
 * Doc: docs/modes/plan-v0.1.md#reach-and-rigidity-warnings-hardening-df73-df75
 */
export function rigidityFindings(i: Omit<ToolCheckInput, 'stepdown'>): Finding[] {
  const out: Finding[] = []
  const { tool } = i
  const table = SurfaceTable.of(i.part.operations, i.stock, i.part.planes)
  const D = tool.diameter.canonical
  const flute = tool.fluteLength.canonical
  const r2 = (v: number) => Math.round(v * 100) / 100
  // DF75: a pocket deeper than the flutes, unless the shank is reduced below D
  const reduced = tool.shankDiameter.mapOr(false, (s) => s.canonical < D - 0.01)
  if (!reduced)
    for (const op of i.ops) {
      if (op.kind !== 'pocket') continue
      const depth = belowTop(table, `${op.id}.floor`)
      if (depth > flute + EPS)
        out.push({
          field: 'tool',
          rule: 'shankRub',
          message: `pocket depth ${r2(depth)} mm is deeper than the flute length (${r2(flute)} mm): below the flutes the shank rubs the wall; check the flute length in the library or use a tool with longer flutes`,
          params: { depth, fluteLength: flute },
        })
    }
  // DF130: the collet nut passes within the clearance of the stock top
  if (i.ops.length === 0) return out
  const needed = neededStickout(i)
  const depth = needed - STICKOUT_CLEARANCE
  if (i.stickout < needed - EPS && i.stickout >= depth - EPS) {
    const at = Math.ceil(needed * 10 - 1e-6) / 10
    // DF138 F2: never suggest more than the tool gives with its minimum grip in the collet
    const usable = usableStickout(tool)
    const fix =
      needed > usable.max + EPS
        ? `${tooShortText(usable)}: use a longer tool`
        : chuckAtLeastText(needed, usable)
    out.push({
      field: 'stickout',
      rule: 'shortStickout',
      message: `stickout ${r2(i.stickout)} mm is shorter than the ${at} mm the deepest cut (${r2(depth)} mm) needs: the collet nut passes within ${STICKOUT_CLEARANCE} mm of the stock top; ${fix}`,
      params: { stickout: i.stickout, depth, needed },
    })
  }
  // DF166 R3: a small, slender tool set out much longer than the cut needs (warning only: no
  // derate of the feeds, plan-v0.1.md § Long stickout of a small tool)
  // DF707: the suggestion keeps the collet off the flutes
  const clear = shortestStickout(flute)
  const suggested = Math.max(needed, clear)
  const gain = (i.stickout / suggested) ** 3
  if (
    SIDE_CUTTING.has(tool.type) &&
    D < SMALL_TOOL_DIAMETER &&
    i.stickout > SLENDER_STICKOUT * D + EPS &&
    gain >= STIFFNESS_GAIN
  ) {
    const at = Math.ceil(suggested * 10 - 1e-6) / 10
    const why =
      clear > needed + EPS
        ? `but can go down to ${at} mm with the collet clear of its ${r2(flute)} mm flutes`
        : `but the deepest cut needs ${at} mm`
    const r1 = (v: number) => String(Math.round(v * 10) / 10)
    out.push({
      field: 'stickout',
      rule: 'longStickout',
      message: `the Ø${r2(D)} mm tool is set ${r2(i.stickout)} mm out (${r1(i.stickout / D)} × Ø) ${why}: chucked at ${at} mm it is ${r1(gain)} × stiffer and deflects that much less; chuck it shorter and set the stickout, or set the stickout to how it is chucked`,
      params: { stickout: i.stickout, suggested, diameter: D, stiffnessGain: gain },
    })
  }
  return out
}

/** Named stock sizes (mm) on the machine axes of one setup (`setupStockSize`). */
export interface AxisSizes {
  readonly x: readonly [string, number]
  readonly y: readonly [string, number]
  readonly z: readonly [string, number]
}

/**
 * Stock + clearance against the travel (sizes only: work zero on the table is unknown), with the
 * stock sizes in the setup's orientation (docs/modes/plan-v0.2.md#setups-from-face-directions).
 */
export function stockFindings(size: AxisSizes, clearance: number, machine: Machine): Finding[] {
  const out: Finding[] = []
  const fit = (axis: 'x' | 'y' | 'z', size: number, what: string) => {
    const travel = machine.travel[axis].canonical
    // v0.5 RV7: the marked work area less its margin (docs/modes/run.md#work-area-rv7)
    const usable = machine.usableTravel(axis)
    if (size > travel + EPS)
      out.push({
        field: 'machine',
        rule: 'travel',
        message: `${what} exceeds the ${axis.toUpperCase()} travel`,
        params: { axis, size, travel },
      })
    else if (size > usable + EPS)
      out.push({
        field: 'machine',
        rule: 'workArea',
        message: `${what} exceeds the ${axis.toUpperCase()} work area (${Math.round(usable * 100) / 100} mm with its margin)`,
        params: { axis, size, travel, workArea: usable },
      })
  }
  fit('x', size.x[1], `stock ${size.x[0]}`)
  fit('y', size.y[1], `stock ${size.y[0]}`)
  fit('z', size.z[1] + clearance, `stock ${size.z[0]} + clearance height`)
  return out
}

/** Feed rates against the axes they move and the spindle speed against the spindle range. */
export function feedFindings(feeds: ResolvedFeeds, machine: Machine): Finding[] {
  const out: Finding[] = []
  const f = feeds.fields
  const maxXY = Math.min(machine.maxFeedRate.x.canonical, machine.maxFeedRate.y.canonical)
  const maxZ = machine.maxFeedRate.z.canonical
  f.feedRate.map((v) => {
    if (v.value > maxXY + EPS)
      out.push({
        field: 'feedRate',
        rule: 'maxFeedRate',
        message: 'feed rate exceeds the X/Y max feed rate',
        params: { feedRate: v.value, max: maxXY },
      })
  })
  f.plungeRate.map((v) => {
    if (v.value > maxZ + EPS)
      out.push({
        field: 'plungeRate',
        rule: 'maxFeedRate',
        message: 'plunge rate exceeds the Z max feed rate',
        params: { plungeRate: v.value, max: maxZ },
      })
  })
  f.spindleSpeed.map((v) => {
    const min = machine.spindle.minSpeed.mapOr(0, (q) => q.canonical)
    const max = machine.spindle.maxSpeed.canonical
    if (v.value < min - EPS || v.value > max + EPS)
      out.push({
        field: 'spindleSpeed',
        rule: 'spindleRange',
        message: 'spindle speed is outside the spindle range (GRBL clamps silently)',
        params: { spindleSpeed: v.value, min, max },
      })
  })
  return out
}

/**
 * `rectangleWallCorner` on `cornerFace`; PF6: with `atStock` (a plan of several parts) the centre
 * is a stock position, so the face is the frame's rectangle where it lies on the face.
 */
function wallCorner(
  centre: readonly [number, number],
  rect: Parameters<typeof rectangleWallCorner>[1],
  direction: Direction,
  part: { readonly frame?: PartFrame | undefined },
  stock: Stock,
  atStock: boolean,
): boolean {
  const face =
    (atStock ? partFace(part.frame, stock, direction) : undefined) ??
    cornerFace(direction, part, stock)
  return rectangleWallCorner(centre, rect, face)
}

/**
 * The face a rectangle pocket's stored corners are tested against (`rectangleWallCorner`): the
 * stock face, or (PF3) on a framed part's top or bottom the part frame from part zero, whose
 * sides open into the waste. Doc: docs/plans/proposal-stock-and-part.md#implementation-pf3
 */
function cornerFace(
  direction: Direction,
  part: { readonly frame?: PartFrame | undefined },
  stock: Stock,
): { readonly length: number; readonly width: number } {
  const framed = partFace(part.frame, stock, direction)
  if (framed !== undefined) return { length: framed.length, width: framed.width }
  return localStock(direction, {
    length: stock.length.canonical,
    width: stock.width.canonical,
    thickness: stock.thickness.canonical,
  })
}
