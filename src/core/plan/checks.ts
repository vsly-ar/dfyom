/**
 * Tool checks per operation (failing = `plan.check`) and machine checks (warnings).
 * Doc: docs/modes/plan-v0.1.md#tool-assignment-and-checks, docs/modes/plan-v0.1.md#plan-record
 *
 * Pure: inputs are models, outputs are issue lists; values in canonical mm, °, rpm, mm/min.
 */
import { z } from 'zod'
import {
  flatDepth,
  effectiveTolerance,
  lineDeepest,
  type Operation,
  type Part,
} from '../design/operation'
import { relievesCorners } from '../design/relief-tools'
import { materialUnder, slopeDeepest } from '../design/slope-depth'
import { operationBox, planeAbove, SurfaceTable } from '../design/surfaces'
import { SLOPE_BREAKOUT } from '../geometry/slope'
import type { Machine } from '../library/machine'
import { stickoutRange, toolLengthsOf } from '../library/stickout'
import type { Stock } from '../library/stock'
import { partFace } from '../design/workpiece'
import type { PartFrame } from '../design/operation'
import type { ToolType } from '../library/tool.dto'
import type { Tool } from '../library/tool'
import type { Quantity } from '../quantity/quantity'
import { None } from '../../shared/result'
import type { AppError } from '../../shared/errors/app-error'
import type { ResolvedFeeds } from './feeds'
import type { ChamferRecesses, ResolvedStrategy } from './strategy'
import {
  chamferCuts,
  holeDepth,
  loopCut,
  materialBelow,
  roundChamferFit,
  toolRoom,
} from './strategy'
import { boresHole, chamferFit } from '../geometry/tool-fit'
import { localStock, type Direction } from '../geometry/face'
import { PLANE_ID_PATTERN } from '../geometry/plane'
import { rectangleWallCorner } from '../geometry/open-sides'
import { shapeCentre } from '../design/anchor'
import { dfmTool } from '../design/tool-choice'
import { SPOT_ANGLE, SPOT_NEEDS_V_BIT, spotFit, spotWallUnfit, V_BIT_ON_HOLE } from '../design/spot'
import { STICKOUT_CLEARANCE, type UsableStickout } from './workholding/envelope'

/**
 * An overcut of a program that exists: it stops the export and the start until the user continues
 * anyway, never the generation (docs/architecture/stock-model.md#continue-anyway).
 */
export const isOvercut = (w: Pick<PlanWarning, 'code' | 'severity'>): boolean =>
  w.code === 'plan.overcut' && w.severity === 'error'

