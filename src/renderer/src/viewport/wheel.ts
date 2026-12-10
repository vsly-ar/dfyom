// Where a wheel event over a canvas comes from and what it does (the 3D view, the Shape Editor's
// flat view and the Plan drawing): a mouse wheel zooms to the cursor (Shift + wheel pans sideways),
// a two-finger trackpad scroll pans, a pinch (or Ctrl + wheel) zooms to the cursor. Browsers send
// all of them as `wheel` events, so the source is guessed from the event's shape and the stream it
// belongs to. Pure, so it is unit-tested with recorded-style sequences (wheel.test.ts).
// Doc: docs/conventions/ui.md#wheel-mouse-and-trackpad-df335

/** The fields of a `WheelEvent` the classifier reads (`wheelDeltaX/Y` are Chromium's legacy fields). */
export interface WheelLike {
  readonly deltaX: number
  readonly deltaY: number
  /** 0 pixels, 1 lines, 2 pages (`WheelEvent.DOM_DELTA_*`). */
  readonly deltaMode: number
  readonly ctrlKey: boolean
  readonly shiftKey?: boolean | undefined
  readonly wheelDeltaX?: number | undefined
  readonly wheelDeltaY?: number | undefined
}

export type WheelSource = 'mouse' | 'trackpad' | 'pinch'

/** The previous event's source and time, so one gesture (incl. its momentum) keeps its source. */
export interface WheelHistory {
  readonly source: WheelSource
  readonly time: number
}

/** Events closer than this (ms) to the previous one belong to the same gesture (stream). */
export const WHEEL_STREAM_GAP_MS = 200

/** Chromium's legacy `wheelDelta` per wheel notch. */
const NOTCH = 120

const isNotch = (w: number | undefined): boolean => w !== undefined && w !== 0 && w % NOTCH === 0
/** Chromium's precise (trackpad) deltas: whole pixels, `wheelDelta` = −3 × delta (40 px a tick). */
const isPrecise = (d: number, w: number | undefined): boolean =>
  w !== undefined && d !== 0 && Number.isInteger(d) && w === -3 * d

/**
 * The source of one event on its own, `undefined` when it does not say. In order:
 * - both axes move → trackpad (a wheel steps one axis);
 * - a `wheelDelta` that is a whole number of notches (120) → mouse: Windows and Linux (100 px a
 *   notch), and macOS, where Chromium reports a wheel's unaccelerated notch count there while
 *   `deltaY` carries the accelerated distance (4.000244… px for a slow notch);
 * - whole-pixel deltas with `wheelDelta` = −3 × delta → trackpad (Chromium's precise deltas);
 * - a fractional delta → mouse on macOS (a wheel's accelerated line delta × 40; precise deltas are
 *   whole pixels there), trackpad elsewhere (precision touchpads report fractions).
 */
export function wheelEventSource(e: WheelLike, mac: boolean): WheelSource | undefined {
  if (e.deltaX !== 0 && e.deltaY !== 0) return 'trackpad'
  if (isNotch(e.wheelDeltaY) || isNotch(e.wheelDeltaX)) return 'mouse'
  if (isPrecise(e.deltaY, e.wheelDeltaY) || isPrecise(e.deltaX, e.wheelDeltaX)) return 'trackpad'
  if (!Number.isInteger(e.deltaY) || !Number.isInteger(e.deltaX)) return mac ? 'mouse' : 'trackpad'
  return undefined
}

/**
 * The source of `e`, first rule that applies:
 * 1. `ctrlKey` → pinch (macOS reports a pinch as a wheel event with `ctrlKey`; Ctrl + wheel too).
 * 2. Line or page `deltaMode` → mouse (only wheels send those).
 * 3. Within `WHEEL_STREAM_GAP_MS` of a mouse or trackpad event → the same source, so a gesture
 *    never flips half-way (trackpad momentum can look like a notch).
 * 4. The event's own shape (`wheelEventSource`).
 * 5. Otherwise mouse: zoom is the wheel's expected behaviour, the safe default.
 */
export function classifyWheel(
  e: WheelLike,
  previous: WheelHistory | null,
  now: number,
  mac: boolean,
): WheelSource {
  if (e.ctrlKey) return 'pinch'
  if (e.deltaMode !== 0) return 'mouse'
  if (
    previous !== null &&
    previous.source !== 'pinch' &&
    now >= previous.time &&
    now - previous.time < WHEEL_STREAM_GAP_MS
  )
    return previous.source
  return wheelEventSource(e, mac) ?? 'mouse'
}

