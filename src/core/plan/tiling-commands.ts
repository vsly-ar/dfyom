/**
 * Tiling commands (DF184): the `tiling` arg of `plan.setup.update` and the `plan.tilesFollow`
 * document hook. Doc: docs/modes/tiling.md#agent-api, docs/modes/tiling.md#tile-copies-follow-tile-1
 */
import { isDraft, original, type Draft } from 'immer'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { DocumentHook } from '../commands/define'
import { fieldContext } from '../design/operation'
import type { ProjectDoc } from '../project/document'
import { Quantity } from '../quantity/quantity'
import { resolveAndAssign, type BuildContext } from './build'
import type { LoadedPlan } from './plan'
import type { PlanDTO } from './plan.dto'
import { setupStockSize } from './setups'
import {
  cutExtent,
  pitchLayout,
  syncTiles,
  tileLayout,
  tileSetup,
  tilingBed,
  untile,
  isPlaced,
} from './tiling'
import { clearOfCuts } from './pin-holes'
import { TILE_AIDS, TILE_AXES, TILING, type TileAxis } from './tiling.dto'
import { QuantityArg } from '../quantity/reply'

// as every quantity arg: max 256 (≥ 120 is not listed, llm-api.md § size budget)
const Src = QuantityArg

/** The `tiling` arg (≈ 0.4 K of tools/list, docs/modes/tiling.md#agent-api). */
export const TilingArgSchema = z
  .object({
    axis: z.enum(TILE_AXES).optional().describe('Push along; default axis over travel'),
    overlap: Src.optional().describe('Default 50 mm'),
    margin: Src.optional().describe('Per side of window; default 5 mm'),
    seam: Src.optional().describe('Clearing past a boundary; default 0.5 mm'),
    aids: z.enum(TILE_AIDS).optional().describe('Overlap aids; default marks'),
    islands: z.boolean().optional().describe('false: marks only in waste'),
  })
  .strict()
export type TilingArg = z.output<typeof TilingArgSchema>

function refused(rule: string, message: string, where: string, params = {}): AppResult<never> {
  return fail('plan.tiling', message, {
    issues: [{ path: ['tiling'], rule, message, params }],
    where,
  })
}

/**
 * Tiles setup `setupId` (or re-tiles the group it is in), or removes the tiling (`null`).
 * Returns the plan to write and the tiles' setup ids.
 */
