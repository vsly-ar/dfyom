// RE2: the evaluation stops before each group of edge breaks and reads the part's edges there; the
// solid stays the one of a single pass. The cases are the ones reproduced for DF1122 (stock
// 100 × 60 × 20). Spec: docs/architecture/geometry.md#edges-before-an-edge-break
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import {
  evaluatePart,
  evaluateStep,
  type EdgesBefore,
  type PartAtStep,
  type PartEvaluation,
} from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { OperationGeometry, PartGeometryInput } from '../geometry/model'
import { OperationCache } from '../geometry/operation-cache'
import { stepInput } from '../geometry/part-at-step'
import { PartEvaluationSchema, PartGeometryInputSchema } from '../geometry/schemas'
import type { SolidKernel } from '../geometry/solid-port'
import { aborted } from '../workers/steps'
import { designSetup, testStock } from './design.fixture'
import { partGeometryInput } from './load'

let kernel: SolidKernel
const region2d = nodeRegion2d()
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const rect = (x: number, y: number, length: number, width: number, cornerRadius = 0) => ({
  kind: 'rectangle',
  center: [`${x}`, `${y}`],
  length: `${length}`,
  width: `${width}`,
  cornerRadius: `${cornerRadius}`,
})
const pocket = (depth: number, shape: object, more: object = {}): [string, object] => [
  'pocket',
  { depth: `${depth}`, shape, ...more },
]
const chamfer = (edgeOf: string, more: object = {}, width = '0.5'): [string, object] => [
  'edgeBreak',
  { width, targets: [{ edgeOf, ...more }] },
]

/** The geometry input of a part made of `features`. */
async function part(...features: [string, object][]): Promise<PartGeometryInput> {
  const s = await designSetup({
    stock: testStock('20'),
    services: { region2d, workers: createInProcessWorkers({ region2d: () => Ok(region2d) }) },
  })
  for (const [kind, args] of features)
    await s.run(`design.${kind}.add`, { partId: s.partId, ...args })
  return expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
}
const evaluate = (input: PartGeometryInput, cache?: OperationCache): PartEvaluation =>
  expectOk(kernel.withSolids((s) => evaluatePart(input, s, undefined, region2d, cache)))

/** Area per surface (mm²). */
function areas(e: PartAtStep): Map<string, number> {
  const out = new Map<string, number>()
  e.triangleSurface.forEach((s, t) => {
    const [a, b, c] = [0, 1, 2].map((k) => {
      const i = 3 * e.indices[3 * t + k]!
      return [e.positions[i]!, e.positions[i + 1]!, e.positions[i + 2]!]
    }) as [number[], number[], number[]]
    const [u, v] = [b.map((x, i) => x - a[i]!), c.map((x, i) => x - a[i]!)]
    const n = [0, 1, 2].map((i) => {
      const [j, k] = [(i + 1) % 3, (i + 2) % 3]
      return u[j]! * v[k]! - u[k]! * v[j]!
    })
    const id = e.surfaces[s]!
    out.set(id, (out.get(id) ?? 0) + Math.hypot(...n) / 2)
  })
  return out
}
/** The same solid: volume, surfaces and their areas, pieces and warnings. */
function expectSame(a: PartEvaluation, b: PartEvaluation): void {
  expect(Math.abs(a.volume - b.volume)).toBeLessThan(0.01)
  const [x, y] = [areas(a), areas(b)]
  // slivers may come and go where surfaces coincide
  const seen = (m: Map<string, number>) =>
    [...m].flatMap(([id, n]) => (n > 1e-3 ? [id] : [])).sort()
  expect(seen(x)).toEqual(seen(y))
  for (const [id, n] of x) expect(Math.abs(n - (y.get(id) ?? 0)), id).toBeLessThan(0.05)
  expect(a.pieces).toBe(b.pieces)
  expect(a.warnings).toEqual(b.warnings)
}
/** Evaluated with its stops, which change nothing in the solid. */
function stopped(input: PartGeometryInput): PartEvaluation {
  const { edgeBreaks, ...plain } = input
  expect(edgeBreaks).toBeDefined()
  const e = evaluate(input)
  const before = evaluate(plain)
  expect(before.edges).toEqual([])
  expectSame(e, before)
  return e
}
/** Length per height (level runs) or height range of a wall owner's runs. */
function runs(e: PartEvaluation, owner: string, direction = '+z', group = 0) {
  const out: Record<string, number> = {}
  for (const r of e.edges[group]!.runs!) {
    if (r.direction !== direction || !r.wall.startsWith(`${owner}.`)) continue
    const z = r.points.map((p) => Math.round(p[2] * 1e4) / 1e4 + 0)
    const key = `${r.face} ${Math.max(...z)}${Math.min(...z) === Math.max(...z) ? '' : ` … ${Math.min(...z)}`}`
    out[key] = Math.round(((out[key] ?? 0) + r.length) * 1e3) / 1e3
  }
  return out
}

