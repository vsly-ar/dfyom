// @module-tag heavy
// DF1390: on the exported programs of tiled plans, the moves disprove a travel hit of the check's
// field only where a finer replay of the same programs finds nothing under the tool.
// Doc: docs/modes/safe-links.md#cells-cut-by-two-passes-df1390
import { describe, expect, it } from 'vitest'
import {
  APPROACH_MARGIN,
  FOOTPRINT_INSET,
  materialField,
  travelProbe,
  travelTop,
} from '../toolpath/material-check'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import { CutHistory, RIM_INSET, wayIsClear, type StockHistory } from '../toolpath/rim-check'
import { Heightmap } from '../toolpath/testing/oracles'
import { programCuts } from '../toolpath/testing/stock-oracle'
import { tiledPrograms, type SeamCase } from './seam-rapids.fixture'

const round = (x: string, y: string, diameter: string) => ({
  kind: 'circle',
  op: 'subtract',
  center: [x, y],
  diameter,
})
const islands: SeamCase['features'] = [
  [
    'shape',
    {
      name: 'Islands',
      items: [
        {
          kind: 'rectangle',
          center: ['0', '0'],
          length: '80',
          width: '44',
          cornerRadius: '4',
          op: 'add',
        },
        round('-3', '9', '9'),
        round('6', '-8', '12'),
        round('25', '6', '8'),
      ],
    },
  ],
  ['pocket', { depth: '3', shape: { kind: 'named', center: ['50', '30'] } }],
]

/** A repeatable random number in 0 … 1. */
function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

describe('rapids down beside what tiles cut (DF1390)', () => {
  it.each<[string, SeamCase]>([
    ['by offsets', { features: islands }],
    ['by offsets, pushed along Y', { features: islands, axis: 'y', travel: '45', overlap: '15' }],
  ])('%s', async (_, c) => {
    const programs = await tiledPrograms(c)
    expect(programs.length).toBeGreaterThan(1)
    const cuts = programs.flatMap(({ zero, text }) =>
      programCuts(text).map(({ tool, tp }) => {
        const by = (p: Vec3): Vec3 => [p[0] + zero[0], p[1] + zero[1], p[2]]
        const moves = tp.passes.flatMap((p) =>
          p.moves.map((m): Move => {
            if (m.kind === 'drill') return m
            const to = by(m.to)
            return m.kind === 'arc'
              ? { ...m, to, center: [m.center[0] + zero[0], m.center[1] + zero[1]] }
              : { ...m, to }
          }),
        )
        return { tool, toolpath: { ...tp, passes: [{ kind: 'rough', moves }] } as Toolpath, moves }
      }),
    )
    const field = materialField(
      [100, 60],
      [0, 0],
      cuts.map((x) => x.toolpath),
      5,
    )
    const history = new CutHistory()
    const real = new Heightmap(100, 60, 0.1)
    for (const { tool, toolpath, moves } of cuts) {
      field.cut(tool, undefined, moves, -Infinity)
      history.add(tool, undefined, moves)
      real.sweep(tool, toolpath, 0.05)
    }
    const h: StockHistory = { stock: { from: [0, 0], to: [100, 60] }, cuts: history }
    const { tool } = cuts[0]!
    const R = tool.diameter / 2
    const probe = travelProbe(tool)
    const next = random(1390)
    const found = { disproved: 0, stands: 0 }
    for (let n = 0; n < 10000; n++) {
      const z = next() < 0.8 ? -2.5 : -3 * next()
      const at: Vec3 = [10 + 80 * next(), 8 + 44 * next(), z]
      const limit = z - APPROACH_MARGIN + 0.05
      if (travelTop(field, probe, at, at) <= limit) continue
      const clear = wayIsClear(field, h, tool, {
        from: at,
        to: at,
        low: z,
        margin: APPROACH_MARGIN,
        inner: R - FOOTPRINT_INSET,
        ends: 0,
        slack: 0.05,
      })
      if (!clear) {
        found.stands++
        continue
      }
      found.disproved++
      expect(real.probeFlat(R - RIM_INSET, at), `at ${at.join(', ')}`).toBeLessThanOrEqual(0.05)
    }
    expect(found.disproved).toBeGreaterThan(0)
    expect(found.stands).toBeGreaterThan(0)
  })
})
