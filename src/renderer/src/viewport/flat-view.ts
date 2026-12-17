// The Shape Editor's flat view (task U1), pure: an orthographic 2D view of the shape frame (mm, y up)
// on screen pixels (y down), fit to bounds, zoomed about the cursor and panned; elements as SVG path
// data in screen space; grid steps and the rounding step of a drag at the current zoom.
// Doc: docs/conventions/ui.md#shape-editor
import { chainBounds, type Bounds2, type Element } from '../../../core/geometry/2d/model'
import type { Vec2 } from '../../../core/geometry/model'
import type { UnitSystem } from '../../../core/project/document'

/** Screen = (ox + x·scale, oy − y·scale). */
export interface FlatView {
  /** Pixels per mm. */
  readonly scale: number
  readonly ox: number
  readonly oy: number
}

export const MIN_SCALE = 0.02
export const MAX_SCALE = 2000

export const toScreen = (v: FlatView, p: Vec2): Vec2 => [
  v.ox + p[0] * v.scale,
  v.oy - p[1] * v.scale,
]
export const toShape = (v: FlatView, s: Vec2): Vec2 => [
  (s[0] - v.ox) / v.scale,
  (v.oy - s[1]) / v.scale,
]

/** The view showing `bounds` centred in `width` × `height` px, with `margin` (fraction) around it. */
export function fitView(
  bounds: Bounds2 | undefined,
  width: number,
  height: number,
  margin = 0.18,
): FlatView {
  const b = bounds ?? { min: [-50, -50], max: [50, 50] }
  const w = Math.max(b.max[0] - b.min[0], 1e-3)
  const h = Math.max(b.max[1] - b.min[1], 1e-3)
  const usable = 1 - 2 * margin
  const scale = clamp(Math.min((width * usable) / w, (height * usable) / h), MIN_SCALE, MAX_SCALE)
  const cx = (b.min[0] + b.max[0]) / 2
  const cy = (b.min[1] + b.max[1]) / 2
  return { scale, ox: width / 2 - cx * scale, oy: height / 2 + cy * scale }
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))

/** Zoom by `factor` keeping the shape point under screen point `at` in place. */
export function zoomAt(v: FlatView, factor: number, at: Vec2): FlatView {
  const scale = clamp(v.scale * factor, MIN_SCALE, MAX_SCALE)
  const p = toShape(v, at)
  return { scale, ox: at[0] - p[0] * scale, oy: at[1] + p[1] * scale }
}

export const panBy = (v: FlatView, dx: number, dy: number): FlatView => ({
  ...v,
  ox: v.ox + dx,
  oy: v.oy + dy,
})

const f = (n: number): string => (Math.round(n * 100) / 100).toString()

/**
 * SVG path data of a chain in screen space (`M` once, then `L` / `A`; `Z` when closed). The view
 * flips y, so a counter-clockwise arc is drawn with sweep flag 0. An arc over a half turn (a full
 * circle too) is drawn as two halves through its middle (hardening DF499): SVG drops an arc whose
 * ends coincide, and a near-full arc's ends meet once rounded to 0.01 px, so it vanished (a hole
 * then lost its outline and its clear inside).
 */
export function chainPath(v: FlatView, elements: readonly Element[], closed: boolean): string {
  if (elements.length === 0) return ''
  const parts: string[] = []
  const first = toScreen(v, elements[0]!.a)
  parts.push(`M${f(first[0])} ${f(first[1])}`)
  let start = elements[0]!.a
  let end = start
  for (const e of elements) {
    // FR6: a chain of several outlines one after the other: each its own (closed) subpath
    if (Math.hypot(e.a[0] - end[0], e.a[1] - end[1]) > 1e-6) {
      if (closed && Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-6) parts.push('Z')
      const m = toScreen(v, e.a)
      parts.push(`M${f(m[0])} ${f(m[1])}`)
      start = e.a
    }
    end = e.b
    const b = toScreen(v, e.b)
    if (e.kind === 'line') {
      parts.push(`L${f(b[0])} ${f(b[1])}`)
      continue
    }
    const rMm = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
    const r = rMm * v.scale
    const sweep = e.ccw ? 0 : 1
    const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
    const a1 = Math.atan2(e.b[1] - e.centre[1], e.b[0] - e.centre[0])
    const full = e.a[0] === e.b[0] && e.a[1] === e.b[1]
    let sweepAngle = full ? 2 * Math.PI : e.ccw ? a1 - a0 : a0 - a1
    while (sweepAngle <= 0) sweepAngle += 2 * Math.PI
    if (sweepAngle > Math.PI) {
      // two halves (each at most a half turn): the middle point, then the end
      const am = a0 + (e.ccw ? 1 : -1) * (sweepAngle / 2)
      const mid = toScreen(v, [e.centre[0] + rMm * Math.cos(am), e.centre[1] + rMm * Math.sin(am)])
      parts.push(`A${f(r)} ${f(r)} 0 0 ${sweep} ${f(mid[0])} ${f(mid[1])}`)
      parts.push(`A${f(r)} ${f(r)} 0 0 ${sweep} ${f(b[0])} ${f(b[1])}`)
      continue
    }
    parts.push(`A${f(r)} ${f(r)} 0 0 ${sweep} ${f(b[0])} ${f(b[1])}`)
  }
  if (closed) parts.push('Z')
  return parts.join('')
}

