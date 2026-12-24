// Trace outline (hardening DF172 R3, OT1): the program's outline and the trace's jogs.
// Spec: docs/modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight, #tests-plan
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { convexHull } from '../geometry/hull'
import { goToSafeZ, machineTopZ } from './goto'
import {
  boundingRect,
  defaultTraceHeight,
  feedMovePoints,
  outlineLength,
  outlineTraceMoves,
  programOutline,
  simplifyHull,
  traceZ,
  type OutlineTraceInput,
  type XY,
} from './outline-trace'

// a 3020: travel 300 × 200 × 80, pull-off 1 (the top is Z −1 on the default build)
const envelope = { travel: [300, 200, 80] as const, pullOff: 1 }
// work zero at machine (−200, −150, −60): the stock top is machine Z −60
const wco = [-200, -150, -60] as const
const top = machineTopZ(envelope)

/** Signed area (> 0: counter-clockwise seen from above). */
const area = (p: readonly XY[]) =>
  p.reduce((t, v, i) => {
    const w = p[(i + 1) % p.length]!
    return t + (v[0] * w[1] - w[0] * v[1]) / 2
  }, 0)

describe('the outline of a program', () => {
  it('takes feed moves only: rapids are left out', () => {
    const lines = [
      'G21 G90',
      'G0 X-50 Y-50 Z5',
      'G0 X0 Y0',
      'G1 Z-1 F300',
      'G1 X10 F600',
      'G1 Y20',
      'G0 Z5',
      'G0 X90 Y90',
    ]
    const pts = feedMovePoints(lines)
    expect(pts.every(([x, y]) => x >= 0 && x <= 10 && y >= 0 && y <= 20)).toBe(true)
    const { hull, rect } = programOutline(lines)
    expect(hull).toEqual([
      [0, 0],
      [10, 0],
      [10, 20],
    ])
    expect(rect).toEqual([
      [0, 0],
      [10, 0],
      [10, 20],
      [0, 20],
    ])
  })

  it('samples arcs and helices within 0.05 mm and stays counter-clockwise', () => {
    // a full circle of radius 30 around (40, 40) as two G2 halves, then a helix down the same circle
    const lines = [
      'G21 G90 G17',
      'G0 X10 Y40',
      'G1 Z-1 F200',
      'G2 X70 Y40 I30 J0 F800',
      'G2 X10 Y40 I-30 J0',
      'G2 X70 Y40 Z-3 I30 J0',
    ]
    const { hull } = programOutline(lines)
    expect(area(hull)).toBeGreaterThan(0)
    expect(hull.length).toBeLessThanOrEqual(64)
    for (const [x, y] of hull) {
      const r = Math.hypot(x - 40, y - 40)
      expect(r).toBeLessThanOrEqual(30 + 1e-6)
      expect(r).toBeGreaterThan(30 - 0.5)
    }
  })

  it('reads G53 moves in the machine frame, so the following cut starts where it should', () => {
    const at = { mpos: [-10, -10, -1] as const, workZero: wco }
    const lines = ['G21 G90', 'G53 G0 Z-1', 'G53 G0 X-180 Y-140', 'G1 Z-62 F300', 'G1 X25 F600']
    // the cut runs from work (20, 10) to (25, 10)
    expect(feedMovePoints(lines, at)).toEqual([
      [20, 10],
      [20, 10],
      [25, 10],
    ])
  })

  it('an empty program has nothing to trace', () => {
    expect(programOutline(['G21', 'G0 X10 Y10', 'M2'])).toEqual({ hull: [], rect: [] })
  })

  it('simplifies the hull to at most 64 vertices, each drop within 0.5 mm', () => {
    // 2000 points on a circle of radius 100: dropping to 64 moves the boundary in by < 0.2 mm
    const circle: XY[] = Array.from({ length: 2000 }, (_, i) => {
      const a = (2 * Math.PI * i) / 2000
      return [100 * Math.cos(a), 100 * Math.sin(a)]
    })
    const hull = convexHull(circle)
    expect(hull.length).toBe(2000)
    const s = simplifyHull(hull)
    expect(s.length).toBeLessThanOrEqual(64)
    expect(area(s)).toBeGreaterThan(0)
    // every original vertex lies within 0.5 mm outside the simplified polygon's edges
    for (const p of circle) {
      let inside = Infinity
      for (let i = 0; i < s.length; i++) {
        const a = s[i]!
        const b = s[(i + 1) % s.length]!
        const d =
          ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) /
          Math.hypot(b[0] - a[0], b[1] - a[1])
        inside = Math.min(inside, d)
      }
      expect(inside).toBeGreaterThan(-0.5)
    }
    // a rectangle's sampled edges keep just the four corners
    const box: XY[] = [
      [0, 0],
      [50, 0.1],
      [100, 0],
      [100, 60],
      [0, 60],
    ]
    expect(simplifyHull(convexHull(box))).toEqual([
      [0, 0],
      [100, 0],
      [100, 60],
      [0, 60],
    ])
  })

  it('the rectangle collapses when flat', () => {
    expect(
      boundingRect([
        [0, 5],
        [10, 5],
      ]),
    ).toEqual([
      [0, 5],
      [10, 5],
    ])
    expect(
      outlineLength([
        [0, 0],
        [10, 0],
        [10, 20],
        [0, 20],
      ]),
    ).toBe(60)
  })
})

