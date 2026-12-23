// @module-tag heavy
// DF1167: a run mark keeps the stretches of a chamfer's edges the run cut; a widened chamfer is cut
// for the difference there and in full where metal still stands. The stock oracle replays the run's
// program and the new one against one program of the widened design from the raw stock.
// Spec: docs/modes/cut-state.md#which-edges-a-run-cut-df1167
import { describe, expect, it } from 'vitest'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import type { Toolpath } from '../toolpath/model'
import { programCuts, stockOracle } from '../toolpath/testing/stock-oracle'
import {
  CONES,
  markOf,
  mill,
  moves,
  plan,
  run,
  side,
  tilted,
  toolpathOf,
  vbitOnly,
  widened,
} from './chamfer-recut.fixture'
import { CHAMFER, planOf, rim, step, type Features } from './left-out.fixture'

const oracle = (before: string, after: string, reference: string) => {
  const cuts = (text: string) => programCuts(text, CONES)
  const o = stockOracle(cuts(before), cuts(after), cuts(reference), {
    size: { length: 100, width: 60 },
    cell: 0.1,
    tolerance: 0.03,
    airTools: (t) => t.type === 'chamferMill',
  })
  return {
    ...o,
    most: Math.max(...o.feeds.filter((f) => f.tool.type === 'chamferMill').map((f) => f.most)),
  }
}

