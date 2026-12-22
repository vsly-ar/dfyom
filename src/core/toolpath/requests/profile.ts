/**
 * A profile's request (its `profile` pass, or a roughing profile's `rough` pass, carrying the
 * `walls` pass): the v0.1 generator for v0.1 shapes, else the general one (roughing, rests).
 * Docs: docs/modes/plan-v0.3.md#wiring-t1-t2, docs/modes/roughing.md#implementation-r4
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { Region } from '../../geometry/2d/model'
import {
  isAnalyticOperation,
  partLift,
  tabHeight,
  tabHeightAt,
  type OperationGeometry,
  type StockGeometry,
} from '../../geometry/model'
import { profileChain, profileOutlines } from '../../geometry/outline'
import { resolveProfileTabs, tabOutline } from '../../geometry/tab-hold'
import type { DerivedPass, PassOfType } from '../../plan/passes/model'
import type { RegionProfileOperation } from '../region-profile'
import type { GeneratorRequest, SingleRequest } from '../request'
import { milling, single, type RequestContext } from './context'
import { paramsOf, wallsOf } from './params'
import { widenedSlot, type WidenKept } from '../widen-slot'

/**
 * DF122 R4: the slot a roughing profile cuts: its owner's, a through profile's widened to the
 * roughing tool's Ø + wall (its passes run from R + wall outward; the extra width is offcut or
 * slug). A step keeps the owner's slot (beyond it stands the part), the wall margin shrinking when
 * the tool is wider than the slot less the wall. Doc: docs/modes/roughing.md#implementation-r4
 */
export function roughingSlot(
  owner: Pick<RegionProfileOperation, 'slotWidth' | 'through'>,
  diameter: number,
  wall: number,
): number {
  return owner.through ? Math.max(owner.slotWidth, diameter + wall) : owner.slotWidth
}

/**
 * A general profile (v0.3 T2 wiring) as `generateRegionProfile` takes it, in the face frame: K3's
 * chain from its start point, through cuts from the stock face (Z 0) down `throughDepth` (DF50) or
 * `thickness`, blind `on` grooves down their depth; tab centres only on a closed loop cut through,
 * resolved on the local `stock` (tabs off free sides, `resolveProfileTabs`).
 * Doc: docs/modes/plan-v0.3.md#wiring-t1-t2, docs/modes/design-v0.4.md#tabs-relocate-off-free-sides-tb1
 */
export function regionProfileOperation(
  op: Extract<OperationGeometry, { kind: 'profile' }>,
  stock: StockGeometry,
): RegionProfileOperation {
  const { chain, closed } = profileChain(op)
  const through = op.depth === undefined
  const tabbed = closed && through
  const relieved = tabbed && op.relief !== undefined && op.relief.corners.length > 0
  // FR6: a blind profile on a floor starts there (its depth below the face less the floor's)
  const onZ = op.onZ ?? 0
  const positions = tabbed ? [...resolveProfileTabs(op, stock).centres] : []
  // DF965: each tab's own height where the bottom at them differs (inputs unchanged otherwise)
  const heights =
    op.tabs.lifts === undefined || positions.length === 0
      ? undefined
      : positions.map((_, i) => tabHeightAt(op, i))
  return {
    chain,
    closed,
    side: op.side,
    slotWidth: op.slotWidth,
    onZ,
    // a through cut: the material left under the slot (DF50), else the stock extent
    depth: (op.depth ?? op.throughDepth ?? stock.thickness) + onZ,
    through,
    tabs: {
      positions,
      ...(relieved ? { bands: tabOutline(op, stock) } : {}),
      width: op.tabs.width,
      // above the slot's bottom (DF953: counted from the part's, which may lie higher)
      thickness: tabHeight(op),
      ...(heights === undefined ? {} : { heights }),
      // DF1213: only where another setup cut the part's bottom up (inputs unchanged otherwise)
      ...(positions.length > 0 && partLift(op.tabs) > 0 ? { lift: partLift(op.tabs) } : {}),
    },
  }
}

const withoutHeights = <T extends { readonly heights?: unknown; readonly lift?: unknown }>({
  heights: _,
  lift: _lift,
  ...rest
}: T): Omit<T, 'heights' | 'lift'> => rest

/**
 * AC7b (ACQ13): an adaptive through outside roughing profile's slot widened into the offcut
 * (`widenedSlot`), kept out of the setup's workholding (`keepOut`), the part's other operations on
 * this face and the setup's aids (`widenAids`). Not on a tilted setup, nor when the tabs stand
 * higher than the skin (the widened floor must stay at least as thick as the tabs it anchors).
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
 */
function widenRoughing(
  ctx: RequestContext,
  owner: Extract<OperationGeometry, { kind: 'profile' }>,
  operation: RegionProfileOperation,
  wall: number,
): AppResult<{ readonly region: Region; readonly kept: readonly WidenKept[] } | undefined> {
  const { input, region2d, stock, tool, wcs } = ctx
  // a through cut (the roughing itself stops above its skin)
  if (region2d === undefined || input.setup.tilt !== undefined || owner.depth !== undefined)
    return Ok(undefined)
  const skin = input.roughingFloor ?? 0
  const tabbed = owner.tabs.count > 0 || (owner.tabs.positions?.length ?? 0) > 0
  if (tabbed && skin < tabHeight(owner) - 1e-9) return Ok(undefined)
  const own = new Set([...input.operations.map((o) => o.id), owner.id, owner.roughingOf ?? ''])
  const others = [...ctx.partOperations.values()].filter(
    (o) =>
      !own.has(o.id) && (o.direction ?? '+z') === input.setup.direction && o.plane === undefined,
  )
  return widenedSlot(region2d, {
    operation,
    diameter: tool.diameter,
    wall,
    stock: { length: stock.length, width: stock.width },
    others,
    keepOut: input.keepOut,
    aids: input.widenAids,
    wcs,
  })
}

