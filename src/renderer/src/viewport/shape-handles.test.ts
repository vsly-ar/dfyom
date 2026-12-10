// Handles of the Shape Editor (task U1) and the flat view's mapping: which handles an item has,
// what a drag does to the numbers, where an issue marks the outline, and the screen mapping.
// Doc: docs/conventions/ui.md#shape-editor
import { describe, expect, it } from 'vitest'
import type { ShapeItem } from '../../../core/design/shape.dto'
import { chainPath, fitView, toScreen, toShape, zoomAt } from './flat-view'
import {
  addFilletHandle,
  arcGeometry,
  badMark,
  cornerGeometry,
  closingLine,
  constrain15,
  openChain,
  dragHandle,
  filletGeometry,
  filletHandles,
  handleKeys,
  handleReadout,
  itemHandles,
  segmentElements,
  shownHandles,
  smoothArcMiddle,
} from './shape-handles'
import { smoothArcRadius } from '../../../core/geometry/2d/clothoid'

type Item = ShapeItem<number>
const rect: Item = {
  kind: 'rectangle',
  op: 'add',
  center: [0, 0],
  length: 40,
  width: 20,
  cornerRadius: 0,
}
const path: Item = {
  kind: 'path',
  op: 'add',
  start: [0, 0],
  closed: false,
  segments: [
    { kind: 'line', to: [40, 0] },
    { kind: 'arc', to: [40, 20], radius: 10, cw: false },
  ],
}