describe('a chamfer widened after a run cut it (DF1167)', () => {
  it('over a step: only the difference is cut, on both levels', async () => {
    const { p, before, full } = await widened(step, ['profile1', {}], ['1', '2.4'], '4')
    const { runs, whole } = markOf(p).cutEdges![CHAMFER]!
    // both levels, and the step between them (at X 30) not
    expect([...new Set(runs.flat().map((q) => q[2]))].sort()).toEqual([-0.4, -6.4])
    expect(runs.flat().filter(([x, , z]) => z === -6.4 && x > 29)).toEqual([])
    expect(whole).toBeUndefined()
    const [after, reference] = [(await p.program()).text, (await full.program()).text]
    const o = oracle(before, after, reference)
    expect(o.gouge).toBe(0)
    expect(o.left).toBe(0)
    expect(o.rapidsInMaterial).toBe(0)
    const all = oracle(before, reference, reference)
    expect(o.air).toBeLessThan(all.air / 3)
    expect(o.most).toBeLessThanOrEqual(all.most + 0.03)
  }, 240_000)

  it('after an end mill’s terraces: nothing left, no more load than from the raw stock', async () => {
    const w = ['3', '7'] as const
    const { p, before, full } = await widened(step, ['profile1', {}], w, '12', { rough: true })
    const passes = p.d.doc.plans[p.planId]!.setups.flatMap((x) => x.passes)
    expect(passes.some((x) => x.type === 'rough' && JSON.stringify(x).includes(p.op().id))).toBe(
      true,
    )
    const [after, reference] = [(await p.program()).text, (await full.program()).text]
    const o = oracle(before, after, reference)
    expect(o.gouge).toBe(0)
    expect(o.left).toBe(0)
    expect(o.rapidsInMaterial).toBe(0)
    expect(o.most).toBeLessThanOrEqual(oracle('', reference, reference).most + 0.03)
  }, 240_000)

  it('a stretch that stayed sharp is cut in full once a narrower V-bit reaches it', async () => {
    // a ledge 1.5 mm wide at both ends, 3 mm below the top: too narrow for the Ø12
    const ledge: Features = [
      pocket(3, rect(50, 30, 43, 40, 3)),
      pocket(5, rect(50, 30, 40, 20, 3), { on: 'pocket1.floor' }),
    ]
    const w = ['0.7', '1.4'] as const
    const { p, before, full } = await widened(ledge, ['pocket2', {}], w, '12', { next: '2' })
    const { runs, whole } = markOf(p).cutEdges![CHAMFER]!
    expect(whole).toBeUndefined()
    expect(Math.min(...runs.flat().map((q) => q[0]))).toBeGreaterThan(30.5)
    const [after, reference] = [(await p.program()).text, (await full.program()).text]
    const o = oracle(before, after, reference)
    const load = oracle('', reference, reference).most
    expect(o.gouge).toBe(0)
    expect(o.left).toBe(0)
    expect(o.rapidsInMaterial).toBe(0)
    expect(o.most).toBeLessThanOrEqual(load + 0.03)
    const [some, all] = [await toolpathOf(p), await toolpathOf(full)]
    // the sides that were cut are not cut again in every level ...
    expect(some.stats.cutLength).toBeLessThan(all.stats.cutLength)
    // ... the ends that stayed sharp are
    const ends = (tp: Toolpath) =>
      tp.passes
        .filter((x) => x.kind === 'rough')
        .flatMap((x) => x.moves.flatMap((m) => (m.kind === 'line' ? [m.to] : [])))
        .filter(([x, y]) => (x < 31 || x > 69) && Math.abs(y - 30) < 7.5)
        .map((q) => q.map((v) => v.toFixed(3)).join())
        .sort()
    expect(new Set(ends(all)).size).toBeGreaterThan(3)
    expect([...new Set(ends(some))]).toEqual([...new Set(ends(all))])
  }, 240_000)

  it.each([
    ['a side lowered from another face', [rim, side], '12', false],
    ['its loops', [rim], '6', true],
  ] as [string, Features, string, boolean][])(
    '%s: only the difference',
    async (_, base, tool, whole) => {
      const { p, full } = await widened(base, ['pocket1', {}], ['2', '3.6'], tool, { next: '6' })
      expect(markOf(p).cutEdges![CHAMFER]!.whole ?? false).toBe(whole)
      const [some, all] = [await toolpathOf(p), await toolpathOf(full)]
      expect(some.stats.cutLength).toBeLessThan(0.95 * all.stats.cutLength)
      // the new bevel itself is cut as in full
      const finish = (tp: Toolpath) =>
        tp.passes
          .filter((x) => x.kind === 'finish')
          .reduce((n, x) => n + x.moves.filter((m) => m.kind !== 'rapid').length, 0)
      expect(finish(some)).toBe(finish(all))
    },
    120_000,
  )

  it.each([
    ['the mark has no edges', [...step], ['profile1', {}], false, '4'],
    ['on its loops, the mark has no edges', [rim], ['pocket1', {}], false, '4'],
    ['beside a sloped face', tilted, ['pocket1', {}], true, '6'],
  ] as [string, Features, [string, object], boolean, string][])(
    'in full: %s',
    async (_, base, edge, known, tool) => {
      const { p, full } = await widened(base, edge, ['1', '2.4'], tool, { known })
      expect(moves(await toolpathOf(p))).toEqual(moves(await toolpathOf(full)))
    },
    120_000,
  )

  it('an edge that sank since is cut in full, the rest for the difference', async () => {
    const w = ['1', '2.4'] as const
    const { p, before, full } = await widened(step, ['profile1', {}], w, '4')
    const some = (await toolpathOf(p)).stats.cutLength
    for (const x of [p, full]) {
      await run(x, 'design.pocket.update', { partId: x.partId, operationId: 'pocket1', depth: '7' })
      await run(x, 'project.apply', {})
      await vbitOnly(x)
    }
    expect((await toolpathOf(p)).stats.cutLength).toBeGreaterThan(1.05 * some)
    const [after, reference] = [(await p.program()).text, (await full.program()).text]
    const o = oracle(before, after, reference)
    expect(o.gouge).toBe(0)
    expect(o.left).toBe(0)
    expect(o.rapidsInMaterial).toBe(0)
  }, 240_000)

  it('tabs are not counted as cut', async () => {
    const p = await plan(
      [
        ['profile', { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 40, 3) }],
        chamfer('profile1', { on: 'stock.bottom' }, '1'),
      ],
      '4',
    )
    const e = await toolpathOf(p)
    const cut = e.cutEdges![0]!.runs.flat().reduce((n, [a, b]) => n + b - a, 0)
    const outline = 2 * (74 + 34) + 2 * Math.PI * 3
    expect(cut).toBeLessThan(outline - 8)
    expect(cut).toBeGreaterThan(outline / 2)
  }, 120_000)

  it('a round mouth cut as one circle is known whole', async () => {
    const round = pocket(5, { kind: 'circle', center: ['50', '30'], diameter: '20' })
    const { p } = await widened([round], ['pocket1', {}], ['1', '1.8'], '12')
    expect(markOf(p).cutEdges![CHAMFER]!.whole).toBe(true)
    // contoured from the old bevel's depth
    const [some, all] = [
      moves(await toolpathOf(p)),
      moves(await toolpathOf(await plan([round, chamfer('pocket1', {}, '1.8')], '12'))),
    ]
    const first = (m: typeof some) => m.find((x) => x.kind === 'line')
    expect(
      some.length === all.length && JSON.stringify(first(some)) === JSON.stringify(first(all)),
    ).toBe(false)
  }, 120_000)

  it('a fillet is cut in full again', async () => {
    const [kind, args] = chamfer('pocket1')
    const { width: _, ...rest } = args as { width?: string }
    const fillet = (radius: string): Features => [rim, [kind, { ...rest, form: 'fillet', radius }]]
    const { angle: _angle, ...flute } = mill('3')
    const ball = (features: Features) =>
      planOf(features, {
        mill: false,
        tools: [{ ...flute, name: 'Ball 3', type: 'ballEndMill' }],
      })
    const p = await ball(fillet('1'))
    await p.program(true)
    await run(p, 'design.part.update', {
      partId: p.partId,
      alreadyCut: ['edgeBreak1'],
      cutByRun: p.planId,
    })
    expect(markOf(p).asCut).toHaveLength(1)
    expect(markOf(p).cutEdges).toBeUndefined()
    await run(p, 'design.edgeBreak.update', {
      partId: p.partId,
      featureId: 'edgeBreak1',
      radius: '1.8',
    })
    await run(p, 'project.apply', {})
    const full = await ball(fillet('1.8'))
    expect(moves(await toolpathOf(p))).toEqual(moves(await toolpathOf(full)))
  }, 120_000)
})