export const PLAN_WARNING_CODES = [
  'plan.check',
  'plan.order',
  'plan.loosePiece',
  // docs/modes/onion-skin.md#checks-and-findings
  'plan.skinLoose',
  'plan.skinByHand',
  'plan.skinGone',
  'plan.skinThick',
  'plan.tabsGone',
  // DF1293: docs/architecture/workers.md#a-failed-evaluation-is-said-df1293
  'plan.partFailed',
  // RE4: docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut
  'plan.edgeBreak',
  // RE7: docs/modes/edge-chamfers.md#stretches
  'plan.chamferPartly',
  'plan.chamferNone',
  'plan.chamferOffcut',
  // DF1683: docs/modes/edge-chamfers.md#the-warning-point-on-a-finished-floor
  'plan.tipOnFloor',
  // DF998: docs/plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998
  'plan.facingClosed',
  // DF988: docs/modes/plan-v0.1.md#a-face-that-stays-df988
  'plan.facingFinish',
  // DF1235, DF1236: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
  'plan.rawTop',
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
  // DF984: docs/modes/plan-v0.4.md#passes-with-their-own-tool-df984
  'plan.toolOrder',
  // AC7b: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
  'plan.adaptiveWiden',
  // DF1161: docs/plans/proposal-adaptive-clearing.md#partly-cleared-pockets-df1161
  'plan.adaptiveUnused',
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
  // DF1404: docs/modes/plan-v0.2.md#a-v-bit-of-another-angle-df1404
  'plan.vBitAngle',
  'plan.toolUnresolved',
  'plan.libraryBlocked',
  'plan.rebuildBlocked',
  // DF702: docs/modes/plan-v0.1.md#the-plans-stock-copy-df697
  'plan.stockChanged',
  // DF1532: docs/architecture/library.md#shape-df1532
  'plan.stockShape',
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
  // docs/architecture/stock-model.md#overcut-check
  'plan.overcut',
  // the part is no longer its model: docs/modes/reference-model.md#match-with-the-model
  'plan.modelDiffers',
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
  // SF4: docs/architecture/feeds-speeds.md#entered-values-far-above-the-suggestion-sf4
  'feeds.farAbove',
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
  // DF1359: its pass has its own (docs/modes/surface-finish.md#plan)
  surfaceFinish: [],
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
   * DF942: whether a tool of this Ø (mm) leaves material at a corner of rectangle pocket
   * `operationId` on a framed part, by its toolpath's rule (`framedWallCorner`, pocket-opening.ts);
   * undefined for a pocket without a part frame on its face.
   */
  readonly framedCorner?: (operationId: string, diameter: number) => boolean | undefined
  /**
   * Through depth (mm) by design operation id of the through profiles (DF50), through holes
   * (DF61) and through pockets (patterns P4) over material an earlier setup cleared
   * (`planThroughDepths`); the others cut the stock thickness.
   */
  readonly throughDepths?: ReadonlyMap<string, number>
  /** DF679: the walls around the part's chamfers (`planRecesses`). */
  readonly recesses?: ChamferRecesses
  readonly tool: Tool
  /** The stickout the tool runs with in the plan, mm (`plan/stickout.ts`). */
  readonly stickout: number
  /**
   * How deep the tool reaches below the stock top before its nut meets it, mm: its max stickout, or
   * the set one. Absent = `stickout`.
   */
  readonly reach?: number
  /** Resolved stepdown (facing), mm; None when not resolved. */
  readonly stepdown?: number
  /** Resolved strategy (breakthrough of profiles and through holes). */
  readonly strategy: ResolvedStrategy
  /**
   * DF601: a loop chamfer's bevel roughing by a flat end mill (edge-chamfers.md § Roughing a wide
   * bevel); absent for every other operation.
   */
  readonly bevelRough?: 'rough' | 'finish'
  /** FP1: a facing's floor pass of its own tool: a bull nose too. */
  readonly ownFloor?: boolean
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
export const aboveOf = (op: Operation, part: Part, table: SurfaceTable): number =>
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

/** The plan's rule of a spot's failed fit rule: `spotAngle`, `spotDiameter`, … (DF1294). */
const spotRule = (rule: string): string =>
  rule === 'reach' ? rule : `spot${rule[0]!.toUpperCase()}${rule.slice(1)}`

/** The tool checks of the table (docs/modes/plan-v0.1.md#tool-assignment-and-checks). */
export function toolFindings(
  i: ToolCheckInput,
): (Finding & { readonly severity?: PlanWarning['severity'] })[] {
  const out: (Finding & { readonly severity?: PlanWarning['severity'] })[] = []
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
  // DF1294: a spot is a V-bit's plunge
  const spots = i.ops.some((o) => o.kind === 'drilling' && o.bottom === 'spot')
  const types: readonly ToolType[] = stepped
    ? ['flatEndMill']
    : fillet
      ? FILLET_TOOL_TYPES
      : i.ownFloor === true
        ? ['flatEndMill', 'bullNoseEndMill']
        : TOOL_TYPES_FOR[kind]
  if (kind === 'drilling' && spots !== (tool.type === 'chamferMill')) {
    const unfit = spots ? SPOT_NEEDS_V_BIT : V_BIT_ON_HOLE
    add('tool', 'toolType', unfit.detail, { toolType: tool.type, ...numeric(unfit.values) })
    return out
  } else if (!spots && !types.includes(tool.type)) {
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
          // part's top or bottom, on or beyond the part frame (stored positions are in it), where
          // the toolpath opens them into the waste (DF942)
          (i.framedCorner?.(op.id, D) ??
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
            ))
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
            add(
              'tool',
              'floorRadius',
              'a floor fillet needs a bull nose end mill of the same corner radius',
              {
                floorRadius,
                cornerRadius: re,
              },
            )
        } else if (tool.type !== 'flatEndMill')
          add('tool', 'floorRadius', 'a sharp floor needs a flat end mill', { floorRadius })
        break
      }
      case 'drilling': {
        const hole = op.diameter.canonical
        if (op.bottom === 'spot') {
          const spot = {
            diameter: hole,
            angle: op.pointAngle.mapOr(SPOT_ANGLE, (q) => q.canonical),
          }
          // the reach is judged below, with the stickout the plan uses
          const { reach: _, ...v } = dfmTool(tool)
          const unfit = spotFit(v, spot) ?? spotWallUnfit(v, spot, i.recesses?.get(op.id))
          if (unfit !== undefined)
            add('tool', spotRule(unfit.rule), unfit.detail, numeric(unfit.values))
          break
        }
        const through = op.bottom === 'through'
        const depth = holeLength(op, i, table)
        const breakthrough = through && i.strategy.kind === 'drilling' ? i.strategy.breakthrough : 0
        // DF409: through the stock above an unfaced plane first
        const above = aboveOf(op, part, table)
        if (tool.type === 'drill') {
          if (!withinTolerance(D, op.diameter, op, part))
            add('tool', 'drillDiameter', 'drill diameter must equal the hole diameter', {
              diameter: D,
              hole,
              bottom: op.bottom,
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
          if (op.bottom === 'drillPoint')
            add('tool', 'drillPoint', 'an end mill cannot make a drill point bottom')
          else if (!boresHole(D, hole))
            add('tool', 'helixDiameter', 'helical boring needs hole/2 < D < hole diameter', {
              diameter: D,
              hole,
              bottom: op.bottom,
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
        break
      }
      case 'chamfer': {
        // plan-v0.4.md § Tool checks for chamfer mills: the design's fit row (angle, tip; shank
        // and bore when cut in levels, DF142), then reach to the tip of the resolved entry
        const loop = loopCut(op, part.operations, stock, tool, part.planes, i.recesses)
        const round =
          loop === undefined && i.bevelRough === 'rough'
            ? chamferCuts(op, part.operations, stock, tool, part.planes, i.recesses)
            : undefined
        const terraced = i.bevelRough === 'rough' ? (loop ?? round?.contourDepth) : undefined
        if (terraced !== undefined) {
          // DF601: the terraces reach the bevel's depth with the flutes (BR-B)
          if (terraced > flute + EPS)
            add('tool', 'fluteLength', 'chamfer depth must be at most the flute length', {
              depth: terraced,
              fluteLength: flute,
            })
          // DF954: it goes down in the hole (BR-F)
          if (round !== undefined && D > round.edgeDiameter - EPS)
            add(
              'tool',
              'roughAir',
              "the roughing end mill must be narrower than the bevel's hole",
              {
                diameter: D,
                hole: round.edgeDiameter,
              },
            )
          break
        }
        if (loop !== undefined) {
          // a general edge (edge-chamfers.md § Tool): angle and slant (one ring), then reach
          const bevel = {
            width: op.width.canonical,
            angle: op.angle.canonical,
            ...(op.radius === undefined ? {} : { radius: op.radius.canonical }),
            ...(op.edgeSide.isNone() ? {} : { wall: op.edgeSide.unwrap() }),
            ...toolRoom(op, part.operations, stock, part.planes, i.recesses),
          }
          const cone = {
            diameter: D,
            ...(tool.angle.isSome() ? { angle: tool.angle.unwrap().canonical } : {}),
            tipDiameter: tool.tipDiameterMm,
          }
          const unfit = chamferFit(
            {
              type: tool.type,
              ...cone,
              ...(tool.shankDiameter.isSome() && {
                shankDiameter: tool.shankDiameter.unwrap().canonical,
              }),
              // EB6: a corner rounding end mill's radius
              ...(tool.cornerRadius.isSome() && {
                cornerRadius: tool.cornerRadius.unwrap().canonical,
              }),
            },
            bevel,
          )
          if (unfit !== undefined) {
            add('tool', unfit.rule, unfit.detail, numeric(unfit.values))
            break
          }
          break
        }
        const plunged = i.strategy.kind === 'chamfer' && i.strategy.entry === 'plunge'
        const unfit = roundChamferFit(
          op,
          {
            allOps: part.operations,
            stock,
            ...(part.planes === undefined ? {} : { planes: part.planes }),
            ...(i.recesses === undefined ? {} : { recesses: i.recesses }),
          },
          tool,
          plunged ? 'plunge' : 'contour',
        )
        if (unfit !== undefined) add('tool', unfit.rule, unfit.detail, numeric(unfit.values))
        break
      }
    }
  }
  const reach = i.reach ?? i.stickout
  for (const op of i.ops) {
    // a drill's point goes below the full Ø
    const depth = reachDepth(op, i, table) + (op.kind === 'drilling' ? drillPoint(tool) : 0)
    if (depth > reach + EPS) out.push(reachFinding(tool, depth, reach))
  }
  return out
}

/** `reach`: a cut deeper than the tool goes with its nut above the stock top. */
export function reachFinding(tool: Pick<Tool, 'name'>, depth: number, reach: number): Finding {
  const cut = Math.round(depth * 100) / 100
  const most = Math.floor(reach * 10 + 1e-6) / 10
  return {
    field: 'stickout',
    rule: 'reach',
    message: `the cut is ${cut} mm deep, ${tool.name} reaches ${most} mm`,
    params: { depth, reach },
  }
}

/** A drill's point below its full Ø (mm); 0 for every other tool. */
export const drillPoint = (tool: Tool): number =>
  tool.type === 'drill'
    ? tool.diameter.canonical /
      2 /
      Math.tan((tool.pointAngle.mapOr(118, (q) => q.canonical) * Math.PI) / 360)
    : 0

export { STICKOUT_CLEARANCE, type UsableStickout }

/** The stickouts a tool can be told to take in a remedy (mm); the collet depth is not read here. */
export function usableStickout(tool: Parameters<typeof toolLengthsOf>[0]): UsableStickout {
  const { min, max } = stickoutRange(toolLengthsOf(tool), None)
  return { min: Math.min(min, max), max }
}

const r2 = (v: number) => Math.round(v * 100) / 100

/**
 * The remedy of a nut, body or module that meets something because the tool is not far enough out:
 * the recommended stickout when a shorter one was set and the recommended one clears it, else the
 * needed length, else (`tooLong`) that the tool does not go that far.
 */
export function stickoutRemedy(
  needed: number,
  usable: UsableStickout | undefined,
  recommended?: number,
): { readonly text: string; readonly tooLong: boolean } {
  if (recommended !== undefined && recommended >= needed - EPS)
    return { text: `use the recommended stickout, ${r2(recommended)} mm`, tooLong: false }
  if (usable !== undefined && needed > usable.max + 1e-6)
    return { text: tooShortText(usable), tooLong: true }
  // DF707: never one that puts the collet on the flutes
  const least = Math.max(needed, usable?.min ?? 0)
  return {
    text: `set the stickout to at least ${Math.ceil(least * 10 - 1e-6) / 10} mm`,
    tooLong: false,
  }
}

/** "the tool goes at most 28.5 mm out": a needed stickout past its max (DF138 F2). */
export const tooShortText = (u: Pick<UsableStickout, 'max'>): string =>
  `the tool goes at most ${Math.floor(Math.max(0, u.max) * 10 + 1e-6) / 10} mm out`

/** A through pocket's breakthrough (patterns P4; its floor is the opposite face); else 0. */
const pocketBreakthrough = (op: Operation, i: Pick<ToolCheckInput, 'strategy'>): number =>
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
const pocketFloor = (
  op: Operation,
  i: Pick<ToolCheckInput, 'throughDepths'>,
  table: SurfaceTable,
): number =>
  (op.kind === 'pocket' && op.through === true ? i.throughDepths?.get(op.id) : undefined) ??
  belowTop(table, `${op.id}.floor`)

/**
 * A hole's own depth below its `on` surface (mm), without breakthrough and tip: a through hole over
 * material an earlier setup cleared goes through what is left there (DF61).
 */
const holeLength = (
  op: Extract<Operation, { kind: 'drilling' }>,
  i: Pick<ToolCheckInput, 'part' | 'stock' | 'throughDepths'>,
  table: SurfaceTable,
): number => {
  const left = op.bottom === 'through' ? i.throughDepths?.get(op.id) : undefined
  return left === undefined
    ? holeDepth(op, i.part.operations, i.stock, i.part.planes)
    : left - belowTop(table, op.on)
}

/**
 * DF1539: the deepest hole of a drilling (mm), with the stock an unfaced plane leaves above it
 * (DF409): one speed and feed cut them all.
 * Doc: docs/architecture/feeds-speeds.md#drills-uxp1
 */
export function deepestHole(
  i: Pick<ToolCheckInput, 'ops' | 'part' | 'stock' | 'throughDepths'>,
): number {
  const table = SurfaceTable.of(i.part.operations, i.stock, i.part.planes)
  return Math.max(
    0,
    ...i.ops.map((o) =>
      o.kind === 'drilling' ? aboveOf(o, i.part, table) + holeLength(o, i, table) : 0,
    ),
  )
}

/**
 * The depth of each cut below the stock face the `reach` rule compares with the stickout (mm):
 * pocket floor, hole (with breakthrough), profile cut, chamfer tip, facing depth.
 */
function reachDepth(
  op: Operation,
  i: Omit<ToolCheckInput, 'stepdown' | 'stickout'>,
  table: SurfaceTable,
): number {
  const { part, stock, tool } = i
  switch (op.kind) {
    case 'facing':
      return slopedBelowTop(op, table, stock) ?? belowTop(table, op.on) + flatDepth(op)
    case 'pocket':
      return (
        aboveOf(op, part, table) +
        (slopedBelowTop(op, table, stock) ?? pocketFloor(op, i, table)) +
        pocketBreakthrough(op, i)
      )
    case 'drilling': {
      const through = op.bottom === 'through'
      const depth = holeLength(op, i, table)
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
    case 'surfaceFinish':
      // the spots' own depth is far under the reach's rounding
      return belowTop(table, op.on)
  }
}

/**
 * The stickout a plan operation's cut needs (hardening DF130, mm): its deepest cut below the stock
 * top (as the `reach` check measures it) + `STICKOUT_CLEARANCE` for the collet nut; 0 without
 * operations. Not rounded. Doc: docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
 */
export function neededStickout(i: Omit<ToolCheckInput, 'stepdown' | 'stickout'>): number {
  if (i.ops.length === 0) return 0
  const table = SurfaceTable.of(i.part.operations, i.stock, i.part.planes)
  return Math.max(...i.ops.map((op) => reachDepth(op, i, table))) + STICKOUT_CLEARANCE
}

/**
 * The wall a shank as wide as the cutter rubs where it is deeper than the flutes (mm): a pocket's,
 * and since DF945, when reach began to count to the max stickout instead of the flutes, that of a
 * hole bored or a line slotted with an end mill. (A drill and a profile must have the flutes.)
 */
function rubbedWall(
  op: Operation,
  i: Omit<ToolCheckInput, 'stepdown' | 'stickout'>,
  table: SurfaceTable,
): { readonly what: string; readonly depth: number } | undefined {
  if (op.kind === 'pocket') return { what: 'pocket', depth: belowTop(table, `${op.id}.floor`) }
  const endMill = i.tool.type.endsWith('EndMill') && i.tool.type !== 'taperedBallEndMill'
  if (!endMill || (op.kind !== 'drilling' && op.kind !== 'line')) return undefined
  return {
    what: op.kind === 'line' ? 'line' : 'hole',
    depth: reachDepth(op, i, table) - belowTop(table, op.on),
  }
}

/**
 * The rigidity warning (hardening DF75): a pocket, bore or line deeper than the flutes, where the
 * shank rubs the wall. It never disqualifies a tool.
 * Doc: docs/modes/plan-v0.1.md#reach-and-rigidity-warnings-hardening-df73-df75
 */
export function rigidityFindings(i: Omit<ToolCheckInput, 'stepdown' | 'stickout'>): Finding[] {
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
      const wall = rubbedWall(op, i, table)
      if (wall === undefined) continue
      const { what, depth } = wall
      if (depth > flute + EPS)
        out.push({
          field: 'tool',
          rule: 'shankRub',
          message: `${what} depth ${r2(depth)} mm is deeper than the flute length (${r2(flute)} mm): below the flutes the shank rubs the wall; check the flute length in the library or use a tool with longer flutes`,
          params: { depth, fluteLength: flute },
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
    // off, which only a brush is (docs/modes/surface-finish.md#the-spindle-stays-off)
    if (v.value === 0) return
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
