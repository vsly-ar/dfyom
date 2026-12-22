// @module-tag heavy
// Sloped pockets and facings of a negative depth (DF1196): the clearing and the slope finish on a
// height field. The slope is cut to the line where it runs out and nothing beyond it; what stands
// above the surface in the outline is cut down to the plane.
// Doc: docs/modes/sloped-floor.md#negative-depth-a-slope-that-runs-out-df1196
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { uiSource } from '../../commands/testing'
import { createToolpathCache } from '../../toolpath/cache'
import type { Move } from '../../toolpath/model'
import { ball, Field, port, sloped, vbit } from './slope.fixture'

const G = Math.tan((15 * Math.PI) / 180)
const CELL = 0.25

/** The design's surface at `v` (mm): the plane from `from` on, below `top` only. */
const surface = (v: number, from: number, depth: number, top: number, g = G) =>
  Math.min(top, top - depth - g * (v - from))

describe('a slope that runs out in its surface (DF1196)', () => {
  // 30 × 24 at v 13 … 37, 2 mm above the surface at v = 13: it runs out at v = 20.46
  const pocket = {
    center: ['40', '25'] as [string, string],
    length: '30',
    width: '24',
    depth: '-2',
    angle: '15°',
  }
  const LINE = 13 + 2 / G

  it.each([
    ['its own claims', false, ball('6'), '15°', G],
    ['the stock before it', true, ball('6'), '15°', G],
    ['a V-bit on its flank', true, vbit('6', '90°'), '45°', 1],
  ] as const)(
    'cuts to the line and leaves the surface before it (%s)',
    async (_, truth, tool, angle, g) => {
      const p = await sloped(
        [
          {
            ...pocket,
            angle,
            ...(g === 1 ? { width: '14', center: ['40', '20'] as [string, string] } : {}),
          },
        ],
        [tool],
      )
      const line = 13 + 2 / g
      const end = g === 1 ? 27 : 37
      const f = new Field(CELL, [80, 50])
      for (const o of p.chain(truth)) {
        const R = o.cutter.diameter / 2
        let highest = Infinity
        const rapid = f.sweep(o.tp, o.cutter, (at, m: Move) => {
          // no feed above the surface more than a tool radius past the line; entries come from above
          if ('role' in m && m.role === 'cut') highest = Math.min(highest, at[1]!)
        })
        expect(rapid).toBeLessThanOrEqual(1e-6)
        // (the truth is sampled: two cells)
        expect(highest).toBeGreaterThan(line - R - 0.5)
        if (o.id.endsWith('_slope')) {
          // finished to its edge: no step left at the line
          for (let v = line - 2; v < end - R - 0.5; v += CELL)
            for (const u of [35.1, 40.1, 45.1]) {
              const left =
                f.at(u, v) - surface(Math.floor(v / CELL) * CELL + CELL / 2, 13, -2, 0, g)
              expect(Math.abs(left)).toBeLessThan(0.04)
            }
        }
      }
      // nothing below the design, nothing outside it
      for (let j = 0; j < f.n[1]; j++)
        for (let i = 0; i < f.n[0]; i++) {
          const [u, v] = [(i + 0.5) * CELL, (j + 0.5) * CELL]
          const inside = u > 25 && u < 55 && v > 13 && v < end
          const want = inside ? surface(v, 13, -2, 0, g) : 0
          expect(f.z[j * f.n[0] + i]!).toBeGreaterThan(want - 0.01)
        }
    },
  )

  it('enters a level inside its own area', async () => {
    const p = await sloped([pocket])
    const [clear] = p.chain(true)
    const R = clear!.cutter.diameter / 2
    let from: readonly number[] = [0, 0, 50]
    for (const m of clear!.tp.passes.flatMap((x) => x.moves)) {
      if (m.kind === 'drill') continue
      if (m.kind !== 'rapid' && m.to[2] < from[2]! - 1e-9) {
        // downward: over ground whose slope lies below the tool's edge up the slope
        expect(m.to[1] - R).toBeGreaterThan(LINE - 1e-6)
        expect(m.to[2]).toBeGreaterThan(surface(m.to[1] - R, 13, -2, 0) - 1e-6)
      }
      from = m.to
    }
  })

  it('generates in Plan without a finding on the slope', async () => {
    const p = await sloped([pocket], [ball('6')], undefined, {
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
      region2d: port,
    })
    for (const o of p.ops())
      await p.update(o.id, { passes: [{ feeds: p.feeds }, { type: 'slope', feeds: p.feeds }] })
    const job = expectOk(
      await p.s.d.dispatch('plan.toolpath.generate', { planId: p.planId }, uiSource()),
    )
    const done = expectOk(
      await p.s.d.job((job.value as { jobId: string }).jobId).unwrap().result,
    ) as { operations: { status: string }[] }
    expect(done.operations.map((o) => o.status)).toEqual(done.operations.map(() => 'generated'))
    expect(
      p.warnings().filter((w) => w.severity !== 'info' && !w.code.startsWith('feeds.')),
    ).toEqual([])
  })

  it('a whole-face facing leaves the land before the line', async () => {
    const p = await sloped([], [ball('6')], async (s) => {
      await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '15°' })
      await s.run('design.facing.add', { partId: s.partId, depth: '-6', slope: 'plane1' })
    })
    const f = new Field(CELL, [80, 50])
    for (const o of p.chain(true)) expect(f.sweep(o.tp, o.cutter)).toBeLessThanOrEqual(1e-6)
    for (let v = 1; v < 49.5; v += CELL) {
      const left = f.at(40.1, v) - surface(Math.floor(v / CELL) * CELL + CELL / 2, 0, -6, 0)
      expect(Math.abs(left)).toBeLessThan(0.04)
    }
  })

  it('ND4: a higher step in the outline is cleared down to the plane, before the line too', async () => {
    const p = await sloped([], undefined, async (s) => {
      const rect = (center: [string, string], length: string) => ({
        kind: 'rectangle',
        center,
        length,
        width: '24',
        cornerRadius: '4',
      })
      await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '15°' })
      // a floor 3 mm down from v = 20 on, the slope 1 mm above it at v = 13
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: rect(['40', '32'], '60'),
        depth: '3',
      })
      await s.run('design.pocket.add', {
        partId: s.partId,
        on: 'pocket1.floor',
        shape: rect(['40', '25'], '30'),
        depth: '-1',
        slope: 'plane1',
      })
    })
    const f = new Field(CELL, [80, 50])
    let bite = 0
    for (const o of p.chain(true)) {
      const finish = o.id.endsWith('_slope')
      const rapid = f.sweep(o.tp, o.cutter, (_at, _m, _pass, deep) => {
        if (finish) bite = Math.max(bite, deep)
      })
      expect(rapid).toBeLessThanOrEqual(1e-6)
    }
    // the clearing took the step: the finish meets its own allowance and the levels' steps only
    expect(bite).toBeLessThan(1.5)
    for (let v = 16; v < 33; v += CELL) {
      const at = Math.floor(v / CELL) * CELL + CELL / 2
      const want = Math.min(at < 20 ? 0 : -3, -2 - G * (at - 13))
      expect(Math.abs(f.at(40.1, v) - want)).toBeLessThan(0.04)
    }
  })
})
