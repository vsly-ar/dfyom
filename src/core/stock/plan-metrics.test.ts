// SM-11: the truth metrics (docs/architecture/stock-model.md#optimisation-metrics-sm-11).
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import type { Move, Toolpath, ToolpathTool } from '../toolpath/model'
import { tiltGeometry } from '../geometry/plane'
import { simulateTilt, type SimulateSetup } from '../toolpath/simulate'
import { random } from '../toolpath/testing/region-fixtures'
import { gridAt, gridState, MetricsKept } from './kept-metrics'
import {
  metricsCell,
  metricsToolpathKey,
  stockMetrics,
  type StockMetricsInput,
} from './plan-metrics'
import type { ZStamp } from './z-dexel'

const FLAT6: ToolpathTool = {
  id: 't6',
  type: 'flatEndMill',
  diameter: 6,
  cornerRadius: 0,
  fluteLength: 20,
}

const STATS: Toolpath['stats'] = {
  cutLength: 0,
  rapidLength: 0,
  estimatedSeconds: 0,
  byClass: {
    cutting: { length: 0, seconds: 0 },
    entry: { length: 0, seconds: 0 },
    nonCutting: { length: 0, seconds: 0 },
  },
}

const toolpath = (id: string, moves: Move[]): Toolpath => ({
  planOperationId: id,
  tool: FLAT6.id,
  spindleSpeed: 10000,
  passes: [{ kind: 'rough', moves }],
  stats: STATS,
})

/** A 6 mm slot 2 mm deep along x at y = 15, from x = 5 to 35 (feed 600, plunge 200). */
const slot = (id: string, feed = 600): Toolpath =>
  toolpath(id, [
    { kind: 'rapid', to: [5, 15, 1], role: 'approach' },
    { kind: 'line', to: [5, 15, -2], feed: 200, role: 'plunge' },
    { kind: 'line', to: [35, 15, -2], feed, role: 'cut' },
    { kind: 'rapid', to: [35, 15, 5], role: 'retract' },
  ])

const STOCK = { length: 40, width: 30, thickness: 10 }