export function applyTiling(
  plan: LoadedPlan,
  setupId: string,
  arg: TilingArg | null,
  c: BuildContext,
  where: string,
): AppResult<{ plan: PlanDTO; setupIds: string[] }> {
  const setup = plan.setups.find((s) => s.id === setupId)!
  const groupId = setup.tile?.group ?? setup.id
  if (arg === null) return Ok({ plan: untile(plan.dto, groupId), setupIds: [groupId] })
  const leader = plan.setups.find((s) => s.id === groupId)!
  if (plan.machine.isNone())
    return refused('noMachine', 'set the plan machine first: tiling needs its travel', where)
  const machine = plan.machine.unwrap()
  const ctxL = fieldContext('length', c.units)
  const len = (key: 'overlap' | 'margin' | 'seam', fallback: number): AppResult<number> => {
    // BH6: a re-tile starts from the overlap entered, not the one the pitch rounding grew
    const v = arg[key] ?? (key === 'overlap' ? leader.tile?.asked : undefined) ?? leader.tile?.[key]
    if (v === undefined) return Ok(fallback)
    if (typeof v === 'number') return Ok(v)
    return Quantity.parse(v, ctxL)
      .map((q) => q.canonical)
      .mapErr((e) => e.prefixIssues(`tiling.${key}`).withContext(where))
  }
  const overlap = len('overlap', TILING.overlap)
  if (overlap.isErr()) return Err(overlap.unwrapErr())
  const margin = len('margin', TILING.margin)
  if (margin.isErr()) return Err(margin.unwrapErr())
  const seam = len('seam', TILING.seam)
  if (seam.isErr()) return Err(seam.unwrapErr())
  if (margin.unwrap() < 0 || margin.unwrap() > TILING.marginMax)
    return refused('range', `margin must be 0 to ${TILING.marginMax} mm`, where)
  if (seam.unwrap() < 0 || seam.unwrap() > TILING.seamMax)
    return refused('range', `seam must be 0 to ${TILING.seamMax} mm`, where)
  const size = setupStockSize(plan.stock, leader)
  const over = (a: TileAxis) => size[a][1] - machine.travel[a].canonical
  const axis: TileAxis = arg.axis ?? leader.tile?.axis ?? (over('y') > over('x') ? 'y' : 'x')
  const extent = cutExtent(plan, leader, axis, c.region2d)
  const travel = machine.travel[axis].canonical
  const length = extent[1] - extent[0]
  const plain = tileLayout(length, travel, overlap.unwrap(), margin.unwrap())
  // BH6: on a bed with holes the push is rounded down to whole pitches (stepToPitch); an
  // unplaced setup (the stock anywhere, no bed bolt can be placed) tiles as before
  const bed = tilingBed(machine, axis)
  const pitch = isPlaced(leader) ? bed?.pitch : undefined
  const layout = typeof plain === 'string' ? plain : pitchLayout(length, plain, pitch)
  if (typeof layout === 'string') {
    const text = {
      fits: `the cut extent (${Math.round(extent[1] - extent[0])} mm) fits one window on the ${axis.toUpperCase()} travel: no tiling needed`,
      tooMany: `more than ${TILING.countMax} tiles: use a longer overlap or a larger machine`,
      range: `overlap must be ${TILING.overlapMin} mm to half the window`,
      margin: 'the margins leave no window on the travel',
    }[layout]
    return refused(layout, text, where, { axis })
  }
  const aids = arg.aids ?? leader.tile?.aids
  const islands = arg.islands === undefined ? leader.tile?.islands : arg.islands ? undefined : false
  const tiled = tileSetup(
    plan,
    groupId,
    { ...layout, start: extent[0] },
    {
      axis,
      overlap: layout.overlap,
      ...(layout.asked === undefined ? {} : { asked: layout.asked }),
      margin: margin.unwrap(),
      seam: seam.unwrap(),
      ...(aids === undefined || aids === 'marks' ? {} : { aids }),
      ...(islands === undefined ? {} : { islands }),
      ...(aids === 'holes' ? { clearOfCuts: clearOfCuts(plan, leader, c.region2d) } : {}),
    },
    { setup: () => c.ids.next('setup'), op: () => c.ids.next('planOp') },
    c.region2d,
    bed,
  )
  // tools for the overlap aids as phase 1's helpers resolve them (a pointed V-bit for marks)
  const resolved = resolveAndAssign(tiled.plan, tiled.aidIds, c)
  if (resolved.isErr()) return Err(resolved.unwrapErr().withContext(where))
  return Ok({
    plan: tiled.plan,
    setupIds: tiled.plan.setups.filter((s) => s.tile?.group === groupId).map((s) => s.id),
  })
}

/** Whether a setup command may change setup `id` (merge and split refuse tiles). */
export function refuseTiled(plan: PlanDTO, ids: readonly string[], where: string): AppResult<void> {
  const tiled = plan.setups.find((s) => ids.includes(s.id) && s.tile !== undefined)
  return tiled === undefined
    ? Ok(undefined)
    : refused('tiled', `${tiled.name} is a tile: remove the tiling first`, where, {
        setupId: tiled.id,
      })
}

/**
 * `plan.tilesFollow` (docs/modes/tiling.md#tile-copies-follow-tile-1): after every document
 * command, each tile group's copies follow the tile whose operations changed.
 */
export const tilesFollowHook: DocumentHook = {
  name: 'plan.tilesFollow',
  after: (draft: Draft<ProjectDoc>, _command, ctx) => {
    for (const id of Object.keys(draft.plans)) {
      const plan = draft.plans[id]!
      if (!plan.setups.some((s) => s.tile !== undefined || s.operations.some((p) => p.tileOf)))
        continue
      const current = JSON.parse(JSON.stringify(plan)) as PlanDTO
      const before = isDraft(plan) ? (original(plan) as PlanDTO | undefined) : undefined
      const next = syncTiles(current, before, () => ctx.ids.next('planOp'))
      if (next !== current) plan.setups = next.setups
    }
    return Ok(undefined)
  },
}
