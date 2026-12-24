/**
 * A pocket's request (its `rough` pass, carrying its `walls` pass): the v0.1 generator for
 * v0.1 shapes, else the region generator with slots (H1), open sides (DF61), a partly cleared
 * region, workholding (WH-D) and roughing rests (DF108, DF122).
 * Docs: docs/modes/plan-v0.3.md#wiring-t1-t2, docs/modes/roughing.md#rest-by-the-operation
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import { isAnalyticOperation } from '../../geometry/model'
import {
  openReach,
  opensStock,
  openRegion,
  uncoveredRegion,
  withinAllowance,
} from '../../geometry/open-sides'
import { pocketRegion } from '../../geometry/outline'
import { slotSplit } from '../../geometry/slots'
import type { MaterialBand } from '../../geometry/through-depth'
import { regionArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import { truthSeedFlag } from '../../plan/flags'
import type { DerivedPass, PassOfType } from '../../plan/passes/model'
import { cutTop, levels } from '../common'
import { keepOutRegion, keepOutZones, overKeepOut } from '../keep-out'
import type { CuttingParams, FacingCover } from '../model'
import { isCoverPattern } from '../../plan/passes/cover'
import { pocketCoverOf } from './cover'
import { ADAPTIVE_NARROW } from '../region-adaptive'
import type { RegionPocketInput, SideClearing } from '../region-pocket'
import type { GeneratorRequest } from '../request'
import { floorCutting, milling, single, type RequestContext } from './context'
import { keptFromOthers, openFaceFor, openFaceOf, slotFrameOf, wasteBand } from './waste'
import { floorOf, paramsOf, wallsOf } from './params'
import { flatAgainstTruth, offsetOnly, slopedOf, slopeRoughRequest } from './slope'

/** The least share of the work a split must save. */
const SPLIT_GAIN = 0.05

/**
 * Whether cutting a partly cleared pocket in two (`rest` down to `level`, then `region` from
 * there) saves work: levels × area below the unsplit cut's, by at least `SPLIT_GAIN` (equal steps
 * per part can add a level, and a rest grown into the cleared part can cover most of the region).
 * `asCut` (DF246): a recut's split, weighed by the rest's area alone.
 */
function splitSaves(
  region: Region,
  rest: Region,
  op: { readonly onZ: number; readonly depth: number },
  level: number,
  band: MaterialBand,
  stepdown: number,
  asCut = false,
): boolean {
  const floor = op.onZ - op.depth
  const top = cutTop(op.onZ, floor, band)
  const n = (a: number, b: number) => levels(a, b, stepdown).length
  const whole = regionArea(region)
  // DF246: a recut's level is its rework margin above the old floor; the margin's re-clear is
  // safety either way, so the split is weighed above the level only
  if (asCut) return regionArea(rest) < whole * (1 - SPLIT_GAIN)
  const split = n(top, level) * regionArea(rest) + n(level, floor) * whole
  return split < n(top, floor) * whole * (1 - SPLIT_GAIN)
}

/** DF995: whether a tool's centre region in `region` has more than one piece (at any `inset`). */
const inPieces = (port: Region2dPort, region: Region, insets: readonly number[]): boolean =>
  insets.some((d) => port.offset(region, d).mapOr(false, (r) => r.pieces.length > 1))

/** DF933: whether adaptive removes a layer `depth` thick sooner than rings at the slot values. */
function adaptiveSooner(c: CuttingParams, depth: number): boolean {
  const slot = c.adaptive
  if (slot === undefined || depth <= 1e-9) return false
  const layer = (stepdown: number) => depth / Math.ceil(depth / stepdown - 1e-9)
  return (
    c.stepover * layer(c.stepdown) * c.feedRate >
    slot.slotStepover * layer(slot.slotStepdown) * slot.slotFeedRate
  )
}

/** DF1161: whether every piece of a tool's centre region has room for adaptive clearing. */
export const roomForAdaptive = (
  port: Region2dPort,
  region: Region,
  R: number,
  allowance: number,
): boolean =>
  port
    .offset(region, R + allowance)
    .mapOr(
      false,
      (r) =>
        r.pieces.length > 0 &&
        r.pieces.every((p) =>
          port
            .offset({ pieces: [p] }, ADAPTIVE_NARROW * R)
            .mapOr(false, (held) => held.pieces.length > 0),
        ),
    )

