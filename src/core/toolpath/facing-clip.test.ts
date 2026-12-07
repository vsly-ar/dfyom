// DF256: a facing clipped to the work area (docs/modes/plan-v0.1.md#overshoot-clipped-to-the-work-area-df256)
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../geometry/model'
import { generateFacing } from './facing'
import {
  CLIP_MARGIN,
  clipShortfall,
  faceWindow,
  rowsAlongAxis,
  setupSize,
  setupWindow,
  type ClipMachine,
} from './facing-clip'
import { generateRegionFacing } from './region-facing'
import { endMill, facingInput } from './testing/fixtures'
import { Heightmap, steps } from './testing/oracles'
import { toWcs, type WcsRotation } from './wcs'
import type { FacingWindow, Toolpath } from './model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { zeroFit } from '../run/grbl/envelope'

/** The 3020 of the user's report: 300 × 200 travel, no marked work area. */
const M3020: ClipMachine = {
  range: { x: [0, 300], y: [0, 200] },
  travel: { x: 300, y: 200 },
}

/** Tool-centre XY extent of every move. */
function extent(tp: Toolpath): { lo: Vec2; hi: Vec2 } {
  const pts = steps(tp).map((s) => s.move.to)
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return { lo: [Math.min(...xs), Math.min(...ys)], hi: [Math.max(...xs), Math.max(...ys)] }
}

describe('setupWindow', () => {
  it('unplaced: the usable stretch less the margin at each travel end, centred on the stock', () => {
    const w = setupWindow('xy', M3020, { x: 120, y: 100 })
    const half = (300 - 2 * CLIP_MARGIN) / 2
    expect(w.x![0]).toBeCloseTo(60 - half, 9)
    expect(w.x![1]).toBeCloseTo(60 + half, 9)
  })

  // DF259: the user's 302.3 mm plate on the 300 mm travel. Centred, the window was X 1.65…300.65:
  // its work zero 1.15 mm past the travel's left end, where no jog takes the tool, so the run's
  // soft-limit check refused every zero the user could set.
  it('unplaced, stock longer than the stretch: the work zero stays where the tool reaches', () => {
    const w = setupWindow('x', M3020, { x: 302.3, y: 100 })
    expect(w.y).toBeUndefined()
    expect(w.x![0]).toBeCloseTo(0, 9)
    expect(w.x![1]).toBeCloseTo(300 - 2 * CLIP_MARGIN, 9)
  })

  // DF259: Plan's clip and the run's soft-limit check share one envelope: a clipped program fits
  // the travel at every zero within CLIP_MARGIN of the one the clip assumes, on either frame
  for (const [name, range] of [
    ['default build [−travel, 0]', [-300, 0]],
    ['forced origin homing to − [0, travel]', [0, 300]],
  ] as const)
    for (const size of [302.3, 400, 120, 299])
      it(`a clipped program fits at the zero it assumes (${name}, stock ${size} mm)`, () => {
        const [lo, hi] = setupWindow('x', M3020, { x: size, y: 100 }).x!
        // the zero the clip assumes, from the travel's min end, in the run's frame
        const zero = range[0] - lo + CLIP_MARGIN
        for (const off of [-CLIP_MARGIN, 0, CLIP_MARGIN])
          expect(zeroFit(range, zero + off, lo, hi).shift).toBe(0)
        // and the zero is one the tool reaches
        expect(zero).toBeGreaterThanOrEqual(range[0])
        expect(zero).toBeLessThanOrEqual(range[1])
      })

  it('placed: the reach less the placement; a marked side keeps its own margin', () => {
    const marked: ClipMachine = { ...M3020, range: { x: [0, 280], y: [0, 200] } }
    const w = setupWindow('xy', marked, { x: 302.3, y: 100 }, { x: 10 })
    expect(w.x).toEqual([CLIP_MARGIN - 10, 280 - 10])
    // Y unplaced: centred
    expect(w.y![0]).toBeCloseTo(50 - 99.5, 9)
  })

  for (const rotation of [0, 90, 180, 270] as WcsRotation[])
    it(`faceWindow inverts the setup turn (rotation ${rotation})`, () => {
      const face: Vec2 = [120, 80]
      const size = setupSize(rotation, face)
      const w = { x: [10, size.x - 20], y: [5, size.y - 30] } as const
      const f = faceWindow(w, rotation, face)
      // the face window's corners land on the setup window's
      const wcs = { rotation, size: face }
      const a = toWcs([f.u![0], f.v![0]], wcs)
      const b = toWcs([f.u![1], f.v![1]], wcs)
      expect([Math.min(a[0], b[0]), Math.max(a[0], b[0])]).toEqual([10, size.x - 20])
      expect([Math.min(a[1], b[1]), Math.max(a[1], b[1])]).toEqual([5, size.y - 30])
    })
})

