// The flat view's placement map (task U2): shape frame → face frame by mirror, rotation and offset,
// its inverse, and placed arcs keeping their sense.
// Doc: docs/conventions/ui.md#shape-editor
import { describe, expect, it } from 'vitest'
import type { Element } from '../../../core/geometry/2d/model'
import {
  arcCentreMarks,
  CENTRE_STUB_PX,
  chainPath,
  fitView,
  gridLines,
  overallDimensions,
  placeChip,
  placedBounds,
  placedGridLines,
  gridSteps,
  keepsGridAxes,
  placeElements,
  placePoint,
  scaleBar,
  shapeGridOrigin,
  shapeGridPoint,
  toShape,
  unplacePoint,
  type ShapePlacement,
} from './flat-view'

const turn = (deg: number, mirror: boolean, offset: [number, number]): ShapePlacement => ({
  cos: Math.cos((deg * Math.PI) / 180),
  sin: Math.sin((deg * Math.PI) / 180),
  mirror,
  offset,
})

describe('flat view placement', () => {
  it('rotates counter-clockwise, then offsets', () => {
    const p = placePoint(turn(90, false, [10, 0]), [1, 0])
    expect(p[0]).toBeCloseTo(10)
    expect(p[1]).toBeCloseTo(1)
  })

  it('mirrors x before rotating', () => {
    const p = placePoint(turn(0, true, [0, 0]), [2, 3])
    expect(p).toEqual([-2, 3])
  })

  it('round-trips through the inverse', () => {
    const t = turn(37, true, [12, -4])
    const q = unplacePoint(t, placePoint(t, [5, 7]))
    expect(q[0]).toBeCloseTo(5)
    expect(q[1]).toBeCloseTo(7)
  })

  it('flips an arc’s sense under a mirror only', () => {
    const arc: Element = { kind: 'arc', a: [1, 0], b: [0, 1], centre: [0, 0], ccw: true }
    expect(placeElements(turn(45, false, [0, 0]), [arc])[0]).toMatchObject({ ccw: true })
    expect(placeElements(turn(45, true, [0, 0]), [arc])[0]).toMatchObject({ ccw: false })
  })

  it('bounds the placed elements', () => {
    const line: Element = { kind: 'line', a: [0, 0], b: [10, 0] }
    const b = placedBounds(turn(90, false, [5, 5]), [line])!
    expect(b.min[0]).toBeCloseTo(5)
    expect(b.max[1]).toBeCloseTo(15)
  })
})

describe('value chip placement (DF466)', () => {
  const size = { width: 100, height: 20 }
  const box = { width: 800, height: 600 }
  it('sits below right of the point, flips near the edges and stays inside', () => {
    expect(placeChip([100, 100], size, box)).toEqual([114, 114])
    // near the right edge: to the left of the point
    expect(placeChip([750, 100], size, box)).toEqual([636, 114])
    // near the bottom: above it
    expect(placeChip([100, 590], size, box)).toEqual([114, 556])
    // a point off the view: clamped inside
    expect(placeChip([-50, -50], size, box)).toEqual([6, 6])
  })

  it('moves off the toolbar', () => {
    const toolbar = { x: 500, y: 8, width: 292, height: 40 }
    const at = placeChip([600, 10], size, box, [toolbar])
    expect(at[1]).toBeGreaterThanOrEqual(48)
  })
})