describe('shape handles', () => {
  it('reads out where the dragged point is now, even where the shape cannot take it (DF321)', () => {
    const h = itemHandles(path).find((x) => x.id === 'seg.0.to')!
    // a crossing position (the line ends past the arc) is still what the readout says
    const moved = dragHandle(path, 'seg.0.to', [55.5, 30.25])
    expect(handleReadout(moved, h)).toMatchObject({ kind: 'point', x: 55.5, y: 30.25 })
    // the point's arc reads its radius too (the chip's "R", SCQ12)
    expect(handleReadout(path, h)).toEqual({ kind: 'point', x: 40, y: 0, arcRadius: 10 })
    expect(handleReadout(path, itemHandles(path)[0]!)).toEqual({ kind: 'point', x: 0, y: 0 })
  })

  it('gives each item kind its handles', () => {
    expect(itemHandles(rect).map((h) => h.id)).toEqual([
      'center',
      'length',
      'width',
      'cornerRadius',
    ])
    expect(itemHandles(path).map((h) => h.id)).toEqual([
      'start',
      'seg.0.to',
      'seg.1.to',
      'seg.1.radius',
    ])
    const length = itemHandles(rect).find((h) => h.id === 'length')!
    expect(length.at).toEqual([20, 0])
    expect(length.paths).toEqual([['length']])
  })

  it('drags sizes symmetrically and the centre freely (15° with Shift)', () => {
    expect(dragHandle(rect, 'length', [30, 7])).toMatchObject({ length: 60, width: 20 })
    expect(dragHandle(rect, 'width', [3, 15])).toMatchObject({ length: 40, width: 30 })
    expect(dragHandle(rect, 'center', [5, 6])).toMatchObject({ center: [5, 6] })
    const c = constrain15([0, 0], [10, 1])
    expect(c[1]).toBeCloseTo(0)
    expect(c[0]).toBeCloseTo(Math.hypot(10, 1))
  })

  it('keeps the corner radius within half the narrower side', () => {
    const r = dragHandle(rect, 'cornerRadius', [-100, -100])
    expect(r.kind === 'rectangle' && r.cornerRadius).toBe(10)
  })

  it('moves a segment end point and flips an arc to large past the half circle', () => {
    const moved = dragHandle(path, 'seg.0.to', [50, 0])
    expect(moved.kind === 'path' && moved.segments[0]!.to).toEqual([50, 0])
    const g = arcGeometry([40, 0], [40, 20], 10, false, false)!
    expect(g.chord).toBe(20)
    const far = dragHandle(path, 'seg.1.radius', [60, 10])
    if (far.kind !== 'path' || far.segments[1]!.kind !== 'arc') throw new Error('arc expected')
    expect(far.segments[1]!.large).toBe(true)
  })

  it('flips the arc past its chord, keeps its side within the dead band (SCQ11)', () => {
    // seg 1: CCW half circle from [40, 0] to [40, 20], bulging right (+x)
    const arcOf = (it: Item) => {
      if (it.kind !== 'path' || it.segments[1]!.kind !== 'arc') throw new Error('arc expected')
      return it.segments[1]!
    }
    const flipped = arcOf(dragHandle(path, 'seg.1.radius', [35, 10]))
    expect(flipped.cw).toBe(true)
    expect(flipped.radius).toBeCloseTo((25 + 100) / 10) // sagitta 5 on a chord of 20
    expect(flipped.large).toBe(false)
    // the bulge is now on the pointer's side: the handle sits where the pointer is
    const h = itemHandles(dragHandle(path, 'seg.1.radius', [35, 10])).find(
      (x) => x.id === 'seg.1.radius',
    )!
    expect(h.at[0]).toBeCloseTo(35)
    expect(h.at[1]).toBeCloseTo(10)
    // within the dead band (chord · 1e-3 = 0.02) it keeps its side, never a line
    const near = arcOf(dragHandle(path, 'seg.1.radius', [39.99, 10]))
    expect(near.cw).toBe(false)
    expect(near.radius).toBeGreaterThan(10)
    expect(Number.isFinite(near.radius)).toBe(true)
    // far across: the large arc on the other side
    const farOver = arcOf(dragHandle(path, 'seg.1.radius', [20, 10]))
    expect(farOver).toMatchObject({ cw: true, large: true })
  })

  it('keeps the sweep of every arc at a dragged point, so it never turns invalid (SCQ12)', () => {
    // a quarter arc (90°) from [0, 0] to [10, 10], then a half circle on to [30, 10]
    const two: Item = {
      kind: 'path',
      op: 'add',
      start: [0, 0],
      closed: false,
      segments: [
        { kind: 'arc', to: [10, 10], radius: 10, cw: true },
        { kind: 'arc', to: [30, 10], radius: 10, cw: false },
      ],
    }
    const sweep = (r: number, chord: number) => 2 * Math.asin(Math.min(1, chord / (2 * r)))
    const moved = dragHandle(two, 'seg.0.to', [20, 20])
    if (moved.kind !== 'path') throw new Error('path expected')
    const [a, b] = moved.segments
    if (a?.kind !== 'arc' || b?.kind !== 'arc') throw new Error('arcs expected')
    // the arc ending there: chord ×2, radius ×2, still 90°
    expect(a.radius).toBeCloseTo(20)
    expect(sweep(a.radius, Math.hypot(20, 20))).toBeCloseTo(Math.PI / 2)
    // the arc starting there: still a half circle on its new chord
    expect(b.radius).toBeCloseTo(Math.hypot(10, 10) / 2)
    expect(sweep(b.radius, Math.hypot(10, 10))).toBeCloseTo(Math.PI)
    expect([a.cw, b.cw]).toEqual([true, false])
    // the start point drags the first arc the same way
    const fromStart = dragHandle(two, 'start', [-10, -10])
    if (fromStart.kind !== 'path' || fromStart.segments[0]!.kind !== 'arc')
      throw new Error('arc expected')
    expect(fromStart.start).toEqual([-10, -10])
    expect(fromStart.segments[0]!.radius).toBeCloseTo(20)
    // Ctrl/Cmd keeps the radius, down to the half circle
    const kept = dragHandle(two, 'seg.0.to', [12, 10], { keepRadius: true })
    if (kept.kind !== 'path' || kept.segments[0]!.kind !== 'arc') throw new Error('arc expected')
    expect(kept.segments[0]!.radius).toBe(10)
    const clamped = dragHandle(two, 'seg.0.to', [30, 0], { keepRadius: true })
    if (clamped.kind !== 'path') throw new Error('path expected')
    const [c0, c1] = clamped.segments
    if (c0?.kind !== 'arc' || c1?.kind !== 'arc') throw new Error('arcs expected')
    expect(c0.radius).toBe(15) // chord 30: the half circle
    expect(c1.radius).toBe(10) // chord 10: R 10 fits as it is
  })

  it('shows only the selected segment handles above 20 segments (L3-7)', () => {
    // a closed 24-gon of lines with one arc at segment 5
    const many: Item = {
      kind: 'path',
      op: 'add',
      start: [10, 0],
      closed: true,
      segments: Array.from({ length: 24 }, (_, k) => {
        const a = ((k + 1) * Math.PI) / 12
        const to: [number, number] = [10 * Math.cos(a), 10 * Math.sin(a)]
        return k === 5
          ? { kind: 'arc' as const, to, radius: 5, cw: false }
          : { kind: 'line' as const, to }
      }),
    }
    const all = itemHandles(many)
    expect(shownHandles(path, itemHandles(path), null)).toHaveLength(4)
    expect(shownHandles(many, all, null)).toEqual([])
    expect(shownHandles(many, all, 0).map((h) => h.id)).toEqual(['start', 'seg.0.to'])
    expect(shownHandles(many, all, 5).map((h) => h.id)).toEqual([
      'seg.4.to',
      'seg.5.to',
      'seg.5.radius',
    ])
    const per = segmentElements(many)
    expect(per).toHaveLength(24)
    expect(per[5]!.every((e) => e.kind === 'arc')).toBe(true)
    expect(per[23]!.at(-1)!.b[0]).toBeCloseTo(10)
  })

  it('marks the segment an issue points at, else the whole item', () => {
    expect(badMark(['segments', 1, 'radius'], path)).toEqual({ kind: 'segment', segment: 1 })
    expect(badMark(['closed'], path)).toEqual({ kind: 'closing' })
    expect(badMark(['length'], rect)).toEqual({ kind: 'item' })
  })
})

