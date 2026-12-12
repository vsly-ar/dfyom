// Hardening DF618: the Shape Editor's coordinate tool: C turns it on, a hover reads the snapped
// point's X Y in the shape frame, a click pins it (a shape placed with an offset still reads its
// own frame), a click on a pin copies it, Delete removes the selected pin (never an item), Clear
// pins, Escape ends it before leaving the editor; Measure and Coordinates exclude each other.
// Doc: docs/conventions/ui.md#coordinates-df616df619
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderUi } from '../test/render'
import { NO_PINS, pinsReducer, type PinState } from './coordinate-pins'
import { fitView, toScreen } from './flat-view'
import { ShapeView, type ShapeViewProps } from './ShapeView'

// jsdom has no layout: the view fits the 100 × 50 stock in the default 800 × 600 px
const view = fitView({ min: [0, 0], max: [100, 50] }, 800, 600)
const writeText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
})

function setup(over: Partial<ShapeViewProps> = {}) {
  const onExit = vi.fn()
  const onDelete = vi.fn()
  const props: ShapeViewProps = {
    name: 'Shape 1',
    face: 'Top face',
    drawing: { loops: [], bounds: undefined },
    items: [],
    selected: null,
    segment: null,
    showItems: false,
    onShowItems: () => {},
    isLocked: () => false,
    bad: null,
    units: 'mm',
    onDrag: () => {},
    onExit,
    onDelete,
    summary: 'Shape 1.',
    context: {
      placement: { cos: 1, sin: 0, mirror: false, offset: [0, 0] },
      stock: { length: 100, width: 50 },
      axes: ['x', 'y'],
    },
    snap: { grid: 1, on: true, onToggle: () => {} },
    ...over,
  }
  const r = renderUi(<ShapeView {...props} />)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  return { ...r, onExit, onDelete, root: r.container.firstElementChild! }
}

/** A click on the coordinate catcher at screen point `p` (+ an offset in px). */
function clickAt(p: readonly [number, number], dx = 0, dy = 0) {
  const catcher = screen.getByTestId('coord-catcher')
  const at = { clientX: p[0] + dx, clientY: p[1] + dy, button: 0, pointerId: 1 }
  fireEvent.pointerDown(catcher, at)
  fireEvent.pointerUp(catcher, at)
}

describe('coordinate pins (pure)', () => {
  it('adds and selects, removes the selected, clears', () => {
    let s: PinState<number> = NO_PINS
    s = pinsReducer(s, { kind: 'add', at: 1 })
    s = pinsReducer(s, { kind: 'add', at: 2 })
    expect(s.selected).toBe(2)
    s = pinsReducer(s, { kind: 'select', id: 1 })
    s = pinsReducer(s, { kind: 'remove' })
    expect(s.pins.map((p) => p.at)).toEqual([2])
    expect(s.selected).toBeNull()
    expect(pinsReducer(s, { kind: 'remove' })).toBe(s)
    expect(pinsReducer(s, { kind: 'select', id: 9 })).toBe(s)
    s = pinsReducer(s, { kind: 'clear' })
    expect(s.pins).toEqual([])
    // ids are never reused
    expect(pinsReducer(s, { kind: 'add', at: 3 }).pins[0]!.id).toBe(3)
  })
})

describe('Shape Editor coordinates (DF618)', () => {
  it('C starts it; a hover reads the snapped point, a click pins it, a click on a pin copies', async () => {
    const { root, user } = setup()
    fireEvent.keyDown(root, { key: 'c' })
    expect(screen.getByRole('button', { name: /Coordinates/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByTestId('coord-banner')).toHaveTextContent('Click to pin a point')
    // 3 px off the stock's back-right corner: snapped, read in X Y
    const c = toScreen(view, [100, 50])
    fireEvent.pointerMove(screen.getByTestId('coord-catcher'), {
      clientX: c[0] - 3,
      clientY: c[1] + 2,
    })
    expect(screen.getByTestId('snap-glyph')).toHaveAttribute('data-kind', 'corner')
    expect(screen.getByTestId('coord-readout')).toHaveTextContent('Shape · mmX 100.000 Y 50.000')
    clickAt(c, -3, 2)
    clickAt(toScreen(view, [0, 0]), 2, -2)
    expect(screen.getAllByTestId('coord-pin')).toHaveLength(2)
    expect(screen.getByTestId('coord-banner')).toHaveTextContent('2 pins')
    await user.click(screen.getByRole('button', { name: /^Pin, Shape X 100\.000 Y 50\.000/ }))
    expect(writeText).toHaveBeenCalledWith('X 100.000 Y 50.000')
    await waitFor(() =>
      expect(screen.getByTestId('coord-note')).toHaveTextContent('Copied X 100.000 Y 50.000'),
    )
    // Delete removes the selected pin, never the selected item
    fireEvent.keyDown(root, { key: 'Delete' })
    expect(screen.getAllByTestId('coord-pin')).toHaveLength(1)
    // Clear pins
    await user.click(screen.getByRole('button', { name: 'Clear pins' }))
    expect(screen.queryAllByTestId('coord-pin')).toHaveLength(0)
  })

  it('reads the shape frame on a placed shape: the placement offset is not in the reading', () => {
    setup({
      context: {
        placement: { cos: 1, sin: 0, mirror: false, offset: [20, 10] },
        stock: { length: 100, width: 50 },
        axes: ['x', 'y'],
      },
    })
    fireEvent.click(screen.getByRole('button', { name: /Coordinates/ }))
    // the stock's front-left corner (face frame 0, 0) is at shape X −20, Y −10
    clickAt(toScreen(view, [0, 0]), 2, -2)
    expect(screen.getByTestId('coord-pin')).toHaveTextContent('X −20.000 Y −10.000')
  })

  it('Delete with the tool on never removes an item; Escape ends it, then leaves; Measure swaps', () => {
    const { root, onExit, onDelete } = setup()
    fireEvent.keyDown(root, { key: 'c' })
    fireEvent.keyDown(root, { key: 'Delete' })
    expect(onDelete).not.toHaveBeenCalled()
    // Measure turns it off
    fireEvent.keyDown(root, { key: 'd' })
    expect(screen.queryByTestId('coord-catcher')).toBeNull()
    expect(screen.getByTestId('measure-catcher')).toBeInTheDocument()
    fireEvent.keyDown(root, { key: 'c' })
    expect(screen.queryByTestId('measure-catcher')).toBeNull()
    fireEvent.keyDown(root, { key: 'Escape' })
    expect(screen.queryByTestId('coord-catcher')).toBeNull()
    expect(onExit).not.toHaveBeenCalled()
    fireEvent.keyDown(root, { key: 'Escape' })
    expect(onExit).toHaveBeenCalledOnce()
  })
})
