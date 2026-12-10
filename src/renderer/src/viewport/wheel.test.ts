import { describe, expect, it } from 'vitest'
import {
  cameraDeltaY,
  cameraWheel,
  classifyWheel,
  mouseNotches,
  NOTCH_PAN_PX,
  NOTCH_ZOOM,
  wheelAction,
  WHEEL_STREAM_GAP_MS,
  type WheelHistory,
  type WheelLike,
  type WheelSource,
} from './wheel'

const wheel = (e: Partial<WheelLike>): WheelLike => ({
  deltaX: 0,
  deltaY: 0,
  deltaMode: 0,
  ctrlKey: false,
  ...e,
})

/** Classifies a recorded-style stream: [ms since start, event] pairs, history carried along. */
function stream(events: readonly (readonly [number, Partial<WheelLike>])[], mac = true) {
  let history: WheelHistory | null = null
  const out: WheelSource[] = []
  for (const [t, e] of events) {
    const source = classifyWheel(wheel(e), history, t, mac)
    history = { source, time: t }
    out.push(source)
  }
  return out
}

// Chromium on macOS: a wheel notch reports its accelerated line delta × 40 px in deltaY (fixed
// point: 0.1 line = 4.000244140625 px) and its unaccelerated notch count × 120 in wheelDeltaY; a
// trackpad reports whole pixels with wheelDeltaY = −3 × deltaY (src: Chromium's
// web_input_event_builders_mac.mm). Windows / Linux: 100 px (or 3 lines) a notch, wheelDelta 120.
const MAC_NOTCH = { deltaY: 4.000244140625, wheelDeltaY: -120 }
const MAC_FAST_NOTCH = { deltaY: 40, wheelDeltaY: -120 }
const tp = (dy: number, dx = 0) => ({
  deltaX: dx,
  deltaY: dy,
  wheelDeltaX: -3 * dx,
  wheelDeltaY: -3 * dy,
})

describe('classifyWheel', () => {
  it('a pinch (ctrlKey) is a pinch, even mid-pan', () => {
    expect(classifyWheel(wheel({ deltaY: -2.5, ctrlKey: true }), null, 0, true)).toBe('pinch')
    expect(
      classifyWheel(wheel({ deltaY: 3, ctrlKey: true }), { source: 'trackpad', time: 0 }, 10, true),
    ).toBe('pinch')
  })

  it('a macOS mouse wheel is a mouse: slow (fractional, accelerated) and fast notches', () => {
    expect(stream([[0, MAC_NOTCH]])).toEqual(['mouse'])
    expect(stream([[0, { deltaY: -8.00048828125, wheelDeltaY: 120 }]])).toEqual(['mouse'])
    expect(stream([[0, MAC_FAST_NOTCH]])).toEqual(['mouse'])
    // the user's report (2026-12-08): a slow scroll, a notch every ~150 ms, stays a mouse
    expect(
      stream([
        [0, MAC_NOTCH],
        [150, MAC_NOTCH],
        [310, { deltaY: 8.00048828125, wheelDeltaY: -120 }],
        [700, MAC_NOTCH],
      ]),
    ).toEqual(['mouse', 'mouse', 'mouse', 'mouse'])
  })

  it('a macOS mouse without wheelDeltaY: a fractional delta is still a mouse', () => {
    expect(stream([[0, { deltaY: 4.000244140625 }]], true)).toEqual(['mouse'])
    expect(stream([[0, { deltaY: 4.000244140625 }]], false)).toEqual(['trackpad'])
  })

  it('Windows / Linux wheels are a mouse: 100 px or line mode', () => {
    expect(stream([[0, { deltaY: 100, wheelDeltaY: -120 }]], false)).toEqual(['mouse'])
    expect(stream([[0, { deltaY: -240, wheelDeltaY: 240 }]], false)).toEqual(['mouse'])
    expect(stream([[0, { deltaY: 3, deltaMode: 1 }]], false)).toEqual(['mouse'])
    expect(stream([[0, { deltaY: 1, deltaMode: 2 }]], false)).toEqual(['mouse'])
  })

  it('a trackpad scroll with momentum stays a trackpad, also where a step looks like a notch', () => {
    expect(
      stream([
        [0, tp(1)],
        [16, tp(3)],
        [33, tp(7, -1)],
        [50, tp(40)], // 40 px: wheelDeltaY −120, alone it would read as a notch
        [66, tp(22)],
        [83, tp(9)],
        [100, tp(3)],
        [116, tp(1)],
      ]),
    ).toEqual(Array(8).fill('trackpad'))
  })

  it('a trackpad scroll starts with small whole-pixel steps (−3 × wheelDelta) or both axes', () => {
    expect(stream([[0, tp(2)]])).toEqual(['trackpad'])
    expect(stream([[0, tp(0, -3)]])).toEqual(['trackpad'])
    expect(stream([[0, { deltaX: 1, deltaY: 2 }]])).toEqual(['trackpad'])
  })

  it('a pinch inside a stream does not take its source; the stream ends after the gap', () => {
    const pinchThenPan = stream([
      [0, tp(2)],
      [16, { deltaY: -1.2, ctrlKey: true }],
      [32, { deltaY: 40, wheelDeltaY: -120 }],
    ])
    expect(pinchThenPan).toEqual(['trackpad', 'pinch', 'mouse'])
    expect(
      stream([
        [0, tp(2)],
        [16, MAC_NOTCH],
        [16 + WHEEL_STREAM_GAP_MS, MAC_NOTCH],
      ]),
    ).toEqual(['trackpad', 'trackpad', 'mouse'])
  })

  it('line mode wins over the stream and trackpad-looking deltas', () => {
    expect(
      classifyWheel(
        wheel({ deltaX: 1, deltaY: 1.5, deltaMode: 1 }),
        { source: 'trackpad', time: 0 },
        5,
        true,
      ),
    ).toBe('mouse')
  })

  it('an event that says nothing falls back to the mouse', () => {
    expect(stream([[0, { deltaY: 53 }]])).toEqual(['mouse'])
  })
})