export function pocketRequest(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  // DF280 slice 2: a flat pocket after a sloped floor on its face skips what is already cut
  const op = ctx.targets[0]
  if (
    ctx.input.slopeTruth !== undefined &&
    ctx.targets.length === 1 &&
    op?.kind === 'pocket' &&
    op.slope === undefined &&
    // FP6: a covering pattern needs its leave everywhere
    !isCoverPattern(floorOf(passes)?.params.floorPattern)
  ) {
    const got = flatAgainstTruth(ctx, pass, passes, pocketRegion(op))
    if (got.isErr()) return Err(got.unwrapErr())
    const g = got.unwrap()
    return 'request' in g ? Ok(g.request) : pocketOf(g.ctx, pass, passes)
  }
  return pocketOf(ctx, pass, passes)
}

function pocketOf(
  ctx: RequestContext,
  pass: PassOfType<'clear'>,
  passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const { input, region2d, stock, wcs, turned, tool, base, band } = ctx
  const params = paramsOf(pass, 'pocket', ctx.id).andThen((s) =>
    wallsOf(passes, ctx.id).map((w) => ({ s, w })),
  )
  if (params.isErr()) return Err(params.unwrapErr())
  const { s, w } = params.unwrap()
  return single(ctx, 'pocket').andThen((op) => {
    // DF280: a sloped floor is cleared in stepped levels down the slope
    const sloped = slopedOf(op)
    if (sloped !== undefined) return slopeRoughRequest(ctx, pass, passes, sloped)
    // PW6: a floor pass (a blind pocket's own, not a roughing pocket's): the cut stops its
    // allowance above the floor, the floor pass clears the floor after it (`withFloor`)
    const floor = floorOf(passes)
    const floorCut =
      floor !== undefined && op.roughing !== true && op.through !== true ? floor : undefined
    const lift = floorCut?.params.floorAllowance ?? 0
    const request = milling(pass, passes, ctx.id, ctx.tool).andThen(
      (c): AppResult<GeneratorRequest> => {
        const strategy = {
          entry: s.entry,
          helixDiameter: s.helixDiameter,
          rampAngle: s.rampAngle,
          finishAllowance: w.finishAllowance,
          finishStepdown: w.finishStepdown,
          direction: s.direction,
          cornerRadius: s.cornerRadius,
          ...(w.springPass === 'on' ? { springPass: true as const } : {}),
          // PW13: only when set (inputs and hashes unchanged without them)
          ...(w.finishDirection === undefined ? {} : { finishDirection: w.finishDirection }),
          ...(w.lead === undefined ? {} : { lead: w.lead }),
          ...(w.leadRadius === undefined ? {} : { leadRadius: w.leadRadius }),
          ...(s.helixAngle === undefined ? {} : { helixAngle: s.helixAngle }),
          ...(s.order === 'region' ? { order: 'region' as const } : {}),
        }
        // a through pocket (patterns P4) goes `breakthrough` below the opposite face, or below
        // the material an earlier setup left under it (its `throughDepth`, DF50)
        const outline = pocketRegion(op)
        const left = op.throughDepth === undefined ? outline.depth : op.throughDepth + outline.onZ
        // DF122: a roughing pocket with a floor margin stops that much above the floor (or the
        // stock bottom: no breakthrough)
        const roughFloor = input.roughingFloor
        const deep =
          roughFloor !== undefined
            ? { ...outline, depth: left - roughFloor }
            : op.through === true
              ? { ...outline, depth: left + (s.breakthrough ?? 0) }
              : floorCut !== undefined
                ? { ...outline, depth: outline.depth - lift }
                : outline
        // H1 slot rule: slots as wide as the tool (DF164: or wider by at most 2 × the
        // allowance) are taken out of the region (before its open region is built) and cut
        // along their centre lines; not with workholding keep-outs or a partly cleared region
        // (those keep the rings), nor in v0.1 shapes the v0.1 generator cuts (closed, blind)
        // DF943: on a framed part an end on the frame runs into the waste (`slotFrameOf`)
        const after = input.restAfter
        const startZ = after === undefined ? 0 : deep.onZ
        const deepest = deep.onZ - deep.depth
        // DF970: the floor pass goes `lift` deeper over the same region
        const lowest = floorCut === undefined ? deepest : deepest - lift
        const partly = input.material?.partial !== undefined
        const asked = openFaceOf(ctx.waste, stock, startZ, lowest, band, partly)
        const slotted =
          region2d !== undefined &&
          op.roughing !== true &&
          floorCut === undefined &&
          input.keepOut === undefined &&
          !partly &&
          (!isAnalyticOperation(op) ||
            op.through === true ||
            opensStock(region2d, deep.region, stock))
            ? slotSplit(
                deep.region,
                tool.diameter,
                w.finishAllowance,
                stock,
                region2d,
                slotFrameOf(ctx.waste, asked),
              )
            : undefined
        const slots = slotted === undefined || slotted.slots.length === 0 ? undefined : slotted
        const placed = slots === undefined ? deep : { ...deep, region: slots.region }
        const R = tool.diameter / 2
        const reach = openReach(R, w.finishAllowance)
        // DF108: a roughing pocket, and its pocket's rest machining after it (DF122: down to
        // the roughing's floor)
        const rest = {
          ...(op.roughing === true ? { roughing: true as const } : {}),
          ...(slots === undefined ? {} : { slots: slots.slots }),
          ...(after === undefined
            ? {}
            : {
                restAfter: {
                  radius: after.radius,
                  cornerRadius: after.cornerRadius,
                  wall: after.wall,
                  floorDepth: after.floor > 0 ? left - after.floor : placed.depth,
                },
              }),
        }
        // open sides (DF61): a pocket reaching the stock edge is cut as its open region, so the
        // tool runs past the edge there; PF3: on a framed part's top or bottom, past the part
        // frame into the waste (the reach band), unless what holds the part is below its floor.
        // The waste stands at the stock face: a pocket on a floor (a faced top) opened into it is
        // cut from the stock face (`lifted`; its levels over the floor cut air), not with rest
        // machining (its floor depth is the pocket's own)
        const opened =
          region2d === undefined ? asked : openFaceFor(region2d, placed.region, asked, stock)
        const face = opened.face
        const open =
          region2d !== undefined &&
          placed.region.pieces.length > 0 &&
          opensStock(region2d, placed.region, face)
        const intoWaste =
          (open && opened.waste) ||
          (slots?.slots.some((sl) => sl.wasteA === true || sl.wasteB === true) ?? false)
        const lifted = intoWaste && placed.onZ < 0 ? { ...placed, onZ: 0, depth: -deepest } : placed
        // PF3: the waste stands at the stock face: a pocket opened into it starts there
        const material = intoWaste
          ? (() => {
              const b = wasteBand(band)
              return Object.keys(b).length === 0 ? {} : { material: b }
            })()
          : ctx.material
        // AC1: adaptive clearing in a closed pocket; open sides since PF7 and DF931 (entered from
        // outside, below), round workholding and open recuts since DF933; the floor pass stays
        // offset (`withFloor`)
        const adaptive = s.clearing === 'adaptive'
        const closed = adaptive
          ? {
              ...strategy,
              clearing: 'adaptive' as const,
              // AC4b: both ways, with adaptive clearing only
              ...(s.bothWays === 'on' ? { bothWays: true as const } : {}),
            }
          : strategy
        const partial = input.material?.partial
        // PF7: open into the waste at the frame, adaptive: cleared adaptively, entered from
        // outside the stock or from the waste; DF931 (AC2b): open at the stock's edge (a part
        // without a frame, or the waste not usable), entered from outside the stock (the frame is
        // the stock face: its pad lies in the air). A rest machining pass there keeps the rings.
        // Its pad keeps out of the other parts' frames (DF917)
        const entryFrom = {
          frame: opened.waste ? opened.face : { length: stock.length, width: stock.width },
          stock: { length: stock.length, width: stock.width },
          ...(ctx.waste !== undefined && ctx.waste.others.length > 0
            ? { others: ctx.waste.others }
            : {}),
        }
        // DF933: where the workholding stands beside it there is no air to link or enter through
        const zones =
          region2d !== undefined && input.keepOut !== undefined && adaptive
            ? keepOutZones(region2d, input.keepOut.zones, input.keepOut.margin, deepest, wcs)
            : Ok<Region>({ pieces: [] })
        if (zones.isErr()) return Err(zones.unwrapErr())
        const held =
          zones.unwrap().pieces.length === 0 ||
          !(open || partial !== undefined || rest.restAfter !== undefined)
            ? {}
            : { held: zones.unwrap() }
        // WH-D: the clearing goes around the workholding (no partial-cover split then)
        if (region2d !== undefined && input.keepOut !== undefined) {
          const whole = (
            open ? openRegion(region2d, placed.region, face, reach) : Ok(placed.region)
          ).andThen((r) => (open && opened.waste ? keptFromOthers(region2d, r, ctx.waste) : Ok(r)))
          const kept = whole.andThen((r) =>
            keepOutRegion(region2d, r, input.keepOut!, placed.onZ - placed.depth, wcs),
          )
          if (kept.isErr()) return Err(kept.unwrapErr())
          const around = kept.unwrap()
          // DF933: adaptive round it, an open one entered from outside; what earlier cuts cleared
          // seeds it (without the truth they keep the rings)
          const how =
            !adaptive ||
            (open && !opened.waste && rest.restAfter !== undefined) ||
            (partial !== undefined && !truthSeedFlag.adaptive)
              ? { strategy, operation: {} }
              : {
                  strategy: closed,
                  operation: open
                    ? { entryFrom, ...held }
                    : partial === undefined || rest.restAfter !== undefined
                      ? held
                      : {
                          ...held,
                          partly: {
                            claim: partial.region,
                            floorDepth: lifted.onZ - partial.level,
                          },
                        },
                }
          // DF1370: links across the workholding go over it
          const over = overKeepOut(region2d, input.keepOut, base.heights.retractHeight, R, wcs)
          if (over.isErr()) return Err(over.unwrapErr())
          const overHeld = over.unwrap()
          if (around !== undefined)
            return Ok({
              kind: 'regionPocket',
              ...turned,
              unmachined: around.unmachined,
              inputs: [
                {
                  ...base,
                  ...material,
                  cutting: c,
                  operation: {
                    ...lifted,
                    region: around.region,
                    ...rest,
                    ...how.operation,
                    ...(overHeld === undefined ? {} : { overHeld }),
                  },
                  strategy: how.strategy,
                },
              ],
            })
        }
        if (region2d !== undefined && (open || partial !== undefined)) {
          const reg = (open ? openRegion(region2d, placed.region, face, reach) : Ok(placed.region))
            // PF6 (DF917): what it takes of the waste keeps out of the other parts' frames
            .andThen((r) => (open && opened.waste ? keptFromOthers(region2d, r, ctx.waste) : Ok(r)))
          if (reg.isErr()) return Err(reg.unwrapErr())
          // SE-d: open at the stock's edge, cut by side passes from there
          if (
            open &&
            !opened.waste &&
            partial === undefined &&
            rest.restAfter === undefined &&
            slots === undefined
          ) {
            const sided = sideEntry(ctx, region2d, reg.unwrap(), {
              operation: { ...lifted, region: reg.unwrap(), ...rest },
              material,
              cutting: c,
              strategy: closed,
              plane: op.plane !== undefined,
            })
            if (sided.isErr()) return Err(sided.unwrapErr())
            const inputs = sided.unwrap()
            if (inputs !== undefined) return Ok({ kind: 'regionPocket', ...turned, inputs })
          }
          return reg.map((region): GeneratorRequest => {
            const whole = { ...lifted, region, ...rest }
            // DF1161: a pocket earlier operations cut part of, adaptive: whole, its levels
            // seeded with what the truth holds cleared (no split: the seed knows more than it);
            // DF933: an open one too, entered from outside
            if (
              adaptive &&
              partial !== undefined &&
              partial.asCut !== true &&
              rest.restAfter === undefined &&
              slots === undefined &&
              truthSeedFlag.adaptive &&
              roomForAdaptive(region2d, region, R, w.finishAllowance)
            )
              return {
                kind: 'regionPocket',
                ...turned,
                inputs: [
                  {
                    ...base,
                    ...material,
                    cutting: c,
                    operation: {
                      ...whole,
                      partly: { claim: partial.region, floorDepth: whole.onZ - partial.level },
                      ...(open ? { entryFrom } : {}),
                      ...held,
                    },
                    strategy: closed,
                  },
                ],
              }
            // partly cleared (DF61 follow-up): the uncovered part down to the cleared level,
            // then the whole region from there; no split when it could skip material. DF246: a
            // recut pocket whose added material lies within the walls' allowance has nothing for
            // the clearing above the cleared level (the walls pass takes it)
            const recut = partial?.asCut === true
            const within =
              recut && withinAllowance(region2d, region, partial!.region, w.finishAllowance)
            // DF246 follow-up: a recut pocket with more added than the allowance (longer, wider,
            // and deeper or not) clears above the level only the rings that reach the added
            // material, clipped to what the as-cut pocket cleared (rest machining, DF122 R3); a
            // roughing rest keeps C4's split of the uncovered part
            const clippedUpper = recut && !within && rest.restAfter === undefined
            const uncovered =
              partial === undefined
                ? undefined
                : within || clippedUpper
                  ? { pieces: [] }
                  : uncoveredRegion(region2d, region, partial.region, reach, R)
            // SE-e (DF1066): rings of a pocket open into the waste at its frame enter each leaf
            // from PF7's pad there (its adaptive one's fallback rings too)
            const fromWaste =
              partial === undefined &&
              open &&
              opened.waste &&
              rest.restAfter === undefined &&
              slots === undefined &&
              edgeEntryFits(ctx, whole, op.plane !== undefined)
                ? { fromEdge: true as const }
                : {}
            if (
              partial === undefined &&
              adaptive &&
              open &&
              (opened.waste || rest.restAfter === undefined)
            )
              return {
                kind: 'regionPocket',
                ...turned,
                inputs: [
                  {
                    ...base,
                    ...material,
                    cutting: c,
                    operation: { ...whole, entryFrom, ...held, ...fromWaste },
                    strategy: closed,
                  },
                ],
              }
            if ('fromEdge' in fromWaste)
              return {
                kind: 'regionPocket',
                ...turned,
                inputs: [
                  {
                    ...base,
                    ...material,
                    cutting: c,
                    operation: { ...whole, entryFrom, ...fromWaste },
                    strategy,
                  },
                ],
              }
            // SE-e: the rest beside the earlier cut is entered from it, where the stock before
            // the operation confirms it cleared (read as DF995's `across`)
            const besideCut =
              partial !== undefined &&
              partial.asCut !== true &&
              rest.restAfter === undefined &&
              edgeEntryFits(ctx, placed, op.plane !== undefined)
                ? { beside: { claim: partial.region } }
                : {}
            if (
              partial === undefined ||
              uncovered === undefined ||
              !splitSaves(
                region,
                uncovered,
                placed,
                partial.level,
                band,
                c.stepdown,
                partial.asCut === true,
              )
            )
              return {
                kind: 'regionPocket',
                ...turned,
                inputs: [
                  {
                    ...base,
                    ...material,
                    cutting: c,
                    operation: { ...whole, ...besideCut },
                    strategy,
                  },
                ],
              }
            // DF246: below a recut's as-cut level the entries rapid down to it (its column is
            // air: the as-cut removal over the covered part, the upper input over the rest)
            const below = {
              material: {
                ...band,
                top: partial.level,
                ...(partial.asCut === true ? { airDown: true as const } : {}),
              },
            }
            const seededRecut = adaptive && truthSeedFlag.adaptive
            // DF933: a recut's levels below its as-cut floor, adaptive where that removes the metal
            // sooner than the rings (the rework margin alone can be too shallow for it)
            const deepen =
              seededRecut &&
              partial.asCut === true &&
              slots === undefined &&
              rest.restAfter === undefined &&
              roomForAdaptive(region2d, region, R, w.finishAllowance) &&
              adaptiveSooner(c, partial.level - (placed.onZ - placed.depth))
            const lower = {
              ...base,
              ...below,
              cutting: c,
              operation: deepen && open ? { ...whole, entryFrom, ...held } : whole,
              strategy: deepen ? closed : strategy,
            }
            const asDeep = partial.level <= placed.onZ - placed.depth + 1e-9
            if (clippedUpper) {
              // the whole region down to the level, its rings clipped to what the as-cut pocket
              // left; roughing levels only when the lower input follows (its finishing pass
              // takes the walls at full depth)
              const clipped = {
                ...base,
                ...material,
                cutting: c,
                operation: {
                  ...whole,
                  depth: placed.onZ - partial.level,
                  ...(asDeep ? {} : { roughing: true as const }),
                  restAfter: {
                    cleared: partial.region,
                    floorDepth: placed.onZ - partial.level,
                  },
                  ...(seededRecut ? { ...(open ? { entryFrom } : {}), ...held } : {}),
                },
                // SM-8: it clears adaptively from the truth (AC5), with the flag; DF933: an open
                // one too, entered from outside
                strategy: seededRecut ? closed : strategy,
              }
              return {
                kind: 'regionPocket',
                ...turned,
                inputs: asDeep ? [clipped] : [clipped, lower],
              }
            }
            if (uncovered.pieces.length === 0)
              return { kind: 'regionPocket', ...turned, inputs: [lower] }
            const upper = {
              ...base,
              ...material,
              cutting: c,
              operation: {
                region: uncovered,
                onZ: placed.onZ,
                depth: placed.onZ - partial.level,
                ...rest,
                ...(rest.restAfter !== undefined
                  ? {}
                  : inPieces(region2d, uncovered, [R, R + w.finishAllowance])
                    ? { across: { claim: partial.region } }
                    : // SE-e: one piece beside the earlier cut: entered from it
                      besideCut),
              },
              strategy,
            }
            // DF135 C4: a recut pocket's as-cut version cleared down to its floor (widened,
            // the old one as deep): the whole-region pass would only re-trace the old floor
            if (partial.asCut === true && asDeep)
              return { kind: 'regionPocket', ...turned, inputs: [upper] }
            return { kind: 'regionPocket', ...turned, inputs: [upper, lower] }
          })
        }
        // v0.1 rectangles and circles keep the v0.1 generator (byte-identical v0.1/v0.2
        // output); general shapes (and a floor pass, PW6, and adaptive clearing, AC1) go to the
        // region generator in the face frame (T1 wiring)
        return Ok(
          isAnalyticOperation(op) &&
            op.through !== true &&
            Object.keys(rest).length === 0 &&
            floorCut === undefined &&
            !adaptive
            ? {
                kind: 'pocket',
                ...turned,
                inputs: [{ ...base, ...material, cutting: c, operation: op, strategy }],
              }
            : {
                kind: 'regionPocket',
                ...turned,
                inputs: [
                  {
                    ...base,
                    ...material,
                    cutting: c,
                    operation: { ...lifted, ...rest, ...(adaptive ? held : {}) },
                    strategy: closed,
                  },
                ],
              },
        )
      },
    )
    if (floorCut === undefined || request.isErr()) return request
    return request.andThen((r) => withFloor(ctx, r, floorCut, pocketRegion(op), lift))
  })
}