describe('truth metrics (SM-11)', () => {
  it('the metric cell: 0.1 mm on small stock, coarser to stay within 1.5 M cells', () => {
    expect(metricsCell(STOCK)).toBe(0.1)
    expect(metricsCell({ length: 300, width: 200, thickness: 50 })).toBe(0.2)
    expect(metricsCell({ length: 1000, width: 600, thickness: 20 })).toBe(0.65)
  })

  it('a slot removes its volume at a constant load; the same slot again is all air', () => {
    const r = expectOk(
      stockMetrics({
        simulate: {
          stock: STOCK,
          cell: 0.1,
          setups: [
            {
              direction: '+z',
              rotation: 0,
              toolpaths: [
                { tool: FLAT6, toolpath: slot('a') },
                { tool: FLAT6, toolpath: slot('b') },
              ],
            },
          ],
        },
        measure: ['a', 'b'],
        stamps: [],
      }),
    )
    expect(r.cell).toBe(0.1)
    const [a, b] = r.operations
    const disc = Math.PI * 9 * 2
    const slotVolume = 30 * 6 * 2 + disc
    expect(a!.planOperationId).toBe('a')
    expect(a!.removed).toBeGreaterThan(slotVolume * 0.98)
    expect(a!.removed).toBeLessThan(slotVolume * 1.02)
    expect(a!.air.air).toBe(0)
    expect(a!.air.feed).toBeCloseTo(33)
    // one cutting move: the rate is its removal over its time, no variation
    expect(a!.load!.mean).toBeGreaterThan((360 / (30 / 600)) * 0.98)
    expect(a!.load!.mean).toBeLessThan((360 / (30 / 600)) * 1.02)
    expect(a!.load!.cv).toBeCloseTo(0)
    // the second slot cuts nothing: every fed mm is air, timed at its feeds (3 at 200, 30 at 600)
    expect(b!.air.air).toBeCloseTo(33)
    expect(b!.air.cuttingAir).toBeCloseTo(33)
    expect(b!.air.seconds).toBeCloseTo((3 / 200 + 30 / 600) * 60)
    expect(b!.removed).toBe(0)
    expect(b!.load).toBeNull()
    // the truth after both
    const left = STOCK.length * STOCK.width * STOCK.thickness - slotVolume
    expect(r.volume).toBeGreaterThan(left - slotVolume * 0.02)
    expect(r.volume).toBeLessThan(left + slotVolume * 0.02)
  })

  it('an already-cut operation is material before, not measured; the load varies with depth', () => {
    const deeper = toolpath('c', [
      { kind: 'rapid', to: [5, 5, 1], role: 'approach' },
      { kind: 'line', to: [5, 5, -1], feed: 200, role: 'plunge' },
      { kind: 'line', to: [20, 5, -1], feed: 600, role: 'cut' },
      { kind: 'line', to: [20, 5, -3], feed: 200, role: 'plunge' },
      { kind: 'line', to: [35, 5, -3], feed: 600, role: 'cut' },
    ])
    const r = expectOk(
      stockMetrics({
        simulate: {
          stock: STOCK,
          cell: 0.1,
          setups: [
            {
              direction: '+z',
              rotation: 0,
              toolpaths: [
                { tool: FLAT6, toolpath: slot('a') },
                { tool: FLAT6, toolpath: slot('b') },
                { tool: FLAT6, toolpath: deeper },
              ],
            },
          ],
        },
        measure: [null, 'b', 'c'],
        stamps: [],
      }),
    )
    expect(r.operations.map((o) => o.planOperationId)).toEqual(['b', 'c'])
    // b after the cut a: all air
    expect(r.operations[0]!.air.air).toBeCloseTo(33)
    // c: 1 mm then 3 mm deep at one feed: rates 1 : 3, equal times, CV = 0.5
    expect(r.operations[1]!.load!.cv).toBeGreaterThan(0.45)
    expect(r.operations[1]!.load!.cv).toBeLessThan(0.55)
  })

  it('the key reads the feeds', () => {
    expect(metricsToolpathKey(FLAT6, slot('a'))).toBe(metricsToolpathKey(FLAT6, slot('a')))
    expect(metricsToolpathKey(FLAT6, slot('a'))).not.toBe(metricsToolpathKey(FLAT6, slot('a', 700)))
  })

  it('and the roles: air on a link is no cutting air', () => {
    const link = (tp: Toolpath): Toolpath => ({
      ...tp,
      passes: tp.passes.map((p) => ({
        ...p,
        moves: p.moves.map((m) => (m.kind === 'line' ? { ...m, role: 'link' as const } : m)),
      })),
    })
    expect(metricsToolpathKey(FLAT6, link(slot('a')))).not.toBe(
      metricsToolpathKey(FLAT6, slot('a')),
    )
  })
})

