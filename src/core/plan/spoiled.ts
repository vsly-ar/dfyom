/**
 * What a plan cuts beside its design operations, taken off the flat patches a touch-off spot is
 * looked for on (hardening DF1620): alignment aids, decorative passes and an adaptive roughing
 * slot widened into the offcut. The surfaces stand all the same (`FlatPatches.spoil`).
 * Doc: docs/modes/z-reference.md#grooves-df1620
 */
import { arc, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { localStock } from '../geometry/face'
import { floorOf, type FlatPatches } from '../geometry/flat-patch'
import { stampedBand } from '../geometry/groove-band'
import type { OperationGeometry, StockGeometry, Vec2 } from '../geometry/model'
import { slotRegion } from '../geometry/through-depth'
import type { Tool } from '../library/tool'
import { Quantity } from '../quantity/quantity'
import { WIDEN_SHARE } from '../toolpath/widen-slot'
import { aidGeometry, aidOf, isLaserMark, markDepthWith, markDiameter } from './aids'
import { decorDepthDefault } from './passes/decor'
import { isDecorType } from './passes/model'
import { decoratedPlanOperation } from './passes/roughing'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO, StrategyDTO } from './plan.dto'
import { setupDirection } from './setups'

/** A finish at most this deep (mm) leaves its surface to touch off on: perlage's own depth. */
const FINISH_DEPTH = 0.05

const entered = (q: StrategyDTO['depthMax']): number | undefined =>
  q === undefined ? undefined : Quantity.fromDTO(q).mapOr(undefined, (x) => x.canonical)

const disc = (center: Vec2, r: number): Region => {
  const a: Vec2 = [center[0] + r, center[1]]
  return { pieces: [{ outer: { elements: [arc(a, a, center, true)] }, holes: [] }] }
}

/** The params of `op`'s passes of a type `is` takes, a target's own first. */
function passParams(
  setup: SetupDTO,
  op: PlanOperationDTO,
  is: (type: string) => boolean,
): readonly { readonly type: string; readonly params: StrategyDTO }[] {
  const ids = [op.id, op.tileOf]
  return setup.passes.flatMap((p) => {
    const target = p.targets.find((t) => ids.includes(t.op))
    return target === undefined || !p.enabled || !is(p.type)
      ? []
      : [{ type: p.type, params: { ...p.params, ...target.overrides } }]
  })
}

/**
 * Takes off `patches` what `op` (of the machining view) cuts that no design operation shows.
 * Whether that is all `op` does: a decorative pass and an aid cut nothing of the design.
 */
export function spoilByPlan(
  patches: FlatPatches,
  plan: LoadedPlan,
  setup: SetupDTO,
  op: PlanOperationDTO,
  tool: Tool | undefined,
  geometry: ReadonlyMap<string, OperationGeometry>,
  stock: StockGeometry,
  port: Region2dPort,
): boolean {
  const direction = setupDirection(setup)
  // the laser's lane (a mark, a line, a fill) takes nothing off
  if (isLaserMark(op)) return true
  const aid = aidOf(op)
  if (aid !== undefined) {
    // an aid of a tilted setup is not drawn on a stock face
    if (setup.plane !== undefined) return true
    const depth = aid.kind === 'witnessMark' ? markDepthWith(aid, tool) : undefined
    const g = aidGeometry(plan, setup, aid, depth)
    if (g?.kind === 'hole')
      patches.spoil(op.id, direction, -Infinity, disc(g.center, g.diameter / 2), g.diameter)
    else if (g?.kind === 'mark' && aid.kind === 'witnessMark') {
      const width = markDiameter(aid)
      const band = stampedBand([{ a: g.from, b: g.to, r: width / 2 }])
      patches.spoil(op.id, direction, -g.depth, band, width)
    }
    return true
  }
  if (decoratedPlanOperation(op.id) !== undefined) {
    const depth = Math.max(
      0,
      ...passParams(setup, op, isDecorType).map(({ type, params }) =>
        !isDecorType(type) || type === 'brush' || type === 'slope'
          ? 0
          : (entered(params.depthMax) ??
            (params.spotMotion === 'touch' ? 0 : decorDepthDefault(type))),
      ),
    )
    if (depth <= FINISH_DEPTH) return true
    for (const id of op.designOperationIds) {
      const g = geometry.get(id)
      const floor = g === undefined ? undefined : floorOf(g, stock, port)
      if (g === undefined || g.plane !== undefined || floor?.region === undefined) continue
      patches.spoil(op.id, g.direction ?? '+z', floor.level - depth, floor.region, Infinity)
    }
    return true
  }
  const adaptive = passParams(setup, op, (t) => t === 'clear').some(
    (p) => p.params.clearing === 'adaptive',
  )
  if (!adaptive || tool === undefined) return false
  const D = tool.diameter.canonical
  for (const id of op.designOperationIds) {
    const g = geometry.get(id)
    // AC7b: only a through outside loop is widened, its width bounded as in `widenedSlot`
    if (g?.kind !== 'profile' || g.roughing !== true || g.side !== 'outside') continue
    if (g.depth !== undefined || g.plane !== undefined) continue
    const width = WIDEN_SHARE * D + Math.max(0, g.slotWidth - D)
    if (width <= g.slotWidth) continue
    const region = slotRegion({ ...g, slotWidth: width }, stock, port)
    if (region === undefined) continue
    // a skin stays below it: the other side is not reached
    const lowest = -localStock(g.direction ?? '+z', stock).thickness
    patches.spoil(op.id, g.direction ?? '+z', lowest, region, Infinity)
  }
  return false
}
