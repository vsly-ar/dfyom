/**
 * The simulated stock's start state "As cut so far" (hardening DF227 SM8): the plan's already-cut
 * operations (cut-state.md, the plan's design copy) swept into the stock model's truth with the
 * same kernel and frames as the in-process stock (`inProcessStockInput`, SM-5 `simulateStock`,
 * C4's as-cut stamps), at the simulated stock's own cell, then read through `StockQuery` into its
 * column heights (`columnsOf`, `SimStart`), which the machine host lays. Doc: docs/modes/run-simulation.md#implementation-sm8
 *
 * `columnsOf` (./columns.ts) is pure; `asCutStart` reads the toolpath cache and runs the sweep on
 * a worker (`stock.start`). Headless.
 */
import type { Services } from '../../commands/context'
import { asCutStamps, inProcessStockInput } from '../../plan/in-process-stock'
import { planOperationInputs } from '../../plan/inputs'
import { machinedDoc } from '../../plan/left-out'
import { loadPlan } from '../../plan/plan'
import type { ProjectDoc } from '../../project/document'
import { stockStartTask } from '../../workers/tasks'
import { Err, fail, type AsyncAppResult } from '../../../shared/result'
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
  stored: ProjectDoc,
  services: Services,
  map: SimStockMap,
  where: string,
): AsyncAppResult<SimStart> {
  const planId = map.planId
  if (planId === undefined)
    return fail('run.notSimulating', 'the simulation has no plan', { where })
  const doc = machinedDoc(stored, planId, services)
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
  const start = await services.workers.run(
    stockStartTask,
    { simulate, stamps: input.stamps, nu: map.nu, nv: map.nv },
    { signal: new AbortController().signal, progress: () => undefined },
  )
  return start.isErr() ? Err(start.unwrapErr().withContext(where, { planId })) : start
}