describe('dimensions overlay (DF469)', () => {
  const box = { width: 800, height: 600 }
  const bounds = { min: [0, 0] as [number, number], max: [100, 50] as [number, number] }

  it('dimensions width above and height right, off the drawing', () => {
    const v = fitView(bounds, 800, 600)
    const [w, h] = overallDimensions(v, bounds, box)
    expect(w).toMatchObject({ axis: 'x', length: 100, side: 'above' })
    expect(h).toMatchObject({ axis: 'y', length: 50, side: 'right' })
    // the width line is above the top edge, the height line right of the right edge
    const top = v.oy - 50 * v.scale
    const right = v.ox + 100 * v.scale
    expect(w!.a[1]).toBeLessThan(top - 10)
    expect(h!.a[0]).toBeGreaterThan(right + 10)
    // extension lines start a gap off the drawing
    expect(w!.extensions[0]![0][1]).toBeLessThan(top)
  })

  it('goes below and left where the view has no room above or right', () => {
    // the drawing fills the view to its top and right edges
    const v = { scale: 6, ox: 100, oy: 300 }
    const [w, h] = overallDimensions(v, bounds, { ...box, right: 700 })
    expect(w!.side).toBe('below')
    expect(h!.side).toBe('left')
  })

  it('has no dimension for a zero extent', () => {
    const v = fitView(bounds, 800, 600)
    const line = { min: [0, 10] as [number, number], max: [100, 10] as [number, number] }
    expect(overallDimensions(v, line, box).map((d) => d.axis)).toEqual(['x'])
  })
})

describe('scaleBar (DF491)', () => {
  it('is the longest 1-2-5 length in the project unit that fits', () => {
    // 5 px/mm: 120 px is 24 mm → 20 mm, 100 px
    expect(scaleBar(5, 'mm')).toEqual({ value: 20, mm: 20, px: 100 })
    // 50 px/mm: 2.4 mm → 2 mm
    expect(scaleBar(50, 'mm').value).toBe(2)
    // 0.4 px/mm: 300 mm → 200 mm
    expect(scaleBar(0.4, 'mm').value).toBe(200)
    // 2000 px/mm (the closest zoom): 0.06 mm → 0.05 mm
    expect(scaleBar(2000, 'mm').value).toBe(0.05)
  })
  it('counts in inches in an inch project', () => {
    // 2 px/mm = 50.8 px/in: 120 px is 2.36 in → 2 in
    const b = scaleBar(2, 'inch')
    expect(b.value).toBe(2)
    expect(b.mm).toBeCloseTo(50.8)
    expect(b.px).toBeCloseTo(101.6)
  })
})

describe('chainPath arcs over a half turn (DF499)', () => {
  const v = { scale: 10, ox: 0, oy: 0 }
  const arcs = (d: string) => d.match(/A[^A-Z]*/g) ?? []
  it('draws a full circle as two halves', () => {
    const d = chainPath(v, [{ kind: 'arc', a: [5, 0], b: [5, 0], centre: [0, 0], ccw: true }], true)
    expect(arcs(d)).toHaveLength(2)
    // through the opposite point
    expect(arcs(d)[0]).toContain('-50 0')
  })
  it('a near-full arc whose ends meet once rounded keeps both halves (SVG drops it otherwise)', () => {
    const eps = 1e-5
    const e: Element = {
      kind: 'arc',
      a: [5, 0],
      b: [5 * Math.cos(-eps), 5 * Math.sin(-eps)],
      centre: [0, 0],
      ccw: true,
    }
    const parts = arcs(chainPath(v, [e], true))
    expect(parts).toHaveLength(2)
    for (const p of parts) expect(p).toMatch(/^A50 50 0 0 0 /)
  })
  it('an arc up to a half turn is one arc with the small-arc flag', () => {
    const d = chainPath(
      v,
      [{ kind: 'arc', a: [5, 0], b: [0, 5], centre: [0, 0], ccw: true }],
      false,
    )
    expect(arcs(d)).toEqual(['A50 50 0 0 0 0 -50'])
  })
})