describe('the trace height', () => {
  it('defaults to the setup clearance, 5 mm without a plan, never below 2 mm', () => {
    expect(defaultTraceHeight(10)).toBe(10)
    expect(defaultTraceHeight(undefined)).toBe(5)
    expect(defaultTraceHeight(1)).toBe(2)
  })

  it('is above the stock top of the current zero (zeroLevel) and capped at the machine top', () => {
    expect(traceZ({ wcoZ: -60, height: 10, top })).toBe(-50)
    // Z zeroed on a floor 3 mm below the stock top: the top is WCO Z + 3
    expect(traceZ({ wcoZ: -63, zeroLevel: -3, height: 10, top })).toBe(-50)
    // the stock top 4 mm under the top: capped there, as Go to's safe height
    expect(traceZ({ wcoZ: -5, height: 10, top })).toBe(-1)
    expect(traceZ({ wcoZ: -5, height: 10, top })).toBe(
      goToSafeZ({ wcoZ: -5, clearance: 10, envelope }),
    )
  })
})

describe('outlineTraceMoves', () => {
  const square: XY[] = [
    [0, 0],
    [40, 0],
    [40, 30],
    [0, 30],
  ]
  const base: OutlineTraceInput = {
    outline: square,
    from: [-150, -100, -70], // below the trace height, beside the stock
    wco,
    height: 10,
    top,
    envelope,
  }

  it('Z up first, then to the nearest vertex, then around counter-clockwise back to it', () => {
    // the spindle is nearest the (40, 30) corner: (−150, −100) machine = (50, 50) work
    const steps = expectOk(outlineTraceMoves(base))
    expect(steps).toEqual([
      { to: [-150, -100, -50], axis: 'z', leg: 'approach' },
      { to: [-160, -120, -50], axis: 'xy', leg: 'approach' },
      { to: [-200, -120, -50], axis: 'xy', leg: 'around' },
      { to: [-200, -150, -50], axis: 'xy', leg: 'around' },
      { to: [-160, -150, -50], axis: 'xy', leg: 'around' },
      { to: [-160, -120, -50], axis: 'xy', leg: 'around' },
    ])
  })

  it('from above the trace height: X/Y first, never down before X/Y', () => {
    const steps = expectOk(outlineTraceMoves({ ...base, from: [-210, -160, -10] }))
    expect(steps.slice(0, 2)).toEqual([
      { to: [-200, -150, -10], axis: 'xy', leg: 'approach' },
      { to: [-200, -150, -50], axis: 'z', leg: 'approach' },
    ])
    expect(steps.filter((s) => s.leg === 'around').every((s) => s.to[2] === -50)).toBe(true)
  })

  it('never passes the top: capped there on both homing frames', () => {
    const high = expectOk(outlineTraceMoves({ ...base, wco: [-200, -150, -5] }))
    expect(Math.max(...high.map((s) => s.to[2]))).toBe(-1)
    // forced origin (DF174): the top is 0
    const forced = { ...envelope, forcedOrigin: true }
    const f = expectOk(
      outlineTraceMoves({
        ...base,
        wco: [-200, -150, -5],
        top: machineTopZ(forced),
        envelope: forced,
      }),
    )
    expect(Math.max(...f.map((s) => s.to[2]))).toBe(0)
  })

  it('refuses a step outside the travel or the work area with Go to’s data', () => {
    // the work zero near X 0: the square reaches machine X +30
    const out = expectErrCode(outlineTraceMoves({ ...base, wco: [-10, -150, -60] }), 'run.travel')
    expect(out.frames[0]?.data).toMatchObject({ axis: 'x', max: 0 })
    const area = { ...envelope, workArea: { min: [-280, -190, -79], max: [-170, -1, -1] } as const }
    const inArea = expectErrCode(outlineTraceMoves({ ...base, envelope: area }), 'run.travel')
    expect(inArea.frames[0]?.data).toMatchObject({ axis: 'x', workArea: true })
  })

  it('refuses an empty outline and a height under 2 mm', () => {
    expect(
      expectErrCode(outlineTraceMoves({ ...base, outline: [] }), 'input.malformed').issues[0]?.rule,
    ).toBe('noCuts')
    expect(
      expectErrCode(outlineTraceMoves({ ...base, height: 1.5 }), 'input.malformed').issues[0]?.rule,
    ).toBe('traceHeight')
  })

  it('a single point: just the approach', () => {
    const steps = expectOk(outlineTraceMoves({ ...base, outline: [[10, 10]] }))
    expect(steps.every((s) => s.leg === 'approach')).toBe(true)
    expect(steps.at(-1)!.to).toEqual([-190, -140, -50])
  })
})
