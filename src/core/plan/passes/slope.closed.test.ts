// @module-tag heavy
// SL1: the slope finish of a sloped facing keeps the ball out of what stands past its region's
// edges, and still finishes up to the edges where the design is lower. Each plan is generated and
// compared with its evaluated part (the overcut check), and swept onto a height field.
// Spec: docs/modes/sloped-floor.md#closed-edges-of-a-facing-sl1
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { rect } from '../../design/edge-break.fixture'
import { loadManifold } from '../../geometry/manifold'
import { overcutApp } from '../overcut.fixture'
import { ball, Field, sloped } from './slope.fixture'

beforeAll(async () => {
  expectOk(await loadManifold())
}, 60_000)

interface Facing {
  /** Centre and size on the face; the stock is 80 × 50 × 20. */
  readonly at: readonly [u: number, v: number, length: number, width: number]
  readonly depth: string
  readonly slope?: readonly [hinge: 'uMin' | 'uMax' | 'vMin' | 'vMax', angle: string]
  readonly on?: string
}

type Setup = Parameters<NonNullable<Parameters<typeof sloped>[2]>>[0]

async function facings(list: readonly Facing[], before?: (s: Setup) => Promise<unknown>) {
  const p = await sloped([], [ball('6')], async (s) => {
    await before?.(s)
    let planes = 0
    for (const { at, depth, slope, on } of list) {
      if (slope !== undefined) {
        planes++
        await s.run('design.plane.set', {
          partId: s.partId,
          hinge: slope[0],
          angle: slope[1],
          ...(on === undefined ? {} : { face: '-z' }),
        })
      }
      await s.run('design.facing.add', {
        partId: s.partId,
        depth,
        region: { shape: rect(...at, 0) },
        ...(slope === undefined ? {} : { slope: `plane${planes}` }),
        ...(on === undefined ? {} : { on }),
      })
    }
  })
  return {
    ...p,
    overcuts: async () => {
      const { failed, overcuts } = await overcutApp(p.s.d.doc, p.s.library, p.planId).generate()
      expect(failed).toEqual([])
      return overcuts.map((o) => o.message)
    },
    /** What the program leaves of the top. */
    left: () => {
      const f = new Field(0.2, [80, 50])
      const all = p.chain(true)
      expect(all.some((c) => c.id.endsWith('_slope'))).toBe(true)
      for (const c of all) f.sweep(c.tp, c.cutter)
      return f
    },
  }
}

const tan = (deg: number) => Math.tan((deg * Math.PI) / 180)

describe('a sloped facing beside standing material (SL1)', () => {
  it('stays inside its closed edges, and finishes the slope up to a radius from them', async () => {
    const p = await facings([{ at: [40, 25, 40, 30], depth: '0.5', slope: ['uMin', '20'] }])
    expect(await p.overcuts()).toEqual([])
    const f = p.left()
    for (const [u, v] of [
      [19.5, 25],
      [60.5, 25],
      [50, 9.5],
      [50, 40.5],
    ] as const)
      expect(f.at(u, v)).toBe(0)
    for (const u of [25, 40, 56])
      for (const v of [13.5, 25, 36.5])
        expect(Math.abs(f.at(u, v) - (-0.5 - tan(20) * (u - 20)))).toBeLessThan(0.08)
  })

  it('beside a region that runs out at the stock’s edge', async () => {
    for (const [at, hinge] of [
      [[55, 25, 50, 30], 'uMin'],
      [[25, 25, 50, 30], 'uMax'],
      [[40, 15, 30, 30], 'vMax'],
    ] as const) {
      const p = await facings([{ at, depth: '0', slope: [hinge, '10'] }])
      expect(await p.overcuts()).toEqual([])
    }
  })

  it('on the bottom of the part too', async () => {
    const p = await facings([
      { at: [40, 25, 40, 30], depth: '0.5', slope: ['uMin', '20'], on: 'stock.bottom' },
    ])
    expect(await p.overcuts()).toEqual([])
  })

  it('beside a flat floor it falls to: no deeper than that floor', async () => {
    const p = await facings([
      { at: [15, 25, 30, 50], depth: '5' },
      { at: [45, 25, 30, 50], depth: '0', slope: ['uMax', '10'] },
    ])
    expect(await p.overcuts()).toEqual([])
    const f = p.left()
    // the slope's foot lies 0.29 mm below the floor: the ball stops at the floor's height
    expect(f.at(30.5, 25)).toBeGreaterThan(-5.3)
    expect(f.at(34, 25)).toBeCloseTo(-tan(10) * 26, 1)
  })
})

