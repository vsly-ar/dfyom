/**
 * Plan findings of general shapes (v0.3 T1/T2 wiring): `plan.restMaterial` (warning) where the
 * plan's tool leaves material in a pocket's necks, and `plan.stepoverClamped` (info, T-H) where the
 * region generators clamp the stepover to the tool radius. They need the 2D port, so only
 * `plan.warning.list` (which has `services.region2d`) lists them; neither ever blocks.
 * Heatsink presets H2 (Q208): `plan.thinWallFinish` (info, at Finish stepdown) on a pattern pocket
 * whose finishing ring runs round a web (inverted: island) of at most `THIN_WALL` in levels deeper
 * than `THIN_WALL`; its fix sets the finish stepdown to `THIN_WALL`.
 * Doc: docs/modes/plan-v0.3.md#wiring-t1-t2, docs/modes/pattern-presets.md#implementation-h2
 */
import { isGeneralShape, type Operation } from '../design/operation'
import { relievesCorners } from '../design/relief-tools'
import type { Region2dPort } from '../geometry/2d/port'
import { keepUnlessTrapped, portMemo } from '../geometry/2d/traps'
import { isAnalyticOperation, type OperationGeometry, type Vec2 } from '../geometry/model'
import { pocketRegion } from '../geometry/outline'
import { localStock } from '../geometry/face'
import { openReach, openRegion, opensStock, type FaceRect } from '../geometry/open-sides'
import type { Region } from '../geometry/2d/model'
import { FIT_SLACK, shapeMeasure } from '../geometry/shape-measure'
import { Ok, type AppResult } from '../../shared/result'
import { toolpathTool } from '../toolpath/inputs'
import { keptFromOthers } from '../toolpath/requests/waste'
import { clearingStep, stepoverClamped } from '../toolpath/region-pocket'
import { profileStep, profileStepClamped } from '../toolpath/region-profile'
import {
  findRestMaterial,
  movedPiece,
  type Place,
  type RestPiece,
} from '../geometry/2d/rest-material'
import { toolRoom } from '../geometry/2d/tool-room'
import { TOOL_FIT_TOLERANCE } from '../toolpath/pocket'
import { slotSplit } from '../geometry/slots'
import { patternWebUnder } from '../design/pattern/pattern'
import type { PlanWarning } from './checks'
import { clearedElsewhere, type Elsewhere, type PathOf } from './cleared-elsewhere'
import { evaluateOperation, type OperationEvaluation } from './evaluate'
import { findingScope, placeToken } from './finding-key'
import type { LoadedPlan } from './plan'
import type { ResolvedStrategy } from './strategy'
import { planGeometry } from './through'
import { withoutHolding } from './unheld'
import { closedFrameEnds, keptByOthers, planPocketOpening } from './pocket-opening'

/**
 * Q208: a web this thin or thinner is finished in levels of at most this much (mm): a free-standing
 * aluminium wall under 3 mm bends when one full-height finishing level loads it.
 */
export const THIN_WALL = 3

type Pocket = Extract<OperationGeometry, { kind: 'pocket' }>

/** Rounded for messages (params keep the exact value). */
const mm = (v: number): string => String(Math.round(v * 1000) / 1000)

/**
 * The shape findings of the plan's pocket and profile operations with their tool and resolved
 * stepover. Plain v0.1 rectangles and circles keep the v0.1 generators and get none. A geometry
 * mapping failure is left to the toolpath job, which reports it. DF1410: material another operation
 * takes (`pathOf`: by its current toolpath) is not named as rest. `only`: of that operation.
 */