describe('flat view', () => {
  it('fits bounds with y up and maps back', () => {
    const v = fitView({ min: [0, 0], max: [100, 50] }, 800, 600)
    const s = toScreen(v, [100, 50])
    expect(s[1]).toBeLessThan(toScreen(v, [0, 0])[1]) // y up
    expect(toShape(v, s)[0]).toBeCloseTo(100)
    expect(toShape(v, s)[1]).toBeCloseTo(50)
  })

  it('zooms about the cursor', () => {
    const v = fitView({ min: [0, 0], max: [100, 50] }, 800, 600)
    const at: [number, number] = [200, 300]
    const before = toShape(v, at)
    const after = toShape(zoomAt(v, 2, at), at)
    expect(after[0]).toBeCloseTo(before[0])
    expect(after[1]).toBeCloseTo(before[1])
  })

  it('draws a full circle as two arcs', () => {
    const v = { scale: 1, ox: 0, oy: 0 }
    const d = chainPath(
      v,
      [{ kind: 'arc', a: [10, 0], b: [10, 0], centre: [0, 0], ccw: true }],
      true,
    )
    expect(d.match(/A/g)).toHaveLength(2)
  })
})

describe('fillet handles (DF484)', () => {
  // a closed 20 × 20 square closing at its start: vertex 2 (the end of segment 1) rounded 2 mm
  const square = {
    kind: 'path',
    op: 'add',
    start: [0, 0],
    closed: true,
    segments: [
      { kind: 'line', to: [20, 0] },
      { kind: 'line', to: [20, 20] },
      { kind: 'line', to: [0, 20] },
      { kind: 'line', to: [0, 0] },
    ],
    fillets: [
      { vertex: 2, radius: 2 },
      { vertex: 0, radius: 3 },
    ],
  } as const satisfies Item
  const k = Math.SQRT2 - 1 // a 90° corner: the arc's middle is (√2 − 1) r from the corner

  it("sits on the fillet arc's middle, on the corner's diagonal", () => {
    const g = filletGeometry(square, 2)!
    expect(g.corner).toEqual([20, 20])
    expect(g.mid[0]).toBeCloseTo(20 - 2 * k * Math.SQRT1_2, 9)
    expect(g.mid[1]).toBeCloseTo(20 - 2 * k * Math.SQRT1_2, 9)
    expect(g.perRadius).toBeCloseTo(k, 9)
    // vertex 0 of a path closing at its start: the start's corner
    expect(filletGeometry(square, 0)!.corner).toEqual([0, 0])
    expect(filletGeometry(square, 1)).toBeUndefined()
  })

  it('has a size handle per asked vertex with a fillet, editing its radius', () => {
    const hs = filletHandles(square, [2, 1])
    expect(hs.map((h) => h.id)).toEqual(['fillet.2'])
    expect(hs[0]!.paths).toEqual([['fillets', 0, 'radius']])
    expect(handleReadout(square, hs[0]!)).toEqual({ kind: 'length', field: 'radius', mm: 2 })
  })

  it('drags the radius by the distance from the corner, clamped to the largest', () => {
    const g = filletGeometry(square, 2)!
    const at = (r: number): [number, number] => [
      g.corner[0] + g.dir[0] * k * r,
      g.corner[1] + g.dir[1] * k * r,
    ]
    const radius = (it: Item) =>
      it.kind === 'path' ? it.fillets?.find((f) => f.vertex === 2)?.radius : undefined
    expect(radius(dragHandle(square, 'fillet.2', at(5)))).toBeCloseTo(5, 9)
    expect(radius(dragHandle(square, 'fillet.2', at(50), { filletMax: 17 }))).toBe(17)
    // past the corner: a hair, never 0 or negative
    expect(radius(dragHandle(square, 'fillet.2', [30, 30]))).toBeGreaterThan(0)
    // the other fillet stays
    const other = dragHandle(square, 'fillet.2', at(5))
    expect(other.kind === 'path' && other.fillets?.find((f) => f.vertex === 0)?.radius).toBe(3)
  })
})

