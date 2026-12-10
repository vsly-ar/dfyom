// A segment entered by its size (hardening DF472, DF473): sizes read from end points and the end
// points a typed size writes, for lines (absolute and relative angles), arcs and tangent arcs.
// Doc: docs/conventions/ui.md#shape-editor
import { describe, expect, it } from 'vitest'
import type { ShapeSegment } from '../../../../core/design/shape.dto'
import {
  arcBySize,
  lineEnd,
  lineSize,
  segmentGeometry,
  signedDegrees,
  sweepInRange,
} from './segment-size'

const close = (a: readonly number[], b: readonly number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 9))

describe('segment sizes (DF472, DF473)', () => {
  const square = {
    start: [0, 0] as const,
    segments: [
      { kind: 'line', to: [10, 0] },
      { kind: 'line', to: [10, 10] },
      { kind: 'line', to: [0, 10] },
    ] as ShapeSegment<number>[],
  }

  it("reads a line's length and angle, from +X or turned from the segment before", () => {
    const g = segmentGeometry(square)
    expect(lineSize(g, 0, 'absolute')).toEqual({ length: 10, angle: 0 })
    expect(lineSize(g, 1, 'absolute')).toEqual({ length: 10, angle: 90 })
    expect(lineSize(g, 2, 'absolute').angle).toBeCloseTo(180)
    // a left turn of 90° at each corner; the first segment has none before it: from +X
    expect(lineSize(g, 1, 'relative').angle).toBeCloseTo(90)
    expect(lineSize(g, 2, 'relative').angle).toBeCloseTo(90)
    expect(lineSize(g, 0, 'relative').angle).toBeCloseTo(0)
  })

  it('writes the end point of a typed length or angle; the start stays', () => {
    const g = segmentGeometry(square)
    close(lineEnd(g, 1, 25, 90, 'absolute'), [10, 25])
    close(lineEnd(g, 1, 10, 30, 'absolute'), [10 + 10 * Math.cos(Math.PI / 6), 5])
    // turned −90° (right) from segment 1's direction (+X): straight down
    close(lineEnd(g, 1, 10, -90, 'relative'), [10, -10])
  })

  it("reads an arc's centre, sweep and turn; a sweep and a radius write its end", () => {
    // a CCW half circle from (0, 0) to (20, 0), R 10: its centre (10, 0), sweep 180°
    const path = {
      start: [0, 0] as const,
      segments: [{ kind: 'arc', to: [20, 0], radius: 10, cw: false }] as ShapeSegment<number>[],
    }
    const g = segmentGeometry(path)[0]!
    expect(g.circle!.ccw).toBe(true)
    close(g.circle!.centre, [10, 0])
    expect(g.circle!.sweep).toBeCloseTo(Math.PI)
    // a CCW arc from (0, 0) on the left of its start direction (−Y here: centre on +X)
    expect(signedDegrees(g.startDir)).toBeCloseTo(-90)
    // 90° at the same radius: a quarter, to (10, −10); not the large arc
    const quarter = arcBySize(g, 10, Math.PI / 2, true)
    close(quarter.to, [10, -10])
    expect(quarter.large).toBe(false)
    // 270°: the large arc, ending at (10, 10)
    const most = arcBySize(g, 10, (3 * Math.PI) / 2, true)
    close(most.to, [10, 10])
    expect(most.large).toBe(true)
    // R 5 at the same sweep and start direction: half the size
    close(arcBySize(g, 5, Math.PI, true).to, [10, 0])
  })

  it('reads a tangent arc from the segment before it', () => {
    // a line along +X, then a tangent arc turning left to (20, 10): R 10, a quarter
    const path = {
      start: [0, 0] as const,
      segments: [
        { kind: 'line', to: [10, 0] },
        { kind: 'tangentArc', to: [20, 10] },
      ] as ShapeSegment<number>[],
    }
    const g = segmentGeometry(path)[1]!
    expect(g.circle!.radius).toBeCloseTo(10)
    expect(g.circle!.ccw).toBe(true)
    expect(g.circle!.sweep).toBeCloseTo(Math.PI / 2)
    close(arcBySize(g, 10, Math.PI, true).to, [10, 20])
    // straight on: the tangent arc is the line (no circle)
    const straight = segmentGeometry({
      start: [0, 0],
      segments: [
        { kind: 'line', to: [10, 0] },
        { kind: 'tangentArc', to: [20, 0] },
      ],
    })[1]!
    expect(straight.circle).toBeUndefined()
  })

  it('takes a sweep between 0° and 360°, both open', () => {
    expect(sweepInRange(90)).toBe(true)
    expect(sweepInRange(0)).toBe(false)
    expect(sweepInRange(360)).toBe(false)
    expect(sweepInRange(-10)).toBe(false)
  })
  it("takes a Bézier's end directions from its control legs (a zero leg: the next point)", () => {
    const g = segmentGeometry({
      start: [0, 0],
      segments: [
        { kind: 'bezier', c1: [0, 10], c2: [10, 10], to: [10, 0] },
        { kind: 'bezier', c1: [10, 0], c2: [20, 0], to: [20, 10] },
      ],
    })
    expect(g[0]!.startDir).toBeCloseTo(Math.PI / 2)
    expect(g[0]!.endDir).toBeCloseTo(-Math.PI / 2)
    expect(g[0]!.circle).toBeUndefined()
    // c1 on the start: towards c2
    expect(g[1]!.startDir).toBeCloseTo(0)
    expect(g[1]!.endDir).toBeCloseTo(Math.PI / 2)
  })
})