describe('wheelAction', () => {
  const log = Math.log(NOTCH_ZOOM)

  it('a mouse notch zooms one step: down out, up in, whatever its pixel delta', () => {
    expect(wheelAction(wheel(MAC_NOTCH), 'mouse', true)).toEqual({ kind: 'zoom', log: -log })
    expect(wheelAction(wheel({ deltaY: -100, wheelDeltaY: 120 }), 'mouse', false)).toEqual({
      kind: 'zoom',
      log,
    })
    expect(wheelAction(wheel({ deltaY: 3, deltaMode: 1 }), 'mouse', false)).toEqual({
      kind: 'zoom',
      log: -log,
    })
  })

  it('notches: at least one a macOS event, at most five', () => {
    expect(mouseNotches(wheel({ deltaY: 4.000244140625 }), 'y', true)).toBe(1)
    expect(mouseNotches(wheel({ deltaY: 120.5 }), 'y', true)).toBeCloseTo(3.0125)
    expect(mouseNotches(wheel({ deltaY: 2000 }), 'y', false)).toBe(5)
    expect(mouseNotches(wheel({ deltaY: -50 }), 'y', false)).toBe(-0.5)
  })

  it('Shift + mouse wheel pans sideways by notches (deltaX on macOS, deltaY elsewhere)', () => {
    expect(
      wheelAction(
        wheel({ deltaX: 4.000244140625, wheelDeltaX: -120, shiftKey: true }),
        'mouse',
        true,
      ),
    ).toEqual({ kind: 'pan', dx: NOTCH_PAN_PX, dy: 0 })
    expect(
      wheelAction(wheel({ deltaY: -100, wheelDeltaY: 120, shiftKey: true }), 'mouse', false),
    ).toEqual({ kind: 'pan', dx: -NOTCH_PAN_PX, dy: 0 })
  })

  it('a trackpad pans by its deltas, a pinch zooms by its delta', () => {
    expect(wheelAction(wheel(tp(7, -2)), 'trackpad', true)).toEqual({ kind: 'pan', dx: -2, dy: 7 })
    expect(wheelAction(wheel({ deltaY: -3, ctrlKey: true }), 'pinch', true)).toEqual({
      kind: 'zoom',
      log: 3 / 300,
    })
  })

  it('cameraDeltaY: camera-controls dollies by e^−log for it', () => {
    for (const mac of [true, false]) {
      const d = cameraDeltaY(log, mac)
      const scale = Math.pow(0.95, -(d / (mac ? 10 : 30)))
      expect(scale).toBeCloseTo(1 / NOTCH_ZOOM)
    }
  })

  it('cameraWheel: a pinch dollies by e^(−deltaY / 300) on every platform (DF440)', () => {
    for (const mac of [true, false]) {
      const pinch = wheelAction(wheel({ deltaY: -6, ctrlKey: true }), 'pinch', mac)
      const sent = cameraWheel(pinch, mac)
      // camera-controls: the distance times 0.95^(−deltaY / 10) on macOS, / 30 elsewhere
      const scale = Math.pow(0.95, -sent.deltaY / (mac ? 10 : 30))
      expect(scale).toBeCloseTo(Math.exp(-6 / 300))
      expect(sent.deltaMode).toBe(0)
    }
    expect(cameraWheel({ kind: 'pan', dx: 60, dy: 0 }, false)).toEqual({
      deltaX: 60,
      deltaY: 0,
      deltaMode: 0,
    })
  })
})