describe('handle keys (DF494)', () => {
  const p: ShapeItem<number> = {
    kind: 'path',
    op: 'add',
    start: [0, 0],
    closed: true,
    segments: [
      { kind: 'line', to: [10, 0] },
      { kind: 'arc', to: [10, 10], radius: 5, cw: false },
      { kind: 'bezier', c1: [8, 12], c2: [2, 12], to: [0, 10] },
    ],
  }
  const keys = (id: string, o = { snap: true, segment: null as number | null }) =>
    handleKeys(
      p,
      itemHandles(p).find((h) => h.id === id)!,
      o,
    )
  it('a point: 15° and no snap; Keep R beside an arc; Remove on the selected segment’s end', () => {
    expect(keys('start')).toEqual(['angle', 'free'])
    expect(keys('seg.0.to')).toEqual(['angle', 'free', 'keepRadius'])
    expect(keys('seg.0.to', { snap: true, segment: 0 })).toEqual([
      'angle',
      'free',
      'keepRadius',
      'remove',
    ])
    expect(keys('seg.0.to', { snap: false, segment: null })).toEqual(['angle', 'keepRadius'])
  })
  it('a control breaks its join; a radius takes no keys; a size only Alt', () => {
    expect(keys('seg.2.c1', { snap: true, segment: 2 })).toEqual(['angle', 'free', 'breakJoin'])
    expect(keys('seg.1.radius')).toEqual([])
    const rect: ShapeItem<number> = {
      kind: 'rectangle',
      op: 'add',
      center: [0, 0],
      length: 40,
      width: 20,
      cornerRadius: 0,
    }
    const size = itemHandles(rect).find((h) => h.id === 'length')!
    expect(handleKeys(rect, size, { snap: true, segment: null })).toEqual(['free'])
  })
})

describe('closing line (DF493)', () => {
  const square: ShapeItem<number> = {
    kind: 'path',
    op: 'add',
    start: [0, 0],
    closed: true,
    segments: [
      { kind: 'line', to: [10, 0] },
      { kind: 'line', to: [10, 10] },
      { kind: 'line', to: [0, 10] },
    ],
    fillets: [
      { vertex: 0, radius: 1 },
      { vertex: 2, radius: 1 },
      { vertex: 3, radius: 1 },
    ],
  }
  it('is the last end back to the start of a closed path with an outline', () => {
    expect(closingLine(square)).toEqual([
      [0, 10],
      [0, 0],
    ])
    expect(closingLine({ ...square, closed: false } as ShapeItem<number>)).toBeUndefined()
    // one line closed back on itself has no outline yet
    const one = { ...square, segments: [{ kind: 'line', to: [10, 0] }] } as ShapeItem<number>
    expect(closingLine(one)).toBeUndefined()
  })
  it('the open chain keeps the inner fillets and drops those of the closing corners', () => {
    const els = openChain(square, 0)!
    // three lines and the fillet at vertex 2; vertices 0 and 3 belong to the closing line
    expect(els.map((e) => e.kind)).toEqual(['line', 'line', 'arc', 'line'])
    expect(els[0]!.a).toEqual([0, 0])
    expect(els.at(-1)!.b).toEqual([0, 10])
  })
})

