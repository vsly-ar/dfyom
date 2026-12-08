/**
 * A profile's request (its `profile` pass, or a roughing profile's `rough` pass, carrying the
 * `walls` pass): the v0.1 generator for v0.1 shapes, else the general one (roughing, rests).
 * Docs: docs/modes/plan-v0.3.md#wiring-t1-t2, docs/modes/roughing.md#implementation-r4
 */
import { Err, type AppResult } from '../../../shared/result'
import {
  isAnalyticOperation,
  type OperationGeometry,
  type StockGeometry,
} from '../../geometry/model'
import { profileChain } from '../../geometry/outline'
import { resolveProfileTabs } from '../../geometry/tab-hold'
import type { DerivedPass, PassOfType } from '../../plan/passes/model'
import type { RegionProfileOperation } from '../region-profile'
import type { GeneratorRequest } from '../request'
import { milling, single, type RequestContext } from './context'
import { paramsOf, wallsOf } from './params'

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
  return {
    chain,
    closed,
    side: op.side,
    slotWidth: op.slotWidth,
    onZ: 0,
    // a through cut: the material left under the slot (DF50), else the stock extent
    depth: op.depth ?? op.throughDepth ?? stock.thickness,
    through,
    tabs: {
      positions: closed && through ? [...resolveProfileTabs(op, stock).centres] : [],
      width: op.tabs.width,
      thickness: op.tabs.thickness,
    },
  }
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
  return single(ctx, 'profile').andThen((op) =>
    milling(pass, passes, ctx.id).map((c): GeneratorRequest => {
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
        return {
          kind: 'profile',
          ...turned,
          inputs: [{ ...base, ...material, cutting: c, operation: op, strategy }],
        }
      const plain = regionProfileOperation(op, stock)
      const operation = roughing
        ? {
            // the owner's slot (a through profile's at least its own tool's width + wall, into
            // the offcut), above its skin, no tabs (docs/modes/roughing.md#implementation-r4)
            ...plain,
            slotWidth: roughingSlot(plain, tool.diameter, w.finishAllowance),
            depth: plain.depth - (input.roughingFloor ?? 0),
            through: plain.through && input.roughingFloor === undefined,
            tabs: { ...plain.tabs, positions: [] },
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
      return {
        kind: 'regionProfile',
        ...turned,
        inputs: [
          {
            ...base,
            ...material,
            cutting: c,
            operation,
            // the documented default 0.5 D (plan-v0.3.md § Profile); PW13: the walls pass's
            strategy: { ...strategy, leadRadius: w.leadRadius ?? tool.diameter / 2 },
          },
        ],
      }
    }),
  )
}