describe('the shape frame grid on a face (DF503)', () => {
  const t = turn(90, false, [23.5656, 20.325])
  it('a grid point on the face is a round point of the shape frame', () => {
    const q: [number, number] = [30.1, 31.2]
    const at = shapeGridPoint(t, q, 1)
    const p = unplacePoint(t, at)
    expect(p[0]).toBeCloseTo(Math.round(p[0]), 9)
    expect(p[1]).toBeCloseTo(Math.round(p[1]), 9)
    expect(Math.hypot(at[0] - q[0], at[1] - q[1])).toBeLessThan(Math.SQRT1_2 + 1e-9)
  })
  it('the drawn grid runs through the shape origin while the placement keeps the axes', () => {
    expect(shapeGridOrigin(t)).toEqual([23.5656, 20.325])
    expect(shapeGridOrigin(turn(30, false, [5, 5]))).toEqual([0, 0])
    expect(shapeGridOrigin({ ...t, scale: 2 })).toEqual([0, 0])
    expect(shapeGridOrigin(null)).toEqual([0, 0])
    const v = { ox: 0, oy: 100, scale: 10 }
    const lines = gridLines(v, { width: 100, height: 100 }, 'mm', [0.5, 0.25])
    // vertical lines at x = 0.5 + k (screen 5 + 10k), horizontal at y = 0.25 + k
    expect(lines[0]!.d).toBe('M5 0V100')
    expect(lines.find((l) => l.d.startsWith('M0 '))!.d).toBe('M0 97.5H100')
  })
})

describe('arcCentreMarks (DF528)', () => {
  const size = { width: 800, height: 600 }
  it('a centre in the view: radius lines through it and the cross', () => {
    const m = arcCentreMarks(
      [400, 300],
      [
        [100, 300],
        [400, 100],
      ],
      size,
    )
    expect(m).toEqual({
      radii: 'M100 300L400 300L400 100',
      cross: 'M395 300h10M400 295v10',
      offView: false,
    })
  })
  it('a centre off the view: stubs toward it from each end, no cross', () => {
    const m = arcCentreMarks(
      [400, 30000],
      [
        [100, 300],
        [700, 300],
      ],
      size,
    )
    expect(m.cross).toBeNull()
    expect(m.offView).toBe(true)
    const stubs = [...m.radii.matchAll(/M([-\d.]+) ([-\d.]+)L([-\d.]+) ([-\d.]+)/g)].map((x) =>
      x.slice(1).map(Number),
    )
    expect(stubs).toHaveLength(2)
    for (const [x0, y0, x1, y1] of stubs) {
      expect(Math.hypot(x1! - x0!, y1! - y0!)).toBeCloseTo(CENTRE_STUB_PX, 9)
      expect(y1!).toBeGreaterThan(y0!)
    }
  })
})

describe('placedGridLines (DF529)', () => {
  const size = { width: 800, height: 600 }
  const v = fitView({ min: [0, 0], max: [100, 50] }, 800, 600)
  const deg = 30
  const t = {
    cos: Math.cos((deg * Math.PI) / 180),
    sin: Math.sin((deg * Math.PI) / 180),
    mirror: false,
    offset: [23.5656, 7.25] as [number, number],
  }
  it('draws the shape frame grid turned with the shape: the grid snap lands on its crossings', () => {
    expect(keepsGridAxes(t)).toBe(false)
    expect(keepsGridAxes({ ...t, cos: 0, sin: 1 })).toBe(true)
    const lines = placedGridLines(v, size, 'mm', t)
    expect(lines.length).toBeGreaterThan(4)
    const { minor } = gridSteps(v.scale, 'mm')
    // every line is one shape-frame x or y on a multiple of the step
    for (const l of lines) {
      const [x0, y0, x1, y1] = l.d.match(/[-\d.e]+/g)!.map(Number) as [
        number,
        number,
        number,
        number,
      ]
      const a = unplacePoint(t, toShape(v, [x0, y0]))
      const b = unplacePoint(t, toShape(v, [x1, y1]))
      const along = Math.abs(a[0] - b[0]) < 1e-6 ? a[0] : b[1]
      expect(Math.abs(a[0] - b[0]) < 1e-6 || Math.abs(a[1] - b[1]) < 1e-6).toBe(true)
      expect(Math.abs(along / minor - Math.round(along / minor))).toBeLessThan(1e-6)
    }
    // a grid snap (shape frame step = the drawn step here) is a drawn crossing
    const snapped = unplacePoint(t, shapeGridPoint(t, [40, 20], minor))
    expect(Math.abs(snapped[0] / minor - Math.round(snapped[0] / minor))).toBeLessThan(1e-6)
    expect(Math.abs(snapped[1] / minor - Math.round(snapped[1] / minor))).toBeLessThan(1e-6)
  })
})
