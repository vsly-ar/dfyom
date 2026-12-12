/**
 * The in-process stock for a window (cut-state C5, stock model SM-5): the plan's already-cut
 * operations' toolpaths (`plan.toolpath.get`'s: the current one, else the last generated), C4's
 * as-cut stamps and the setups' zeros as the window knows them, swept into the truth and meshed by
 * the compute worker (`stock.inProcess`); the host keeps the last few solids by the input's key
 * (the same cut toolpaths, stock and zeros give the same solid).
 * Doc: docs/modes/cut-state.md#in-process-stock-display-c5, docs/architecture/stock-model.md#where-it-runs
 *
 * Headless.
 */
import { Err, Ok, type AsyncAppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { guardRegion2dTraps } from '../geometry/2d/traps'
import type { Vec2 } from '../geometry/model'
import type { ProjectDoc } from '../project/document'
import type { InProcessStockTaskInput } from '../workers/tasks'
import {
  asCutStamps,
  inProcessStockInput,
  type CutToolpathEntry,
  type InProcessStockMesh,
} from './in-process-stock'
import { loadPlan } from './plan'

/** What a window draws: the solid and how many operations (cut and recut units) it removes. */
export interface InProcessStockView {
  readonly mesh: InProcessStockMesh
  readonly operations: number
}

/** Solids by input key, a few plans' worth (each a few MB). */
export class InProcessStockCache {
  private readonly map = new Map<string, InProcessStockView>()

  constructor(readonly max = 4) {}

  get(key: string): InProcessStockView | undefined {
    const v = this.map.get(key)
    if (v !== undefined) {
      this.map.delete(key)
      this.map.set(key, v)
    }
    return v
  }

  put(key: string, view: InProcessStockView): void {
    this.map.delete(key)
    this.map.set(key, view)
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!)
  }
}

export interface InProcessStockRequest {
  readonly doc: ProjectDoc
  readonly planId: string
  /** The setups' work zeros as the window knows them (Plan's alignment answer), else the core's. */
  readonly zeros?: Readonly<Record<string, Vec2>> | undefined
  /** SM-10e: the stock after this plan operation (`inProcessStockInput`'s `through`). */
  readonly through?: string | undefined
  readonly region2d?: Region2dPort | undefined
  /** A cut operation's toolpath as `plan.toolpath.get` answers it. */
  readonly toolpathOf: (planOperationId: string) => CutToolpathEntry | undefined
  /** Runs the sweep and the mesh (the worker task `stock.inProcess`). */
  readonly run: (input: InProcessStockTaskInput) => AsyncAppResult<InProcessStockMesh>
  readonly cache?: InProcessStockCache
}

/**
 * The plan's in-process stock, or null when there is nothing to draw: no operation cut, or a cut
 * one without a toolpath yet (`inProcessStockInput`'s `none` and `waiting`).
 */
export async function planInProcessStock(
  r: InProcessStockRequest,
): AsyncAppResult<InProcessStockView | null> {
  const where = 'in-process stock'
  const loaded = loadPlan(r.doc, r.planId, where)
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  const zeros = r.zeros
  // DF630 (D-df630): the toolpaths and stamps are read on the dispatcher's port; read through a
  // 2D-library trap they may differ, so the view fails with it (and nothing is cached)
  const ready = guardRegion2dTraps(
    r.region2d,
    () =>
      Ok(
        inProcessStockInput(
          plan,
          r.toolpathOf,
          zeros === undefined ? undefined : (s) => zeros[s.id] ?? [0, 0],
          asCutStamps(plan, r.region2d),
          r.through,
        ),
      ),
    where,
  )
  if (ready.isErr()) return Err(ready.unwrapErr())
  const input = ready.unwrap()
  if (input.kind !== 'ready') return Ok(null)
  const hit = r.cache?.get(input.key)
  if (hit !== undefined) return Ok(hit)
  const mesh = await r.run({ simulate: input.simulate, stamps: input.stamps })
  if (mesh.isErr()) return mesh
  const view = { mesh: mesh.unwrap(), operations: input.operations.length + input.recut.length }
  r.cache?.put(input.key, view)
  return Ok(view)
}
