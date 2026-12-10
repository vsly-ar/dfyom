// The Shape Editor's canvas gestures (hardening DF463–DF469, UX report 2026-12-10): an arc's
// radius handle takes no point snaps; hovering a point reads its coordinates; a press on a point
// selects the segment ending there; a click on another item's outline selects it, on empty space
// deselects; Delete in the view removes the selected segment or item; the dimensions overlay.
// Doc: docs/conventions/ui.md#shape-editor, docs/modes/shape-curves.md#3-flexible-arc-editing
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ShapeItem } from '../../../core/design/shape.dto'
import { renderUi } from '../test/render'
import { fitView, toScreen, toShape } from './flat-view'
import { ShapeView, type ShapeDragEvent, type ShapeViewProps } from './ShapeView'

type Item = ShapeItem<number>
// jsdom has no layout: the view fits the 100 × 50 stock in the default 800 × 600 px
const view = fitView({ min: [0, 0], max: [100, 50] }, 800, 600)

/** A closed path: a line, then a CCW half circle bulging right, then a line back. */
const path: Item = {
  kind: 'path',
  op: 'add',
  start: [10, 10],
  closed: true,
  segments: [
    { kind: 'line', to: [40, 10] },
    { kind: 'arc', to: [40, 30], radius: 10, cw: false },
    { kind: 'line', to: [10, 30] },
  ],
}
const circle: Item = { kind: 'circle', op: 'subtract', center: [80, 25], diameter: 10 }

function setup(over: Partial<ShapeViewProps> = {}) {
  const onDrag = vi.fn<(e: ShapeDragEvent) => void>()
  const props: ShapeViewProps = {
    name: 'Shape 1',
    face: 'Top face',
    drawing: { loops: [], bounds: undefined },
    items: [path, circle],
    selected: 0,
    segment: null,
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
    snap: { grid: 10, on: true, onToggle: () => {} },
    ...over,
  }
  const r = renderUi(<ShapeView {...props} />)
  const root = r.container.firstElementChild as HTMLElement
  return { ...r, root, onDrag, props }
}

const handle = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-handle="${id}"]`)!

describe('arc radius handle (DF463)', () => {
  it('takes no grid snap: the radius follows the pointer', () => {
    const { container, root, onDrag } = setup()
    const h = handle(container, 'seg.1.radius')
    const at = toScreen(view, [50, 20])
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: at[0], clientY: at[1] })
    // 2 px off the grid point [60, 20]: a point handle would snap there
    const to = toScreen(view, [60, 20])
    fireEvent.pointerMove(root, { pointerId: 1, clientX: to[0] - 2, clientY: to[1] })
    expect(screen.queryByTestId('snap-glyph')).toBeNull()
    const move = onDrag.mock.calls.map((c) => c[0]).find((e) => e.phase === 'move')!
    const seg = move.item.kind === 'path' ? move.item.segments[1] : undefined
    const sagitta = toShape(view, [to[0] - 2, to[1]])[0] - 40
    expect(seg?.kind === 'arc' && seg.radius).toBeCloseTo((sagitta ** 2 + 100) / (2 * sagitta), 6)
    fireEvent.pointerUp(root, { pointerId: 1 })
  })
})

describe('arc centre (DF464)', () => {
  it('shows the selected arc segment centre as a cross, not a handle', () => {
    const { container, unmount } = setup({ segment: 1 })
    const centre = screen.getByTestId('shape-arc-centre')
    const c = toScreen(view, [40, 20])
    expect(centre.querySelector('path:last-child')!.getAttribute('d')).toBe(
      `M${c[0] - 5} ${c[1]}h10M${c[0]} ${c[1] - 5}v10`,
    )
    expect(container.querySelector('[data-handle="center"]')).toBeNull()
    unmount()
    setup({ segment: 0 })
    expect(screen.queryByTestId('shape-arc-centre')).toBeNull()
  })
})