describe('an edge where the design is lower stays open', () => {
  it('a ridge and a valley between two slopes are finished to the line', async () => {
    for (const [a, b] of [
      ['uMax', 'uMin'],
      ['uMin', 'uMax'],
    ] as const) {
      const p = await facings([
        { at: [20, 25, 40, 50], depth: '0', slope: [a, '15'] },
        { at: [60, 25, 40, 50], depth: '0', slope: [b, '15'] },
      ])
      expect(await p.overcuts()).toEqual([])
      const f = p.left()
      const ridge = a === 'uMax'
      for (const u of [37, 39, 39.9, 40.1, 41, 43]) {
        const d = Math.abs(u - 40)
        const design = -tan(15) * (ridge ? d : 40 - d)
        // the ball's own round in the valley: R (1 / cos θ − 1)
        expect(f.at(u, 25) - design).toBeLessThan(
          ridge ? 0.08 : 3 * (1 / Math.cos(Math.PI / 12) - 1) + 0.03,
        )
        expect(f.at(u, 25) - design).toBeGreaterThan(-0.08)
      }
    }
  })

  const FRAME = { size: ['50', '30'], at: ['10', '10'] }
  const outline = (s: Setup) =>
    s.run('design.profile.add', {
      partId: s.partId,
      side: 'outside',
      shape: rect(25, 15, 50, 30, 0),
      tabs: { count: '4', width: '6', thickness: '2' },
    })

  it('waste beside a framed part: the slope is whole up to the frame', async () => {
    const p = await facings(
      [{ at: [25, 15, 50, 30], depth: '0', slope: ['uMin', '10'] }],
      async (s) => {
        await s.run('design.part.update', { partId: s.partId, frame: FRAME })
        await outline(s)
      },
    )
    expect(await p.overcuts()).toEqual([])
    const f = p.left()
    for (const v of [10.3, 25, 39.7])
      for (const u of [15, 40, 59.7])
        expect(Math.abs(f.at(u, v) - -tan(10) * (u - 10))).toBeLessThan(0.1)
  })

  it('and the clearing takes that waste first, a stepdown at a time (DF1455)', async () => {
    for (const angle of ['10', '20']) {
      const p = await facings(
        [{ at: [25, 15, 50, 30], depth: '0', slope: ['uMin', angle] }],
        async (s) => {
          await s.run('design.part.update', { partId: s.partId, frame: FRAME })
          await outline(s)
        },
      )
      expect(await p.overcuts()).toEqual([])
      const f = new Field(0.2, [80, 50])
      for (const c of p.chain(true)) {
        let deepest = 0
        f.sweep(c.tp, c.cutter, (_at, _m, _pass, deep) => (deepest = Math.max(deepest, deep)))
        // the calculator's stepdown is 1.8 mm; the slope pass met 6.3 mm at 10°, 11.9 at 20°
        expect(deepest, `${c.id} at ${angle}°`).toBeLessThan(2.4)
      }
    }
  })

  it('but not through the tabs that hold it there, nor into a neighbour', async () => {
    let lid = ''
    const p = await facings(
      [{ at: [25, 15, 50, 30], depth: '0', slope: ['uMin', '21'] }],
      async (s) => {
        await s.run('design.part.update', { partId: s.partId, frame: FRAME })
        await outline(s)
        lid = (
          (await s.run('design.part.add', {
            name: 'Lid',
            onStockOf: s.partId,
            frame: { size: ['17', '30'], at: ['61', '10'] },
          })) as { partId: string }
        ).partId
      },
    )
    expect(lid).not.toBe('')
    expect(await p.overcuts()).toEqual([])
  })
})