/** Grid steps in mm (1-2-5): minor lines at least 10 px apart, major every 5 or 10 minor. */
export function gridSteps(scale: number, units: UnitSystem): { minor: number; major: number } {
  const unit = units === 'mm' ? 1 : 25.4
  const target = 10 / scale / unit // the smallest step ≥ 10 px, in the project unit
  const e = 10 ** Math.floor(Math.log10(target))
  const m = target / e
  const k = m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10
  const minor = k * e * unit
  return { minor, major: minor * (k === 2 ? 5 : 10) }
}

/**
 * The scale bar of the flat view (hardening DF491, UX report B11: the grid had no scale, so a 10 mm
 * square and a 100 mm part looked alike once fitted): the longest 1-2-5 length in the project unit
 * (`value`, in that unit) that is at most `maxPx` long; `mm` and `px` its length.
 */
export function scaleBar(
  scale: number,
  units: UnitSystem,
  maxPx = 120,
): { value: number; mm: number; px: number } {
  const unit = units === 'mm' ? 1 : 25.4
  const target = maxPx / scale / unit
  const e = 10 ** Math.floor(Math.log10(target))
  const m = target / e
  const value = +((m >= 5 ? 5 : m >= 2 ? 2 : 1) * e).toPrecision(6)
  return { value, mm: value * unit, px: value * unit * scale }
}

/**
 * The grid's lines over a `size` px canvas (screen-space path data), each marked major or minor;
 * none when there would be more than 600 (a zoom too far out to draw a grid). `origin` (the
 * view frame's point a grid line pair runs through; default its origin) puts the lines on the
 * shape frame's round values when the Shape Editor shows a shape on a face (DF503).
 */
export function gridLines(
  v: FlatView,
  size: { readonly width: number; readonly height: number },
  units: UnitSystem,
  origin: readonly [number, number] = [0, 0],
): { d: string; major: boolean }[] {
  const { minor, major } = gridSteps(v.scale, units)
  const lo = toShape(v, [0, size.height])
  const hi = toShape(v, [size.width, 0])
  const lines: { d: string; major: boolean }[] = []
  const count = (hi[0] - lo[0]) / minor + (hi[1] - lo[1]) / minor
  if (count > 600) return lines
  const isMajor = (t: number) => Math.abs(t / major - Math.round(t / major)) < 1e-6
  const [ox, oy] = origin
  for (let x = Math.ceil((lo[0] - ox) / minor) * minor; x + ox <= hi[0]; x += minor)
    lines.push({ d: `M${v.ox + (x + ox) * v.scale} 0V${size.height}`, major: isMajor(x) })
  for (let y = Math.ceil((lo[1] - oy) / minor) * minor; y + oy <= hi[1]; y += minor)
    lines.push({ d: `M0 ${v.oy - (y + oy) * v.scale}H${size.width}`, major: isMajor(y) })
  return lines
}

/**
 * DF503: where the grid lines of a shape shown on a face run through (face frame): the shape's
 * origin when its placement keeps the axes (a quarter-turn rotation, a mirror, no scale), so the
 * drawn grid is the shape frame's and its points are the ones a grid snap writes; else the
 * face's origin.
 */
export function shapeGridOrigin(t: ShapePlacement | null): readonly [number, number] {
  if (t === null) return [0, 0]
  return keepsGridAxes(t) ? [t.offset[0], t.offset[1]] : [0, 0]
}

