// The Shape Editor's canvas gestures (hardening DF463–DF469, UX report 2026-12-10): an arc's
// radius handle takes no point snaps; hovering a point reads its coordinates; a press on a point
// selects the segment ending there; a click on another item's outline selects it, on empty space
// deselects; Delete in the view removes the selected segment or item; the dimensions overlay.
// Doc: docs/conventions/ui.md#shape-editor, docs/modes/shape-curves.md#3-flexible-arc-editing
import { fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ShapeItem } from '../../../core/design/shape.dto'
import { renderUi } from '../test/render'
import type { Bounds2 } from '../../../core/geometry/2d/model'
import { fitView, scaleBar, toScreen, toShape } from './flat-view'
import { addFilletCorner } from '../modes/design/ShapeEditorView'
import { addFilletHandle, itemHandles } from './shape-handles'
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

describe('an arc whose centre is off the view (DF528)', () => {
  it('keeps short stubs of its radius lines, no cross', () => {
    const flat: Item = {
      kind: 'path',
      op: 'add',
      start: [10, 10],
      closed: true,
      segments: [
        { kind: 'arc', to: [90, 10], radius: 2000, cw: true },
        { kind: 'line', to: [50, 40] },
      ],
    }
    setup({ items: [flat], segment: 0 })
    const centre = screen.getByTestId('shape-arc-centre')
    expect(centre).toHaveAttribute('data-off-view')
    expect(centre.querySelectorAll('path')).toHaveLength(1)
    const d = centre.querySelector('path')!.getAttribute('d')!
    const a = toScreen(view, [10, 10])
    expect(d.startsWith(`M${a[0]} ${a[1]}L`)).toBe(true)
    expect(d.match(/M/g)).toHaveLength(2)
  })
})

describe('a smoothed arc (DF504)', () => {
  // a quarter arc R 20 from (10, 10) to (30, 30), 50 % smoothed
  const quarter: Item = {
    kind: 'path',
    op: 'add',
    start: [10, 10],
    closed: true,
    segments: [
      { kind: 'arc', to: [30, 30], radius: 20, cw: false, smooth: 0.5 },
      { kind: 'line', to: [10, 30] },
    ],
  }
  it('draws its radius handle on the curve and one radius to its middle arc’s centre', () => {
    const { container } = setup({ items: [quarter], segment: 0 })
    const h = itemHandles(quarter).find((x) => x.id === 'seg.0.radius')!
    const at = toScreen(view, h.shown!)
    expect(handle(container, 'seg.0.radius').getAttribute('transform')).toBe(
      `translate(${at[0]} ${at[1]})`,
    )
    const centre = screen.getByTestId('shape-arc-centre')
    expect(centre).toHaveAttribute('data-smoothed')
    const radii = centre.querySelector('path')!.getAttribute('d')!
    expect(radii.match(/L/g)).toHaveLength(1)
    expect(radii.startsWith(`M${at[0]} ${at[1]}L`)).toBe(true)
  })
})