/**
 * PW6: `request` with the floor pass after it: one more region-pocket input over the region of
 * its last input, at the floor (one level: the material above it is gone down to `lift` above
 * the floor), its rings out to the wall (no finishing allowance: its outer ring also takes the
 * band the walls pass left above the floor), at the floor pass's feeds; its passes are `floor`.
 */
function withFloor(
  ctx: RequestContext,
  request: GeneratorRequest,
  floor: PassOfType<'floor'>,
  outline: { readonly region: Region; readonly onZ: number; readonly depth: number },
  lift: number,
): AppResult<GeneratorRequest> {
  if (request.kind !== 'regionPocket') return Ok(request)
  const last = request.inputs.at(-1)!
  const floorZ = outline.onZ - outline.depth
  const top = Math.min(ctx.band.top ?? Infinity, floorZ + lift)
  const pattern = floor.params.floorPattern
  const covered = (stepover: number): AppResult<FacingCover | undefined> =>
    isCoverPattern(pattern)
      ? pocketCoverOf(
          ctx,
          pattern,
          floor,
          outline.region,
          last.operation.region,
          floorZ,
          stepover,
          last.strategy.direction,
        )
      : Ok(undefined)
  return floorCutting(floor, ctx.id, ctx.tool).andThen((c) =>
    covered(c.stepover).map((cover) => ({
      ...request,
      inputs: [
        ...request.inputs,
        {
          ...ctx.base,
          material: { ...ctx.band, top },
          cutting: c,
          operation: { region: last.operation.region, onZ: outline.onZ, depth: outline.depth },
          strategy: {
            entry: last.strategy.entry,
            helixDiameter: last.strategy.helixDiameter,
            rampAngle: last.strategy.rampAngle,
            finishAllowance: 0,
            finishStepdown: outline.depth,
            direction: last.strategy.direction,
            ...(last.strategy.cornerRadius === undefined
              ? {}
              : { cornerRadius: last.strategy.cornerRadius }),
            floorPass: true as const,
          },
          ...(cover === undefined ? {} : { cover }),
        },
      ],
    })),
  )
}