/** Whether placement `t` keeps the grid's axes and step: a quarter-turn rotation, no scale. */
export function keepsGridAxes(t: ShapePlacement): boolean {
  return Math.abs(t.cos * t.sin) < 1e-9 && Math.abs((t.scale ?? 1) - 1) < 1e-9
}

/**
 * DF529: the grid lines of the **shape frame** drawn on a face under placement `t` (turned and
 * scaled with the shape), for a placement that does not keep the grid's axes: the points a grid
 * snap writes (`shapeGridPoint`) are then the drawn crossings, not the face grid's. Steps as
 * `gridLines` at the shape's own zoom (px per shape mm); none past 600 lines.
 */
export function placedGridLines(
  v: FlatView,
  size: { readonly width: number; readonly height: number },
  units: UnitSystem,
  t: ShapePlacement,
): { d: string; major: boolean }[] {
  const { minor, major } = gridSteps(v.scale * (t.scale ?? 1), units)
  const corners = (
    [
      [0, 0],
      [size.width, 0],
      [0, size.height],
      [size.width, size.height],
    ] as const
  ).map((s) => unplacePoint(t, toShape(v, [s[0], s[1]])))
  const xs = corners.map((c) => c[0])
  const ys = corners.map((c) => c[1])
  const lo: Vec2 = [Math.min(...xs), Math.min(...ys)]
  const hi: Vec2 = [Math.max(...xs), Math.max(...ys)]
  const lines: { d: string; major: boolean }[] = []
  if ((hi[0] - lo[0]) / minor + (hi[1] - lo[1]) / minor > 600) return lines
  const isMajor = (u: number) => Math.abs(u / major - Math.round(u / major)) < 1e-6
  const seg = (a: Vec2, b: Vec2) => {
    const p = toScreen(v, placePoint(t, a))
    const q = toScreen(v, placePoint(t, b))
    return `M${p[0]} ${p[1]}L${q[0]} ${q[1]}`
  }
  for (let x = Math.ceil(lo[0] / minor) * minor; x <= hi[0]; x += minor)
    lines.push({ d: seg([x, lo[1]], [x, hi[1]]), major: isMajor(x) })
  for (let y = Math.ceil(lo[1] / minor) * minor; y <= hi[1]; y += minor)
    lines.push({ d: seg([lo[0], y], [hi[0], y]), major: isMajor(y) })
  return lines
}

/**
 * DF503: the grid point nearest `q` (face frame) on the **shape frame's** grid of step `grid`,
 * placed back on the face: a point snapped there writes round values in the shape frame, not
 * the face grid's leftovers of the placement's offset (−23.5656).
 */
export function shapeGridPoint(t: ShapePlacement, q: Vec2, grid: number): Vec2 {
  const p = unplacePoint(t, q)
  return placePoint(t, [Math.round(p[0] / grid) * grid, Math.round(p[1] / grid) * grid])
}

/**
 * The rounding of a dragged value at this zoom: the 1-2-5 step nearest one screen pixel, so a
 * drag never writes more digits than the pointer can place (mm; at least 0.001 mm).
 */
export function dragStepMm(scale: number): number {
  const target = 1 / scale
  const e = 10 ** Math.floor(Math.log10(target))
  const m = target / e
  return Math.max(0.001, (m <= 1.5 ? 1 : m <= 3.5 ? 2 : m <= 7.5 ? 5 : 10) * e)
}

// ── placement (task U2: the face-on view) ────────────────────────────────────────────────

/**
 * Where the shape frame lies in the face frame: `face = R·M·k·p + offset` (k the placement's
 * scale, absent = 1, D2; M flips x when mirrored, R turns counter-clockwise;
 * design-v0.3.md#placing-a-shape-on-a-face).
 */
export interface ShapePlacement {
  readonly cos: number
  readonly sin: number
  readonly mirror: boolean
  readonly scale?: number
  readonly offset: Vec2
}

/** A shape-frame point in the face frame. */
export function placePoint(t: ShapePlacement, p: readonly [number, number]): Vec2 {
  const k = t.scale ?? 1
  const x = (t.mirror ? -p[0] : p[0]) * k
  const y = p[1] * k
  return [t.cos * x - t.sin * y + t.offset[0], t.sin * x + t.cos * y + t.offset[1]]
}

