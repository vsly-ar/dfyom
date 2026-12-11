// Curve handle maths (shape curves DF456): control handles and which show, smooth/corner joins
// (SCQ2, 0.1°), control drags that keep a smooth join, Ctrl/Cmd and "Make corner" breaking it,
// vertex drags carrying their control points, "Make smooth".
// Doc: docs/modes/shape-curves.md#shape-editor
import { describe, expect, it } from 'vitest'
import type { ShapeItem } from '../../../core/design/shape.dto'
import type { Vec2 } from '../../../core/geometry/model'
import {
  controlPoints,
  dragControl,
  dragControlHandle,
  joinAt,
  joinState,
  makeSmooth,
  shownControlIds,
  tangentLines,
} from './bezier-handles'
import { clearCornerMark, markCorner } from './corner-marks'
import { dragHandle, itemHandles, shownHandles } from './shape-handles'

type PathItem = Extract<ShapeItem<number>, { kind: 'path' }>
type Seg = PathItem['segments'][number]

const path = (segments: Seg[], closed = false, start: [number, number] = [0, 0]): PathItem => ({
  kind: 'path',
  op: 'add',
  start,
  segments,
  closed,
})
const line = (x: number, y: number): Seg => ({ kind: 'line', to: [x, y] })
const curve = (c1: [number, number], c2: [number, number], to: [number, number]): Seg => ({
  kind: 'bezier',
  c1,
  c2,
  to,
})
const angle = (a: Vec2, b: Vec2) =>
  Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) * (180 / Math.PI)
const dir = (from: Vec2, to: Vec2): Vec2 => {
  const l = Math.hypot(to[0] - from[0], to[1] - from[1])
  return [(to[0] - from[0]) / l, (to[1] - from[1]) / l]
}
const seg = (p: PathItem, k: number) => p.segments[k] as Extract<Seg, { kind: 'bezier' }>

/** Two Curves meeting smoothly at (10, 0): c2 of the first and c1 of the second on the x axis. */
const twoCurves = () => path([curve([0, 5], [6, 0], [10, 0]), curve([14, 0], [20, 5], [20, 10])])

describe('control handles', () => {
  it('lists a Curve’s two control points with their vertices and handle ids', () => {
    const p = path([line(10, 0), curve([12, 3], [18, 3], [20, 0])])
    expect(controlPoints(p)).toEqual([
      { id: 'seg.1.c1', segment: 1, which: 'c1', at: [12, 3], vertex: [10, 0] },
      { id: 'seg.1.c2', segment: 1, which: 'c2', at: [18, 3], vertex: [20, 0] },
    ])
    const h = itemHandles(p).filter((x) => x.kind === 'control')
    expect(h.map((x) => x.id)).toEqual(['seg.1.c1', 'seg.1.c2'])
    expect(h[0]!.paths).toEqual([
      ['segments', 1, 'c1', 0],
      ['segments', 1, 'c1', 1],
    ])
  })

  it('shows the selected Curve’s controls and its neighbours’ at its ends only', () => {
    const p = path([curve([0, 5], [5, 5], [10, 0]), line(20, 0), curve([22, 3], [28, 3], [30, 0])])
    expect([...shownControlIds(p, null)]).toEqual([])
    expect([...shownControlIds(p, 0)].sort()).toEqual(['seg.0.c1', 'seg.0.c2'])
    // a line between two Curves: their controls at its ends
    expect([...shownControlIds(p, 1)].sort()).toEqual(['seg.0.c2', 'seg.2.c1'])
    const shown = shownHandles(p, itemHandles(p), 2).filter((h) => h.kind === 'control')
    expect(shown.map((h) => h.id)).toEqual(['seg.2.c1', 'seg.2.c2'])
    // the points stay
    expect(shownHandles(p, itemHandles(p), null).some((h) => h.id === 'seg.2.to')).toBe(true)
    expect(tangentLines(p, shownControlIds(p, 2))).toEqual([
      [
        [22, 3],
        [20, 0],
      ],
      [
        [28, 3],
        [30, 0],
      ],
    ])
  })

  it('wraps across the start of a closed path that ends on it', () => {
    const p = path(
      [curve([3, -3], [7, -3], [10, 0]), line(10, 10), curve([5, 12], [-2, 4], [0, 0])],
      true,
    )
    expect([...shownControlIds(p, 0)].sort()).toEqual(['seg.0.c1', 'seg.0.c2', 'seg.2.c2'])
  })
})