describe('the edges before an edge break', () => {
  it('C3: an edge a later cut lowers is still up at its place in the design', async () => {
    const [deep, wide] = [pocket(10, rect(50, 30, 40, 20)), pocket(4, rect(50, 30, 60, 40))]
    const e = stopped(await part(deep, chamfer('pocket1'), wide))
    expect(e.edges.map((g) => g.operations)).toEqual([['edgeBreak1_edge1']])
    expect(runs(e, 'pocket1')).toEqual({ 'stock.top 0': 120 })
    // C3b: with the lowering cut before it, the edge lies on that pocket's floor
    expect(runs(stopped(await part(deep, wide, chamfer('pocket1'))), 'pocket1')).toEqual({
      'pocket2.floor -4': 120,
    })
  })

  it('C4: a cut from below leaves the rim whole and adds its exit', async () => {
    const e = stopped(
      await part(
        pocket(5, rect(50, 30, 40, 20)),
        pocket(17, rect(30, 30, 10, 40), { on: 'stock.bottom' }),
        chamfer('pocket1'),
      ),
    )
    expect(runs(e, 'pocket1')).toEqual({ 'stock.top 0': 120 })
    expect(runs(e, 'pocket2')).toEqual({ 'pocket1.floor -5': 20 })
  })

  it('C5: an outline over a step has its edge on both floors', async () => {
    // with On: without it today's bevel fails the evaluation at the step (until RE4)
    const on = { levelFrom: 'facing1.floor' }
    const [kind, args] = chamfer('profile1')
    const e = stopped(
      await part(
        ['facing', { depth: '0.4' }],
        pocket(6, rect(15, 30, 30, 80), { on: 'facing1.floor' }),
        ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40) }],
        [kind, { ...args, ...on }],
      ),
    )
    expect(runs(e, 'profile1')).toEqual({
      'facing1.floor -0.4': 160,
      'pocket1.floor -6.4': 80,
    })
  })

  it('C7: a round mouth lies where the cut after the hole left it', async () => {
    const hole: [string, object] = [
      'drilling',
      { center: ['50', '30'], diameter: '8', depth: '12', bottom: 'flat' },
    ]
    const mouth = async (cut: [string, object], face: string) => {
      const input = await part(hole, cut, chamfer('drill1'))
      expect(runs(stopped(input), 'drill1')).toEqual({ [face]: 25.133 })
    }
    await mouth(['facing', { depth: '1' }], 'facing1.floor -1')
    await mouth(pocket(3, rect(50, 30, 30, 30)), 'pocket1.floor -3')
  })

  it('C9: the bottom edge of a through pocket on a facing lies on the bottom', async () => {
    const input = await part(
      ['facing', { depth: '0.5' }],
      pocket(5, rect(50, 30, 30, 20), { on: 'facing1.floor', through: true }),
      // its bottom edge itself cannot be named until RE3
      chamfer('pocket1'),
    )
    const e = stopped(input)
    expect(runs(e, 'pocket1', '-z')).toEqual({ 'stock.bottom 0': 100 })
    expect(runs(e, 'pocket1')).toEqual({ 'facing1.floor -0.5': 100 })
  })

  it('C10: a pocket from a side face lowers the rim beside it', async () => {
    const e = stopped(
      await part(
        pocket(5, rect(50, 30, 40, 20)),
        pocket(25, rect(47, 18.5, 34, 3), { on: 'stock.side[0]' }),
        chamfer('pocket1'),
      ),
    )
    expect(runs(e, 'pocket1')).toEqual({ 'pocket2.wall[0] -3': 34, 'stock.top 0': 86 })
  })

  it('one state for chamfers in a row, one solid whatever their order', async () => {
    const [low, high] = [pocket(5, rect(30, 30, 20, 20)), pocket(3, rect(70, 30, 20, 20, 3))]
    const [a, b] = [chamfer('pocket1'), chamfer('pocket2', {}, '1')]
    const one = await part(low, high, a, b)
    const other = await part(low, high, b, a)
    expect(one.edgeBreaks).toEqual([['edgeBreak1_edge1', 'edgeBreak2_edge1']])
    const [x, y] = [stopped(one), stopped(other)]
    expect(x.edges[0]!.runs).toEqual(y.edges[0]!.runs)
    expect(Math.abs(x.volume - y.volume)).toBeLessThan(1e-3)
  })

  it('a chamfer is no edge to the next one, and each group has its own state', async () => {
    const e = stopped(
      await part(
        pocket(5, rect(30, 30, 20, 20)),
        chamfer('pocket1'),
        pocket(3, rect(70, 30, 20, 20)),
        chamfer('pocket2'),
      ),
    )
    expect(e.edges.map((g) => g.operations)).toEqual([['edgeBreak1_edge1'], ['edgeBreak2_edge1']])
    expect(runs(e, 'pocket1')).toEqual({ 'stock.top 0': 80 })
    expect(runs(e, 'pocket2')).toEqual({})
    expect(runs(e, 'pocket1', '+z', 1)).toEqual({})
    expect(runs(e, 'pocket2', '+z', 1)).toEqual({ 'stock.top 0': 80 })
  })

  it('reads one state for all copies of a Clones, none for countersinks', async () => {
    const copied = await part(
      pocket(4, rect(15, 15, 10, 10)),
      chamfer('pocket1'),
      [
        'clones',
        {
          source: { featureIds: ['edgeBreak1'], operationIds: ['pocket1'] },
          rows: [{ kind: 'grid', du: '20', dv: '20', cols: 4, rows: 2 }],
        },
      ],
      pocket(2, rect(85, 45, 10, 10)),
    )
    const e = stopped(copied)
    expect(e.edges.map((g) => g.operations.length)).toEqual([1, 7])
    const copies = e.edges[1]!.runs!.filter((r) => r.wall.startsWith('clones1_'))
    expect(copies.reduce((sum, r) => sum + (r.direction === '+z' ? r.length : 0), 0)).toBeCloseTo(
      7 * 40,
      3,
    )
    const holes = await part([
      'hole',
      { center: ['15', '15'], fastener: 'M3', type: 'countersink' },
    ])
    expect(holes.operations.some((o) => o.kind === 'chamfer')).toBe(true)
    expect(holes).not.toHaveProperty('edgeBreaks')
  })

  it('gives the same with the caches, and reads the edges once', async () => {
    const input = await part(
      pocket(5, rect(30, 30, 20, 20)),
      chamfer('pocket1'),
      pocket(3, rect(70, 30, 20, 20)),
    )
    const cache = new OperationCache()
    kernel.keepSolids(1_000_000)
    try {
      const first = evaluate(input, cache)
      const again = evaluate(input, cache)
      expect(first.edges).toEqual(evaluate(input).edges)
      expect(again.edges[0]!.runs).toEqual(first.edges[0]!.runs)
      let reads = 0
      const counting = Object.create(cache) as OperationCache
      counting.edges = (key, read) =>
        cache.edges(key, () => {
          reads++
          return read()
        })
      // a wider chamfer leaves the part before it as it is; a deeper pocket does not
      const wider = await part(
        pocket(5, rect(30, 30, 20, 20)),
        chamfer('pocket1', {}, '1'),
        pocket(3, rect(70, 30, 20, 20)),
      )
      evaluate(wider, counting)
      expect(reads).toBe(0)
      const deeper = await part(pocket(6, rect(30, 30, 20, 20)), chamfer('pocket1'))
      expect(evaluate(deeper, counting).edges[0]!.runs).not.toBeNull()
      expect(reads).toBe(1)
    } finally {
      kernel.keepSolids(0)
    }
    expect(kernel.liveObjects()).toBe(0)
  })

  it('stops at an abort in any step and frees everything', async () => {
    const input = await part(
      pocket(5, rect(30, 30, 20, 20)),
      chamfer('pocket1'),
      pocket(3, rect(70, 30, 20, 20)),
    )
    const labels: string[] = []
    let last: { done: number; total?: number } | undefined
    const count = {
      step: (p?: { done: number; total?: number; label?: string }) => {
        labels.push(p?.label ?? '')
        if (p?.label === 'mesh') last = p
        return Ok(undefined)
      },
    }
    expectOk(kernel.withSolids((s) => evaluatePart(input, s, count, region2d)))
    expect(labels).toEqual(expect.arrayContaining(['edge mesh', 'edges']))
    expect(last!.done).toBe(last!.total)
    for (let at = 1; at <= labels.indexOf('mesh') + 1; at++) {
      let n = 0
      const steps = { step: () => (++n >= at ? aborted() : Ok(undefined)) }
      expectErrCode(
        kernel.withSolids((s) => evaluatePart(input, s, steps, region2d)),
        'op.aborted',
      )
      expect(kernel.liveObjects()).toBe(0)
    }
  })

  it('crosses the worker boundary whole', async () => {
    const input = await part(pocket(5, rect(50, 30, 40, 20, 4)), chamfer('pocket1'))
    expect(PartGeometryInputSchema.parse(structuredClone(input))).toEqual(input)
    const e = evaluate(input)
    expect(PartEvaluationSchema.parse(structuredClone(e))).toEqual(e)
  })

  it('does not stop at a step of the part', async () => {
    const input = await part(pocket(5, rect(50, 30, 40, 20)), chamfer('pocket1'))
    const ids = input.operations.map((o) => o.id)
    expect(stepInput(input, ids)).not.toHaveProperty('edgeBreaks')
    const step = expectOk(kernel.withSolids((s) => evaluateStep(input, s, undefined, region2d)))
    expect(step).not.toHaveProperty('edges')
  })

  it('goes on when the part before cannot be read and the finished one can', () => {
    // an invalid through pocket whose open bottom a later cut takes away
    const box = (id: string, depth: number, more: object): OperationGeometry => ({
      kind: 'pocket',
      id,
      onZ: 0,
      shape: {
        center: [50, 30],
        contour: { kind: 'rectangle', length: 20, width: 20, cornerRadius: 0 },
      },
      depth,
      floorRadius: 0,
      ...more,
    })
    const wide = {
      center: [50, 30] as const,
      contour: { kind: 'rectangle' as const, length: 40, width: 40, cornerRadius: 0 },
    }
    const input: PartGeometryInput = {
      stock: { length: 100, width: 60, thickness: 20 },
      operations: [
        box('pocket1', 0, { through: true }),
        box('pocket2', 1, {}),
        box('pocket3', 5, { shape: wide }),
      ],
      edgeBreaks: [['pocket2']],
    }
    const e = evaluate(input)
    const unread: EdgesBefore[] = [{ operations: ['pocket2'], runs: null }]
    expect(e.edges).toEqual(unread)
    expect(e.surfaces).toContain('pocket3.floor')
  })
})