export function shapeFindings(
  plan: LoadedPlan,
  port: Region2dPort,
  pathOf: PathOf,
  only?: string,
): PlanWarning[] {
  const elsewhere = clearedElsewhere(plan, port, pathOf)
  const general = plan.operations
    .filter((op) => only === undefined || op.id === only)
    .map((op) => evaluateOperation(plan, op, undefined, undefined, undefined, port))
    .filter((e) => (e.kind === 'pocket' || e.kind === 'profile') && e.tool.isSome())
  if (general.length === 0) return []
  // only parts with a general shape pay for the geometry mapping
  const isGeneral = (o: Operation) =>
    (o.kind === 'pocket' || o.kind === 'profile') &&
    (isGeneralShape(o.shape) ||
      relievesCorners(o) ||
      (o.kind === 'profile' && (o.side === 'on' || o.depth.isSome() || o.tabs.positions.isSome())))
  if (!general.some((e) => e.ops.some(isGeneral))) return []
  const byId = planGeometry(plan, port)
  const size = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const out: PlanWarning[] = []
  for (const e of general) {
    const tool = toolpathTool(e.tool.unwrap(), e.planOperation.tool ?? '')
    const stepover = e.feeds.andThen((f) => f.fields.stepover).map((v) => v.value)
    const planOperationId = e.planOperation.id
    for (const o of e.ops) {
      const g = byId.get(o.id)
      if (g === undefined || (g.kind !== 'pocket' && g.kind !== 'profile')) continue
      if (isAnalyticOperation(g)) continue
      const blind = g.kind === 'profile' && g.depth !== undefined
      // DF1487: a decorative or slope pass has a spacing of its own, no offset clearing
      if (stepover.isSome() && e.decor === undefined) {
        const asked = stepover.unwrap()
        const clamped =
          g.kind === 'pocket'
            ? stepoverClamped(tool, asked)
            : profileStepClamped(tool, asked, blind)
        if (clamped) {
          const effective =
            g.kind === 'pocket' ? clearingStep(tool, asked) : profileStep(tool, asked, blind)
          const half = tool.cornerRadius === 0 || (g.kind === 'profile' && !blind)
          out.push({
            code: 'plan.stepoverClamped',
            severity: 'info',
            planOperationId,
            field: 'stepover',
            rule: 'offsetClearing',
            message: `stepover clamped to ${mm(effective)} mm (${half ? 'half the tool' : 'the flat radius'}) for offset clearing of ${g.id}`,
            params: { operation: g.id, stepover: asked, effective },
          })
        }
      }
      // DF108: a pattern's roughing leaves rest on purpose (its pocket cuts it)
      if (g.kind !== 'pocket' || g.roughing === true) continue
      out.push(...thinWallFinish(plan, port, o, g, e.strategy, tool.diameter, planOperationId))
      // a pocket on the stock edge is cut as its open region (DF61): its rest inside the stock
      const R = tool.diameter / 2
      const face = localStock(g.direction ?? '+z', size)
      const { rest, atFrame, sides } = measured(plan, port, e, g, R, face)
      const [x0, y0] = sides.at ?? [0, 0]
      const inFace = (p: readonly number[]) =>
        p[0]! >= x0 && p[0]! <= x0 + sides.length && p[1]! >= y0 && p[1]! <= y0 + sides.width
      // DF1365: a pattern's drawing is cut as far as the tool goes: one finding for all of it
      const by = { op: planOperationId, radius: R }
      const standing = (piece: RestPiece) =>
        keptStanding(port, piece, g, elsewhere, () => stays(elsewhere, g, by, piece, inFace))
      if (g.cells === true) out.push(...cellsUncut(port, g, R, face, planOperationId, standing))
      // DF942: what stays at the part frame where the tool can't run past it
      for (const { piece, scope } of atFrame.flatMap(standing))
        out.push({
          code: 'plan.restMaterial',
          severity: 'warning',
          planOperationId,
          field: 'tool',
          rule: 'restAtFrame',
          message: `${mm(piece.area)} mm² of ${g.id} near (${mm(piece.at[0])}, ${mm(piece.at[1])}) stays uncut: the tool can't run past the part frame there`,
          params: restParams(g, piece, scope),
        })
      if (rest.isErr()) continue
      for (const { piece, scope } of rest.unwrap().flatMap(standing))
        out.push({
          code: 'plan.restMaterial',
          severity: 'warning',
          planOperationId,
          field: 'tool',
          rule: 'restMaterial',
          message: `${mm(piece.area)} mm² of ${g.id} near (${mm(piece.at[0])}, ${mm(piece.at[1])}) stays uncut: a neck is narrower than the tool`,
          params: restParams(g, piece, scope),
        })
    }
  }
  return out
}

/** What the tool of an operation leaves of a pocket, whatever the other operations take of it. */
interface Measured {
  readonly rest: AppResult<readonly RestPiece[]>
  /** DF942: what stays at the part frame where the tool can't run past it. */
  readonly atFrame: readonly RestPiece[]
  /** The face as the pocket opens into it. */
  readonly sides: FaceRect
}

const measures = portMemo<LoadedPlan, Measured>()

/** `measure`, kept while only clamps move (DF1260). */
function measured(
  plan: LoadedPlan,
  port: Region2dPort,
  e: OperationEvaluation,
  g: Pocket,
  R: number,
  face: FaceRect,
): Measured {
  const view = withoutHolding(plan)
  const id = e.planOperation.id
  return measures(
    view,
    port,
    () => {
      const op = view.operations.find((o) => o.id === id) ?? e.planOperation
      const { strategy } = evaluateOperation(view, op, undefined, undefined, undefined, port)
      return measure(view, port, strategy, g, R, face)
    },
    `${id}|${g.id}`,
  )
}