/** A face-frame point in the shape frame. */
export function unplacePoint(t: ShapePlacement, q: readonly [number, number]): Vec2 {
  const k = t.scale ?? 1
  const dx = q[0] - t.offset[0]
  const dy = q[1] - t.offset[1]
  const x = (t.cos * dx + t.sin * dy) / k
  const y = (-t.sin * dx + t.cos * dy) / k
  return [t.mirror ? -x : x, y]
}

/** Elements of a chain mapped into the face frame (a mirror reverses arc senses). */
export function placeElements(t: ShapePlacement, elements: readonly Element[]): Element[] {
  return elements.map((e) =>
    e.kind === 'line'
      ? { ...e, a: placePoint(t, e.a), b: placePoint(t, e.b) }
      : {
          ...e,
          a: placePoint(t, e.a),
          b: placePoint(t, e.b),
          centre: placePoint(t, e.centre),
          ccw: t.mirror ? !e.ccw : e.ccw,
        },
  )
}

/** Bounds of elements placed in the face frame (exact for arcs, as `chainBounds`). */
export const placedBounds = (
  t: ShapePlacement,
  elements: readonly Element[],
): Bounds2 | undefined => chainBounds(placeElements(t, elements))

/** A screen rectangle (px, y down). */
export interface ScreenRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** The gap between the pointer or handle and the value chip, and the chip's margin at the edges. */
const CHIP_GAP = 14
const CHIP_MARGIN = 6

