// The Shape Editor's pen (Draw mode, hardening DF498): P or the toolbar toggles it; a click places
// a Line, a drag a Curve with a smooth point; points snap (Alt free, Shift 15°); a click on the
// start closes; Enter or Escape ends it; each point is one onPen call (one command).
// Doc: docs/conventions/ui.md#shape-editor (Draw (pen tool))
import { act, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ShapeItem } from '../../../core/design/shape.dto'
import { line } from '../../../core/geometry/2d/model'
import { renderUi } from '../test/render'
import { fitView, toScreen } from './flat-view'
import type { PenPath } from './pen-tool'
import { ShapeView, type PenEvent, type ShapeViewProps } from './ShapeView'

type Item = ShapeItem<number>
// jsdom has no layout: the view fits the 100 × 50 stock in the default 800 × 600 px
const view = fitView({ min: [0, 0], max: [100, 50] }, 800, 600)

/** The view over items kept in state: each pen step applied as the parent's command would. */
function Harness(p: {
  initial: Item[]
  selected?: number | null
  log: PenEvent[]
  over?: Partial<ShapeViewProps>
  onEdit?: (set: (f: (xs: Item[]) => Item[]) => void) => void
}) {
  const [items, setItems] = useState<Item[]>(p.initial)
  p.onEdit?.(setItems)
  const [selected, setSelected] = useState<number | null>(p.selected ?? null)
  return (
    <ShapeView
      name="Shape 1"
      face="Top face"
      drawing={{ loops: [], bounds: undefined }}
      items={items}
      selected={selected}
      segment={null}
      showItems={false}
      onShowItems={() => {}}
      isLocked={() => false}
      bad={null}
      units="mm"
      onDrag={() => {}}
      summary="Shape 1."
      context={{
        placement: { cos: 1, sin: 0, mirror: false, offset: [0, 0] },
        stock: { length: 100, width: 50 },
        axes: ['x', 'y'],
      }}
      snap={{ grid: 1, on: true, onToggle: () => {} }}
      onPen={async (e) => {
        p.log.push(e)
        if (e.index === null) {
          setItems((xs) => [...xs, e.item])
          setSelected(items.length)
        } else setItems((xs) => xs.map((x, i) => (i === e.index ? e.item : x)))
        return true
      }}
      {...p.over}
    />
  )
}

const rect: Item = {
  kind: 'rectangle',
  op: 'add',
  center: [20, 20],
  length: 10,
  width: 10,
  cornerRadius: 0,
}
const empty: Item = { kind: 'path', op: 'add', start: [0, 0], segments: [], closed: true }

const at = (p: readonly [number, number], extra: Record<string, unknown> = {}) => {
  const s = toScreen(view, p)
  return { clientX: s[0], clientY: s[1], button: 0, pointerId: 1, ...extra }
}
const catcher = () => screen.getByTestId('pen-catcher')
/** A click on the catcher at shape point `p`. */
async function click(p: readonly [number, number], extra: Record<string, unknown> = {}) {
  await act(async () => {
    fireEvent.pointerDown(catcher(), at(p, extra))
    fireEvent.pointerUp(catcher(), at(p, extra))
  })
}
/** A press at `p` dragged to `to` (a smooth point). */
async function drag(p: readonly [number, number], to: readonly [number, number]) {
  await act(async () => {
    fireEvent.pointerDown(catcher(), at(p))
    fireEvent.pointerMove(catcher(), at(to))
    fireEvent.pointerUp(catcher(), at(to))
  })
}
const last = (log: PenEvent[]): PenPath => log.at(-1)!.item