function measure(
  plan: LoadedPlan,
  port: Region2dPort,
  strategy: ResolvedStrategy,
  g: Pocket,
  R: number,
  face: FaceRect,
): Measured {
  // H3: the slot rule's slots (as wide as the tool, DF164: or narrow) leave nothing: taken
  // out first, as the DFM's rest check does (shape-measure.ts); a closed one's round ends
  // are the tool's own
  const allowance = 'finishAllowance' in strategy ? strategy.finishAllowance : 0
  // PF3: on a framed part's top or bottom the open sides are the frame's (the waste past it),
  // where the toolpath opens them (DF942)
  const framed = planPocketOpening(plan, g.id, strategy, port)
  const whole = pocketRegion(g).region
  const own = slotSplit(whole, 2 * R, allowance, face, port, framed?.slots).region
  const sides: FaceRect = framed?.sides ?? face
  const [x0, y0] = sides.at ?? [0, 0]
  const inFace = (p: readonly number[]) =>
    p[0]! >= x0 && p[0]! <= x0 + sides.length && p[1]! >= y0 && p[1]! <= y0 + sides.width
  const open = opensStock(port, own, sides)
  const region: AppResult<Region> =
    g.cells === true
      ? Ok({ pieces: [] })
      : open
        ? openRegion(port, own, sides, openReach(R, 0)).andThen((r) =>
            keptFromOthers(port, r, framed?.waste),
          )
        : Ok(own)
  // a whole region the tool does not enter is `regionFindings`' (DF1399): a neck is part of one
  const rest = region
    .andThen((region) => toolRoom(port, region, R, TOOL_FIT_TOLERANCE))
    .andThen(({ entered, tight }) =>
      findRestMaterial(port, { pieces: [...entered] }, R).andThen((a) =>
        findRestMaterial(port, { pieces: [...tight] }, R - TOOL_FIT_TOLERANCE).map((b) => [
          ...a,
          ...b,
        ]),
      ),
    )
    .map((pieces) => (open ? pieces.filter((p) => inFace(p.at)) : pieces))
  const atFrame =
    framed === undefined
      ? []
      : [
          ...closedFrameEnds(whole, 2 * R, allowance, framed),
          ...keptByOthers(port, own, R, allowance, framed),
        ]
  return { rest, atFrame, sides }
}

/** A place that stays uncut, as far as no other operation takes it. */
interface Standing {
  readonly piece: RestPiece
  /** The middle of the whole place: a dismissal holds whatever part of it another one takes. */
  readonly scope: Vec2
}

const standings = new WeakMap<
  RestPiece,
  { readonly reads: readonly unknown[]; readonly left: readonly Standing[] }
>()

/**
 * `stays` of a piece of `Measured`, kept with it: the piece belongs to one operation of one plan
 * without its workholding, so only the toolpaths and the clamps can change the answer.
 */
function keptStanding(
  port: Region2dPort,
  piece: RestPiece,
  g: Pocket,
  elsewhere: Elsewhere,
  compute: () => readonly Standing[],
): readonly Standing[] {
  if (piece.place === undefined) return compute()
  const reads = elsewhere.reads(piece.place.box, g)
  const known = standings.get(piece)
  if (known?.reads.length === reads.length && known.reads.every((x, i) => x === reads[i]))
    return known.left
  return keepUnlessTrapped(port, compute, (left) => standings.set(piece, { reads, left }))
}

/** The place of a piece within its face: a piece belongs to one pocket of one face. */
const onFace = new WeakMap<RestPiece, Place>()

/** What of `piece` stays (DF1410); none when the others take all of it. */
function stays(
  elsewhere: Elsewhere,
  g: Extract<OperationGeometry, { kind: 'pocket' }>,
  by: { readonly op: string; readonly radius: number },
  piece: RestPiece,
  inFace: (p: Vec2) => boolean,
): Standing[] {
  const { place, area, at } = piece
  if (place === undefined) return [{ piece, scope: at }]
  // past the face there is nothing to cut
  let on = onFace.get(piece)
  if (on === undefined)
    onFace.set(piece, (on = { box: place.box, holds: (p) => inFace(p) && place.holds(p) }))
  const left = elsewhere.left(on, g, by)
  if (left === undefined) return []
  return [{ piece: { ...piece, area: area * left.share, at: left.at ?? at }, scope: at }]
}