describe('a smoothed arc on the canvas (DF504)', () => {
  // a quarter arc R 20 from (0, 0) to (20, 20), counter-clockwise (bulging right, below the chord)
  const arcPath = (smooth?: number): Item => ({
    kind: 'path',
    op: 'add',
    start: [0, 0],
    segments: [
      { kind: 'arc', to: [20, 20], radius: 20, cw: false, ...(smooth ? { smooth } : {}) },
      { kind: 'line', to: [0, 20] },
    ],
    closed: true,
  })
  it('the radius handle is drawn on the smoothed curve’s middle; the drag keeps the circular one', () => {
    const plain = itemHandles(arcPath()).find((h) => h.id === 'seg.0.radius')!
    expect(plain.shown).toBeUndefined()
    const h = itemHandles(arcPath(0.5)).find((x) => x.id === 'seg.0.radius')!
    expect(h.at).toEqual(plain.at)
    expect(h.shown).toBeDefined()
    // on the resolved curve
    const els = segmentElements(arcPath(0.5) as Extract<Item, { kind: 'path' }>)[0]!
    const onCurve = els.some(
      (e) =>
        e.kind === 'arc' &&
        Math.abs(
          Math.hypot(h.shown![0] - e.centre[0], h.shown![1] - e.centre[1]) -
            Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1]),
        ) < 1e-6,
    )
    expect(onCurve).toBe(true)
    // the curve's middle is not the circle's
    expect(Math.hypot(h.shown![0] - h.at[0], h.shown![1] - h.at[1])).toBeGreaterThan(0.1)
  })
  it('its middle arc is min R: the centre lines run to that centre', () => {
    const item = arcPath(0.5) as Extract<Item, { kind: 'path' }>
    const g = arcGeometry([0, 0], [20, 20], 20, false, false)!
    const mid = smoothArcMiddle(segmentElements(item)[0]!, g)!
    const theta = Math.PI / 2
    expect(mid.radius).toBeCloseTo(smoothArcRadius(theta, 0.5, 20 * Math.tan(theta / 2)), 3)
    expect(mid.radius).toBeLessThan(20)
    expect(Math.hypot(mid.at[0] - mid.centre[0], mid.at[1] - mid.centre[1])).toBeCloseTo(
      mid.radius,
      9,
    )
  })
})

describe('add a fillet on the canvas (DF506)', () => {
  // a closed 40 × 20 rectangle as a path: four square corners
  const box: Item = {
    kind: 'path',
    op: 'add',
    start: [0, 0],
    closed: true,
    segments: [
      { kind: 'line', to: [40, 0] },
      { kind: 'line', to: [40, 20] },
      { kind: 'line', to: [0, 20] },
    ],
  }
  it('a square corner: the bisector inside it and √2 − 1 of midpoint per mm of radius', () => {
    const g = cornerGeometry(box as Extract<Item, { kind: 'path' }>, 1)!
    expect(g.corner).toEqual([40, 0])
    expect(g.dir[0]).toBeCloseTo(-Math.SQRT1_2, 9)
    expect(g.dir[1]).toBeCloseTo(Math.SQRT1_2, 9)
    expect(g.perRadius).toBeCloseTo(Math.SQRT2 - 1, 9)
    // the closing line's corner at the start too
    expect(cornerGeometry(box as Extract<Item, { kind: 'path' }>, 0)!.dir[0]).toBeCloseTo(
      Math.SQRT1_2,
      9,
    )
  })
  it('a drag from the corner rounds it from 0: the fillet is appended', () => {
    const h = addFilletHandle(box, 1)!
    expect(h).toMatchObject({ id: 'fillet.1', at: [40, 0], paths: [['fillets', 0, 'radius']] })
    // 2 mm in along the bisector: R 2 / (√2 − 1)
    const p: [number, number] = [40 - Math.SQRT2, Math.SQRT2]
    const moved = dragHandle(box, h.id, p, { filletMax: 100 })
    expect(moved.kind === 'path' && moved.fillets).toEqual([
      { vertex: 1, radius: expect.closeTo(2 / (Math.SQRT2 - 1), 9) },
    ])
    // clamped at the corner's largest
    const far = dragHandle(box, h.id, [20, 20], { filletMax: 5 })
    expect(far.kind === 'path' && far.fillets?.[0]?.radius).toBe(5)
  })
  it('no "add fillet" where a fillet is, or at an open path’s end', () => {
    expect(
      addFilletHandle({ ...box, fillets: [{ vertex: 1, radius: 2 }] } as Item, 1),
    ).toBeUndefined()
    expect(addFilletHandle(path, 2)).toBeUndefined()
    expect(addFilletHandle(path, 0)).toBeUndefined()
  })
})