/** What a classified wheel event does. */
export type WheelAction =
  /** Pan by these px (the content follows: subtract them from the view's offset). */
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number }
  /** Zoom by e^`log` (> 0 in) to the cursor. */
  | { readonly kind: 'zoom'; readonly log: number }

/** One mouse notch zooms by this factor (CAD-like: 10 notches ≈ 6×). */
export const NOTCH_ZOOM = 1.2
/** A Shift + wheel notch pans this many px. */
export const NOTCH_PAN_PX = 60
/** A pinch's or Ctrl + wheel's pixel delta zooms by e^(−delta / this). */
const PINCH_PX = 300
const MAX_NOTCHES = 5

const lineUnit = (mode: number): number => (mode === 1 ? 16 : mode === 2 ? 400 : 1)

/**
 * Notches of a mouse event along `axis` (positive = down / right): the `wheelDelta` count when it is
 * whole, else 3 lines or 100 px a notch (40 px on macOS, where each event is at least one notch).
 * At most 5 a event (an accelerated fast spin).
 */
export function mouseNotches(e: WheelLike, axis: 'x' | 'y', mac: boolean): number {
  const d = axis === 'y' ? e.deltaY : e.deltaX
  const w = axis === 'y' ? e.wheelDeltaY : e.wheelDeltaX
  if (d === 0 && !isNotch(w)) return 0
  let n: number
  if (isNotch(w)) n = -w! / NOTCH
  else if (e.deltaMode === 1) n = d / 3
  else if (e.deltaMode === 2) n = d
  else if (mac) n = Math.sign(d) * Math.max(1, Math.abs(d) / 40)
  else n = d / 100
  return Math.sign(n) * Math.min(MAX_NOTCHES, Math.abs(n))
}

/**
 * What `e` from `source` does: a pinch zooms by its delta; a trackpad pans by its deltas; a mouse
 * zooms by notches, or with Shift (or a sideways-only wheel) pans sideways by notches.
 */
export function wheelAction(e: WheelLike, source: WheelSource, mac: boolean): WheelAction {
  const unit = lineUnit(e.deltaMode)
  if (source === 'pinch') return { kind: 'zoom', log: (-e.deltaY * unit) / PINCH_PX }
  if (source === 'trackpad') return { kind: 'pan', dx: e.deltaX * unit, dy: e.deltaY * unit }
  // Shift + wheel: macOS and Chromium turn it into deltaX; where it stays deltaY, use that
  const sideways = e.shiftKey === true || (e.deltaY === 0 && e.deltaX !== 0)
  if (sideways) {
    const n =
      e.deltaX !== 0 || isNotch(e.wheelDeltaX)
        ? mouseNotches(e, 'x', mac)
        : mouseNotches(e, 'y', mac)
    return { kind: 'pan', dx: n * NOTCH_PAN_PX, dy: 0 }
  }
  return { kind: 'zoom', log: -mouseNotches(e, 'y', mac) * Math.log(NOTCH_ZOOM) }
}

/** True on macOS (Chromium's wheel deltas differ there). */
export const IS_MAC_WHEEL =
  typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent)

/**
 * The pixel `deltaY` that camera-controls (`deltaMode` 0, no `ctrlKey`) turns into a dolly by
 * e^−`log`: it scales the distance by 0.95^(deltaY / 10) on macOS, 0.95^(deltaY / 30) elsewhere.
 */
export function cameraDeltaY(log: number, mac: boolean): number {
  return (-log * (mac ? 10 : 30)) / -Math.log(0.95)
}

/**
 * The deltas of the wheel event the 3D view re-sends to camera-controls (without `ctrlKey`) for a
 * mouse or pinch event: a zoom as the `deltaY` that dollies by e^`log` (`cameraDeltaY`), a pan as
 * its pixels. A pinch's own `deltaY` would dolly 3× less off macOS (hardening DF440).
 */
export function cameraWheel(
  action: WheelAction,
  mac: boolean,
): { deltaX: number; deltaY: number; deltaMode: 0 } {
  return action.kind === 'pan'
    ? { deltaX: action.dx, deltaY: action.dy, deltaMode: 0 }
    : { deltaX: 0, deltaY: cameraDeltaY(action.log, mac), deltaMode: 0 }
}