export function profileRequest(
  ctx: RequestContext,
  pass: PassOfType<'profile' | 'clear'>,
  passes: readonly DerivedPass[],
): AppResult<GeneratorRequest> {
  const { input, stock, turned, tool, base, material } = ctx
  const params = paramsOf(pass, 'profile', ctx.id).andThen((s) =>
    wallsOf(passes, ctx.id).map((w) => ({ s, w })),
  )
  if (params.isErr()) return Err(params.unwrapErr())
  const { s, w } = params.unwrap()
  return single(ctx, 'profile').andThen((op) => {
    // FR6: a profile of several outlines cuts one after the other, each part to full depth
    const outlines = profileOutlines(op)
    if (outlines.length > 1) return outlineGroup(ctx, pass, passes, outlines)
    return milling(pass, passes, ctx.id, ctx.tool).andThen((c): AppResult<GeneratorRequest> => {
      const strategy = {
        entry: s.entry,
        rampAngle: s.rampAngle,
        breakthrough: s.breakthrough,
        finishAllowance: w.finishAllowance,
        finishStepdown: w.finishStepdown,
        direction: s.direction,
        cornerRadius: s.cornerRadius,
        ...(w.springPass === 'on' ? { springPass: true as const } : {}),
        // PW13: only when set (inputs and hashes unchanged without them)
        ...(w.finishDirection === undefined ? {} : { finishDirection: w.finishDirection }),
        ...(w.lead === undefined ? {} : { lead: w.lead }),
        ...(w.leadRadius === undefined ? {} : { leadRadius: w.leadRadius }),
        // AC7: the slot cleared adaptively (only when set: offset inputs and hashes unchanged)
        ...(s.clearing === 'adaptive' ? { clearing: 'adaptive' as const } : {}),
        ...(s.clearing === 'adaptive' && s.bothWays === 'on' ? { bothWays: true as const } : {}),
      }
      // DF122 R4: a roughing profile and its owner's rest machining take the general
      // generator (clipping); profiles without roughing keep theirs (goldens byte-equal); AC7:
      // adaptive clearing too (as a pocket's sends even a v0.1 rectangle there)
      const after = input.restAfter
      const roughing = op.roughing === true
      if (isAnalyticOperation(op) && !roughing && after === undefined && s.clearing !== 'adaptive')
        return Ok({
          kind: 'profile',
          ...turned,
          inputs: [{ ...base, ...material, cutting: c, operation: op, strategy }],
        })
      const plain = regionProfileOperation(op, stock)
      const operation = roughing
        ? {
            // the owner's slot (a through profile's at least its own tool's width + wall, into
            // the offcut), above its skin, no tabs (docs/modes/roughing.md#implementation-r4)
            ...plain,
            slotWidth: roughingSlot(plain, tool.diameter, w.finishAllowance),
            depth: plain.depth - (input.roughingFloor ?? 0),
            through: plain.through && input.roughingFloor === undefined,
            tabs: { ...withoutHeights(plain.tabs), positions: [] },
            roughing: true as const,
          }
        : after === undefined
          ? plain
          : {
              ...plain,
              restAfter: {
                radius: after.radius,
                cornerRadius: after.cornerRadius,
                wall: after.wall,
                floorDepth: plain.depth - after.floor,
                slotWidth: roughingSlot(plain, 2 * after.radius, after.wall),
              },
            }
      // AC7b: an adaptive through outside roughing slot widened into the offcut
      const widen =
        roughing && s.clearing === 'adaptive'
          ? widenRoughing(ctx, op, operation, w.finishAllowance)
          : Ok(undefined)
      if (widen.isErr()) return Err(widen.unwrapErr())
      const wide = widen.unwrap()
      return Ok({
        kind: 'regionProfile',
        ...turned,
        ...(wide === undefined ? {} : { widen: { kept: wide.kept } }),
        inputs: [
          {
            ...base,
            ...material,
            cutting: c,
            operation: wide === undefined ? operation : { ...operation, widened: wide.region },
            // the documented default 0.5 D (plan-v0.3.md § Profile); PW13: the walls pass's
            strategy: { ...strategy, leadRadius: w.leadRadius ?? tool.diameter / 2 },
          },
        ],
      })
    })
  })
}

/**
 * FR6: the request of a profile of several outlines: one part per outline (`profileOutlines`), in
 * region order, as a clone group's instances are (each from and back to clearance).
 * Doc: docs/modes/design-v0.3.md#outlines-and-floors-fr6
 */
function outlineGroup(
  ctx: RequestContext,
  pass: PassOfType<'profile' | 'clear'>,
  passes: readonly DerivedPass[],
  outlines: readonly Extract<OperationGeometry, { kind: 'profile' }>[],
): AppResult<GeneratorRequest> {
  const parts: SingleRequest[] = []
  for (const outline of outlines) {
    const r = profileRequest({ ...ctx, targets: [outline] }, pass, passes)
    if (r.isErr()) return r
    const one = r.unwrap()
    if (one.kind === 'group') parts.push(...one.parts)
    else parts.push(one)
  }
  return Ok({ kind: 'group', parts, operationIds: parts.map(() => outlines[0]!.id) })
}
