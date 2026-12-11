// @module-tag heavy
// Shape Editor UI (task U1) against fake bridges bound to a real dispatcher with the node 2D
// port: the project window and the Shape Editor window (DF94) rendered side by side, the project
// window's open requests forwarded to the editor window as main does. The Shapes dialog (D45) in
// the project window, the editor window's list and inspector (one `design.shape.item.update` per field
// commit), handle drags in the flat view (one gesture per drag, a press within 4 px commits
// nothing, Escape undoes the gesture, a formula locks its handle), the segment table's keyboard
// grid, and accessibility. The 3D canvas is stubbed; jsdom boxes are empty, so the flat view is
// 800 × 600 px at the origin and a handle's screen point is its `translate`.
// Doc: docs/conventions/ui.md#shape-editor, #shape-editor-window-df94, docs/modes/design-v0.3.md#shape-definition
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { ShapeDTO } from '../../../../core/design/shape.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { cssRule } from '../../test/css'
import { untipped } from '../../test/help-coverage'
import { dragTo, gripOf, layOutRows } from '../../test/reorder'
import { boundsInView } from '../../viewport/FlatCanvas'
import { movedOrder } from './SegmentList'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

// jsdom's `import.meta.url` is not a file URL (testing/node-wasm.ts needs one): read the vendored
// module from the repository root
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process.getBuiltinModule('node:fs')
const port = loadRegion2dSync(
  fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')

/** The Shape Editor window's root (DF94); set by `renderShapes`. */
let editorWindow: HTMLElement

async function renderShapes() {
  const project: FakeBridge = createFakeBridge()
  const bridge: FakeBridge = createFakeBridge(undefined, 'shapes')
  const d: Dispatcher = await designDispatcher('Bracket', 'mm', { region2d: port })
  const src = { kind: 'ui', id: 'test' } as const
  const stock = await d.dispatch(
    'library.stock.add',
    {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    },
    src,
  )
  await d.dispatch(
    'design.part.add',
    { name: 'Bracket', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    src,
  )
  project.bind(d, 'p1', { file: '/p/bracket.dfyom' })
  bridge.bind(d, 'p1', { file: '/p/bracket.dfyom' })
  // main: a project window's open request retargets its project's Shape Editor window
  const open = project.shapeEditor.open
  Object.assign(project.shapeEditor, {
    open: async (t: { partId: string; shapeId: string | null }) => {
      await open(t)
      bridge.emitShapeEditorTarget(t)
    },
  })
  // main: the editor window's shown shape goes to the project window, a shared import to the other
  const shown = bridge.shapeEditor.shown
  Object.assign(bridge.shapeEditor, {
    shown: (s: { partId: string; shapeId: string | null }) => {
      shown(s)
      project.emitShapeEditorShown(s)
    },
  })
  const region2d = Promise.resolve(Ok(port))
  const r = renderUi(
    <ShellProvider shell={createShell(project, { region2d })}>
      <App />
    </ShellProvider>,
  )
  const w = renderUi(
    <ShellProvider shell={createShell(bridge, { region2d })}>
      <App />
    </ShellProvider>,
  )
  editorWindow = w.container
  const part = (): PartDTO => Object.values(d.doc.parts)[0]!
  const shape = (n = 0): ShapeDTO => part().shapes![n]!
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  // adding selects the shape and closes the dialog, so the Shape Editor shows (D45)
  const addShape = async (kind: string) => {
    within(await shapesGroup())
      .getByRole('button', { name: 'Add shape' })
      .focus()
    await r.user.keyboard('{Enter}')
    await r.user.click(await screen.findByRole('menuitem', { name: kind }))
    await within(inspector()).findByRole('region', { name: 'Items' })
  }
  // `unmount` removes the project window (the editor window stays)
  return { ...r, container: w.container, bridge, project, d, part, shape, addShape }
}

async function retype(
  user: {
    clear(e: Element): Promise<void>
    type(e: Element, t: string, o?: object): Promise<void>
  },
  el: HTMLElement,
  text: string,
): Promise<void> {
  await user.clear(el)
  await user.type(el, text, { skipClick: true })
}

/** The Shapes dialog (D45), opened from the toolbar's Part setup group unless it is open. */
async function shapesGroup(): Promise<HTMLElement> {
  const open = screen.queryByRole('dialog', { name: 'Shapes' })
  if (open !== null) return open
  const tools = screen.getByRole('toolbar', { name: 'Part setup' })
  act(() => within(tools).getByRole('button', { name: 'Shapes' }).click())
  return screen.findByRole('dialog', { name: 'Shapes' })
}
/**
 * A press by keyboard: the panels' document-level pointerdown (react-resizable-panels) sees every
 * jsdom pointer on a zero-size separator and prevents it, so menu triggers open by Enter here.
 */
async function pressKey(
  user: { keyboard(text: string): Promise<void> },
  el: HTMLElement,
): Promise<void> {
  el.focus()
  await user.keyboard('{Enter}')
}

const inspector = () => within(editorWindow).getByRole('complementary', { name: 'Inspector' })

/** "Add segment" ▾ `kind` (DF474: a menu of the segment types). */
async function addSegment(
  user: { keyboard(text: string): Promise<void>; click(el: Element): Promise<void> },
  kind = 'Line',
): Promise<void> {
  await pressKey(user, within(inspector()).getByRole('button', { name: 'Add segment' }))
  await user.click(await screen.findByRole('menuitem', { name: kind }))
}
/** The Shape Editor window's shape list. */
const shapesList = () => within(editorWindow).getByRole('navigation', { name: 'Shapes' })
const editor = () => screen.getByRole('region', { name: 'Shape Editor' })
const field = (label: string) => within(inspector()).getByLabelText(label, { selector: 'input' })
const handle = (id: string) =>
  editor().querySelector<SVGGElement>(`[data-handle="${CSS.escape(id)}"]`)!

/** The handle's screen point (its `translate`). */
function at(el: Element): [number, number] {
  const m = /translate\(([-\d.e]+) ([-\d.e]+)\)/.exec(el.getAttribute('transform') ?? '')
  return [Number(m![1]), Number(m![2])]
}

/** Presses the handle and moves the pointer by each offset (px), then releases unless `hold`. */
function drag(id: string, moves: readonly [number, number][], hold = false): void {
  const el = handle(id)
  const [x, y] = at(el)
  fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: x, clientY: y })
  for (const [dx, dy] of moves)
    fireEvent.pointerMove(el, { pointerId: 1, clientX: x + dx, clientY: y + dy })
  if (!hold) fireEvent.pointerUp(el, { pointerId: 1, clientX: x, clientY: y })
}

const itemUpdates = (bridge: FakeBridge) =>
  bridge.calls.filter((c) => c.name === 'design.shape.item.update')

