// Stock and part PF2: the part frame's viewport drag – a move keeps the size and snaps the frame's
// edges and centre to the stock's (centred = it follows the stock), a resize moves only the
// grabbed sides, each snapped to the stock's edges and centre lines, else rounded to the grid;
// sides never cross.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2
import { describe, expect, it } from 'vitest'
import { dragFrame, MIN_FRAME_MM } from './frame-drag'

const start = { x: 10, y: 5, length: 80, width: 50 }
const drag = (grip: Parameters<typeof dragFrame>[0], dx: number, dy: number, snap = 2, step = 1) =>
  dragFrame(grip, start, dx, dy, 100, 60, snap, step)

describe('part frame drag', () => {
  it('moves the frame by the grid, its size kept', () => {
    expect(drag('move', 3.4, -2.6)).toEqual({
      x: 13,
      y: 2,
      length: 80,
      width: 50,
      centred: false,
    })
  })

  it('snaps a move to the stock edges and to the centre (then it is centred)', () => {
    // the left edge within 2 mm of the stock's
    expect(drag('move', -9, 0)).toMatchObject({ x: 0, y: 5, centred: false })
    // the right edge onto the stock's (x + 80 = 100)
    expect(drag('move', 11.5, 0)).toMatchObject({ x: 20 })
    // back to the middle from off-centre: centred on both axes
    const off = dragFrame('move', { x: 3, y: 2, length: 80, width: 50 }, 6.5, 3.2, 100, 60, 2, 1)
    expect(off).toEqual({ x: 10, y: 5, length: 80, width: 50, centred: true })
  })

  it('resizes from a side or a corner, snapping the side to the stock lines', () => {
    expect(drag('e', 4.3, 0)).toEqual({ x: 10, y: 5, length: 84, width: 50, centred: false })
    // the back side within 2 mm of the stock's back edge (y = 60)
    expect(drag('n', 0, 4.5)).toMatchObject({ y: 5, width: 55 })
    expect(drag('n', 0, 3.5)).toMatchObject({ width: 55 })
    // the front-left corner onto the stock's corner
    expect(drag('sw', -9.5, -4)).toEqual({ x: 0, y: 0, length: 90, width: 55, centred: false })
    // the left side onto the stock's centre line (x = 50)
    expect(drag('w', 39, 0)).toMatchObject({ x: 50, length: 40 })
  })

  it('never lets the sides cross', () => {
    const r = drag('e', -200, 0)
    expect(r.length).toBe(MIN_FRAME_MM)
    expect(r.x).toBe(10)
  })

  it('with no snap and a fine step follows the pointer', () => {
    expect(drag('move', 0.1234, 0, 0, 1e-3)).toMatchObject({ x: 10.123 })
  })

  it("PF5: snaps a move and a side to a neighbour's edges", () => {
    const lines = { xs: [55, 95], ys: [10, 50] }
    const start = { x: 5, y: 10, length: 40, width: 40 }
    // the right side (45 + 8.6 = 53.6) onto the neighbour's left edge (55)
    expect(dragFrame('move', start, 8.6, 0, 200, 60, 2, 1, lines)).toMatchObject({ x: 15 })
    // the left side onto the neighbour's right edge (95)
    expect(dragFrame('move', start, 89, 0, 200, 60, 2, 1, lines)).toMatchObject({ x: 95 })
    // a resized side onto it
    expect(dragFrame('e', start, 8.6, 0, 200, 60, 2, 1, lines)).toMatchObject({ length: 50 })
  })
})