describe('kept per operation (DF1504)', () => {
  /** How many toolpaths were measured. */
  class Counted extends MetricsKept {
    measured = 0
    override keepTally(...a: Parameters<MetricsKept['keepTally']>): void {
      this.measured++
      super.keepTally(...a)
    }
  }
  const ball: ToolpathTool = {
    ...FLAT6,
    id: 'b4',
    type: 'ballEndMill',
    diameter: 4,
    cornerRadius: 2,
  }
  const plan = (ops: readonly Toolpath[], measure?: (string | null)[]): StockMetricsInput => ({
    simulate: {
      stock: STOCK,
      cell: 0.2,
      setups: [
        {
          direction: '+z',
          rotation: 0,
          toolpaths: ops.map((toolpath) => ({ tool: FLAT6, toolpath })),
        },
      ],
    },
    measure: measure ?? ops.map((o) => o.planOperationId),
    stamps: [],
  })
  const row = (id: string, y: number, z: number, feed = 600) =>
    toolpath(id, [
      { kind: 'rapid', to: [5, y, 1], role: 'approach' },
      { kind: 'line', to: [5, y, z], feed: 200, role: 'plunge' },
      { kind: 'line', to: [35, y, z], feed, role: 'cut' },
    ])

  it('measures again only what an edit can change', () => {
    const kept = new Counted()
    const run = (input: StockMetricsInput) => {
      kept.measured = 0
      const r = expectOk(stockMetrics(input, { kept }))
      expect(r).toEqual(expectOk(stockMetrics(input)))
      return kept.measured
    }
    const ops = [row('a', 5, -2), row('b', 12, -2), row('c', 14, -3), row('d', 24, -1)]
    expect(run(plan(ops))).toBe(4)
    expect(run(plan(ops))).toBe(0)
    // a feed cuts the same: the operations after it keep their sums
    expect(run(plan([ops[0]!, row('b', 12, -2, 900), ...ops.slice(2)]))).toBe(1)
    // a depth: it and those after it
    expect(run(plan([...ops.slice(0, 2), row('c', 14, -4), ops[3]!]))).toBe(2)
    // back again (undo): nothing
    expect(run(plan(ops))).toBe(0)
    // the first one is now already cut: the heights after it are the same material, kept anew
    expect(run(plan(ops, [null, 'b', 'c', 'd']))).toBe(3)
  })

  it('heights share the blocks no cut changed, and the budget holds', () => {
    const grid = gridAt({ length: 40, width: 30, cell: 0.1, origin: [0, 0], blocks: [] })
    const a = gridState(grid, undefined)
    // uncut: every block is the same one
    expect(new Set(a.blocks).size).toBe(1)
    grid.h[700] = -1
    grid.h[grid.h.length - 1] = -2
    const b = gridState(grid, a)
    expect(b.blocks.filter((x, k) => x !== a.blocks[k])).toHaveLength(2)
    expect(gridAt(b).h).toEqual(grid.h)
    const kept = new MetricsKept(4 * 4096)
    kept.keepState('a', a)
    kept.keepState('b', b)
    const bytes = kept.bytes
    expect(bytes).toBeLessThanOrEqual(4 * 4096)
    for (let k = 0; k < 5; k++) {
      grid.h[700] = -3 - k
      kept.keepState(`c${k}`, gridState(grid, b))
      expect(kept.bytes).toBeLessThanOrEqual(4 * 4096)
    }
    expect(kept.has('a')).toBe(false)
    expect(kept.has('c4')).toBe(true)
  })

  // the proof: after every random edit the kept statistics are those from scratch, every number
  it('equals statistics from scratch after random edits', { tags: ['heavy'] }, () => {
    const rnd = random(1504)
    const int = (n: number) => Math.floor(rnd() * n)
    const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!
    interface Op {
      id: string
      cut: boolean
      tool: ToolpathTool
      passes: Move[][]
    }
    interface Setup extends Omit<SimulateSetup, 'toolpaths'> {
      ops: Op[]
    }
    const moves = (first: boolean): Move[] => {
      const p = (): [number, number, number] => [rnd() * 40, rnd() * 30, -rnd() * 5]
      const feed = 200 + int(8) * 100
      const role = pick(['cut', 'cut', 'link', 'ramp'] as const)
      const out: Move[] = []
      // a later pass may go on where the one before it ended
      if (first || rnd() < 0.6)
        out.push({ kind: 'rapid', to: [rnd() * 40, 10, 2], role: 'traverse' })
      for (let k = 0; k < 1 + int(3); k++) {
        if (rnd() < 0.2)
          out.push({
            kind: 'drill',
            at: [rnd() * 40, rnd() * 30],
            top: 0,
            bottom: -1 - rnd() * 6,
            cycle: 'simple',
            retract: 2,
            feed,
          })
        else out.push({ kind: 'line', to: p(), feed, role })
      }
      return out
    }
    let ids = 0
    const op = (): Op => ({
      id: `op${ids++}`,
      cut: rnd() < 0.2,
      tool: pick([FLAT6, ball]),
      passes: Array.from({ length: 1 + int(3) }, (_, k) => moves(k === 0)),
    })
    const tilt = (angle: number, stock: typeof STOCK) =>
      simulateTilt(tiltGeometry({ id: 'p', face: '+z', hinge: 'vMin', angle }, stock))
    let edits = 0
    let measured = 0
    let all = 0
    for (let n = 0; n < 12; n++) {
      // some with room for almost nothing: what is not kept is cut again
      const kept = new Counted(n % 3 === 2 ? 30_000 : undefined)
      let stock = STOCK
      const stamps: ZStamp[] = []
      const setups: Setup[] = Array.from({ length: 1 + int(3) }, (_, k) => ({
        direction: pick(['+z', '+z', '-z', '+x'] as const),
        rotation: pick([0, 90, 180] as const),
        ...(n % 2 === 1 && k > 0
          ? { direction: '+z' as const, tilt: tilt(10 + int(20), stock) }
          : {}),
        ops: Array.from({ length: 2 + int(4) }, op),
      }))
      const input = (): StockMetricsInput => ({
        simulate: {
          stock,
          cell: 0.5,
          setups: setups.map(({ ops, ...s }) => ({
            ...s,
            // an operation cut in two sections: its first pass, later the rest
            toolpaths: [...ops, ...ops.filter((o) => o.passes.length > 2)].map((o, k) => ({
              tool: o.tool,
              toolpath: {
                ...toolpath(o.id, []),
                passes: (o.passes.length > 2
                  ? k < ops.length
                    ? o.passes.slice(0, 1)
                    : o.passes.slice(1)
                  : o.passes
                ).map((m) => ({ kind: 'rough' as const, moves: m })),
              },
            })),
          })),
        },
        measure: setups.flatMap(({ ops }) =>
          [...ops, ...ops.filter((o) => o.passes.length > 2)].map((o) => (o.cut ? null : o.id)),
        ),
        stamps: [...stamps],
      })
      const same = (what: string) => {
        kept.measured = 0
        const i = input()
        const got = expectOk(stockMetrics(i, { kept }))
        expect(got, `plan ${n}, ${what}`).toEqual(expectOk(stockMetrics(i)))
        measured += kept.measured
        all += i.measure.filter((m) => m !== null).length
      }
      same('first')
      for (let e = 0; e < 25; e++) {
        const s = pick(setups)
        const at = int(s.ops.length)
        const o = s.ops[at]
        const what = pick([
          'feed',
          'feed',
          'moves',
          'tool',
          'order',
          'add',
          'remove',
          'cut',
          'turn',
          'zero',
          'stamp',
          'stock',
          'none',
          'role',
        ] as const)
        const change = (m: Move): Move =>
          what === 'role'
            ? m.kind === 'line'
              ? { ...m, role: m.role === 'cut' ? 'link' : 'cut' }
              : m
            : m.kind === 'line' || m.kind === 'drill'
              ? { ...m, feed: m.feed + 50 }
              : m
        const k = setups.indexOf(s)
        if (o !== undefined) {
          if (what === 'feed' || what === 'role') {
            // of all passes or of the first alone: then only the section with it changes
            const one = rnd() < 0.5
            o.passes = o.passes.map((p, i) => (one && i > 0 ? p : p.map(change)))
          }
          if (what === 'moves') o.passes[int(o.passes.length)] = moves(true)
          if (what === 'tool') o.tool = o.tool === FLAT6 ? ball : FLAT6
          if (what === 'order') s.ops.push(...s.ops.splice(at, 1))
          if (what === 'remove') s.ops.splice(at, 1)
          if (what === 'cut') o.cut = !o.cut
        }
        if (what === 'add') s.ops.splice(at, 0, op())
        if (what === 'turn') setups[k] = { ...s, rotation: pick([0, 90, 180, 270] as const) }
        if (what === 'zero') setups[k] = { ...s, zero: [int(5), int(5)] }
        if (what === 'stamp')
          stamps.push({ direction: '+z', region: 'face', floor: -0.1 * (stamps.length + 1) })
        if (what === 'stock') stock = { ...stock, thickness: stock.thickness === 10 ? 12 : 10 }
        same(`edit ${e}: ${what}`)
        edits++
      }
    }
    expect(edits).toBe(300)
    // and it does keep something
    expect(measured).toBeLessThan(all * 0.7)
  })
})