const overlaps = (a: ScreenRect, b: ScreenRect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * Where the value chip of `size` goes beside the point `at` (DF466, UX report B17: it was clipped
 * at the view's right edge and ran under the canvas toolbar): below right of it, flipped left or
 * up where it would leave the `width` × `height` view, moved off the `avoid` rectangles (the
 * toolbar) to the other side, and finally kept inside the edges.
 */
export function placeChip(
  at: Vec2,
  size: { readonly width: number; readonly height: number },
  view: { readonly width: number; readonly height: number },
  avoid: readonly ScreenRect[] = [],
): Vec2 {
  const right = at[0] + CHIP_GAP
  const left = at[0] - CHIP_GAP - size.width
  const below = at[1] + CHIP_GAP
  const above = at[1] - CHIP_GAP - size.height
  const fitsX = (x: number) => x >= CHIP_MARGIN && x + size.width <= view.width - CHIP_MARGIN
  const fitsY = (y: number) => y >= CHIP_MARGIN && y + size.height <= view.height - CHIP_MARGIN
  const xs = fitsX(right) || !fitsX(left) ? [right, left] : [left, right]
  const ys = fitsY(below) || !fitsY(above) ? [below, above] : [above, below]
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const inside = (x: number, y: number): Vec2 => [
    clamp(x, CHIP_MARGIN, Math.max(CHIP_MARGIN, view.width - CHIP_MARGIN - size.width)),
    clamp(y, CHIP_MARGIN, Math.max(CHIP_MARGIN, view.height - CHIP_MARGIN - size.height)),
  ]
  // the preferred corner first, then the others; the first clear of `avoid` wins
  for (const y of ys)
    for (const x of xs) {
      const c = inside(x, y)
      if (!avoid.some((r) => overlaps({ x: c[0], y: c[1], ...size }, r))) return c
    }
  // no corner is clear (a point under the toolbar): just under what it would cover
  let c = inside(xs[0]!, ys[0]!)
  for (const r of avoid)
    if (overlaps({ x: c[0], y: c[1], ...size }, r)) c = inside(c[0], r.y + r.height + CHIP_MARGIN)
  return c
}

/** One overall dimension of the overlay (DF469), in screen px. */
export interface OverallDimension {
  readonly axis: 'x' | 'y'
  /** The dimension line's ends. */
  readonly a: Vec2
  readonly b: Vec2
  /** The extension lines, from near the drawing out past the dimension line. */
  readonly extensions: readonly (readonly [Vec2, Vec2])[]
  /** The measured length (mm). */
  readonly length: number
  /** Which side of the drawing the line is on. */
  readonly side: 'above' | 'below' | 'left' | 'right'
}

/** The gap between the drawing and an extension line, the line's offset and its overshoot (px). */
const DIM_GAP = 6
const DIM_OFFSET = 22
const DIM_OVERSHOOT = 5
/** Room kept for the chip on the dimension line (px). */
const DIM_ROOM = DIM_OFFSET + 14

/**
 * The overall width and height of `bounds` (mm, the view's frame) as dimensions drawn outside the
 * drawing (DF469): the width above the drawing, or below where the view has no room above (the
 * canvas toolbar's `top` px count as taken), the height right of it, or left where there is no
 * room right of `right`. The lines sit `DIM_OFFSET` px off the bounds, so they never touch the
 * drawing. A zero extent has no dimension.
 */
export function overallDimensions(
  v: FlatView,
  bounds: Bounds2,
  box: {
    readonly width: number
    readonly height: number
    readonly top?: number
    readonly right?: number
  },
): OverallDimension[] {
  const lo = toScreen(v, [bounds.min[0], bounds.max[1]]) // top left on screen
  const hi = toScreen(v, [bounds.max[0], bounds.min[1]]) // bottom right
  const out: OverallDimension[] = []
  const top = box.top ?? 0
  const right = box.right ?? box.width
  const w = bounds.max[0] - bounds.min[0]
  const h = bounds.max[1] - bounds.min[1]
  if (w > 1e-9) {
    const above = lo[1] - DIM_ROOM >= top || hi[1] + DIM_ROOM > box.height
    const y = above ? lo[1] - DIM_OFFSET : hi[1] + DIM_OFFSET
    const from = above ? lo[1] - DIM_GAP : hi[1] + DIM_GAP
    const past = above ? y - DIM_OVERSHOOT : y + DIM_OVERSHOOT
    out.push({
      axis: 'x',
      a: [lo[0], y],
      b: [hi[0], y],
      extensions: [
        [
          [lo[0], from],
          [lo[0], past],
        ],
        [
          [hi[0], from],
          [hi[0], past],
        ],
      ],
      length: w,
      side: above ? 'above' : 'below',
    })
  }
  if (h > 1e-9) {
    const onRight = hi[0] + DIM_ROOM <= right || lo[0] - DIM_ROOM < 0
    const x = onRight ? hi[0] + DIM_OFFSET : lo[0] - DIM_OFFSET
    const from = onRight ? hi[0] + DIM_GAP : lo[0] - DIM_GAP
    const past = onRight ? x + DIM_OVERSHOOT : x - DIM_OVERSHOOT
    out.push({
      axis: 'y',
      a: [x, lo[1]],
      b: [x, hi[1]],
      extensions: [
        [
          [from, lo[1]],
          [past, lo[1]],
        ],
        [
          [from, hi[1]],
          [past, hi[1]],
        ],
      ],
      length: h,
      side: onRight ? 'right' : 'left',
    })
  }
  return out
}

/** DF528: the length of a radius line's stub toward a centre off the view (px). */
export const CENTRE_STUB_PX = 28

/**
 * DF528: how the selected arc's centre is drawn (screen px): its radius lines from the ends `ends`
 * to the centre `c` and the cross at `c` while `c` lies in the `size` view; else no cross and each
 * radius line shortened to a stub of `CENTRE_STUB_PX` from its end toward the centre (a large
 * radius's lines ran off the view, through the drawing), `offView` set.
 */
export function arcCentreMarks(
  c: Vec2,
  ends: readonly Vec2[],
  size: { readonly width: number; readonly height: number },
): { readonly radii: string; readonly cross: string | null; readonly offView: boolean } {
  const inView = c[0] >= 0 && c[0] <= size.width && c[1] >= 0 && c[1] <= size.height
  if (inView) {
    const [a, ...rest] = ends
    const radii =
      a === undefined
        ? ''
        : `M${a[0]} ${a[1]}L${c[0]} ${c[1]}` + rest.map((b) => `L${b[0]} ${b[1]}`).join('')
    return { radii, cross: `M${c[0] - 5} ${c[1]}h10M${c[0]} ${c[1] - 5}v10`, offView: false }
  }
  const radii = ends
    .map((e) => {
      const d = Math.hypot(c[0] - e[0], c[1] - e[1])
      const t = d > CENTRE_STUB_PX ? CENTRE_STUB_PX / d : 1
      return `M${e[0]} ${e[1]}L${e[0] + (c[0] - e[0]) * t} ${e[1] + (c[1] - e[1]) * t}`
    })
    .join('')
  return { radii, cross: null, offView: true }
}