describe('add a fillet on the canvas (DF506)', () => {
  it('a ghost diamond inside the selected segment’s corner: a click adds, a drag rounds from 0', () => {
    const onFilletAdd = vi.fn()
    const { container, root, onDrag } = setup({
      segment: 2,
      addFillet: { vertex: 3 },
      onFilletAdd,
    })
    const ghost = screen.getByTestId('shape-add-fillet')
    expect(ghost).toHaveAccessibleName('Add fillet')
    // 16 px inside the corner (10, 30), the closing line's: on its bisector, right and down
    const c = toScreen(view, [10, 30])
    const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(ghost.getAttribute('transform')!)!
    expect(Math.hypot(Number(m[1]) - c[0], Number(m[2]) - c[1])).toBeCloseTo(16, 6)
    // a click: the default fillet, through the parent
    fireEvent.pointerDown(ghost, {
      button: 0,
      pointerId: 1,
      clientX: Number(m[1]),
      clientY: Number(m[2]),
    })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: Number(m[1]), clientY: Number(m[2]) })
    expect(onFilletAdd).toHaveBeenCalledWith(3)
    expect(onDrag).not.toHaveBeenCalled()
    // a drag: the radius from 0, the fillet appended
    const g = screen.getByTestId('shape-add-fillet')
    fireEvent.pointerDown(g, {
      button: 0,
      pointerId: 1,
      clientX: Number(m[1]),
      clientY: Number(m[2]),
    })
    fireEvent.pointerMove(root, {
      pointerId: 1,
      clientX: Number(m[1]) + 20,
      clientY: Number(m[2]) + 20,
    })
    const move = onDrag.mock.calls.map((x) => x[0]).find((e) => e.phase === 'move')!
    expect(move.handle).toBe('fillet.3')
    const f = move.item.kind === 'path' ? move.item.fillets?.[0] : undefined
    expect(f?.vertex).toBe(3)
    // the press is the radius 0: 20 px right and down is 20√2 px along the bisector
    const mm = (20 * Math.SQRT2) / view.scale
    expect(f?.radius).toBeCloseTo(mm / (Math.SQRT2 - 1), 3)
    expect(screen.getByTestId('shape-add-fillet')).toHaveAttribute('data-state', 'dragged')
    fireEvent.pointerUp(root, { pointerId: 1 })
    expect(onFilletAdd).toHaveBeenCalledTimes(1)
    void container
  })

  it('the editor offers it on the selected segment’s sharp corner only', () => {
    // segment 2 ends at (10, 30), where the closing line turns down: a right angle
    expect(addFilletCorner(path, 2)).toEqual({ vertex: 3 })
    // the half circle joins both its lines tangentially: no corner at its ends
    expect(addFilletCorner(path, 0)).toBeNull()
    expect(addFilletCorner(path, 1)).toBeNull()
    expect(addFilletCorner(path, null)).toBeNull()
    const filleted = { ...path, fillets: [{ vertex: 3, radius: 1 }] } as Item
    expect(addFilletCorner(filleted, 2)).toBeNull()
  })

  it('a corner beside a Curve offers one too (DF521)', () => {
    const curvy: Item = {
      kind: 'path',
      op: 'add',
      start: [10, 10],
      closed: true,
      segments: [
        { kind: 'line', to: [40, 10] },
        { kind: 'bezier', c1: [50, 15], c2: [50, 25], to: [40, 30] },
        { kind: 'line', to: [10, 30] },
      ],
    }
    expect(addFilletCorner(curvy, 0)).toEqual({ vertex: 1 })
    expect(addFilletHandle(curvy, 1)).toBeDefined()
  })

  it('no ghost without a corner to round', () => {
    setup({ segment: 1, addFillet: null })
    expect(screen.queryByTestId('shape-add-fillet')).toBeNull()
  })
})

describe('release after a drag (DF465)', () => {
  /** The parent's part: the drawing's bounds follow the dragged item, as the live outline does. */
  function Harness() {
    const [item, setItem] = useState<Item>(path)
    const ends = item.kind === 'path' ? [item.start, ...item.segments.map((s) => s.to)] : []
    const bounds: Bounds2 = {
      min: [Math.min(...ends.map((p) => p[0])), Math.min(...ends.map((p) => p[1]))],
      max: [Math.max(...ends.map((p) => p[0])) + 10, Math.max(...ends.map((p) => p[1]))],
    }
    return (
      <ShapeView
        name="Shape 1"
        face={null}
        drawing={{ loops: [], bounds }}
        items={[item]}
        selected={0}
        segment={null}
        showItems={false}
        onShowItems={() => {}}
        isLocked={() => false}
        bad={null}
        units="mm"
        onDrag={(e) => {
          if (e.phase === 'move' || e.phase === 'end') setItem(e.item)
        }}
        summary="Shape 1."
      />
    )
  }

  it('keeps the view where it is on mouse-up, even where the drag left the view', () => {
    const { container } = renderUi(<Harness />)
    const root = container.firstElementChild as HTMLElement
    const start = () => handle(container, 'start').getAttribute('transform')
    const h = handle(container, 'seg.0.to')
    const at = h.getAttribute('transform')!.match(/translate\(([-\d.]+) ([-\d.]+)\)/)!
    const [x, y] = [Number(at[1]), Number(at[2])]
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: x, clientY: y })
    // far right, out of the view (800 px wide)
    fireEvent.pointerMove(root, { pointerId: 1, clientX: x + 600, clientY: y, altKey: true })
    const during = start()
    fireEvent.pointerUp(root, { pointerId: 1 })
    expect(start()).toBe(during)
    // F still fits it all
    fireEvent.keyDown(root, { key: 'f' })
    expect(start()).not.toBe(during)
  })
})

describe('points (DF466, DF467)', () => {
  it('hovering a point reads its coordinates in the value chip', () => {
    const { container } = setup()
    expect(screen.queryByTestId('shape-value-chip')).toBeNull()
    fireEvent.pointerOver(handle(container, 'seg.0.to'))
    const chip = screen.getByTestId('shape-value-chip')
    expect(chip).toHaveTextContent('X 40.00 Y 10.00 R 10.00 mm')
    expect(chip).toHaveAttribute('data-hover', '')
    fireEvent.pointerOut(handle(container, 'seg.0.to'))
    expect(screen.queryByTestId('shape-value-chip')).toBeNull()
  })

  it('a press on a point selects the segment ending there', () => {
    const onSelectSegment = vi.fn()
    const { container, root } = setup({ onSelectSegment })
    for (const [id, k] of [
      ['seg.2.to', 2],
      ['seg.1.radius', 1],
    ] as const) {
      fireEvent.pointerDown(handle(container, id), { button: 0, pointerId: 1 })
      fireEvent.pointerUp(root, { pointerId: 1 })
      expect(onSelectSegment).toHaveBeenLastCalledWith(k)
    }
    // the start point is the Start row's, not a segment's
    onSelectSegment.mockClear()
    fireEvent.pointerDown(handle(container, 'start'), { button: 0, pointerId: 1 })
    expect(onSelectSegment).not.toHaveBeenCalled()
  })
})

