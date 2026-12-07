// Stock model SM-5 (docs/architecture/stock-model.md#snapshots-and-their-keys): snapshots at
// operation boundaries under chained content keys – same inputs, same keys, same bytes; an
// upstream change changes every key after it and none before; a run resumed from the cache equals
// a full sweep byte for byte; the cache keeps to its budget – and the worker tasks.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { inProcessWorkers } from '../commands/jobs'
import type { Move, Toolpath, ToolpathTool, Vec3 } from '../toolpath/model'
import type { SimulateInput } from '../toolpath/simulate'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { bullNose, endMill } from '../toolpath/testing/fixtures'
import { inProcessStockMesh } from '../plan/in-process-stock'
import { stockInProcessTask, stockStartTask } from '../workers/tasks'
import { ColumnMap } from '../run/sim/column-map'
import { columnsOf } from '../run/sim/columns'
import { SnapshotCache, simulateStock } from './simulate-stock'
import type { TriDexelSnapshot } from './tri-dexel'

const STOCK = { length: 40, width: 30, thickness: 10 }

const tp = (moves: Move[], id: string): Toolpath => ({
  planOperationId: id,
  tool: 't',
  spindleSpeed: 0,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const line = (to: Vec3): Move => ({ kind: 'line', to, feed: 1000, role: 'cut' })
const slot = (y: number, z: number, id: string, tool: ToolpathTool = endMill(6)) => ({
  tool,
  toolpath: tp([rapid([4, y, 2]), line([4, y, z]), line([36, y, z])], id),
})

function input(depth = -2): SimulateInput {
  return {
    stock: STOCK,
    cell: 0.25,
    setups: [
      { direction: '+z', rotation: 0, toolpaths: [slot(6, -1, 'a'), slot(14, depth, 'b')] },
      { direction: '-z', rotation: 0, toolpaths: [slot(20, -3, 'c', bullNose(6, 1))] },
    ],
  }
}

/** Every array of a snapshot as one byte string. */
function bytesOf(t: TriDexelSnapshot): string {
  const s = t.z
  const parts = [s.above, s.below, s.byAbove, s.byBelow, s.pool.data]
  return parts
    .map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('hex'))
    .join('|')
}

describe('stock snapshots and their keys', () => {
  it('same inputs, same keys, same bytes', () => {
    const a = expectOk(simulateStock(input()))
    const b = expectOk(simulateStock(input()))
    expect(a.keys).toHaveLength(4) // the uncut stock and three toolpaths
    expect(new Set(a.keys).size).toBe(4)
    expect(b.keys).toEqual(a.keys)
    expect(a.model.key).toBe(a.keys.at(-1))
    expect(bytesOf(b.model.snapshot())).toBe(bytesOf(a.model.snapshot()))
  })

  it('an edit changes the keys from its operation on, none before', () => {
    const a = expectOk(simulateStock(input(-2)))
    const b = expectOk(simulateStock(input(-2.5)))
    expect(b.keys.slice(0, 2)).toEqual(a.keys.slice(0, 2))
    expect(b.keys[2]).not.toBe(a.keys[2])
    expect(b.keys[3]).not.toBe(a.keys[3])
    // a feed rate cuts nothing: the same keys
    const fed = input(-2)
    const moves = fed.setups[0]!.toolpaths[1]!.toolpath.passes[0]!.moves.map((m) =>
      m.kind === 'line' ? { ...m, feed: 99 } : m,
    )
    const slower: SimulateInput = {
      ...fed,
      setups: [
        {
          ...fed.setups[0]!,
          toolpaths: [
            fed.setups[0]!.toolpaths[0]!,
            { ...fed.setups[0]!.toolpaths[1]!, toolpath: tp(moves, 'b') },
          ],
        },
        fed.setups[1]!,
      ],
    }
    expect(expectOk(simulateStock(slower)).keys).toEqual(a.keys)
    // a re-zeroed setup moves its cut: every key after it changes
    const zeroed: SimulateInput = {
      ...fed,
      setups: [{ ...fed.setups[0]!, zero: [1, 0] }, fed.setups[1]!],
    }
    expect(expectOk(simulateStock(zeroed)).keys[1]).not.toBe(a.keys[1])
    // stamps add one key; another cell or stock is another chain
    const stamped = expectOk(
      simulateStock(input(-2), { stamps: [{ direction: '+z', region: 'face', floor: -0.5 }] }),
    )
    expect(stamped.keys.slice(0, 4)).toEqual(a.keys)
    expect(stamped.keys).toHaveLength(5)
    expect(expectOk(simulateStock({ ...input(), cell: 0.5 })).keys[0]).not.toBe(a.keys[0])
  })

  it('resumes from the cache: only the edited operation is swept, the bytes equal a full sweep', () => {
    const cache = new SnapshotCache()
    const first = expectOk(simulateStock(input(-2), { cache }))
    expect(first.resumed).toBe(0)
    expect(cache.size).toBe(3)
    // the last setup's toolpath unchanged, the second edited: resumes after the first
    const edited = expectOk(simulateStock(input(-2.5), { cache }))
    expect(edited.resumed).toBe(1)
    const full = expectOk(simulateStock(input(-2.5)))
    expect(bytesOf(edited.model.snapshot())).toBe(bytesOf(full.model.snapshot()))
    expect(edited.model.key).toBe(full.model.key)
    // all of it cached: nothing swept
    const again = expectOk(simulateStock(input(-2.5), { cache }))
    expect(again.resumed).toBe(3)
    expect(bytesOf(again.model.snapshot())).toBe(bytesOf(full.model.snapshot()))
  })

  it('keeps to its byte budget, the least recently used out first', () => {
    const one = expectOk(simulateStock(input())).model.snapshot()
    const cache = new SnapshotCache(one.bytes * 2 + 1)
    expectOk(simulateStock(input(-2), { cache }))
    expect(cache.size).toBe(2)
    expect(cache.bytes).toBeLessThanOrEqual(cache.budget)
    // too large for the budget: not kept
    const tiny = new SnapshotCache(10)
    tiny.put(one)
    expect(tiny.size).toBe(0)
  })
})

describe('the stock worker tasks', () => {
  it('stock.inProcess meshes the truth; stock.start lays the column heights', async () => {
    const ctl = { signal: new AbortController().signal, progress: () => undefined }
    const sim = input()
    const mesh = expectOk(
      await inProcessWorkers.run(stockInProcessTask, { simulate: sim, stamps: [] }, ctl),
    )
    const model = expectOk(simulateStock(sim)).model
    const want = inProcessStockMesh(model)
    expect(Buffer.from(mesh.positions.buffer).equals(Buffer.from(want.positions.buffer))).toBe(true)
    expect([...mesh.indices]).toEqual([...want.indices])
    const grid = new ColumnMap(STOCK, 0.25)
    const start = expectOk(
      await inProcessWorkers.run(
        stockStartTask,
        { simulate: sim, stamps: [], nu: grid.nu, nv: grid.nv },
        ctl,
      ),
    )
    expect(start).toEqual(columnsOf(model, grid.nu, grid.nv, STOCK.thickness))
  })
})
