// The Shape Editor's Curve handles on the canvas (shape curves DF456): control points as circles
// with tangent lines for the selected segment, their hover chip, a press selecting their segment,
// a drag at a smooth vertex turning the opposite control and Ctrl/Cmd breaking it.
// Doc: docs/modes/shape-curves.md#shape-editor, docs/conventions/ui.md#shape-editor
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ShapeItem } from '../../../core/design/shape.dto'
import { renderUi } from '../test/render'
import { fitView, toScreen } from './flat-view'
import { ShapeView, type ShapeDragEvent, type ShapeViewProps } from './ShapeView'

type Item = ShapeItem<number>
const view = fitView({ min: [0, 0], max: [100, 50] }, 800, 600)

/** A closed path: two Curves meeting smoothly at (40, 20), then a line back. */
const path: Item = {
  kind: 'path',
  op: 'add',
  start: [10, 10],
  closed: true,
  segments: [
    { kind: 'bezier', c1: [20, 0], c2: [30, 20], to: [40, 20] },
    { kind: 'bezier', c1: [50, 20], c2: [60, 40], to: [40, 40] },
    { kind: 'line', to: [10, 40] },
  ],
}

function setup(over: Partial<ShapeViewProps> = {}) {
  const onDrag = vi.fn<(e: ShapeDragEvent) => void>()
  const props: ShapeViewProps = {
    name: 'Shape 1',
    face: 'Top face',
    drawing: { loops: [], bounds: undefined },
    items: [path],
    selected: 0,
    segment: 0,
    showItems: false,
    onShowItems: () => {},
    isLocked: () => false,
    bad: null,
    units: 'mm',
    onDrag,
    summary: 'Shape 1.',
    context: {
      placement: { cos: 1, sin: 0, mirror: false, offset: [0, 0] },
      stock: { length: 100, width: 50 },
      axes: ['x', 'y'],
    },
    snap: { grid: 10, on: false, onToggle: () => {} },
    ...over,
  }
  const r = renderUi(<ShapeView {...props} />)
  const root = r.container.firstElementChild as HTMLElement
  return { ...r, root, onDrag, props }
}

const handle = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-handle="${id}"]`)

describe('Curve control handles (DF456)', () => {
  it('shows the selected Curve’s control points and its neighbour’s, with tangent lines', () => {
    const { container } = setup()
    expect(handle(container, 'seg.0.c1')).toHaveAttribute('data-kind', 'control')
    expect(handle(container, 'seg.0.c2')).not.toBeNull()
    expect(handle(container, 'seg.1.c1')).not.toBeNull()
    expect(handle(container, 'seg.1.c2')).toBeNull()
    expect(handle(container, 'seg.0.c1')!.querySelector('circle')).not.toBeNull()
    expect(handle(container, 'seg.0.c1')).toHaveAccessibleName(
      'Segment 1 control point 1, X 20.00, Y 0.00',
    )
    const d = screen.getByTestId('shape-tangents').getAttribute('d')!
    expect(d.match(/M/g)).toHaveLength(3)
  })

  it('shows none without a selected segment', () => {
    const { container } = setup({ segment: null })
    expect(handle(container, 'seg.0.c1')).toBeNull()
    expect(screen.queryByTestId('shape-tangents')).toBeNull()
  })

  it('hovering a control point reads its coordinates; a press selects its segment', () => {
    const onSelectSegment = vi.fn()
    const { container, root } = setup({ onSelectSegment })
    fireEvent.pointerOver(handle(container, 'seg.1.c1')!)
    expect(screen.getByTestId('shape-value-chip')).toHaveTextContent('X 50.00 Y 20.00')
    fireEvent.pointerDown(handle(container, 'seg.1.c1')!, { button: 0, pointerId: 1 })
    fireEvent.pointerUp(root, { pointerId: 1 })
    expect(onSelectSegment).toHaveBeenLastCalledWith(1)
  })

  it('a drag at the smooth vertex turns the opposite control; Ctrl/Cmd breaks the join', () => {
    for (const ctrlKey of [false, true]) {
      const { container, root, onDrag, unmount } = setup()
      const from = toScreen(view, [30, 20])
      const to = toScreen(view, [30, 10])
      fireEvent.pointerDown(handle(container, 'seg.0.c2')!, {
        button: 0,
        pointerId: 1,
        clientX: from[0],
        clientY: from[1],
      })
      fireEvent.pointerMove(root, { pointerId: 1, clientX: to[0], clientY: to[1], ctrlKey })
      fireEvent.pointerUp(root, { pointerId: 1 })
      const move = onDrag.mock.calls.map((c) => c[0]).find((e) => e.phase === 'move')!
      const segs = move.item.kind === 'path' ? move.item.segments : []
      const c2 = segs[0]!.kind === 'bezier' ? segs[0]!.c2 : undefined
      const c1 = segs[1]!.kind === 'bezier' ? segs[1]!.c1 : undefined
      expect(c2![0]).toBeCloseTo(30, 6)
      expect(c2![1]).toBeCloseTo(10, 6)
      if (ctrlKey) expect(c1).toEqual([50, 20])
      else {
        // on the line from the dragged control through the vertex, 10 mm from it
        const len = Math.hypot(10, 10)
        expect(c1![0]).toBeCloseTo(40 + (10 / len) * 10, 6)
        expect(c1![1]).toBeCloseTo(20 + (10 / len) * 10, 6)
      }
      unmount()
    }
  })
})