describe('pen (DF498)', () => {
  it('P toggles Draw; the toggle names its key and is exclusive with Measure', () => {
    const { container } = renderUi(<Harness initial={[empty]} selected={0} log={[]} />)
    const root = container.firstElementChild!
    fireEvent.keyDown(root, { key: 'p' })
    expect(screen.getByRole('button', { name: /^Draw/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('pen-prompt')).toHaveTextContent('Click the first point')
    fireEvent.keyDown(root, { key: 'd' })
    expect(screen.queryByTestId('pen-catcher')).toBeNull()
    expect(screen.getByRole('button', { name: /^Draw/ })).toHaveAttribute('aria-pressed', 'false')
  })

  it('draws an open path point by point on the only (empty) path: one onPen per point', async () => {
    const log: PenEvent[] = []
    const { container } = renderUi(<Harness initial={[empty]} selected={0} log={log} />)
    fireEvent.keyDown(container.firstElementChild!, { key: 'P' })
    await click([10, 10])
    expect(last(log)).toMatchObject({ start: [10, 10], segments: [], closed: false })
    await click([40, 10])
    await click([40, 30])
    expect(log).toHaveLength(3)
    expect(last(log).segments).toEqual([
      { kind: 'line', to: [40, 10] },
      { kind: 'line', to: [40, 30] },
    ])
    expect(log.every((e) => e.index === 0)).toBe(true)
    // a click on the last point adds nothing
    await click([40, 30])
    expect(log).toHaveLength(3)
    // Enter ends the path and Draw, leaving it open
    fireEvent.keyDown(container.firstElementChild!, { key: 'Enter' })
    expect(screen.queryByTestId('pen-catcher')).toBeNull()
    expect(last(log).closed).toBe(false)
  })

  it('a drag places a Curve with a smooth point; the next click leaves along it', async () => {
    const log: PenEvent[] = []
    const { container } = renderUi(<Harness initial={[empty]} selected={0} log={log} />)
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    await click([10, 10])
    await drag([40, 10], [45, 20])
    const curve = last(log).segments[0]!
    expect(curve.kind).toBe('bezier')
    // the incoming control mirrors the pull through the point
    expect(curve).toMatchObject({ to: [40, 10] })
    const c2 = (curve as { c2: [number, number] }).c2
    expect(c2[0]).toBeCloseTo(35, 0)
    expect(c2[1]).toBeCloseTo(0, 0)
    await click([60, 30])
    const next = last(log).segments[1] as { kind: string; c1: [number, number] }
    expect(next.kind).toBe('bezier')
    expect(next.c1[0]).toBeCloseTo(45, 0)
    expect(next.c1[1]).toBeCloseTo(20, 0)
  })

  it('a click on the last smooth point drops its control: the next click is a Line, the close straight (DF505)', async () => {
    const log: PenEvent[] = []
    const { container } = renderUi(<Harness initial={[empty]} selected={0} log={log} />)
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    await click([10, 10])
    await click([40, 10])
    await drag([40, 30], [45, 40])
    expect(screen.getByTestId('pen-handle')).toBeInTheDocument()
    expect(screen.getByTestId('pen-prompt')).toHaveTextContent('last point: corner')
    // on the last point: ringed, the chip says Corner; a click there sends no command
    fireEvent.pointerMove(catcher(), at([40, 30], { clientX: toScreen(view, [40, 30])[0] + 3 }))
    expect(screen.getByTestId('pen-corner')).toBeInTheDocument()
    expect(screen.getByTestId('shape-value-chip')).toHaveTextContent('Corner')
    await click([40, 30])
    expect(log).toHaveLength(3)
    expect(screen.queryByTestId('pen-handle')).toBeNull()
    await click([10, 30])
    expect(last(log).segments.at(-1)).toEqual({ kind: 'line', to: [10, 30] })
    // a click on the start closes with the implied line: no Curve forced back
    await click([10, 10])
    expect(last(log)).toMatchObject({ closed: true })
    expect(last(log).segments).toHaveLength(3)
  })

  it('a click on the start closes the path and ends Draw; the start shows a ring first', async () => {
    const log: PenEvent[] = []
    const { container } = renderUi(<Harness initial={[empty]} selected={0} log={log} />)
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    await click([10, 10])
    await click([40, 10])
    await click([40, 30])
    fireEvent.pointerMove(catcher(), at([10, 10], { clientX: toScreen(view, [10, 10])[0] + 3 }))
    expect(screen.getByTestId('pen-close')).toBeInTheDocument()
    expect(screen.getByTestId('shape-value-chip')).toHaveTextContent('Close')
    await click([10, 10])
    expect(last(log)).toMatchObject({ closed: true })
    expect(last(log).segments).toHaveLength(2)
    expect(screen.queryByTestId('pen-catcher')).toBeNull()
  })

  it('P on an open path goes on from its end: band and close ring at once, a click on the start closes (DF500)', async () => {
    const open: Item = {
      kind: 'path',
      op: 'add',
      start: [10, 10],
      segments: [
        { kind: 'line', to: [40, 10] },
        { kind: 'line', to: [40, 30] },
      ],
      closed: false,
    }
    const log: PenEvent[] = []
    const { container } = renderUi(<Harness initial={[open]} selected={0} log={log} />)
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    expect(screen.getByTestId('pen-prompt')).not.toHaveTextContent('Click the first point')
    // the rubber band from the path's end, before any click
    fireEvent.pointerMove(catcher(), at([20, 40]))
    expect(screen.getByTestId('pen-preview')).toHaveAttribute('data-kind', 'line')
    // the start rings as the close target; a click there closes, adding no segment
    fireEvent.pointerMove(catcher(), at([10, 10], { clientX: toScreen(view, [10, 10])[0] + 3 }))
    expect(screen.getByTestId('pen-close')).toBeInTheDocument()
    await click([10, 10])
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ index: 0, item: { closed: true } })
    expect(last(log).segments).toHaveLength(2)
    expect(screen.queryByTestId('pen-catcher')).toBeNull()
  })

  it('beside other items the first click adds a new closed path, selected', async () => {
    const log: PenEvent[] = []
    const { container } = renderUi(<Harness initial={[rect]} selected={0} log={log} />)
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    await click([50, 10])
    expect(log[0]).toMatchObject({ index: null, item: { start: [50, 10], closed: true } })
    await click([80, 10])
    expect(log[1]).toMatchObject({ index: 1 })
    expect(last(log).segments).toEqual([{ kind: 'line', to: [80, 10] }])
  })

  it('a new path drawn inside the material is Subtract, one outside Add (DF501)', async () => {
    const sq = (a: number, b: number) => [
      line([a, a], [b, a]),
      line([b, a], [b, b]),
      line([b, b], [a, b]),
      line([a, b], [a, a]),
    ]
    const drawing = {
      loops: [{ elements: sq(15, 25), closed: true, hole: false }],
      bounds: { min: [15, 15] as [number, number], max: [25, 25] as [number, number] },
    }
    const log: PenEvent[] = []
    const { container } = renderUi(
      <Harness initial={[rect]} selected={0} log={log} over={{ drawing }} />,
    )
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    await click([17, 17])
    expect(log[0]).toMatchObject({ index: null, item: { op: 'subtract' } })
    await click([23, 17])
    await click([23, 23])
    expect(last(log).op).toBe('subtract')
    // a point outside the material makes it Add again, in the same step
    await click([40, 23])
    expect(last(log).op).toBe('add')
  })

  it('an undone step leaves the op to the pen (DF527)', async () => {
    const sq = [
      line([15, 15], [25, 15]),
      line([25, 15], [25, 25]),
      line([25, 25], [15, 25]),
      line([15, 25], [15, 15]),
    ]
    const drawing = {
      loops: [{ elements: sq, closed: true, hole: false }],
      bounds: { min: [15, 15] as [number, number], max: [25, 25] as [number, number] },
    }
    const log: PenEvent[] = []
    let edit: ((f: (xs: Item[]) => Item[]) => void) | undefined
    const { container } = renderUi(
      <Harness
        initial={[rect]}
        selected={0}
        log={log}
        over={{ drawing }}
        onEdit={(f) => (edit = f)}
      />,
    )
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    await click([17, 17])
    await click([23, 17])
    await click([23, 23])
    const inside = last(log)
    expect(inside.op).toBe('subtract')
    await click([40, 23])
    expect(last(log).op).toBe('add')
    // Undo: the path as it was before the point outside, Subtract again
    act(() => edit!((xs) => xs.map((x, i) => (i === 1 ? inside : x))))
    // the pen still decides: a point outside makes it Add, one inside keeps it Subtract
    await click([40, 23])
    expect(last(log).op).toBe('add')
    act(() => edit!((xs) => xs.map((x, i) => (i === 1 ? inside : x))))
    await click([17, 23])
    expect(last(log).op).toBe('subtract')
  })

  it('the pen leaves an op changed by hand alone (DF501)', async () => {
    const drawing = {
      loops: [
        {
          elements: [
            line([15, 15], [25, 15]),
            line([25, 15], [25, 25]),
            line([25, 25], [15, 25]),
            line([15, 25], [15, 15]),
          ],
          closed: true,
          hole: false,
        },
      ],
      bounds: { min: [15, 15] as [number, number], max: [25, 25] as [number, number] },
    }
    const log: PenEvent[] = []
    let edit: ((f: (xs: Item[]) => Item[]) => void) | undefined
    const { container } = renderUi(
      <Harness
        initial={[rect]}
        selected={0}
        log={log}
        over={{ drawing }}
        onEdit={(f) => (edit = f)}
      />,
    )
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    await click([17, 17])
    expect(log[0]!.item.op).toBe('subtract')
    // the user switches it to Add in the inspector: the pen no longer decides it
    act(() => edit!((xs) => xs.map((x, i) => (i === 1 ? { ...x, op: 'add' } : x))))
    await click([23, 17])
    await click([23, 23])
    expect(last(log).op).toBe('add')
  })

  it('snaps (stock corner), places freely with Alt, steps 15° with Shift; shows the rubber band', async () => {
    const log: PenEvent[] = []
    const { container } = renderUi(<Harness initial={[empty]} selected={0} log={log} />)
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    const corner = toScreen(view, [100, 0])
    const near = { clientX: corner[0] - 3, clientY: corner[1] + 2, button: 0, pointerId: 1 }
    await act(async () => {
      fireEvent.pointerDown(catcher(), near)
      fireEvent.pointerUp(catcher(), near)
    })
    expect(last(log).start).toEqual([100, 0])
    // the rubber band and chip from the last point
    fireEvent.pointerMove(catcher(), at([70, 0], { altKey: true }))
    expect(screen.getByTestId('pen-preview')).toHaveAttribute('data-kind', 'line')
    expect(screen.getByTestId('shape-value-chip')).toHaveTextContent('L 30.00 mm')
    // Shift: 15° steps from the last point (here 45°)
    await click([80.3, 21], { shiftKey: true })
    const to = (last(log).segments[0] as { to: [number, number] }).to
    expect(Math.abs(to[0] - 100)).toBeCloseTo(Math.abs(to[1]), 6)
    // Alt: where the pointer is, not the grid point
    await click([60.37, 30.41], { altKey: true })
    const free = (last(log).segments[1] as { to: [number, number] }).to
    expect(free[0]).not.toBe(Math.round(free[0]))
  })

  it('on a face the grid is the shape frame’s: a snapped point writes round values (DF503)', async () => {
    const log: PenEvent[] = []
    const placement = { cos: 1, sin: 0, mirror: false, offset: [0.37, 0.41] as [number, number] }
    const context = {
      placement,
      stock: { length: 100, width: 50 },
      axes: ['x', 'y'] as [string, string],
    }
    const { container } = renderUi(
      <Harness initial={[empty]} selected={0} log={log} over={{ context }} />,
    )
    fireEvent.keyDown(container.firstElementChild!, { key: 'p' })
    // the pointer over the face point (30.4, 20.3): shape point (30.03, 19.89), snapped to (30, 20)
    await click([30.4, 20.3])
    const start = last(log).start
    expect(start[0]).toBeCloseTo(30, 9)
    expect(start[1]).toBeCloseTo(20, 9)
  })

  it('Escape while pressing drops that placement only; then ends Draw', async () => {
    const onPen = vi.fn(async () => true)
    const { container } = renderUi(
      <Harness initial={[empty]} selected={0} log={[]} over={{ onPen }} />,
    )
    const root = container.firstElementChild!
    fireEvent.keyDown(root, { key: 'p' })
    fireEvent.pointerDown(catcher(), at([10, 10]))
    fireEvent.keyDown(root, { key: 'Escape' })
    fireEvent.pointerUp(catcher(), at([10, 10]))
    expect(onPen).not.toHaveBeenCalled()
    expect(screen.getByTestId('pen-catcher')).toBeInTheDocument()
    fireEvent.keyDown(root, { key: 'Escape' })
    expect(screen.queryByTestId('pen-catcher')).toBeNull()
  })
})
