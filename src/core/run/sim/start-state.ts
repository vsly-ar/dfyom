/**
 * The simulated stock's start state "As cut so far" (hardening DF227 SM8): the plan's already-cut
 * operations (cut-state.md, the plan's design copy) swept offline with the same kernel and frames
 * as the in-process stock (`inProcessStockInput`, `simulateHeightmap`, C4's as-cut stamps), at the
 * simulated stock's own cell, then read through the stock model's `StockQuery` (SM-4,
 * `cutMapsStock`) into its column heights (`SimStart`), which the machine host lays. Doc: docs/modes/run-simulation.md#implementation-sm8
 *
 * `columnsOf` (./columns.ts) is pure; `asCutStart` reads the toolpath cache and runs the sweep on a worker.
 * Headless.
 */
import type { Services } from '../../commands/context'
import { asCutStamps, inProcessStockInput, stampAsCut } from '../../plan/in-process-stock'
import { planOperationInputs } from '../../plan/inputs'
import { loadPlan } from '../../plan/plan'
import type { ProjectDoc } from '../../project/document'
import { simulateHeightmapTask } from '../../workers/tasks'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../../shared/result'
import { cutMapsStock } from '../../stock/z-dexel'
import type { SimStart } from './column-map'
import { columnsOf } from './columns'
import type { SimStockMap } from './tiles'

// moved to ./columns (v0.7 PW10: the window's Plan simulation worker uses it)
export { columnsOf }

/**
 * "As cut so far" for the simulated stock `map` (the host's `simStock { map }` reply): its plan's
 * already-cut operations' toolpaths (the current ones, else the last generated) swept at its cell.
 * Refused when the plan has none (`noneCut`), or a cut operation has no toolpath yet (`notGenerated`).
 */
export async function asCutStart(
  doc: ProjectDoc,
  services: Services,
  map: SimStockMap,
  where: string,
): AsyncAppResult<SimStart> {
  const planId = map.planId
  if (planId === undefined)
    return fail('run.notSimulating', 'the simulation has no plan', { where })
  const loaded = loadPlan(doc, planId, where)
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  const cache = services.toolpaths
  const inputs = planOperationInputs(doc, planId, undefined, services.region2d)
  const hashes = new Map(
    inputs.isOk() ? inputs.unwrap().map((i) => [i.planOperationId, i.inputHash] as const) : [],
  )
  const input = inProcessStockInput(
    plan,
    (id) => {
      const hash = hashes.get(id)
      const current = hash === undefined ? undefined : cache?.get(hash)
      if (current !== undefined) return { toolpath: current, stale: false }
      return { toolpath: cache?.last(planId, id)?.toolpath ?? null, stale: true }
    },
    undefined,
    asCutStamps(plan, services.region2d),
  )
  if (input.kind === 'none')
    return fail('input.malformed', 'no operation of the plan is already cut', {
      where,
      issues: [{ path: ['start'], rule: 'noneCut', message: 'mark operations as already cut' }],
    })
  if (input.kind === 'waiting')
    return fail('input.malformed', 'an already-cut operation has no toolpath yet', {
      where,
      data: { missing: input.missing },
      issues: [{ path: ['start'], rule: 'notGenerated', message: "generate the plan's toolpaths" }],
    })
  const simulate = { ...input.simulate, cell: map.cell }
  const maps = await services.workers.run(simulateHeightmapTask, simulate, {
    signal: new AbortController().signal,
    progress: () => undefined,
  })
  if (maps.isErr()) return Err(maps.unwrapErr().withContext(where, { planId }))
  const stamped = stampAsCut(maps.unwrap(), input.stamps, simulate.stock)
  const start = columnsOf(
    cutMapsStock(stamped, simulate.stock, { cell: map.cell }),
    map.nu,
    map.nv,
    map.stock.thickness,
  )
  return start === undefined
    ? fail('internal.unexpected', 'the cut maps are not the simulated stock grid', { where })
    : (Ok(start) as AppResult<SimStart>)
}