describe('smooth and corner points (SCQ2)', () => {
  it('reads a join smooth within 0.1°, else a corner; none without a Curve', () => {
    expect(joinState(twoCurves(), 0)).toBe('smooth')
    const bent = path([curve([0, 5], [6, 0], [10, 0]), curve([14, 0.02], [20, 5], [20, 10])])
    // atan(0.02 / 4) ≈ 0.29°
    expect(joinState(bent, 0)).toBe('corner')
    const nearly = path([curve([0, 5], [6, 0], [10, 0]), curve([14, 0.005], [20, 5], [20, 10])])
    expect(joinState(nearly, 0)).toBe('smooth') // ≈ 0.07°
    expect(joinState(path([line(10, 0), line(20, 0)]), 0)).toBeUndefined()
    // an open end has no join
    expect(joinState(twoCurves(), 1)).toBeUndefined()
    // a Curve leaving a line along it
    expect(joinState(path([line(10, 0), curve([15, 0], [20, 5], [20, 10])]), 0)).toBe('smooth')
  })

  it('reads the closing line as a side of a closed path', () => {
    const p = path([line(10, 0), curve([10, 5], [5, 10], [0, 10])], true)
    // the closing line runs (0, 10) → (0, 0): the Curve arrives going −x, it leaves going −y
    expect(joinAt(p, 1)?.out).toEqual({ kind: 'fixed', dir: [0, -1] })
    expect(joinState(p, 1)).toBe('corner')
  })

  it('a drag at a smooth join turns the opposite Curve’s control, its length kept', () => {
    const p = twoCurves()
    const next = dragControl(p, 0, 'c2', [7, -3])
    expect(seg(next, 0).c2).toEqual([7, -3])
    const c1 = seg(next, 1).c1
    expect(Math.hypot(c1[0] - 10, c1[1])).toBeCloseTo(4, 9)
    expect(angle(dir([7, -3], [10, 0]), dir([10, 0], c1))).toBeLessThan(1e-9)
    expect(joinState(next, 0)).toBe('smooth')
  })

  it('Ctrl/Cmd breaks the join: the opposite side stays', () => {
    const next = dragControlHandle(twoCurves(), 'seg.0.c2', [7, -3], { corner: true })!
    expect(seg(next, 1).c1).toEqual([14, 0])
    expect(joinState(next, 0)).toBe('corner')
    // dragHandle passes Ctrl/Cmd as keepRadius
    const viaHandle = dragHandle(twoCurves(), 'seg.0.c2', [7, -3], { keepRadius: true })
    expect(seg(viaHandle as PathItem, 1).c1).toEqual([14, 0])
  })

  it('next to a line the control slides along the fixed tangent (length only)', () => {
    const p = path([line(10, 0), curve([15, 0], [20, 5], [20, 10])])
    const next = dragControl(p, 1, 'c1', [17, 4])
    expect(seg(next, 1).c1).toEqual([17, 0])
    // never behind the vertex
    expect(seg(dragControl(p, 1, 'c1', [3, 2]), 1).c1).toEqual([10, 0])
  })

  it('a tangent arc after a Curve follows by itself', () => {
    const p = path([curve([0, 5], [6, 0], [10, 0]), { kind: 'tangentArc', to: [15, 5] }])
    expect(joinState(p, 0)).toBe('smooth')
    const next = dragControl(p, 0, 'c2', [7, -3])
    expect(seg(next, 0).c2).toEqual([7, -3])
    expect(next.segments[1]).toEqual(p.segments[1])
  })

  it('a corner join moves one side only', () => {
    const p = path([curve([0, 5], [6, 2], [10, 0]), curve([14, 0], [20, 5], [20, 10])])
    expect(seg(dragControl(p, 0, 'c2', [6, 4]), 1).c1).toEqual([14, 0])
  })

  it('"Make corner" frees the next drag until the vertex is no longer smooth', () => {
    const p = twoCurves()
    markCorner([10, 0])
    const broken = dragControlHandle(p, 'seg.0.c2', [7, -3])!
    expect(seg(broken, 1).c1).toEqual([14, 0])
    // the broken join ends the mark: dragged back collinear it reads smooth again
    dragControlHandle(broken, 'seg.0.c2', [6, 0])
    const again = dragControlHandle(twoCurves(), 'seg.0.c2', [7, -3])!
    expect(seg(again, 1).c1).not.toEqual([14, 0])
    clearCornerMark([10, 0])
  })

  it('Shift turns a control in 15° steps about its vertex', () => {
    const p = path([line(10, 0), curve([15, 3], [20, 5], [20, 10])])
    const next = dragControlHandle(p, 'seg.1.c1', [15, 1.2], { shift: true })!
    const c1 = seg(next, 1).c1
    const a = (Math.atan2(c1[1], c1[0] - 10) * 180) / Math.PI
    expect(a).toBeCloseTo(15, 9)
  })

  it('"Make smooth" aligns two Curves on the bisector, lengths kept; one beside a line on it', () => {
    const p = path([curve([0, 5], [6, -2], [10, 0]), curve([14, -2], [20, 5], [20, 10])])
    expect(joinState(p, 0)).toBe('corner')
    const s = makeSmooth(p, 0)!
    expect(joinState(s, 0)).toBe('smooth')
    expect(Math.hypot(seg(s, 0).c2[0] - 10, seg(s, 0).c2[1])).toBeCloseTo(Math.hypot(4, 2), 9)
    expect(Math.hypot(seg(s, 1).c1[0] - 10, seg(s, 1).c1[1])).toBeCloseTo(Math.hypot(4, 2), 9)
    // symmetric about the x axis: the bisector is +x
    expect(seg(s, 0).c2[1]).toBeCloseTo(0, 9)
    const l = path([line(10, 0), curve([13, 4], [20, 5], [20, 10])])
    expect(seg(makeSmooth(l, 0)!, 1).c1).toEqual([15, 0])
    expect(makeSmooth(path([line(10, 0), line(20, 5)]), 0)).toBeUndefined()
  })
})

