/**
 * The simulated stock's start state "As cut so far" (hardening DF227 SM8): the plan's already-cut
 * operations (cut-state.md, the plan's design copy) swept offline with the same kernel and frames
 * as the in-process stock (`inProcessStockInput`, `simulateHeightmap`, C4's as-cut stamps), at the
 * simulated stock's own cell, then turned into its column heights (`SimStart`), which the machine
 * host lays. Doc: docs/modes/run-simulation.md#implementation-sm8
 *
 * `columnsOf` is pure; `asCutStart` reads the toolpath cache and runs the sweep on a worker.
 * Headless.
 */
import type { Services } from '../../commands/context'
import { asCutStamps, inProcessStockInput, stampAsCut } from '../../plan/in-process-stock'
import { planOperationInputs } from '../../plan/inputs'
import { loadPlan } from '../../plan/plan'
import type { ProjectDoc } from '../../project/document'
import type { CutMap } from '../../toolpath/simulate'
import { simulateHeightmapTask } from '../../workers/tasks'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../../shared/result'
import type { SimStart } from './column-map'
import type { SimStockMap } from './tiles'

/**
 * The column heights of the ±z cut maps on a column map's grid (`nu` × `nv`, the same cell):
 * `top` = T + the `+z` map's height, `under` = the `−z` map's height (its rows reversed: the face
 * frame of the bottom runs the other way, as `simulationCompareMaps` reads it); a direction
 * without a map stays raw. Undefined when a map is not this grid.
 */
export function columnsOf(
  maps: readonly CutMap[],
  nu: number,
  nv: number,
  thickness: number,
): SimStart | undefined {
  const n = nu * nv
  const top = new Float32Array(n).fill(thickness)
  const under = new Float32Array(n)
  for (const m of maps) {
    if (m.direction !== '+z' && m.direction !== '-z') continue
    if (m.nu !== nu || m.nv !== nv) return undefined
    const below = m.direction === '-z'
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const c = j * nu + i
        if (below) under[c] = m.h[(nv - 1 - j) * nu + i]!
        else top[c] = thickness + m.h[c]!
      }
  }
  return { top, under }
}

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
  const start = columnsOf(stamped, map.nu, map.nv, map.stock.thickness)
  return start === undefined
    ? fail('internal.unexpected', 'the cut maps are not the simulated stock grid', { where })
    : (Ok(start) as AppResult<SimStart>)
}