/** One place that stays uncut; its `scope` from the shape's centre, so a moved shape keeps it. */
const restParams = (
  g: Extract<OperationGeometry, { kind: 'pocket' }>,
  { area, at }: RestPiece,
  scope: Vec2,
): PlanWarning['params'] => ({
  operation: g.id,
  area,
  u: at[0],
  v: at[1],
  scope: placeToken([scope[0] - g.shape.center[0], scope[1] - g.shape.center[1]]),
})

/**
 * DF1365: what the plan's tool leaves of a pattern's cells of a named shape, as one finding (the
 * design's `dfm.restMaterial`, with the tool the plan cuts with).
 */
function cellsUncut(
  port: Region2dPort,
  g: Extract<OperationGeometry, { kind: 'pocket' }>,
  R: number,
  face: FaceRect,
  planOperationId: string,
  standing: (piece: RestPiece) => readonly Standing[],
): PlanWarning[] {
  const u = shapeMeasure(port, g, face)?.uncut(R - FIT_SLACK)
  if (u?.unknown === true)
    return [
      {
        code: 'plan.restMaterial',
        severity: 'warning',
        planOperationId,
        field: 'tool',
        rule: 'cellsUncut',
        message: `what stays uncut of ${g.id} could not be measured: its cells are too detailed`,
        params: { operation: g.id, unknown: 1 },
      },
    ]
  if (u === undefined || u.area <= 0) return []
  // DF1410: the places are in the shape's frame; what stays of them in the face frame
  const places = u.places.map((p) => ({ p, left: standing(movedPiece(p, g.shape.center)) }))
  const taken = places.reduce(
    (sum, { p, left }) => sum + p.area - left.reduce((s, l) => s + l.piece.area, 0),
    0,
  )
  const kept = places.flatMap(({ p, left }) => (left.length === 0 ? [] : [p]))
  const area = Math.max(0, u.area - taken)
  const share = area / u.total
  const only = kept.length === 0
  // the others took all of it
  if (taken > 0 && only && area < 0.01) return []
  return [
    {
      code: 'plan.restMaterial',
      severity: only ? 'info' : 'warning',
      planOperationId,
      field: 'tool',
      rule: 'cellsUncut',
      message: `${mm(area)} mm² (${mm(share * 100)} %) of ${g.id} stays uncut: ${only ? 'corners keep the tool radius' : 'parts of the cells are narrower than the tool'}`,
      params: {
        operation: g.id,
        area,
        share,
        pieces: kept.length,
        ...(only ? {} : { scope: findingScope(kept.map((p) => placeToken(p.at))) }),
      },
    },
  ]
}

/**
 * Q208's hint: a pattern pocket (`<feature>_pocket`) with a finishing ring (an allowance, and a
 * piece the slot rule does not take) whose narrowest web or island is at most `THIN_WALL`, finished
 * in levels deeper than `THIN_WALL`: "finish in steps of at most 3 mm" at Finish stepdown.
 */
function thinWallFinish(
  plan: LoadedPlan,
  port: Region2dPort,
  o: Operation,
  g: Extract<OperationGeometry, { kind: 'pocket' }>,
  strategy: ReturnType<typeof evaluateOperation>['strategy'],
  diameter: number,
  planOperationId: string,
): PlanWarning[] {
  if (strategy.kind !== 'pocket' || o.owner.isNone()) return []
  const { featureId, role } = o.owner.unwrap()
  if (role !== 'pocket' || strategy.finishAllowance <= 0) return []
  const steps = strategy.finishStepdown
  if (steps <= THIN_WALL + 1e-9) return []
  // the slot rule's slots as wide as the tool have no finishing ring (H1); a narrow slot's
  // finishing loop does run in levels of finishStepdown (DF164)
  const own = slotSplit(pocketRegion(g).region, diameter, strategy.finishAllowance)
  if (own.region.pieces.length === 0 && own.slots.every((sl) => sl.finish === undefined)) return []
  // a web of exactly 3 mm counts (the web is bisected to 0.01 mm)
  const web = patternWebUnder(featureId, plan.dto.design.part.shapes ?? [], port, THIN_WALL + 0.01)
  if (web === undefined || web.width <= 0) return []
  const what = web.island ? 'pins' : 'webs'
  return [
    {
      code: 'plan.thinWallFinish',
      severity: 'info',
      planOperationId,
      field: 'strategy.finishStepdown',
      rule: 'thinWallFinish',
      message: `${featureId}: ${what} of ${mm(web.width)} mm are finished in levels of ${mm(steps)} mm; finish thin walls in steps of at most ${THIN_WALL} mm (finishStepdown)`,
      params: {
        feature: featureId,
        web: web.width,
        what,
        finishStepdown: steps,
        suggested: THIN_WALL,
      },
    },
  ]
}
