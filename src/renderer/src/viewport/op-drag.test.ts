// Spec: docs/conventions/ui.md#move-and-resize-in-the-view-df1190
import { describe, expect, it } from 'vitest'
import {
  dragOperation,
  insideLoops,
  outlineOf,
  pointOf,
  snapLinesOf,
  type DragOptions,
  type DragShape,
} from './op-drag'

const FREE: DragOptions = {
  held: { x: false, y: false, length: false, width: false },
  lines: [],
  snap: 0,
  step: 0.001,
  min: 1,
}
const held = (h: Partial<DragOptions['held']>): DragOptions => ({
  ...FREE,
  held: { ...FREE.held, ...h },
})
const rect = (more: Partial<DragShape> = {}): DragShape => ({
  kind: 'rectangle',
  at: [50, 30],
  anchor: [0, 0],
  length: 40,
  width: 20,
  cornerRadius: 3,
  rotation: 0,
  ...more,
})
const circle = rect({ kind: 'circle', length: 20, width: 20 })

describe('moving a shape (DF1190)', () => {
  it('takes the nearest grid value for the anchor point', () => {
    const r = dragOperation('move', rect(), [3.4, -2.6], { ...FREE, step: 1 })
    expect(r).toEqual({ shape: rect({ at: [53, 27] }), on: [] })
  })

  it('snaps a side or the centre to a line', () => {
    const lines = [
      { axis: 'u', at: 0 },
      { axis: 'v', at: 25 },
    ] as const
    const r = dragOperation('move', rect(), [-29.5, -5.4], { ...FREE, lines, snap: 1 })
    expect(r.shape.at).toEqual([20, 25])
    expect(r.on).toEqual(lines)
  })

  it('leaves a coordinate a formula gives', () => {
    expect(dragOperation('move', rect(), [5, 6], held({ x: true })).shape.at).toEqual([50, 36])
    expect(dragOperation('move', rect(), [5, 6], held({ x: true, y: true })).shape).toEqual(rect())
  })

  it('moves a named shape, and only that', () => {
    const named = rect({ kind: 'named', length: 0, width: 0 })
    expect(dragOperation('move', named, [1, 2], FREE).shape.at).toEqual([51, 32])
    expect(dragOperation('ne', named, [1, 2], FREE).shape).toEqual(named)
  })
})

describe('resizing a shape (DF1190)', () => {
  it.each([
    [0, 0, [52.5, 28]],
    [-1, -1, [30, 16]],
    [1, 1, [75, 40]],
  ] as const)('keeps the opposite corner, anchor %s %s', (ax, ay, at) => {
    const start = rect({
      anchor: [ax, ay],
      at: [50 + 20 * ax, 30 + 10 * ay],
    })
    const r = dragOperation('se', start, [5, -4], FREE).shape
    expect([r.length, r.width]).toEqual([45, 24])
    expect(r.at).toEqual(at)
    expect(pointOf(r, -1, 1)).toEqual([30, 40])
  })

  it('puts the side on a line, else on the grid', () => {
    const o = { ...FREE, lines: [{ axis: 'u', at: 100 } as const], snap: 1, step: 1 }
    const snapped = dragOperation('e', rect(), [29.4, 0], o)
    expect([snapped.shape.length, snapped.on.length]).toEqual([70, 1])
    expect(dragOperation('e', rect(), [4.4, 9], o).shape).toMatchObject({ length: 44, width: 20 })
  })

  it('follows the sides of a turned rectangle', () => {
    const turned = rect({ rotation: 90 })
    // its right side faces up the face
    const r = dragOperation('e', turned, [0, 5], FREE).shape
    expect(r.length).toBe(45)
    expect(r.at).toEqual([50, 32.5])
    const s = dragOperation('e', rect({ rotation: 30 }), [10, 0], { ...FREE, step: 1 }).shape
    expect(s.length).toBe(49)
    const fixed = pointOf(rect({ rotation: 30 }), -1, 0)
    pointOf(s, -1, 0).forEach((x, i) => expect(x).toBeCloseTo(fixed[i]!, 9))
  })

  it('keeps the centre of a circle, whatever its anchor', () => {
    const r = dragOperation('n', circle, [0, 3], FREE).shape
    expect([r.length, r.width, r.at]).toEqual([26, 26, [50, 30]])
    const low = rect({ ...circle, anchor: [-1, -1], at: [40, 20] })
    const s = dragOperation('w', low, [-3, 0], FREE).shape
    expect([s.length, s.at]).toEqual([26, [37, 17]])
  })

  it('leaves a size a formula gives, and changes the other', () => {
    const r = dragOperation('ne', rect(), [5, 6], held({ length: true })).shape
    expect(r).toMatchObject({ length: 40, width: 26, at: [50, 33] })
    expect(dragOperation('e', circle, [5, 0], held({ length: true })).shape).toEqual(circle)
  })

  it('resizes about the anchor point when a formula holds it', () => {
    const centred = dragOperation('e', rect(), [5, 0], held({ x: true })).shape
    expect(centred).toMatchObject({ length: 50, at: [50, 30] })
    // the anchor on the dragged side: that side stays
    const right = rect({ anchor: [1, 0], at: [70, 30] })
    expect(dragOperation('e', right, [5, 0], held({ x: true })).shape).toEqual(right)
    expect(dragOperation('w', right, [-5, 0], held({ x: true })).shape).toMatchObject({
      length: 45,
      at: [70, 30],
    })
  })

  it('stops at the smallest size', () => {
    const r = dragOperation('e', rect(), [-100, 0], { ...FREE, min: 6 }).shape
    expect(r.length).toBe(6)
    expect(pointOf(r, -1, 0)).toEqual([30, 30])
  })
})

describe('the outline and the lines of a shape', () => {
  it('has rounded corners and turns with it', () => {
    const o = outlineOf(rect())
    expect(Math.max(...o.map((p) => p[0]))).toBeCloseTo(70, 9)
    expect(Math.min(...o.map((p) => p[1]))).toBeCloseTo(20, 9)
    expect(outlineOf(rect({ cornerRadius: 0, rotation: 90 })).map((p) => p[0])).toEqual([
      60, 40, 40, 60,
    ])
    expect(insideLoops([50, 30], [o])).toBe(true)
    expect(insideLoops([30.1, 20.1], [o])).toBe(false)
  })

  it('offers its sides only along the face axes', () => {
    expect(
      snapLinesOf(rect())
        .filter((l) => l.axis === 'u')
        .map((l) => l.at),
    ).toEqual([50, 30, 70])
    expect(snapLinesOf(rect({ rotation: 30 }))).toHaveLength(2)
  })
})