describe('shape editor', () => {
  it('adds a shape from the Shapes group: row, inspector, flat view', async () => {
    const { user, project, part, shape, addShape } = await renderShapes()
    expect(within(await shapesGroup()).getByText(/No shapes/)).toBeInTheDocument()
    await addShape('Rectangle')
    expect(screen.queryByRole('dialog', { name: 'Shapes' })).not.toBeInTheDocument()
    // added from the project window's dialog, edited in the Shape Editor window (DF94)
    expect(project.calls.filter((c) => c.name === 'design.shape.add')).toHaveLength(1)
    expect(project.shapeEditorOpens).toEqual([{ partId: part().id, shapeId: shape().id }])
    expect(shape().items[0]).toMatchObject({ kind: 'rectangle', op: 'add' })
    // the editor window lists the part's shapes, the edited one pressed
    const listed = await within(shapesList()).findByRole('button', {
      name: new RegExp(`^${shape().name}`),
    })
    expect(listed).toHaveAttribute('aria-pressed', 'true')
    expect(listed).not.toHaveTextContent('Used by') // only a used shape says so
    // choosing the dialog's row closes the dialog and opens the shape in the editor window again
    const row = await within(await shapesGroup()).findByRole('button', {
      name: new RegExp(`^${shape().name}`),
    })
    await user.click(row)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(project.shapeEditorOpens).toHaveLength(2)
    expect(field('Length')).toHaveValue('40')
    // the project window keeps its 3D viewport: no flat view, no shape in its inspector
    expect(screen.getAllByRole('region', { name: 'Shape Editor' })).toHaveLength(1)
    // the editor window's flat view has the outline and the item's handles
    await waitFor(() => expect(editor().querySelector('[data-handle="length"]')).not.toBeNull())
    expect(within(editor()).getByText('Shape · Shape frame')).toBeInTheDocument()
    // the summary from design.shape.get
    expect(await within(inspector()).findByText('7.92 cm²')).toBeInTheDocument()
    expect(within(inspector()).getByText('40.00 × 20.00 mm')).toBeInTheDocument()
  })

  it('reorders items by their grip (D45): the item moved to the top adds', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await pressKey(user, within(inspector()).getByRole('button', { name: 'Add item' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Circle' }))
    await waitFor(() => expect(shape().items.map((i) => i.kind)).toEqual(['rectangle', 'circle']))
    const items = within(inspector()).getByRole('list', { name: 'Items in order' })
    expect(within(items).queryByRole('button', { name: /^Move / })).toBeNull()
    const restore = layOutRows()
    try {
      dragTo(gripOf(within(items).getByRole('button', { name: /^Circle 2/ })), 3)
      await waitFor(() =>
        expect(shape().items.map((i) => [i.kind, i.op])).toEqual([
          ['circle', 'add'],
          ['rectangle', 'add'],
        ]),
      )
      expect(await screen.findByText('Moved Circle 2 to position 1 of 2.')).toBeInTheDocument()
    } finally {
      restore()
    }
  })

  it('reaches shape and item row actions by keyboard: row menu (DF70), Delete on a row', async () => {
    const { user, part, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await addShape('Circle')
    await addShape('Polygon')
    await waitFor(() => expect(part().shapes).toHaveLength(3))
    // Shapes dialog (DF70, ui.md decision 27): rows have no action buttons; their actions are
    // the row menu, which their description names
    const dialog = await shapesGroup()
    const first = within(dialog).getByRole('button', { name: /^Shape 1/ })
    expect(within(first.parentElement!).getAllByRole('button')).toEqual([first])
    expect(within(dialog).queryByRole('button', { name: /^Remove / })).toBeNull()
    expect(first).toHaveAccessibleDescription('Right-click or Shift+F10 for actions.')
    expect(first).toHaveAttribute('aria-keyshortcuts', 'Shift+F10 Delete')
    // Shift+F10 opens it at the row; Escape closes it and focus returns to the row
    first.focus()
    await user.keyboard('{Shift>}{F10}{/Shift}')
    let menu = await screen.findByRole('menu', { name: 'Actions for Shape 1' })
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual([
      'Offset…A new shape that grows or shrinks this one and follows its edits.',
      'RemoveDelete',
    ])
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.activeElement).toBe(first)
    expect(screen.getByRole('dialog', { name: 'Shapes' })).toBeInTheDocument()
    // right-click opens the same menu; its Remove removes the shape and keeps the dialog open
    fireEvent.contextMenu(first)
    menu = await screen.findByRole('menu', { name: 'Actions for Shape 1' })
    await user.click(within(menu).getByRole('menuitem', { name: /^Remove/ }))
    await waitFor(() => expect(part().shapes?.map((s) => s.name)).toEqual(['Shape 2', 'Shape 3']))
    expect(screen.getByRole('dialog', { name: 'Shapes' })).toBeInTheDocument()
    // Delete on a row removes the shape; focus goes to the next row
    const second = within(dialog).getByRole('button', { name: /^Shape 2/ })
    second.focus()
    await user.keyboard('{Delete}')
    await waitFor(() => expect(part().shapes?.map((s) => s.name)).toEqual(['Shape 3']))
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: /^Shape 3/ }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // item list: Delete on an item row removes it, focus stays in the list
    await pressKey(user, within(inspector()).getByRole('button', { name: 'Add item' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Rectangle' }))
    await waitFor(() => expect(shape().items).toHaveLength(2))
    const items = within(inspector()).getByRole('list', { name: 'Items in order' })
    within(items)
      .getByRole('button', { name: /^Rectangle 2/ })
      .focus()
    await user.keyboard('{Delete}')
    await waitFor(() => expect(shape().items.map((i) => i.kind)).toEqual(['polygon']))
    expect(document.activeElement).toBe(within(items).getByRole('button', { name: /^Polygon 1/ }))
    // the last item stays: Delete does nothing
    await user.keyboard('{Delete}')
    expect(shape().items).toHaveLength(1)
  })

  it('commits a field as one design.shape.item.update and undoes it', async () => {
    const { user, bridge, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await retype(user, field('Length'), '60{Enter}')
    await waitFor(() => expect(shape().items[0]).toMatchObject({ length: { source: '60' } }))
    expect(itemUpdates(bridge).at(-1)!.args).toMatchObject({ index: 0, length: '60' })
    await bridge.call('history.undo', {})
    await waitFor(() => expect(shape().items[0]).toMatchObject({ length: { source: '40' } }))
    await waitFor(() => expect(field('Length')).toHaveValue('40'))
  })

  it('DF510: Enter only commits here, and Undo undoes the edit under an Apply', async () => {
    const { user, bridge, project, part, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    // a pocket: its tool choice is pending, so an Apply has work and makes an undo entry
    await project.call('design.pocket.add', {
      partId: part().id,
      shape: { kind: 'rectangle', center: ['20', '30'], length: '40', width: '30' },
      depth: '5',
    })
    await retype(user, field('Length'), '60{Enter}')
    await waitFor(() => expect(shape().items[0]).toMatchObject({ length: { source: '60' } }))
    // no Apply from the Shape Editor window: the history holds the edit alone
    expect(bridge.calls.filter((c) => c.name === 'project.apply')).toEqual([])
    // the project window applies (its Enter, button or auto-apply): one Apply on top
    await project.call('project.apply', {})
    const top = await bridge.call('history.list', { limit: 1 })
    expect(top.ok && (top.value as { undo: { command: string }[] }).undo[0]!.command).toBe(
      'project.apply',
    )
    // the editor's Undo names the edit and undoes it with the Apply on top in one click
    const undo = await within(editorWindow).findByRole('button', {
      name: /^Undo Change Rectangle length/,
    })
    await user.click(undo)
    await waitFor(() => expect(shape().items[0]).toMatchObject({ length: { source: '40' } }))
  })

  it('shows a refused value at its field and keeps the stored one', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    const before = shape().items[0]
    await retype(user, field('Corner radius'), '-1{Enter}') // too large applies as Round (DF120)
    expect(
      await within(inspector()).findByText('Must be between 0 and half the narrowest size'),
    ).toBeInTheDocument()
    // the flat view marks the item and keeps the last valid outline
    await waitFor(() => expect(within(editor()).getByTestId('shape-invalid')).toBeInTheDocument())
    expect(shape().items[0]).toEqual(before)
  })

  it('leaves the error state when a refused value is set back to the stored one (DF449)', async () => {
    const { user, bridge, part, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    const before = shape().items[0]
    const invalid = () => within(editor()).queryByTestId('shape-invalid')
    const refuse = async () => {
      await retype(user, field('Length'), '-5{Enter}')
      await waitFor(() => expect(invalid()).toBeInTheDocument())
      expect(field('Length')).toHaveValue('-5')
      // DF117: the refused text is marked "Not applied" at its field
      expect(within(inspector()).getByText('Not applied: the part still uses 40 mm')).toBeVisible()
    }
    await refuse()
    // typed back to the stored value: nothing to send, and the error state ends
    const sent = itemUpdates(bridge).length
    await retype(user, field('Length'), '40{Enter}')
    await waitFor(() => expect(invalid()).toBeNull())
    expect(within(inspector()).queryByText(/Not applied/)).toBeNull()
    expect(within(inspector()).queryByRole('alert')).toBeNull()
    expect(itemUpdates(bridge)).toHaveLength(sent)
    expect(shape().items[0]).toEqual(before)
    // Escape on the refused text goes back to the stored value too
    await refuse()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(invalid()).toBeNull())
    expect(field('Length')).toHaveValue('40')
    // an edit from elsewhere (a drag, undo, an agent) ends it as well
    await refuse()
    await bridge.call('design.shape.item.update', {
      partId: part().id,
      shapeId: shape().id,
      index: 0,
      width: '30',
    })
    await waitFor(() => expect(invalid()).toBeNull())
    // DF480: the refused text goes with it: the field shows the stored value
    await waitFor(() => expect(field('Length')).toHaveValue('40'))
    expect(within(inspector()).queryByText(/Not applied/)).toBeNull()
  })

  it('Undo after a refused edit discards it, not the edit before it (DF481)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await retype(user, field('Width'), '30{Enter}')
    await waitFor(() => expect(shape().items[0]).toMatchObject({ width: { source: '30' } }))
    await retype(user, field('Length'), '-5{Enter}')
    await waitFor(() => expect(within(editor()).queryByTestId('shape-invalid')).not.toBeNull())
    const undo = within(editorWindow).getByRole('button', { name: /^Undo not applied value/ })
    await user.click(undo)
    await waitFor(() => expect(within(editor()).queryByTestId('shape-invalid')).toBeNull())
    expect(field('Length')).toHaveValue('40')
    expect(within(inspector()).queryByText('Must be greater than 0')).toBeNull()
    // the edit before it stays; the next Undo takes it back
    expect(shape().items[0]).toMatchObject({ width: { source: '30' } })
    await user.click(within(editorWindow).getByRole('button', { name: /^Undo/ }))
    await waitFor(() => expect(shape().items[0]).toMatchObject({ width: { source: '20' } }))
  })

  it("a field's own error replaces the refused edit's, never under it (DF482)", async () => {
    const { user, addShape } = await renderShapes()
    await addShape('Rectangle')
    await retype(user, field('Length'), '-5{Enter}')
    expect(await within(inspector()).findByText('Must be greater than 0')).toBeVisible()
    await retype(user, field('Length'), 'abc{Enter}')
    await waitFor(() =>
      expect(within(inspector()).queryByText('Must be greater than 0')).toBeNull(),
    )
    expect(within(inspector()).getAllByText(/abc/).length).toBeGreaterThan(0)
  })

  it('leaves the error state of an optional field emptied back to no value (DF449)', async () => {
    const { user, addShape } = await renderShapes()
    await addShape('Polygon')
    const invalid = () => within(editor()).queryByTestId('shape-invalid')
    await retype(user, field('Corner radius'), '100{Enter}')
    await waitFor(() => expect(invalid()).toBeInTheDocument())
    await user.clear(field('Corner radius'))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(invalid()).toBeNull())
    expect(within(inspector()).queryByText(/Not applied/)).toBeNull()
  })

  it('applies a radius above half the narrowest side as Round (DF120 R1)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await retype(user, field('Corner radius'), '30{Enter}')
    await waitFor(() => expect(shape().items[0]).toMatchObject({ round: true }))
    // Rectangle 40 × 20: R 10
    expect(shape().items[0]).toMatchObject({ cornerRadius: { exact: { num: '10', den: '1' } } })
    // R2: the Round switch is on, the radius read-only, and the window's toast says why
    const round = within(inspector()).getByRole('switch', { name: 'Round' })
    await waitFor(() => expect(round).toBeChecked())
    expect(field('Corner radius')).toHaveAttribute('readonly')
    expect(
      await within(editorWindow).findByText('R 30 mm too large · set to Round'),
    ).toBeInTheDocument()
    await expectNoAxeViolations(inspector())
    // a size edit follows; switching off keeps the radius, and the field is editable again
    await retype(user, field('Width'), '16{Enter}')
    await waitFor(() =>
      expect(shape().items[0]).toMatchObject({ cornerRadius: { exact: { num: '8', den: '1' } } }),
    )
    await user.click(round)
    await waitFor(() => expect(shape().items[0]).not.toHaveProperty('round'))
    expect(shape().items[0]).toMatchObject({ cornerRadius: { exact: { num: '8', den: '1' } } })
    await waitFor(() => expect(field('Corner radius')).not.toHaveAttribute('readonly'))
    // on again from the switch
    await user.click(round)
    await waitFor(() => expect(shape().items[0]).toMatchObject({ round: true }))
  })

  it('drags a handle as one gesture; one undo step reverts it', async () => {
    const { bridge, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await waitFor(() => expect(handle('length')).not.toBeNull())
    const before = shape().items[0]
    drag('length', [
      [10, 0],
      [20, 0],
      [40, 0],
    ])
    await waitFor(() => expect(shape().items[0]).not.toEqual(before))
    await waitFor(() => {
      const steps = itemUpdates(bridge)
      expect(steps.length).toBeGreaterThan(0)
      expect(new Set(steps.map((c) => c.gesture)).size).toBe(1)
      expect(steps[0]!.gesture).toEqual(expect.any(String))
    })
    const length = Number((shape().items[0] as { length: { source: string } }).length.source)
    expect(length).toBeGreaterThan(40)
    await bridge.call('history.undo', {})
    await waitFor(() => expect(shape().items[0]).toEqual(before))
  })

  it('commits nothing for a press that moves less than 4 px', async () => {
    const { bridge, addShape } = await renderShapes()
    await addShape('Rectangle')
    await waitFor(() => expect(handle('length')).not.toBeNull())
    drag('length', [
      [1, 1],
      [2, 1],
    ])
    await new Promise((r) => setTimeout(r, 150))
    expect(itemUpdates(bridge)).toHaveLength(0)
  })

  it('cancels a drag with Escape: the gesture is undone', async () => {
    const { bridge, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await waitFor(() => expect(handle('width')).not.toBeNull())
    const before = shape().items[0]
    drag(
      'width',
      [
        [0, -10],
        [0, -30],
      ],
      true,
    )
    await waitFor(() => expect(itemUpdates(bridge).length).toBeGreaterThan(0))
    fireEvent.keyDown(editor(), { key: 'Escape' })
    await waitFor(() =>
      expect(bridge.calls.filter((c) => c.name === 'history.undo').at(-1)?.args).toEqual({
        gesture: itemUpdates(bridge)[0]!.gesture,
      }),
    )
    await waitFor(() => expect(shape().items[0]).toEqual(before))
    // still in the editor: Escape ended the drag, not the editor
    expect(editor()).toBeInTheDocument()
  })

  it('locks the handle of a value with a formula', async () => {
    const { user, bridge, addShape } = await renderShapes()
    await addShape('Rectangle')
    await retype(user, field('Length'), '30 + 20{Enter}')
    await waitFor(() => expect(handle('length')).toHaveAttribute('data-locked'))
    expect(handle('length')).toHaveAccessibleName(/Remove the formula to drag\./)
    const n = itemUpdates(bridge).length
    drag('length', [[30, 0]])
    await new Promise((r) => setTimeout(r, 150))
    expect(itemUpdates(bridge)).toHaveLength(n)
  })

  /** A new path (empty, DF320) with three segments added by "Add segment". */
  async function pathOfThree(user: {
    click(el: Element): Promise<void>
    keyboard(text: string): Promise<void>
  }) {
    for (let k = 0; k < 3; k++) await addSegment(user)
    return within(inspector()).getByRole('list', { name: /Segments of Path 1/ })
  }

  it('starts a path empty: its Start row only; Add segment appends (DF320)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await waitFor(() => expect(shape().items[0]).toMatchObject({ kind: 'path', segments: [] }))
    const start = within(inspector()).getByRole('group', { name: 'Start point' })
    // DF514: nothing to close yet, so no Closed switch; it shows (on) with the first segment
    expect(within(start).queryByRole('switch', { name: 'Closed' })).toBeNull()
    expect(within(start).queryByRole('button', { name: /^Remove/ })).toBeNull()
    const list = within(inspector()).getByRole('list', { name: /Segments of Path 1/ })
    expect(within(list).queryAllByRole('listitem')).toHaveLength(0)
    // an empty shape is not an error
    expect(within(inspector()).queryByText('Does not resolve')).toBeNull()
    await pathOfThree(user)
    await waitFor(() =>
      expect((shape().items[0] as { segments: unknown[] }).segments).toHaveLength(3),
    )
    expect(await within(start).findByRole('switch', { name: 'Closed' })).toBeChecked()
    // only an arc has radius, direction and Large arc
    expect(
      within(inspector()).queryByLabelText('Segment 2 Radius', { selector: 'input' }),
    ).toBeNull()
    expect(
      within(inspector()).getByLabelText('Segment 2 End X', { selector: 'input' }),
    ).toBeVisible()
  })

  it('Add segment on a closed square adds a real segment every time (DF353)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    const segs = () => (shape().items[0] as { segments: unknown[] }).segments
    for (let k = 1; k <= 6; k++) {
      await addSegment(user)
      await waitFor(() => expect(segs()).toHaveLength(k))
    }
    expect(within(inspector()).queryByText('Does not resolve')).toBeNull()
    expect(shape().items[0]).toMatchObject({ closed: true })
  })

  it('a crossing from a field edit shows at that field, not as a banner (DF483)', async () => {
    const { user, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    const y = () => within(inspector()).getByLabelText('Segment 1 End Y', { selector: 'input' })
    await waitFor(() => expect(y()).toBeVisible())
    await retype(user, y(), '40{Enter}')
    expect(await within(inspector()).findByText('The closed path crosses itself')).toBeVisible()
    expect(within(inspector()).queryByText('Edit not made')).toBeNull()
    expect(within(editor()).getByTestId('shape-invalid')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(within(editor()).queryByTestId('shape-invalid')).toBeNull())
    expect(within(inspector()).queryByText('The closed path crosses itself')).toBeNull()
  })

  it('a typed arc radius below half the chord keeps its error and offers "Use R <min>" (SCQ13, DF487)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Arc' }))
    type Seg = { kind: string; radius?: { source: string } }
    const seg = () => (shape().items[0] as { segments: Seg[] }).segments[1]!
    await waitFor(() => expect(seg().kind).toBe('arc'))
    const stored = seg().radius!.source
    await retype(user, field('Segment 2 Radius'), '1{Enter}')
    expect(await within(inspector()).findByText('Must be at least half the chord')).toBeVisible()
    // never a silent clamp: the typed value is refused and kept as Not applied
    expect(seg().radius!.source).toBe(stored)
    expect(field('Segment 2 Radius')).toHaveValue('1')
    // the chord (10, 0) → (10, 10) is 10 mm: the half circle is R 5
    await user.click(within(inspector()).getByRole('button', { name: 'Use R 5 mm' }))
    await waitFor(() => expect(seg().radius!.source).toBe('5'))
    await waitFor(() =>
      expect(within(inspector()).queryByText('Must be at least half the chord')).toBeNull(),
    )
    expect(within(editor()).queryByTestId('shape-invalid')).toBeNull()
  })

  it('segment cells have the unit and the adjust panel; their errors span the row (DF470, DF471)', async () => {
    const { user, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Arc' }))
    const r = await within(inspector()).findByLabelText('Segment 2 Radius', { selector: 'input' })
    // focus opens the adjust panel, as on any value field; the box shows its unit
    act(() => r.focus())
    expect(await screen.findByRole('dialog', { name: 'Adjust Segment 2 Radius' })).toBeVisible()
    expect(r.closest('[class*="wrap"]')).toHaveTextContent('mm')
    // a radius below half the chord: the message in the row's strip, not under the narrow box
    await retype(user, r, '1{Enter}')
    const message = await within(inspector()).findByText('Must be at least half the chord')
    const strip = message.closest('[data-hosted]')
    expect(strip).not.toBeNull()
    expect(strip!.parentElement!.closest('li')).toBe(r.closest('li'))
    expect(r.closest('[data-kind="value"]')!.contains(message)).toBe(false)
    await user.keyboard('{Escape}{Escape}')
  })

  it('"Add segment" is a menu of the segment types; a tangent arc needs one before it (DF474)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pressKey(user, within(inspector()).getByRole('button', { name: 'Add segment' }))
    const menu = await screen.findByRole('menu', { name: 'Add segment' })
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.getAttribute('aria-disabled') === 'true'),
    ).toEqual([false, false, true, false])
    expect(within(menu).getByRole('menuitem', { name: /^Curve/ })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: /^Tangent arc/ })).toHaveTextContent(
      'Needs a segment before it',
    )
    await user.click(within(menu).getByRole('menuitem', { name: /^Arc/ }))
    await waitFor(() =>
      expect((shape().items[0] as { segments: { kind: string }[] }).segments).toEqual([
        expect.objectContaining({ kind: 'arc', cw: false }),
      ]),
    )
    await addSegment(user, 'Tangent arc')
    await waitFor(() =>
      expect(
        (shape().items[0] as { segments: { kind: string }[] }).segments.map((x) => x.kind),
      ).toEqual(['arc', 'tangentArc']),
    )
  })

  it('a typed or sized end carries the next Curve’s control point, as a drag does (DF502)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    type Seg = { kind: string; to: { source: string }[]; c1?: { source: string }[] }
    const segs = () => (shape().items[0] as { segments: Seg[] }).segments
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Curve' }))
    await waitFor(() => expect(segs()[1]!.kind).toBe('bezier'))
    const c1 = () => segs()[1]!.c1!.map((q) => Number(q.source))
    const [x0, y0] = c1() as [number, number]
    // typed: End X of segment 1 moves 5 to the right, and the Curve's C1 with it
    await retype(user, field('Segment 1 End X'), '15{Enter}')
    await waitFor(() => expect(c1()[0]).toBeCloseTo(x0 + 5, 3))
    expect(c1()[1]).toBeCloseTo(y0, 3)
    // by size: length 25 along +X moves it 10 more
    await user.click(within(inspector()).getByRole('button', { name: 'Segment 1 by size' }))
    await retype(user, field('Segment 1 Length'), '25{Enter}')
    await waitFor(() => expect(c1()[0]).toBeCloseTo(x0 + 15, 3))
    expect(c1()[1]).toBeCloseTo(y0, 3)
  })

  it('takes a line by length and angle, an arc by sweep; later points stay (DF472, DF473)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    type Seg = { kind: string; to: { source: string }[]; large?: boolean }
    const segs = () => (shape().items[0] as { segments: Seg[] }).segments
    const to = (k: number) => segs()[k]!.to.map((q) => Number(q.source))
    await waitFor(() => expect(to(2)).toEqual([0, 10]))
    const size = within(inspector()).getByRole('button', { name: 'Segment 1 by size' })
    await user.click(size)
    expect(size).toHaveAttribute('aria-pressed', 'true')
    expect(field('Segment 1 Length')).toHaveValue('10')
    expect(field('Segment 1 Angle')).toHaveValue('0')
    expect(
      within(inspector()).queryByLabelText('Segment 1 End X', { selector: 'input' }),
    ).toBeNull()
    await retype(user, field('Segment 1 Length'), '25{Enter}')
    await waitFor(() => expect(to(0)).toEqual([25, 0]))
    // later points keep their coordinates
    expect(to(1)).toEqual([10, 10])
    await retype(user, field('Segment 1 Angle'), '-30{Enter}')
    await waitFor(() => expect(to(0)[1]).toBe(-12.5))
    expect(to(0)[0]).toBeCloseTo(25 * Math.cos(Math.PI / 6), 3)
    // the angle turned from the segment before (segment 2: from (0, 25) to (10, 10))
    await user.click(within(inspector()).getByRole('button', { name: 'Segment 2 by size' }))
    const turn = within(inspector()).getAllByRole('button', {
      name: 'Angle from the previous segment',
    })[1]!
    await user.click(turn)
    expect(turn).toHaveAttribute('aria-pressed', 'true')
    expect(turn).toHaveTextContent('Δ')
    const turned = Number((field('Segment 2 Angle') as HTMLInputElement).value)
    // heading −30°, then from the end of segment 1 to (10, 10)
    const heading = (Math.atan2(10 + 12.5, 10 - to(0)[0]!) * 180) / Math.PI
    expect(turned).toBeCloseTo(heading + 30, 1)
    // DF486: shown at the unit's display precision (2 decimals in degrees), not 4
    expect((field('Segment 2 Angle') as HTMLInputElement).value).toMatch(/^-?\d+(\.\d{1,2})?$/)
    expect((field('Segment 2 Length') as HTMLInputElement).value).toMatch(/^\d+(\.\d{1,3})?$/)
    // segment 3 becomes an arc (R its chord, 10: a 60° sweep) and is entered by sweep
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 3 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Arc' }))
    await waitFor(() => expect(segs()[2]!.kind).toBe('arc'))
    await user.click(within(inspector()).getByRole('button', { name: 'Segment 3 by size' }))
    expect(field('Segment 3 Sweep')).toBeVisible()
    expect(within(inspector()).queryByRole('checkbox', { name: 'Segment 3 Large arc' })).toBeNull()
    expect(Number((field('Segment 3 Sweep') as HTMLInputElement).value)).toBeCloseTo(60, 3)
    await retype(user, field('Segment 3 Sweep'), '90{Enter}')
    // round its centre (5, 10 − 5√3) by 90° from (10, 10); not the large arc
    await waitFor(() => expect(to(2)[0]).toBeCloseTo(5 - 5 * Math.sqrt(3), 3))
    expect(to(2)[1]).toBeCloseTo(10 - 5 * Math.sqrt(3) + 5, 3)
    expect(segs()[2]!.large).toBe(false)
    // a new row starts in the mode last chosen (by size)
    await addSegment(user)
    await waitFor(() => expect(segs()).toHaveLength(4))
    expect(within(inspector()).getByRole('button', { name: 'Segment 4 by size' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it("opens a row's fillet in a popover: on, a radius with inline steps, off (DF475)", async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    type Path = { fillets?: { vertex: number; radius: { source: string } }[] }
    const fillets = () => (shape().items[0] as Path).fillets ?? []
    const button = within(inspector()).getByRole('button', {
      name: 'Fillet at the end of Segment 1',
    })
    await user.click(button)
    const pop = await screen.findByRole('dialog', { name: 'Fillet of Segment 1' })
    // no row expansion: nothing new in the inspector
    expect(
      within(inspector()).queryByLabelText('Segment 1 Fillet', { selector: 'input' }),
    ).toBeNull()
    await user.click(within(pop).getByRole('switch', { name: 'Segment 1 Fillet' }))
    await waitFor(() =>
      expect(fillets()).toEqual([
        { vertex: 1, radius: expect.objectContaining({ source: '1.6' }) },
      ]),
    )
    expect(button).toHaveAttribute('aria-pressed', 'true')
    // the radius's adjust steps sit in the popover, not in a popover of their own
    const radius = within(pop).getByLabelText('Segment 1 Fillet', { selector: 'input' })
    expect(within(pop).getByRole('group', { name: 'Adjust Segment 1 Fillet' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Adjust Segment 1 Fillet' })).toBeNull()
    await retype(user, radius, '2.5{Enter}')
    await waitFor(() => expect(fillets()[0]!.radius.source).toBe('2.5'))
    const steps = within(pop).getByRole('group', { name: 'Adjust Segment 1 Fillet' })
    await user.click(within(steps).getByRole('button', { name: 'Increase' }))
    await waitFor(() => expect(Number(fillets()[0]!.radius.source)).toBeGreaterThan(2.5))
    await user.click(within(pop).getByRole('switch', { name: 'Segment 1 Fillet' }))
    await waitFor(() => expect(fillets()).toEqual([]))
  })

  /** Segment 1's fillet switched on in its popover (1.6 mm), the popover closed again. */
  async function filletOnSegment1(user: {
    click(el: Element): Promise<void>
    keyboard(text: string): Promise<void>
  }) {
    await user.click(
      within(inspector()).getByRole('button', { name: 'Fillet at the end of Segment 1' }),
    )
    const pop = await screen.findByRole('dialog', { name: 'Fillet of Segment 1' })
    await user.click(within(pop).getByRole('switch', { name: 'Segment 1 Fillet' }))
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Fillet of Segment 1' })).toBeNull(),
    )
  }
  type Filleted = { fillets?: { vertex: number; radius: { source: string } }[] }

  it("shows the selected segment's fillet beside its corner in the view (DF476)", async () => {
    const { user, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    await filletOnSegment1(user)
    // its row is selected: the radius beside the corner; another row: none
    expect(await within(editor()).findByTestId('shape-pin')).toHaveTextContent(/^R 1\.6/)
    await user.click(within(inspector()).getByRole('button', { name: /^Segment 2:/ }))
    await waitFor(() => expect(within(editor()).queryByTestId('shape-pin')).toBeNull())
  })

  it('edits the fillet note in place: Enter one undo step, Escape nothing, a refusal Not applied (DF484)', async () => {
    const { user, bridge, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    await filletOnSegment1(user)
    const radius = () => (shape().items[0] as Filleted).fillets?.[0]?.radius.source
    await waitFor(() => expect(radius()).toBe('1.6'))
    const note = await within(editor()).findByRole('button', {
      name: 'Segment 1 Fillet, R 1.60 mm',
    })
    const input = () => within(editor()).getByLabelText('Segment 1 Fillet', { selector: 'input' })
    // a click opens a compact field with the value selected; Enter sends one edit
    await user.click(note)
    await waitFor(() => expect(input()).toHaveFocus())
    expect(input()).toHaveValue('1.6')
    const sent = itemUpdates(bridge).length
    await user.keyboard('2.5{Enter}')
    await waitFor(() => expect(radius()).toBe('2.5'))
    expect(itemUpdates(bridge)).toHaveLength(sent + 1)
    expect(
      await within(editor()).findByRole('button', { name: 'Segment 1 Fillet, R 2.50 mm' }),
    ).toBeVisible()
    await user.click(within(editorWindow).getByRole('button', { name: /^Undo/ }))
    await waitFor(() => expect(radius()).toBe('1.6'))
    // Escape closes it unchanged
    await user.click(within(editor()).getByTestId('shape-pin'))
    await waitFor(() => expect(input()).toHaveFocus())
    await user.keyboard('9{Escape}')
    await waitFor(() => expect(within(editor()).queryByTestId('shape-pin-edit')).toBeNull())
    expect(itemUpdates(bridge)).toHaveLength(sent + 1)
    expect(radius()).toBe('1.6')
    // a refused value stays as Not applied with its error until Escape drops it (DF117, DF449)
    await user.click(within(editor()).getByTestId('shape-pin'))
    await waitFor(() => expect(input()).toHaveFocus())
    await user.keyboard('100{Enter}')
    expect(
      await within(editor()).findByText('Is too large for the neighbouring segments'),
    ).toBeVisible()
    expect(input()).toHaveValue('100')
    expect(within(editor()).getByText(/^Not applied/)).toBeVisible()
    expect(within(editor()).getByTestId('shape-invalid')).toBeInTheDocument()
    expect(radius()).toBe('1.6')
    input().focus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(within(editor()).queryByTestId('shape-invalid')).toBeNull())
    expect(within(editor()).queryByTestId('shape-pin-edit')).toBeNull()
    expect(within(editor()).getByTestId('shape-pin')).toHaveTextContent(/^R 1\.60/)
  })

  it('DF513: a too-large fillet note is wide, says the unit and offers Use R max', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    await filletOnSegment1(user)
    const radius = () => (shape().items[0] as Filleted).fillets?.[0]?.radius.source
    await waitFor(() => expect(radius()).toBe('1.6'))
    await user.click(await within(editor()).findByTestId('shape-pin'))
    const input = () => within(editor()).getByLabelText('Segment 1 Fillet', { selector: 'input' })
    await waitFor(() => expect(input()).toHaveFocus())
    await user.keyboard('100{Enter}')
    const note = await within(editor()).findByTestId('shape-pin-edit')
    expect(note).toHaveAttribute('data-wide')
    expect(await within(note).findByText('Not applied: the part still uses 1.6 mm')).toBeVisible()
    const fix = within(note).getByRole('button', { name: /^Use R \d+(\.\d+)? mm$/ })
    const max = Number(/R ([\d.]+)/.exec(fix.textContent ?? '')![1])
    expect(max).toBeGreaterThan(1.6)
    expect(max).toBeLessThan(100)
    await user.click(fix)
    await waitFor(() => expect(Number(radius())).toBe(max))
    await waitFor(() => expect(within(editor()).queryByTestId('shape-invalid')).toBeNull())
  })

  it('drags the fillet handle on its arc: one gesture, clamped to the corner (DF484)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    await filletOnSegment1(user)
    const radius = () => Number((shape().items[0] as Filleted).fillets?.[0]?.radius.source)
    await waitFor(() => expect(radius()).toBe(1.6))
    await waitFor(() => expect(handle('fillet.1')).not.toBeNull())
    // outward from the corner along its diagonal: the radius grows
    const [cx, cy] = at(handle('seg.0.to'))
    const [mx, my] = at(handle('fillet.1'))
    const ux = (mx - cx) / Math.hypot(mx - cx, my - cy)
    const uy = (my - cy) / Math.hypot(mx - cx, my - cy)
    expect(handle('fillet.1').getAttribute('aria-label')).toMatch(/^Fillet radius, R 1\.60 mm/)
    drag('fillet.1', [
      [ux * 10, uy * 10],
      [ux * 20, uy * 20],
    ])
    await waitFor(() => expect(radius()).toBeGreaterThan(1.6))
    const grown = radius()
    await user.click(within(editorWindow).getByRole('button', { name: /^Undo/ }))
    await waitFor(() => expect(radius()).toBe(1.6))
    expect(grown).toBeGreaterThan(1.6)
    // far past what the corner takes (10 mm, the whole side): clamped, never invalid
    drag('fillet.1', [[ux * 2000, uy * 2000]])
    await waitFor(() => expect(radius()).toBeGreaterThan(5))
    expect(radius()).toBeLessThanOrEqual(10)
    expect(within(editor()).queryByTestId('shape-invalid')).toBeNull()
  })

  it("shows a closed path's fillet at its start too (DF485)", async () => {
    const { user, bridge, part, shape, addShape } = await renderShapes()
    await addShape('Path')
    const update = (args: Record<string, unknown>) =>
      bridge.call('design.shape.item.update', {
        partId: part().id,
        shapeId: shape().id,
        index: 0,
        ...args,
      })
    const square = [
      ['10', '0'],
      ['10', '10'],
      ['0', '10'],
    ].map((to) => ({ kind: 'line', to }))
    // closed by its last segment ending at the start: that segment rounds vertex 0
    await update({
      start: ['0', '0'],
      closed: true,
      segments: [...square, { kind: 'line', to: ['0', '0'] }],
      fillets: [{ vertex: 0, radius: '2' }],
    })
    await user.click(await within(inspector()).findByRole('button', { name: /^Segment 4:/ }))
    expect(
      await within(editor()).findByRole('button', { name: 'Segment 4 Fillet, R 2.00 mm' }),
    ).toBeVisible()
    // closed by a closing line: "Fillet at start" (the Start row's) beside the first segment
    await update({ segments: square, fillets: [{ vertex: 0, radius: '3' }] })
    await user.click(await within(inspector()).findByRole('button', { name: /^Segment 1:/ }))
    expect(
      await within(editor()).findByRole('button', { name: 'Fillet at start, R 3.00 mm' }),
    ).toBeVisible()
    await user.click(within(inspector()).getByRole('button', { name: /^Segment 2:/ }))
    await waitFor(() => expect(within(editor()).queryByTestId('shape-pin')).toBeNull())
  })

  it("a refused Delete in the view is the inspector's refusal: Undo or an edit elsewhere ends it (DF488, DF489)", async () => {
    const { user, bridge, part, shape, addShape } = await renderShapes()
    await addShape('Path')
    // a U with a slot from the top: without segment 1 the closing diagonal crosses the slot
    const pts = [
      [10, 0],
      [10, 10],
      [6, 10],
      [6, 2],
      [4, 2],
      [4, 10],
      [0, 10],
    ]
    const update = (extra: Record<string, unknown> = {}) =>
      bridge.call('design.shape.item.update', {
        partId: part().id,
        shapeId: shape().id,
        index: 0,
        start: ['0', '0'],
        segments: pts.map(([x, y]) => ({ kind: 'line', to: [String(x), String(y)] })),
        closed: true,
        ...extra,
      })
    await update()
    const items = () => JSON.stringify(shape().items)
    const invalid = () => within(editor()).queryByTestId('shape-invalid')
    const refuseDelete = async () => {
      const kept = items()
      await user.click(await within(inspector()).findByRole('button', { name: /^Segment 1:/ }))
      editor().focus()
      await user.keyboard('{Delete}')
      await waitFor(() => expect(invalid()).toBeInTheDocument())
      expect(within(inspector()).getByText('Edit not made')).toBeVisible()
      expect(items()).toBe(kept)
    }
    await refuseDelete()
    // DF481: Undo discards the refusal, not the edit before it
    await user.click(within(editorWindow).getByRole('button', { name: /^Undo not applied value/ }))
    await waitFor(() => expect(invalid()).toBeNull())
    expect(within(inspector()).queryByText('Edit not made')).toBeNull()
    expect((shape().items[0] as { segments: unknown[] }).segments).toHaveLength(7)
    // an edit from elsewhere (an agent) ends it too: never a marker over a valid stored shape
    await refuseDelete()
    await update({ start: ['0', '0.5'] })
    await waitFor(() => expect(invalid()).toBeNull())
    expect(within(inspector()).queryByText('Edit not made')).toBeNull()
    // a taken Delete: the segment goes, one undo step, the toast
    await user.click(within(inspector()).getByRole('button', { name: /^Segment 7:/ }))
    editor().focus()
    await user.keyboard('{Delete}')
    await waitFor(() =>
      expect((shape().items[0] as { segments: unknown[] }).segments).toHaveLength(6),
    )
    expect(await screen.findByText('Removed segment 7')).toBeInTheDocument()
    expect(invalid()).toBeNull()
  })

  it('adds a new item beside the shape, not on the path start at the origin (DF477)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await pathOfThree(user)
    await waitFor(() =>
      expect((shape().items[0] as { segments: unknown[] }).segments).toHaveLength(3),
    )
    await pressKey(user, within(inspector()).getByRole('button', { name: 'Add item' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Circle' }))
    await waitFor(() => expect(shape().items).toHaveLength(2))
    const centre = (shape().items[1] as { center: { source: string }[] }).center
    // the 10 mm square: right of it with a 10 mm gap, Ø 20, at mid-height
    expect(centre.map((q) => Number(q.source))).toEqual([30, 10])
  })

  it('moves a segment with Alt+arrows and removes it with Delete on its number', async () => {
    const { user, bridge, shape, addShape } = await renderShapes()
    await addShape('Path')
    const list = await pathOfThree(user)
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3))
    const segs = () => (shape().items[0] as { segments: { to: unknown }[] }).segments
    // open: a swapped closed square would cross itself (refused)
    await user.click(within(inspector()).getByRole('switch', { name: 'Closed' }))
    await waitFor(() => expect(shape().items[0]).toMatchObject({ closed: false }))
    const before = segs().map((x) => x.to)
    within(list)
      .getByRole('button', { name: /^Segment 2:/ })
      .focus()
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await waitFor(() => expect(segs().map((x) => x.to)).toEqual([before[1], before[0], before[2]]))
    within(list)
      .getByRole('button', { name: /^Segment 2:/ })
      .focus()
    await user.keyboard('{Delete}')
    await waitFor(() => expect(segs()).toHaveLength(2))
    expect(itemUpdates(bridge).at(-1)!.args).toMatchObject({ index: 0 })
    expect(await screen.findByText('Removed segment 2')).toBeInTheDocument()
    // every row has its own remove button; the last segment can go too (an empty path)
    await user.click(within(list).getByRole('button', { name: 'Remove segment 2' }))
    await user.click(within(list).getByRole('button', { name: 'Remove segment 1' }))
    await waitFor(() => expect(segs()).toHaveLength(0))
  })

  it("opens a segment row's actions by right-click and Shift+F10 (DF70)", async () => {
    const { user, shape, addShape, unmount } = await renderShapes()
    await addShape('Path')
    // one window in the document for axe (two would repeat its landmarks)
    unmount()
    const list = await pathOfThree(user)
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3))
    expect(list).toHaveAccessibleDescription(/Shift\+F10 opens its actions/)
    const segs = () => (shape().items[0] as { segments: { to: unknown }[] }).segments
    const before = segs().map((x) => x.to)
    // the open menu hides the rest from the accessibility tree (modal), hence `hidden`
    const rows = () => within(list).getAllByRole('listitem', { hidden: true })
    await user.pointer({ keys: '[MouseRight]', target: rows()[2]! })
    const menu = await screen.findByRole('menu', { name: 'Actions for segment 3' })
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Move segment 3 upAlt+↑', 'Move segment 3 downAlt+↓', 'Remove segment 3Delete'])
    expect(within(menu).getByRole('menuitem', { name: /^Move segment 3 down/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(rows()[2]).toHaveAttribute('data-selected')
    await expectNoAxeViolations()
    await user.click(within(menu).getByRole('menuitem', { name: /^Remove segment 3/ }))
    await waitFor(() => expect(segs().map((x) => x.to)).toEqual(before.slice(0, 2)))
    expect(await screen.findByText('Removed segment 3')).toBeInTheDocument()
    // Shift+F10 on row 2's number: the same menu; focus comes back to it
    const num = within(list).getByRole('button', { name: /^Segment 2:/ })
    num.focus()
    await user.keyboard('{Shift>}{F10}{/Shift}')
    const menu2 = await screen.findByRole('menu', { name: 'Actions for segment 2' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(menu2).not.toBeInTheDocument())
    await waitFor(() => expect(num).toHaveFocus())
  })

  it('shares the undo history with the project window, both ways (DF94)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await retype(user, field('Length'), '60{Enter}')
    await waitFor(() => expect(shape().items[0]).toMatchObject({ length: { source: '60' } }))
    // the project window's Undo names the editor window's step and reverts it
    const projectWindow = screen.getByRole('banner', { name: 'Main toolbar' })
    const undo = await within(projectWindow).findByRole('button', {
      name: /^Undo Change Rectangle length/,
    })
    await user.click(undo)
    await waitFor(() => expect(field('Length')).toHaveValue('40'))
    // the editor window's Redo (its own toolbar) brings it back
    const toolbar = within(editorWindow).getByRole('banner', { name: 'Shape Editor toolbar' })
    await user.click(await within(toolbar).findByRole('button', { name: /^Redo / }))
    await waitFor(() => expect(field('Length')).toHaveValue('60'))
  })

  it('heads its shape list as an inspector group with icon buttons (DF497)', async () => {
    const { addShape } = await renderShapes()
    await addShape('Rectangle')
    const list = within(editorWindow).getByRole('navigation', { name: 'Shapes' })
    expect(within(list).getByRole('heading', { name: 'Shapes', level: 3 })).toBeInTheDocument()
    const add = within(list).getByRole('button', { name: 'Add shape' })
    const imp = within(list).getByRole('button', { name: 'Import drawing…' })
    // icon buttons: the name is the tooltip's, no visible label
    expect(add).toHaveTextContent('')
    expect(imp).toHaveTextContent('')
  })

  it('names the part and the edited shape in its toolbar (DF495)', async () => {
    const { part, addShape } = await renderShapes()
    await addShape('Rectangle')
    const toolbar = within(editorWindow).getByRole('banner', { name: 'Shape Editor toolbar' })
    const crumbs = await within(toolbar).findByTestId('shape-editor-crumbs')
    await waitFor(() =>
      expect(crumbs).toHaveTextContent(`Part ${part().name}›, shape Shape 1`, {
        normalizeWhitespace: true,
      }),
    )
  })

  it('tints the operations using the edited shape in the project window until it closes (DF94)', async () => {
    const { d, part, bridge, project } = await renderShapes()
    const partId = part().id
    const src = { kind: 'ui', id: 'test' } as const
    await d.dispatch(
      'design.pocket.add',
      {
        partId,
        shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '25' },
        depth: '5',
      },
      src,
    )
    await d.dispatch('design.shape.convert', { partId, operationId: 'pocket1' }, src)
    act(() => bridge.emitShapeEditorTarget({ partId, shapeId: 'shape1' }))
    await waitFor(() =>
      expect(bridge.shapeEditorShown.at(-1)).toEqual({ partId, shapeId: 'shape1' }),
    )
    // the project window's 3D view says which operations it tints
    const users = /Shape 1 in the Shape Editor, used by Pocket 1\./
    expect(await screen.findByText(users)).toBeInTheDocument()
    // no shape chosen in the editor: nothing tinted
    act(() => bridge.emitShapeEditorTarget({ partId, shapeId: null }))
    await waitFor(() => expect(bridge.shapeEditorShown.at(-1)).toEqual({ partId, shapeId: null }))
    await waitFor(() => expect(screen.queryByText(users)).toBeNull())
    act(() => bridge.emitShapeEditorTarget({ partId, shapeId: 'shape1' }))
    expect(await screen.findByText(users)).toBeInTheDocument()
    // main says the editor window closed
    act(() => project.emitShapeEditorShown(null))
    await waitFor(() => expect(screen.queryByText(users)).toBeNull())
  })

  it('without a shape, says how to choose one; Window → Shape Editor asks for the shown part (DF94)', async () => {
    const { bridge, project, part } = await renderShapes()
    project.emitMenu('window.shapeEditor')
    await waitFor(() =>
      expect(project.shapeEditorOpens).toEqual([{ partId: part().id, shapeId: null }]),
    )
    expect(await within(editorWindow).findByText('No shape chosen')).toBeInTheDocument()
    expect(
      within(editorWindow).getByText('Choose a shape from the list, or add one.'),
    ).toBeInTheDocument()
    expect(within(editorWindow).queryByRole('region', { name: 'Shape Editor' })).toBeNull()
    // adding from the editor window's own list edits the new shape there, no open request
    within(shapesList()).getByRole('button', { name: 'Add shape' }).focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Circle' }))
    await within(inspector()).findByRole('region', { name: 'Items' })
    expect(project.shapeEditorOpens).toHaveLength(1)
    expect(bridge.calls.filter((c) => c.name === 'design.shape.add')).toHaveLength(1)
  })

  it('has no axe violations in the Shape Editor window: list, inspector and flat view', async () => {
    const { container, addShape, unmount } = await renderShapes()
    await addShape('Path')
    // the project window leaves: two windows in one document would repeat their landmarks
    unmount()
    await waitFor(() => expect(editor().querySelector('[data-handle]')).not.toBeNull())
    await expectNoAxeViolations(container)
  })

  it('"Offset…" on a shape row makes a new shape offsetting it, opened in the editor (U3)', async () => {
    const { user, project, part, shape, addShape } = await renderShapes()
    await addShape('Rectangle')
    await addShape('Path')
    await waitFor(() => expect(part().shapes).toHaveLength(2))
    const dialog = await shapesGroup()
    // a closed shape offers it; an open path says why not (its Closed switch is off below)
    fireEvent.contextMenu(within(dialog).getByRole('button', { name: /^Shape 1/ }))
    let menu = await screen.findByRole('menu', { name: 'Actions for Shape 1' })
    await user.click(within(menu).getByRole('menuitem', { name: /^Offset…/ }))
    const offset = await screen.findByRole('dialog', { name: 'Offset Shape 1' })
    expect(within(offset).queryByRole('combobox', { name: 'Source' })).toBeNull()
    expect(within(offset).getByLabelText('Distance', { selector: 'input' })).toHaveValue('2')
    await retype(user, within(offset).getByLabelText('Distance', { selector: 'input' }), '3{Enter}')
    await user.click(within(offset).getByRole('radio', { name: 'Inward' }))
    await user.click(within(offset).getByRole('button', { name: 'Create offset' }))
    await waitFor(() => expect(part().shapes).toHaveLength(3))
    const made = shape(2)
    expect(made.name).toBe('Shape 1 offset')
    expect(made.items).toEqual([
      expect.objectContaining({
        kind: 'offset',
        op: 'add',
        shapeId: shape(0).id,
        direction: 'inward',
        distance: expect.objectContaining({ source: '3' }),
      }),
    ])
    expect(project.calls.filter((c) => c.name === 'design.shape.add')).toHaveLength(3)
    // the dialogs close and the editor window shows the new shape: its item names the source
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const items = await within(inspector()).findByRole('list', { name: 'Items in order' })
    expect(within(items).getByText('Offset 3 inward · Shape 1')).toBeInTheDocument()
    expect(field('Distance')).toHaveValue('3')
    // an open path: the entry is there but says why it cannot be chosen
    await user.click(within(shapesList()).getByRole('button', { name: /^Shape 2/ }))
    await within(inspector()).findByRole('region', { name: 'Items' })
    // a new path is empty (DF320): an empty one cannot be offset either
    fireEvent.contextMenu(within(shapesList()).getByRole('button', { name: /^Shape 2/ }))
    menu = await screen.findByRole('menu', { name: 'Actions for Shape 2' })
    expect(within(menu).getByRole('menuitem', { name: /^Offset…/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.keyboard('{Escape}')
    for (let k = 0; k < 2; k++) await addSegment(user)
    await waitFor(() =>
      expect((shape(1).items[0] as { segments: unknown[] }).segments).toHaveLength(2),
    )
    await user.click(within(inspector()).getByRole('switch', { name: 'Closed' }))
    await waitFor(() => expect(shape(1).items[0]).toMatchObject({ closed: false }))
    fireEvent.contextMenu(within(shapesList()).getByRole('button', { name: /^Shape 2/ }))
    menu = await screen.findByRole('menu', { name: 'Actions for Shape 2' })
    const entry = within(menu).getByRole('menuitem', { name: /^Offset…/ })
    expect(entry).toHaveAttribute('aria-disabled', 'true')
    expect(within(menu).getByText('An open path cannot be offset yet.')).toBeInTheDocument()
  })

  it('"Add item" → "Offset…" adds an offset of another shape; a refusal stays in the dialog (U3)', async () => {
    const { user, part, shape, addShape } = await renderShapes()
    await addShape('Circle')
    await addShape('Rectangle')
    await waitFor(() => expect(part().shapes).toHaveLength(2))
    await pressKey(user, within(inspector()).getByRole('button', { name: 'Add item' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Offset…' }))
    const offset = await screen.findByRole('dialog', { name: 'Add offset item to Shape 2' })
    // the source: closed shapes other than this one (Shape 1, preselected)
    expect(within(offset).getByRole('combobox', { name: 'Source' })).toHaveTextContent('Shape 1')
    // an inward offset of Ø 20 by 15 leaves nothing: refused, shown here, the dialog stays
    await retype(
      user,
      within(offset).getByLabelText('Distance', { selector: 'input' }),
      '15{Enter}',
    )
    await user.click(within(offset).getByRole('radio', { name: 'Inward' }))
    await pressKey(user, within(offset).getByRole('button', { name: 'Add item' }))
    expect(await within(offset).findByText('The offset was not made')).toBeInTheDocument()
    expect(shape(1).items).toHaveLength(1)
    // outward works: the item is added and selected
    await user.click(within(offset).getByRole('radio', { name: 'Outward' }))
    await pressKey(user, within(offset).getByRole('button', { name: 'Add item' }))
    await waitFor(() => expect(shape(1).items.map((i) => i.kind)).toEqual(['rectangle', 'offset']))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(inspector()).getByLabelText('Source', { selector: 'input' })).toHaveValue(
      'Shape 1',
    )
  })

  it('HL6: every item field of each kind has its help tip; More › opens its article', async () => {
    const { user, bridge, addShape, unmount } = await renderShapes()
    // a segment field's tip is its short label's (aria-describedby, checked below; DF320)
    // (the shared Round control, RoundField, is the operations area's and tested there)
    const inCell = (el: HTMLElement) =>
      (el.closest('[data-help-article="shape-editor#segments"]') !== null &&
        el.closest('[aria-describedby]') !== null) ||
      el.getAttribute('aria-label') === 'Round' ||
      (el as HTMLInputElement).labels?.[0]?.textContent === 'Round'
    const missing: string[] = []
    let checked = 0
    for (const kind of ['Rectangle', 'Circle', 'Obround', 'Polygon', 'Path']) {
      await addShape(kind)
      await within(inspector()).findByRole('region', { name: 'Items' })
      // a new path is empty (DF320): a line and an arc show every segment field
      if (kind === 'Path') {
        await pathOfThree(user)
        await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
        await user.click(await screen.findByRole('option', { name: 'Arc' }))
        await within(inspector()).findByLabelText('Segment 2 Radius', { selector: 'input' })
      }
      const r = untipped(inspector(), inCell)
      missing.push(...r.missing.map((x) => `${kind}: ${x}`))
      checked += r.checked
    }
    // the segment fields: each described by its short label's tip
    const segField = (label: string) =>
      within(inspector()).getByLabelText(label, { selector: 'input' }).closest('[aria-describedby]')
    expect(segField('Segment 1 End X')).toHaveAccessibleDescription(/^Where the segment ends/)
    expect(segField('Segment 2 Radius')).toHaveAccessibleDescription(/^How tightly the arc curves/)
    // an offset item (of Shape 1, from "Add item" → "Offset…"), and the dialog's own fields
    await pressKey(user, within(inspector()).getByRole('button', { name: 'Add item' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Offset…' }))
    const dialog = await screen.findByRole('dialog', { name: /^Add offset item to/ })
    const d = untipped(dialog)
    missing.push(...d.missing.map((x) => `Offset dialog: ${x}`))
    checked += d.checked
    await pressKey(user, within(dialog).getByRole('button', { name: 'Add item' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const o = untipped(inspector(), inCell)
    missing.push(...o.missing.map((x) => `Offset: ${x}`))
    checked += o.checked
    expect(missing).toEqual([])
    // (the segment fields are checked by their descriptions above, not counted here)
    expect(checked).toBeGreaterThanOrEqual(20)
    // Corner radius's tip on a rectangle: Typical and More ›, which opens its article; axe open
    unmount()
    await user.click(within(shapesList()).getByRole('button', { name: /^Shape 1/ }))
    const corner = (
      await within(inspector()).findByLabelText('Corner radius', { selector: 'input' })
    ).closest<HTMLElement>('[data-help-article]')!
    expect(corner).toHaveAttribute('data-help-article', 'inside-corner-radius')
    await user.hover(within(corner).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Typical1.6 mm (1/8″ end mill)')
    await expectNoAxeViolations(editorWindow)
    await user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(bridge.helpOpens.at(-1)).toBe('inside-corner-radius')
  })

  it('has no axe violations in the "Offset…" dialog (U3)', async () => {
    const { user, addShape, unmount } = await renderShapes()
    await addShape('Rectangle')
    unmount()
    await pressKey(user, within(inspector()).getByRole('button', { name: 'Add item' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Offset…' }))
    const offset = await screen.findByRole('dialog', { name: 'Add offset item to Shape 1' })
    expect(within(offset).getByText('No other closed shape to offset.')).toBeInTheDocument()
    expect(within(offset).getByRole('button', { name: 'Add item' })).toBeDisabled()
    await expectNoAxeViolations(offset)
  })
})

describe('shape curves (DF456, DF458/DF479)', () => {
  type Q = { source: string }
  type Seg = { kind: string; to: Q[]; c1?: Q[]; c2?: Q[]; smooth?: Q }
  type Path = { start: Q[]; segments: Seg[]; fillets?: { vertex: number; radius: Q; smooth?: Q }[] }
  const threeLines = async (user: {
    click(el: Element): Promise<void>
    keyboard(text: string): Promise<void>
  }) => {
    for (let k = 0; k < 3; k++) await addSegment(user)
  }

  it('adds a Curve with its C1/C2 fields; Line ↔ Curve keeps the end point', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    const segs = () => (shape().items[0] as unknown as Path).segments
    await addSegment(user, 'Curve')
    await waitFor(() =>
      expect(segs().map((x) => x.kind)).toEqual(['line', 'line', 'line', 'bezier']),
    )
    const curve = segs()[3]!
    // a new Curve is the line it replaces: control points at its thirds
    const from = segs()[2]!.to.map((q) => Number(q.source))
    const to = curve.to.map((q) => Number(q.source))
    expect(curve.c1!.map((q) => Number(q.source))).toEqual([
      +(from[0]! + (to[0]! - from[0]!) / 3).toFixed(3),
      +(from[1]! + (to[1]! - from[1]!) / 3).toFixed(3),
    ])
    expect(field('Segment 4 Control 1 X')).toBeInTheDocument()
    await retype(user, field('Segment 4 Control 2 Y'), '25{Enter}')
    await waitFor(() => expect(segs()[3]!.c2![1]!.source).toBe('25'))
    // no size entry for a Curve
    expect(within(inspector()).queryByRole('button', { name: 'Segment 4 by size' })).toBeNull()
    // the type select: Line → Curve and back keep the end point
    const end = segs()[1]!.to.map((q) => q.source)
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Curve' }))
    await waitFor(() => expect(segs()[1]!.kind).toBe('bezier'))
    expect(segs()[1]!.to.map((q) => q.source)).toEqual(end)
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Line' }))
    await waitFor(() => expect(segs()[1]).toEqual({ kind: 'line', to: segs()[1]!.to }))
  })

  it('a Curve beside a filleted corner keeps the fillet (C9); Make smooth aligns its handle', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    const item = () => shape().items[0] as unknown as Path
    await user.click(
      within(inspector()).getByRole('button', { name: 'Fillet at the end of Segment 1' }),
    )
    const pop = await screen.findByRole('dialog', { name: 'Fillet of Segment 1' })
    await user.click(within(pop).getByRole('switch', { name: 'Segment 1 Fillet' }))
    await waitFor(() => expect(item().fillets).toHaveLength(1))
    await user.keyboard('{Escape}')
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Curve' }))
    await waitFor(() => expect(item().segments[1]!.kind).toBe('bezier'))
    // D-se-5: the fillet rounds into the curve
    expect(item().fillets).toHaveLength(1)
    // bend C1 off the line before it: the corner reads as one; Make smooth puts it back on it
    await retype(user, field('Segment 2 Control 1 Y'), '3{Enter}')
    await waitFor(() => expect(item().segments[1]!.c1![1]!.source).toBe('3'))
    const list = within(inspector()).getByRole('list', { name: /Segments of Path 1/ })
    const rows = () => within(list).getAllByRole('listitem', { hidden: true })
    await user.pointer({ keys: '[MouseRight]', target: rows()[0]! })
    const menu = await screen.findByRole('menu', { name: 'Actions for segment 1' })
    expect(within(menu).getByRole('menuitem', { name: 'Make corner' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.click(within(menu).getByRole('menuitem', { name: 'Make smooth' }))
    // segment 1 runs along +x from the start: C1 lands on that line; the join has no corner left,
    // so its fillet goes in the same edit
    await waitFor(() => expect(Number(item().segments[1]!.c1![1]!.source)).toBe(0))
    expect(item().fillets ?? []).toEqual([])
  })

  it('DF519: a memoised row acts on the path as it is now, not as it last rendered', async () => {
    const { user, shape, addShape, project, part } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    await addSegment(user)
    const item = () => shape().items[0] as unknown as Path
    // row 4 selected; segment 1's end changes from outside the list (an agent, another window):
    // row 4 shows what it did, so it is not rendered again
    await user.click(within(inspector()).getByRole('button', { name: /^Segment 4: / }))
    const segments = () =>
      item().segments.map((x, k) => ({
        kind: x.kind,
        to: k === 0 ? ['33', x.to[1]!.source] : x.to.map((q) => q.source),
      }))
    await project.call('design.shape.item.update', {
      partId: part().id,
      shapeId: shape().id,
      index: 0,
      segments: segments(),
    })
    await waitFor(() => expect(field('Segment 1 End X')).toHaveValue('33'))
    // row 4's type, then its menu: each keeps segment 1's new end
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 4 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Arc' }))
    await waitFor(() => expect(item().segments[3]!.kind).toBe('arc'))
    expect(item().segments[0]!.to[0]!.source).toBe('33')
    await project.call('design.shape.item.update', {
      partId: part().id,
      shapeId: shape().id,
      index: 0,
      segments: item().segments.map((x, k) =>
        k === 0
          ? { kind: x.kind, to: ['34', x.to[1]!.source] }
          : {
              ...x,
              to: x.to.map((q) => q.source),
              ...('radius' in x ? { radius: (x as { radius: Q }).radius.source } : {}),
            },
      ),
    })
    await waitFor(() => expect(field('Segment 1 End X')).toHaveValue('34'))
    const list = within(inspector()).getByRole('list', { name: /Segments of Path 1/ })
    await user.pointer({
      keys: '[MouseRight]',
      target: within(list).getAllByRole('listitem', { hidden: true })[3]!,
    })
    const menu = await screen.findByRole('menu', { name: 'Actions for segment 4' })
    await user.click(within(menu).getByRole('menuitem', { name: /^Remove segment 4/ }))
    await waitFor(() => expect(item().segments).toHaveLength(3))
    expect(item().segments[0]!.to[0]!.source).toBe('34')
  })

  it('DF518: the Start row has Make smooth where a Curve leaves a closed path’s start', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    const item = () => shape().items[0] as unknown as Path
    const start = () => within(inspector()).getByRole('group', { name: 'Start point' })
    // lines only: no join to shape, no menu
    await user.pointer({ keys: '[MouseRight]', target: start() })
    expect(screen.queryByRole('menu', { name: 'Actions for the start point' })).toBeNull()
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 1 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Curve' }))
    await waitFor(() => expect(item().segments[0]!.kind).toBe('bezier'))
    await retype(user, field('Segment 1 Control 1 Y'), '3{Enter}')
    await waitFor(() => expect(item().segments[0]!.c1![1]!.source).toBe('3'))
    await user.pointer({ keys: '[MouseRight]', target: start() })
    const menu = await screen.findByRole('menu', { name: 'Actions for the start point' })
    await user.click(within(menu).getByRole('menuitem', { name: 'Make smooth' }))
    // C1 lands on the closing line's direction through the start
    await waitFor(() => {
      const p = item()
      const s = p.start.map((q) => Number(q.source))
      const last = p.segments.at(-1)!.to.map((q) => Number(q.source))
      const c1 = p.segments[0]!.c1!.map((q) => Number(q.source))
      const d = [s[0]! - last[0]!, s[1]! - last[1]!]
      const e = [c1[0]! - s[0]!, c1[1]! - s[1]!]
      expect(Math.abs(d[0]! * e[1]! - d[1]! * e[0]!)).toBeLessThan(1e-2 * Math.hypot(...d))
    })
  })

  it('a fillet at a Curve rounds into it (D-se-5)', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Curve' }))
    await waitFor(() =>
      expect((shape().items[0] as unknown as Path).segments[1]!.kind).toBe('bezier'),
    )
    await user.click(
      within(inspector()).getByRole('button', { name: 'Fillet at the end of Segment 1' }),
    )
    const pop = await screen.findByRole('dialog', { name: 'Fillet of Segment 1' })
    await user.click(within(pop).getByRole('switch', { name: 'Segment 1 Fillet' }))
    await waitFor(() => expect((shape().items[0] as unknown as Path).fillets).toHaveLength(1))
    expect(within(pop).queryByRole('alert')).toBeNull()
  })

  it('a press on a row’s control selects the row without scrolling the list (the click lands)', async () => {
    const { user, addShape } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    const scroll = vi.fn()
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
    Element.prototype.scrollIntoView = scroll
    try {
      await user.click(
        within(inspector()).getByRole('button', { name: 'Fillet at the end of Segment 1' }),
      )
      expect(await screen.findByRole('dialog', { name: 'Fillet of Segment 1' })).toBeVisible()
      expect(scroll).not.toHaveBeenCalled()
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollIntoView', had)
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it('a fillet’s Smoothing in %, with its echo when lowered to fit', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    const item = () => shape().items[0] as unknown as Path
    await user.click(
      within(inspector()).getByRole('button', { name: 'Fillet at the end of Segment 1' }),
    )
    const pop = await screen.findByRole('dialog', { name: 'Fillet of Segment 1' })
    await user.click(within(pop).getByRole('switch', { name: 'Segment 1 Fillet' }))
    const smooth = await within(pop).findByLabelText('Segment 1 Fillet smoothing', {
      selector: 'input',
    })
    // DF512: the popover's title names the corner, so its fields read Radius and Smoothing; the
    // empty Smoothing steps from 0 and shows no sentence
    const shown = [...pop.querySelectorAll('[data-label-text]')].map((e) => e.textContent)
    expect(shown).toEqual(['Radius', 'Smoothing'])
    expect(within(pop).getByLabelText('Segment 1 Fillet', { selector: 'input' })).toHaveAttribute(
      'aria-label',
      'Segment 1 Fillet',
    )
    await user.click(smooth)
    expect(within(pop).queryByText(/plain numbers/)).toBeNull()
    expect(within(pop).getByRole('slider', { name: 'Segment 1 Fillet smoothing' })).toBeVisible()
    await retype(user, smooth, '60{Enter}')
    await waitFor(() => expect(item().fillets![0]!.smooth?.source).toBe('60%'))
    // a radius that takes most of the 10 mm edges leaves room for less smoothing
    await retype(
      user,
      within(pop).getByLabelText('Segment 1 Fillet', { selector: 'input' }),
      '7{Enter}',
    )
    await waitFor(() =>
      expect(within(pop).getByText(/^Smoothing 60 % → \d+(\.\d+)? % fits$/)).toBeInTheDocument(),
    )
  })

  it('an arc row’s Smoothing shows its min R; rectangles take Corner smoothing', async () => {
    const { user, shape, addShape } = await renderShapes()
    await addShape('Path')
    await threeLines(user)
    await pressKey(user, within(inspector()).getByRole('combobox', { name: 'Segment 2 Type' }))
    await user.click(await screen.findByRole('option', { name: 'Arc' }))
    const smooth = await within(inspector()).findByLabelText('Segment 2 Smoothing', {
      selector: 'input',
    })
    await retype(user, smooth, '50{Enter}')
    await waitFor(() =>
      expect((shape().items[0] as unknown as Path).segments[1]!.smooth?.source).toBe('50%'),
    )
    expect(await within(inspector()).findByText(/^min R \d+\.\d\d mm$/)).toBeInTheDocument()
    // DF514: the Smoothing line says what it is, as X/Y/R do
    const line = smooth.closest('[class*="segSmooth"]')!
    expect(within(line as HTMLElement).getByText('Smooth')).toBeInTheDocument()
    await addShape('Rectangle')
    await retype(user, field('Corner smoothing'), '30{Enter}')
    await waitFor(() =>
      expect((shape(1).items[0] as { cornerSmooth?: Q }).cornerSmooth?.source).toBe('30%'),
    )
  })
})

describe('segment list helpers (DF320)', () => {
  it('DF516: the view chip moves under a narrow view toolbar; Used by on the name line', () => {
    const view = String(fs.readFileSync('src/renderer/src/viewport/ShapeView.module.css'))
    expect(view).toMatch(
      /@container shape-view \(max-width: 32rem\) \{\s*\.chip \{\s*top: calc\(var\(--space-2\) \+ 2\.5rem\);/,
    )
    const list = 'src/renderer/src/modes/design/ShapeList.module.css'
    expect(cssRule(list, '.select')['grid-template-areas']).toBe(
      "'tile name status' 'tile readout readout'",
    )
    expect(cssRule(list, '.text')).toEqual({ display: 'contents' })
  })

  it("DF511: the arc row's R box is as wide as the X box, at least 6rem", () => {
    expect(
      cssRule('src/renderer/src/modes/design/Design.module.css', '.segArc > :first-child'),
    ).toEqual({
      flex: '0 0 calc(50% - var(--space-1) / 2)',
      'min-width': '6rem',
    })
  })
  it('maps each old segment index to its index after a move', () => {
    expect(movedOrder(4, 2, 0)).toEqual([1, 2, 0, 3])
    expect(movedOrder(4, 0, 3)).toEqual([3, 0, 1, 2])
    expect(movedOrder(3, 1, 1)).toEqual([0, 1, 2])
  })

  it('says whether bounds are inside the view (a refit when they leave it)', () => {
    const v = { scale: 10, ox: 50, oy: 150 }
    expect(boundsInView({ min: [0, 0], max: [10, 10] }, v, 200, 200)).toBe(true)
    expect(boundsInView({ min: [0, 0], max: [20, 10] }, v, 200, 200)).toBe(false)
    expect(boundsInView({ min: [-6, 0], max: [10, 10] }, v, 200, 200)).toBe(false)
  })
})