describe('canvas selection and Delete (DF468)', () => {
  it("a click on another item's outline selects it; on empty space clears the segment", () => {
    const onSelectItem = vi.fn()
    const onClearSegment = vi.fn()
    const { container, root } = setup({ onSelectItem, onClearSegment, segment: 1 })
    const hit = container.querySelector('[data-item="1"]')!
    fireEvent.pointerDown(hit, { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 10, clientY: 10 })
    expect(onSelectItem).toHaveBeenCalledWith(1)
    expect(onClearSegment).not.toHaveBeenCalled()
    // the selected item has no item target of its own (its segments are)
    expect(container.querySelector('[data-item="0"]')).toBeNull()
    const bg = container.querySelector('rect')!
    fireEvent.pointerDown(bg, { button: 0, pointerId: 1, clientX: 5, clientY: 5 })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 6, clientY: 5 })
    expect(onClearSegment).toHaveBeenCalledOnce()
    // a pan from empty space is not a click
    fireEvent.pointerDown(bg, { button: 0, pointerId: 1, clientX: 5, clientY: 5 })
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 60, clientY: 5 })
    fireEvent.pointerUp(root, { pointerId: 1, clientX: 60, clientY: 5 })
    expect(onClearSegment).toHaveBeenCalledOnce()
  })

  it('Delete or Backspace in the view removes the selection', () => {
    const onDelete = vi.fn()
    const { container, root } = setup({ onDelete, segment: 1 })
    fireEvent.keyDown(root, { key: 'Delete' })
    expect(onDelete).toHaveBeenCalledOnce()
    fireEvent.keyDown(handle(container, 'seg.0.to'), { key: 'Backspace' })
    expect(onDelete).toHaveBeenCalledTimes(2)
    // not while measuring
    fireEvent.keyDown(root, { key: 'd' })
    fireEvent.keyDown(root, { key: 'Delete' })
    expect(onDelete).toHaveBeenCalledTimes(2)
  })
})