describe('generateFacing with a work-area window', () => {
  const tool = endMill(6.33)

  it('(a) the stock fits: only the overshoot is clipped, the whole stock still comes down', () => {
    // a 290 × 100 plate on the 3020, overshoot 999 mm, clipped on X and Y
    const stock = { length: 290, width: 100, thickness: 10 }
    const w = setupWindow('xy', M3020, { x: 290, y: 100 })
    const window: FacingWindow = faceWindow(w, 0, [290, 100])
    for (const axis of ['x', 'y'] as const) {
      const tp = generateFacing(
        facingInput(stock, tool, {
          strategy: { pattern: 'zigzag', axis, overshoot: 999, direction: 'climb', window },
        }),
      ).unwrap()
      const e = extent(tp)
      expect(e.lo[0]).toBeGreaterThanOrEqual(w.x![0] - 1e-9)
      expect(e.hi[0]).toBeLessThanOrEqual(w.x![1] + 1e-9)
      expect(e.lo[1]).toBeGreaterThanOrEqual(w.y![0] - 1e-9)
      expect(e.hi[1]).toBeLessThanOrEqual(w.y![1] + 1e-9)
      // within the travel less the margin: 299 × 199 mm of tool-centre span at most
      expect(e.hi[0] - e.lo[0]).toBeLessThanOrEqual(300 - 2 * CLIP_MARGIN + 1e-9)
      const map = new Heightmap(stock.length, stock.width, 0.5)
      map.sweep(tool, tp)
      expect(Math.max(...map.z)).toBeCloseTo(-0.5, 9)
      expect(clipShortfall(w, { x: 290, y: 100 }, { flatRadius: 3.165, step: 4.7 }, axis)).toEqual(
        [],
      )
    }
  })

  it('(b) the stock is wider than the work area: faces what is reachable, the rest is named', () => {
    // 320 mm on the 300 mm X travel: the tool centre spans 299 mm
    const stock = { length: 320, width: 100, thickness: 10 }
    const size = { x: 320, y: 100 }
    const w = setupWindow('x', M3020, size)
    const window = faceWindow(w, 0, [320, 100])
    const tp = generateFacing(
      facingInput(stock, tool, {
        strategy: { pattern: 'zigzag', axis: 'x', overshoot: 1, direction: 'climb', window },
      }),
    ).unwrap()
    const e = extent(tp)
    expect(e.lo[0]).toBeGreaterThanOrEqual(w.x![0] - 1e-9)
    expect(e.hi[0]).toBeLessThanOrEqual(w.x![1] + 1e-9)
    // the reachable stretch comes down; the ends past the reach stay
    const map = new Heightmap(stock.length, stock.width, 0.5)
    map.sweep(tool, tp)
    const at = (x: number, y: number) => map.z[Math.floor(y / 0.5) * map.nx + Math.floor(x / 0.5)]
    expect(at(160, 50)).toBeCloseTo(-0.5, 9)
    // DF259: the work zero (the stock's left edge) where the tool reaches: faced from the left
    // edge, the strip past the reach on the right
    expect(at(0.25, 50)).toBeCloseTo(-0.5, 9)
    expect(at(319.75, 50)).toBe(0)
    const short = clipShortfall(w, size, { flatRadius: 3.165, step: 4.7 }, 'x')
    expect(short).toHaveLength(1)
    expect(short[0]!.axis).toBe('x')
    expect(short[0]!.lo).toBe(0)
    // along the rows the flat reaches the half chord h between rows a step apart (DF176)
    const h = Math.sqrt(3.165 ** 2 - 2.35 ** 2)
    expect(short[0]!.lo + short[0]!.hi).toBeCloseTo(320 - (300 - 2 * CLIP_MARGIN) - h, 9)
  })

  it('no U-turn bulges past the window; a window that misses the stock is an error', () => {
    const stock = { length: 100, width: 60, thickness: 10 }
    const window: FacingWindow = { u: [-2, 102], v: [-50, 110] }
    const tp = generateFacing(
      facingInput(stock, endMill(10), {
        strategy: { pattern: 'zigzag', axis: 'x', overshoot: 20, direction: 'climb', window },
      }),
    ).unwrap()
    const e = extent(tp)
    expect(e.lo[0]).toBeGreaterThanOrEqual(-2 - 1e-9)
    expect(e.hi[0]).toBeLessThanOrEqual(102 + 1e-9)
    const r = generateFacing(
      facingInput(stock, endMill(10), {
        strategy: {
          pattern: 'zigzag',
          axis: 'x',
          overshoot: 1,
          direction: 'climb',
          window: { u: [200, 300] },
        },
      }),
    )
    expect(r.isErr()).toBe(true)
    expect(r.unwrapErr().issues[0]!.rule).toBe('outsideWorkArea')
  })

  it('a region facing keeps its tool centre in the window too', () => {
    const port = nodeRegion2d()
    const stock = { length: 100, width: 60, thickness: 10 }
    const window: FacingWindow = { u: [5, 95] }
    const tp = generateRegionFacing(
      facingInput(stock, endMill(6), {
        strategy: { pattern: 'zigzag', axis: 'x', overshoot: 10, direction: 'climb', window },
      }),
      port,
    ).unwrap()
    const e = extent(tp)
    expect(e.lo[0]).toBeGreaterThanOrEqual(5 - 1e-6)
    expect(e.hi[0]).toBeLessThanOrEqual(95 + 1e-6)
  })

  it('rowsAlongAxis: a quarter turn swaps the machine axis the rows run along', () => {
    expect(rowsAlongAxis('x', 0)).toBe('x')
    expect(rowsAlongAxis('x', 90)).toBe('y')
    expect(rowsAlongAxis('y', 270)).toBe('x')
  })
})