describe('a control dragged smooth drops the corner fillet (DF526)', () => {
  // a join smooth within 0.1° (0.04°) that still has a corner, filleted
  const filleted = (): PathItem => ({
    ...path([curve([0, 5], [6, 0], [10, 0]), curve([14, 0.003], [20, 5], [20, 10])]),
    fillets: [{ vertex: 1, radius: 2 }],
  })

  it('a smooth drag drops the fillet with the controls on one line', () => {
    const next = dragControlHandle(filleted(), 'seg.0.c2', [5, -1])!
    expect(next.fillets).toEqual([])
    const a = dir(seg(next, 0).c2, [10, 0])
    const b = dir([10, 0], seg(next, 1).c1)
    expect(angle(a, b)).toBeLessThan(1e-9)
    // the other side's c1 works the same way
    expect(dragControlHandle(filleted(), 'seg.1.c1', [15, 1])!.fillets).toEqual([])
  })

  it('Ctrl/Cmd (corner) and a corner join keep it', () => {
    expect(dragControlHandle(filleted(), 'seg.0.c2', [5, -1], { corner: true })!.fillets).toEqual([
      { vertex: 1, radius: 2 },
    ])
    const corner: PathItem = {
      ...path([curve([0, 5], [6, 2], [10, 0]), curve([14, 0], [20, 5], [20, 10])]),
      fillets: [{ vertex: 1, radius: 2 }],
    }
    expect(dragControlHandle(corner, 'seg.0.c2', [6, 4])!.fillets).toEqual([
      { vertex: 1, radius: 2 },
    ])
  })
})

describe('vertex drags carry their control points', () => {
  it('moves the c2 ending and the c1 starting at the dragged point', () => {
    const p = twoCurves()
    const next = dragHandle(p, 'seg.0.to', [11, 2]) as PathItem
    expect(seg(next, 0).c2).toEqual([7, 2])
    expect(seg(next, 1).c1).toEqual([15, 2])
    expect(seg(next, 0).c1).toEqual([0, 5])
    expect(joinState(next, 0)).toBe('smooth')
    const fromStart = dragHandle(p, 'start', [1, 1]) as PathItem
    expect(seg(fromStart, 0).c1).toEqual([1, 6])
  })
})