/**
 * SE-d: the inputs of a flat pocket open at the stock's edge entered from there. Adaptive
 * clearing: side passes (`side`, DF932) of the pieces too narrow for it (SED2) and of those with
 * room where that is shorter (DF1065), the others adaptive from outside (DF931), then
 * the walls' ring in an input of its own (`afterSide`), as a sloped level's (SE-c). Offset
 * clearing: its rings, each leaf entered from past the edge where it can be (`fromEdge`).
 * Undefined: as before. For a flat end mill on an axis face that is neither tilted nor tiled,
 * without workholding modelled, and a floor within the stock (what it lies on is not known).
 * Doc: docs/plans/proposal-side-entry.md#se-d-implementation-notes
 */
function sideEntry(
  ctx: RequestContext,
  port: Region2dPort,
  region: Region,
  o: {
    readonly operation: RegionPocketInput['operation']
    readonly material: Pick<RegionPocketInput, 'material'>
    readonly cutting: RegionPocketInput['cutting']
    readonly strategy: RegionPocketInput['strategy']
    readonly plane: boolean
  },
): AppResult<RegionPocketInput[] | undefined> {
  const { stock, base } = ctx
  const { operation, strategy, cutting } = o
  if (!edgeEntryFits(ctx, operation, o.plane) || region.pieces.length === 0) return Ok(undefined)
  const one = { ...base, ...o.material, cutting } as const
  if (strategy.clearing !== 'adaptive')
    return Ok([{ ...one, operation: { ...operation, fromEdge: true as const }, strategy }])
  // as DF931: adaptive from outside the stock; its fallback rings from the edge
  const outside = {
    ...operation,
    entryFrom: {
      frame: { length: stock.length, width: stock.width },
      stock: { length: stock.length, width: stock.width },
      ...(ctx.waste !== undefined && ctx.waste.others.length > 0
        ? { others: ctx.waste.others }
        : {}),
    },
    fromEdge: true as const,
  }
  const last = operation.roughing === true
  const side: SideClearing = {
    region,
    ...(last ? { last: true as const } : { alone: true as const }),
  }
  // what the side passes cannot cut whole: as DF931
  const clearing: RegionPocketInput = {
    ...one,
    operation: { ...outside, roughing: true as const, side },
    strategy,
  }
  if (last) return Ok([clearing])
  return Ok([
    clearing,
    {
      ...one,
      operation: {
        ...operation,
        restAfter: { cleared: region, floorDepth: operation.depth },
        afterSide: true as const,
      },
      strategy: offsetOnly(strategy),
    },
  ])
}

/**
 * SE-d, SE-e: whether a pocket may be entered from past an open side: a flat end mill on an axis
 * face that is neither tilted nor tiled, without workholding modelled (a clamp may stand where
 * the entry comes down), and a floor within the stock (what it lies on is not known).
 */
function edgeEntryFits(
  ctx: RequestContext,
  operation: { readonly onZ: number; readonly depth: number },
  plane: boolean,
): boolean {
  const { tool, stock, input } = ctx
  return (
    tool.type === 'flatEndMill' &&
    tool.cornerRadius <= 0 &&
    !plane &&
    input.setup.tilt === undefined &&
    input.tiled !== true &&
    input.keepOut === undefined &&
    operation.onZ - operation.depth >= -stock.thickness + 1e-9
  )
}