describe('dimensions overlay (DF469)', () => {
  const drawing = {
    loops: [],
    bounds: { min: [10, 10] as [number, number], max: [50, 30] as [number, number] },
  }

  it('the toolbar toggle shows the overall width and height outside the outline', () => {
    const onShowDimensions = vi.fn()
    // in its own frame: the view fits the drawing
    const own = { context: null, drawing }
    const fitted = fitView(drawing.bounds, 800, 600)
    const { unmount } = setup({ ...own, showDimensions: false, onShowDimensions })
    const toggle = screen.getByRole('button', { name: 'Dimensions' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByTestId('shape-dimensions')).toBeNull()
    fireEvent.click(toggle)
    expect(onShowDimensions).toHaveBeenCalledWith(true)
    unmount()
    const { container } = setup({ ...own, showDimensions: true, onShowDimensions })
    expect(screen.getByRole('button', { name: 'Dimensions' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByTestId('shape-dimension-x')).toHaveTextContent('40.00 mm')
    expect(screen.getByTestId('shape-dimension-y')).toHaveTextContent('20.00 mm')
    const top = toScreen(fitted, [0, 30])[1]
    const right = toScreen(fitted, [50, 0])[0]
    const x = container.querySelector('[data-axis="x"]')!
    const y = container.querySelector('[data-axis="y"]')!
    expect(x.getAttribute('data-side')).toBe('above')
    expect(y.getAttribute('data-side')).toBe('right')
    // the lines stay off the outline
    const xLine = /^M[-\d.]+ ([-\d.]+)/.exec(x.getAttribute('d')!)!
    expect(Number(xLine[1])).toBeLessThan(top - 10)
    const yLine = /^M([-\d.]+) /.exec(y.getAttribute('d')!)!
    expect(Number(yLine[1])).toBeGreaterThan(right + 10)
    expect(container).toHaveTextContent('Width 40.00 mm, height 20.00 mm.')
  })

  it('has no toggle without the setting', () => {
    setup({ drawing })
    expect(screen.queryByRole('button', { name: 'Dimensions' })).toBeNull()
  })
})

describe('scale bar (DF491)', () => {
  it('shows a 1-2-5 length beside the axes that follows the zoom', () => {
    const { container } = setup()
    const bar = screen.getByTestId('shape-scale-bar')
    // the fitted view: 100 × 50 stock in 800 × 600 px
    const expected = scaleBar(view.scale, 'mm')
    expect(bar).toHaveTextContent(`${expected.value} mm`)
    expect(Number(bar.getAttribute('data-mm'))).toBe(expected.mm)
    expect(bar.querySelector('path')!.getAttribute('d')).toBe(
      `M0 -4V0H${expected.px.toFixed(1)}V-4`,
    )
    // a zoom step in: a shorter length (the bar stays at most 120 px)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    const zoomed = Number(
      container.querySelector('[data-testid="shape-scale-bar"]')!.getAttribute('data-mm'),
    )
    expect(zoomed).toBeLessThanOrEqual(expected.mm)
  })
})

describe('key hints (DF494)', () => {
  it('a hovered point lists its keys under its value; a drag shows only the value', () => {
    const { container, root } = setup({ segment: 0 })
    const h = handle(container, 'seg.0.to')
    fireEvent.pointerEnter(h)
    const keys = screen.getByTestId('shape-handle-keys')
    // jsdom is not macOS: the key names spelled out
    expect(keys).toHaveTextContent('Shift 15°')
    expect(keys).toHaveTextContent('Alt No snap')
    expect(keys).toHaveTextContent('Ctrl Keep R')
    expect(keys).toHaveTextContent('Del Remove')
    const at = toScreen(view, [40, 10])
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: at[0], clientY: at[1] })
    fireEvent.pointerMove(root, { pointerId: 1, clientX: at[0] + 20, clientY: at[1] })
    expect(screen.queryByTestId('shape-handle-keys')).toBeNull()
    fireEvent.pointerUp(root, { pointerId: 1 })
  })

  it('the Snap toggle’s tooltip says what Alt does', async () => {
    const { user } = setup()
    await user.hover(screen.getByRole('button', { name: 'Snap' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Alt while dragging places freely')
  })
})

describe('closing line (DF493)', () => {
  it('marks a selected closed path’s implied closing line apart, dotted', () => {
    const { container } = setup()
    const edge = screen.getByTestId('shape-closing-edge')
    const a = toScreen(view, [10, 30])
    const b = toScreen(view, [10, 10])
    expect(edge.getAttribute('d')).toBe(`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`)
    // the dashed selection outline is the drawn segments only: open, no Z
    const outline = container.querySelector('[data-testid="shape-selected-item"]')!
    expect(outline.getAttribute('d')).not.toMatch(/Z$/)
  })

  it('shows none on an open path, one ending at its start, or another item', () => {
    const open: Item = { ...path, closed: false } as Item
    const { unmount } = setup({ items: [open, circle] })
    expect(screen.queryByTestId('shape-closing-edge')).toBeNull()
    unmount()
    const ends: Item =
      path.kind === 'path'
        ? { ...path, segments: [...path.segments, { kind: 'line', to: [10, 10] }] }
        : path
    const r2 = setup({ items: [ends, circle] })
    expect(screen.queryByTestId('shape-closing-edge')).toBeNull()
    r2.unmount()
    setup({ selected: 1 })
    expect(screen.queryByTestId('shape-closing-edge')).toBeNull()
  })
})

describe('holes (DF490)', () => {
  it('a subtracted hole is cut out of the fill (even-odd) and keeps its own edge', () => {
    // a 40 × 20 region with a Ø 8 hole, as the 2D port resolves a Circle Subtract inside it
    const outer = [
      { kind: 'line' as const, a: [0, 0] as [number, number], b: [40, 0] as [number, number] },
      { kind: 'line' as const, a: [40, 0] as [number, number], b: [40, 20] as [number, number] },
      { kind: 'line' as const, a: [40, 20] as [number, number], b: [0, 20] as [number, number] },
      { kind: 'line' as const, a: [0, 20] as [number, number], b: [0, 0] as [number, number] },
    ]
    const hole = [
      { kind: 'arc' as const, a: [20, 6] as [number, number], b: [20, 6] as [number, number] },
    ].map((e) => ({ ...e, centre: [20, 10] as [number, number], ccw: false }))
    const { container } = setup({
      drawing: {
        loops: [
          { elements: outer, closed: true, hole: false },
          { elements: hole, closed: true, hole: true },
        ],
        bounds: { min: [0, 0], max: [40, 20] },
      },
    })
    const fill = container.querySelector('[data-testid="shape-outline"] path[fill-rule]')!
    expect(fill.getAttribute('fill-rule')).toBe('evenodd')
    // the hole is a second subpath of the one fill path: even-odd leaves it clear
    expect(fill.getAttribute('d')!.match(/M/g)).toHaveLength(2)
    expect(fill.getAttribute('d')!.match(/A/g)).toHaveLength(2)
    expect(container.querySelector('[data-testid="shape-outline"] path[data-hole]')).not.toBeNull()
  })
})
