import { describe, expect, it } from 'vitest'
import type { ShapeItem } from '../../../core/design/shape.dto'
import { line } from '../../../core/geometry/2d/model'
import {
  penClose,
  penClosesAt,
  penCornersAt,
  penNewPath,
  penOp,
  penPlace,
  penReadout,
  penSegment,
  penTarget,
  type PenPath,
} from './pen-tool'

const rect: ShapeItem<number> = {
  kind: 'rectangle',
  op: 'add',
  center: [0, 0],
  length: 40,
  width: 20,
  cornerRadius: 0,
}
const path = (segments: PenPath['segments'], closed = false): PenPath => ({
  kind: 'path',
  op: 'add',
  start: [0, 0],
  segments,
  closed,
})

describe('pen target (DF498)', () => {
  it('draws on the selected empty or open path, else a new one (closed beside other items)', () => {
    expect(penTarget([path([])], 0)).toEqual({ kind: 'path', index: 0 })
    expect(penTarget([path([{ kind: 'line', to: [10, 0] }])], 0)).toEqual({
      kind: 'path',
      index: 0,
    })
    const closed = path(
      [
        { kind: 'line', to: [10, 0] },
        { kind: 'line', to: [10, 10] },
      ],
      true,
    )
    expect(penTarget([closed], 0)).toEqual({ kind: 'new', closed: true })
    expect(penTarget([rect], 0)).toEqual({ kind: 'new', closed: true })
    expect(penTarget([], null)).toEqual({ kind: 'new', closed: false })
  })
})

describe('pen placement (DF498)', () => {
  it('the first click moves the start of an empty path and opens it when alone', () => {
    const first = { first: true, open: true }
    const r = penPlace({ ...path([]), closed: true }, [5, 5], null, null, first)
    expect(r.path).toMatchObject({ start: [5, 5], segments: [], closed: false })
    expect(r.handle).toBeNull()
    const kept = penPlace({ ...path([]), closed: true }, [5, 5], null, null, {
      first: true,
      open: false,
    })
    expect(kept.path.closed).toBe(true)
  })

  it('a click places a Line; a drag places a Curve with a smooth point', () => {
    const next = { first: false, open: true }
    const a = penPlace(path([]), [0, 0], null, null, { first: true, open: true })
    const b = penPlace(a.path, [10, 0], null, a.handle, next)
    expect(b.path.segments).toEqual([{ kind: 'line', to: [10, 0] }])
    // a drag at (20, 0) towards (25, 5): the incoming control mirrors the pull
    const c = penPlace(b.path, [20, 0], [25, 5], b.handle, next)
    expect(c.path.segments[1]).toMatchObject({ kind: 'bezier', c2: [15, -5], to: [20, 0] })
    expect(c.handle).toEqual([25, 5])
    // the next click leaves along the smooth point's control
    const d = penPlace(c.path, [30, 10], null, c.handle, next)
    expect(d.path.segments[2]).toMatchObject({ kind: 'bezier', c1: [25, 5], to: [30, 10] })
    expect(d.handle).toBeNull()
  })

  it('a Curve after a corner starts a third of the way to its second control', () => {
    const s = penSegment([0, 0], [30, 0], [30, 9], null)
    expect(s).toEqual({ kind: 'bezier', c1: [10, -3], c2: [30, -9], to: [30, 0] })
  })
})

describe('pen closing (DF498)', () => {
  const two = path([
    { kind: 'line', to: [10, 0] },
    { kind: 'line', to: [10, 10] },
  ])
  it('closes on the start from the second segment (the first with a curve)', () => {
    expect(penClosesAt(two, 3, false)).toBe(true)
    expect(penClosesAt(two, 9, false)).toBe(false)
    expect(penClosesAt(path([{ kind: 'line', to: [10, 0] }]), 0, false)).toBe(false)
    expect(penClosesAt(path([{ kind: 'line', to: [10, 0] }]), 0, true)).toBe(true)
  })
  it('a click closes with the implied line; a drag adds a Curve back to the start', () => {
    expect(penClose(two, null, null)).toEqual({ ...two, closed: true })
    const curved = penClose(two, [-5, 5], null)
    expect(curved.closed).toBe(true)
    expect(curved.segments[2]).toMatchObject({ kind: 'bezier', c2: [5, -5], to: [0, 0] })
  })
})

describe('pen corner (DF505)', () => {
  it('a press on the last point acts on its control only while it has one', () => {
    expect(penCornersAt([5, 5], 3)).toBe(true)
    expect(penCornersAt([5, 5], 9)).toBe(false)
    expect(penCornersAt(null, 0)).toBe(false)
  })

  it('without the control the next click is a Line and the close the implied line', () => {
    const p = path([
      { kind: 'line', to: [10, 0] },
      { kind: 'bezier', c1: [12, 0], c2: [20, 2], to: [20, 10] },
    ])
    expect(penSegment([20, 10], [0, 10], null, null)).toEqual({ kind: 'line', to: [0, 10] })
    expect(penClose(p, null, null).segments).toHaveLength(2)
  })
})

describe('pen op (DF501)', () => {
  const square = (a: number, b: number) => ({
    elements: [
      line([a, a], [b, a]),
      line([b, a], [b, b]),
      line([b, b], [a, b]),
      line([a, b], [a, a]),
    ],
  })
  const tri = (pts: [number, number][]): PenPath => ({
    kind: 'path',
    op: 'add',
    start: pts[0]!,
    segments: pts.slice(1).map((to) => ({ kind: 'line' as const, to })),
    closed: true,
  })
  it('Subtract while the whole path lies in the material, else Add', () => {
    const material = [square(0, 100)]
    expect(
      penOp(
        tri([
          [10, 10],
          [50, 10],
          [50, 50],
        ]),
        material,
      ),
    ).toBe('subtract')
    expect(
      penOp(
        tri([
          [10, 10],
          [150, 10],
          [50, 50],
        ]),
        material,
      ),
    ).toBe('add')
    expect(penOp(tri([[10, 10]]), [])).toBe('add')
  })
  it('a path inside a hole of the material is not in it (even-odd)', () => {
    const material = [square(0, 100), square(20, 80)]
    expect(
      penOp(
        tri([
          [30, 30],
          [60, 30],
          [60, 60],
        ]),
        material,
      ),
    ).toBe('add')
    expect(
      penOp(
        tri([
          [5, 5],
          [15, 5],
          [15, 15],
        ]),
        material,
      ),
    ).toBe('subtract')
  })
  it('a closing line that leaves a concave material makes it Add', () => {
    // an L: the square 0..100 less its top-right quarter
    const L = {
      elements: [
        line([0, 0], [100, 0]),
        line([100, 0], [100, 50]),
        line([100, 50], [50, 50]),
        line([50, 50], [50, 100]),
        line([50, 100], [0, 100]),
        line([0, 100], [0, 0]),
      ],
    }
    expect(
      penOp(
        tri([
          [90, 10],
          [90, 40],
          [40, 90],
        ]),
        [L],
      ),
    ).toBe('add')
  })
})

describe('pen readout (DF498)', () => {
  it('length and angle of the rubber band', () => {
    const r = penReadout([0, 0], [10, 10])
    expect(r.length).toBeCloseTo(Math.SQRT2 * 10)
    expect(r.angle).toBeCloseTo(45)
    expect(penNewPath([1, 2], true)).toEqual({
      kind: 'path',
      op: 'add',
      start: [1, 2],
      segments: [],
      closed: true,
    })
  })
})
