// @module-tag heavy
// The Line inspector's geometry (engraved-patterns.md § Simple Line, DF147) against the fake bridge
// bound to a real dispatcher with the node 2D port. SL1: the Path picker's "New shape…" (an open
// path, picked here and opened in the Shape Editor, one undo step), "Edit shape…" and the "Edit in
// Shape Editor" button; the pocket picker's "Edit shape…". The 3D canvas is stubbed.
// Doc: docs/modes/engraved-patterns.md#simple-line-straight-and-arc-hardening-df147,
// docs/conventions/ui.md#shape-in-the-operation-inspector
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { untipped } from '../../test/help-coverage'
import { expectNoAxeViolations, renderUi } from '../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ 'data-testid': id }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={id} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process
const port = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')

const src = { kind: 'ui', id: 'test' } as const
const WAVE = {
  kind: 'path',
  closed: false,
  start: ['0', '0'],
  segments: [{ kind: 'line', to: ['30', '0'] }],
}

async function renderLine() {
  const bridge: FakeBridge = createFakeBridge(undefined, 'project')
  const d: Dispatcher = await designDispatcher('Bracket', 'mm', { region2d: port })
  const stock = await d.dispatch(
    'library.stock.add',
    {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: 'Plywood', class: 'sheetGood' },
      },
    },
    src,
  )
  await d.dispatch(
    'design.part.add',
    { name: 'Bracket', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    src,
  )
  const partId = Object.keys(d.doc.parts)[0]!
  await d.dispatch('design.shape.add', { partId, items: [WAVE] }, src)
  bridge.bind(d, 'p1', { file: '/p/bracket.dfyom' })
  const shell = createShell(bridge, { region2d: Promise.resolve(Ok(port)) })
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const part = (): PartDTO => Object.values(d.doc.parts)[0]!
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  return { ...r, bridge, d, part, partId }
}

const navigator = () => screen.getByRole('navigation', { name: 'Navigator' })
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })

async function choose(
  user: { keyboard(t: string): Promise<void>; click(e: Element): Promise<void> },
  name: string,
  option: RegExp | string,
) {
  within(inspector()).getByRole('combobox', { name }).focus()
  await user.keyboard('{Enter}')
  const list = await screen.findByRole('listbox')
  await user.click(within(list).getByRole('option', { name: option }))
}

type Paths = { segment?: { start: unknown[]; end: unknown[] }; arc?: unknown; shapeId?: string }[]
const pathsOf = (p: PartDTO) => (p.operations[0] as unknown as { paths: Paths }).paths
const exact = (q: unknown) => {
  const e = (q as { exact: { num: string; den: string } }).exact
  return Number(e.num) / Number(e.den)
}
const field = (label: string) =>
  within(inspector()).getByLabelText(label, { selector: 'input' }) as HTMLInputElement

describe('Line inspector: Straight / Arc / Shape (DF147 SL2)', () => {
  it('HL6: every Line control has its help tip in each geometry and depth mode; More › opens its article', async () => {
    const { user, bridge, part } = await renderLine()
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await user.keyboard('{Enter}')
    const ops = within(await screen.findByRole('menu')).getByRole('group', { name: 'Operations' })
    await user.click(within(ops).getByRole('menuitem', { name: 'Line' }))
    await within(inspector()).findByRole('heading', { name: 'Line 1' })
    await user.click(within(inspector()).getByRole('button', { name: /^More/ }))
    const missing: string[] = []
    let checked = 0
    const check = (state: string) => {
      const r = untipped(inspector())
      missing.push(...r.missing.map((x) => `${state}: ${x}`))
      checked += r.checked
    }
    check('Straight')
    for (const mode of ['Start → end', 'From SVG levels', 'Cut', 'Through']) {
      await user.click(await within(inspector()).findByRole('radio', { name: mode }))
      await waitFor(() => expect(part().operations[0]).toHaveProperty('depth'))
      check(mode)
    }
    await user.click(within(inspector()).getByRole('radio', { name: 'Constant' }))
    await user.click(within(inspector()).getByRole('radio', { name: 'Arc' }))
    await waitFor(() => expect(pathsOf(part())[0]).toHaveProperty('arc'))
    check('Arc')
    await user.click(within(inspector()).getByRole('radio', { name: 'Shape' }))
    await within(inspector()).findByRole('combobox', { name: 'Path 1' })
    check('Shape')
    expect(missing).toEqual([])
    expect(checked).toBeGreaterThanOrEqual(30)
    const field = within(inspector())
      .getByRole('combobox', { name: 'Path 1' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'line-operation#geometry')
    await user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    await expectNoAxeViolations()
    await user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(bridge.helpOpens.at(-1)).toBe('line-operation#geometry')
  })

  it('Add → Line is Straight across the face; Arc, Parallel to an edge and Shape (converts)', async () => {
    const { user, part, d } = await renderLine()
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await user.keyboard('{Enter}')
    const ops = within(await screen.findByRole('menu')).getByRole('group', { name: 'Operations' })
    await user.click(within(ops).getByRole('menuitem', { name: 'Line' }))
    await within(inspector()).findByRole('heading', { name: 'Line 1' })
    expect(within(inspector()).getByRole('radio', { name: 'Straight' })).toBeChecked()
    // across the middle of the 100 × 60 top
    expect(pathsOf(part())[0]!.segment!.start.map(exact)).toEqual([0, 30])
    expect(pathsOf(part())[0]!.segment!.end.map(exact)).toEqual([100, 30])
    expect(within(inspector()).getByText('Length 100 mm')).toBeVisible()
    await user.clear(field('End u'))
    await user.type(field('End u'), '80{Enter}')
    await waitFor(() => expect(pathsOf(part())[0]!.segment!.end.map(exact)).toEqual([80, 30]))
    await expectNoAxeViolations(inspector())

    // Parallel to an edge: 22 mm from the front edge, across the whole face
    await user.click(within(inspector()).getByRole('button', { name: /^More/ }))
    await user.type(field('Distance from edge'), '22{Enter}')
    await waitFor(() => expect(pathsOf(part())[0]!.segment!.start.map(exact)).toEqual([0, 22]))
    expect(pathsOf(part())[0]!.segment!.end.map(exact)).toEqual([100, 22])

    // Arc keeps the ends and bulges to the left by a quarter of the chord
    await user.click(within(inspector()).getByRole('radio', { name: 'Arc' }))
    await waitFor(() => expect(pathsOf(part())[0]).toHaveProperty('arc'))
    expect(field('Through u').value).toMatch(/^50/)
    expect(field('Through v').value).toMatch(/^47/)
    expect(within(inspector()).getByText(/^Radius .* mm, sweep .*°$/)).toBeVisible()
    await expectNoAxeViolations(inspector())

    // Shape converts the arc into a named shape (one undo step) and shows the Path picker
    const before = d.history.undoable.length
    await user.click(within(inspector()).getByRole('radio', { name: 'Shape' }))
    await waitFor(() => expect(pathsOf(part())[0]!.shapeId).toBe('shape2'))
    expect(d.history.undoable).toHaveLength(before + 1)
    expect(within(inspector()).getByRole('combobox', { name: 'Path 1' })).toBeVisible()
    // and back to Straight: across the face's middle, the shape kept in the library
    await user.click(within(inspector()).getByRole('radio', { name: 'Straight' }))
    await waitFor(() => expect(pathsOf(part())[0]).toHaveProperty('segment'))
    expect(part().shapes).toHaveLength(2)
  })
})

describe('Line inspector: distance to the part wall (hardening DF156)', () => {
  it('with a side kept, Distance from edge places the wall: the slot moves to the offcut side', async () => {
    const { user, part, d, partId } = await renderLine()
    // drawn right to left; the chamfer keeps its left: the front (v = 0) side is the part
    await d.dispatch(
      'design.line.add',
      {
        partId,
        paths: [{ segment: { start: ['100', '40'], end: ['0', '40'] } }],
        depth: 'through',
      },
      src,
    )
    await d.dispatch(
      'design.chamfer.add',
      { partId, edgeOf: 'line1', width: '1', edgeSide: 'left' },
      src,
    )
    await user.click(await within(navigator()).findByRole('button', { name: /^Line 1/ }))
    await within(inspector()).findByRole('heading', { name: 'Line 1' })
    await user.click(within(inspector()).getByRole('button', { name: /^More/ }))
    expect(within(inspector()).getByRole('radio', { name: 'Part wall' })).toBeChecked()
    await user.type(field('Distance from edge'), '22{Enter}')
    // the design's Ø6 flat: centreline 22 + 3, still drawn right to left (the kept side holds)
    await waitFor(() => expect(pathsOf(part())[0]!.segment!.start.map(exact)).toEqual([100, 25]))
    expect(pathsOf(part())[0]!.segment!.end.map(exact)).toEqual([0, 25])
    await expectNoAxeViolations(inspector())
    // Centreline: the distance names the line's centre again
    await user.click(within(inspector()).getByRole('radio', { name: 'Centreline' }))
    await waitFor(() => expect(pathsOf(part())[0]!.segment!.start.map(exact)).toEqual([100, 22]))
  })
})

describe('Line inspector: Engrave | Cut (DF1198)', () => {
  it('Cut stores a slot with its width read out and no levels; Engrave gives a depth back', async () => {
    const { user, part } = await renderLine()
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await user.keyboard('{Enter}')
    const ops = within(await screen.findByRole('menu')).getByRole('group', { name: 'Operations' })
    await user.click(within(ops).getByRole('menuitem', { name: 'Line' }))
    await within(inspector()).findByRole('heading', { name: 'Line 1' })
    const radio = (name: string) => within(inspector()).getByRole('radio', { name })
    expect(radio('Engrave')).toBeChecked()
    await user.click(radio('From SVG levels'))
    await waitFor(() => expect(part().operations[0]).toMatchObject({ depth: { min: {} } }))
    // levels are an engraving's: the deepest stays
    await user.click(radio('Cut'))
    await waitFor(() => expect(part().operations[0]).toMatchObject({ cut: true }))
    expect(part().operations[0]).toMatchObject({ depth: { kind: 'length' } })
    expect(within(inspector()).queryByRole('radio', { name: 'From SVG levels' })).toBeNull()
    expect(within(inspector()).getByText('Slot 6 mm')).toBeVisible()
    await expectNoAxeViolations(inspector())
    // from Through back to Engrave: the default depth
    await user.click(radio('Through'))
    await waitFor(() => expect(part().operations[0]).toMatchObject({ depth: 'through' }))
    await user.click(radio('Engrave'))
    await waitFor(() => expect(part().operations[0]).not.toHaveProperty('cut'))
    expect(part().operations[0]).toMatchObject({ depth: { source: '0.5 mm' } })
    expect(within(inspector()).queryByText(/^Slot /)).toBeNull()
  })
})

describe('Line inspector: Through (DF147 SL3)', () => {
  it('Depth → Through stores a through Line, shows its note, and offers no fields', async () => {
    const { user, part } = await renderLine()
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await user.keyboard('{Enter}')
    const ops = within(await screen.findByRole('menu')).getByRole('group', { name: 'Operations' })
    await user.click(within(ops).getByRole('menuitem', { name: 'Line' }))
    await within(inspector()).findByRole('heading', { name: 'Line 1' })
    // DF1198: Through is a Cut's depth
    expect(within(inspector()).queryByRole('radio', { name: 'Through' })).toBeNull()
    await user.click(within(inspector()).getByRole('radio', { name: 'Cut' }))
    await user.click(await within(inspector()).findByRole('radio', { name: 'Through' }))
    await waitFor(() => expect(part().operations[0]).toMatchObject({ depth: 'through' }))
    // RL10: the Through note is the Depth mode field's (i) tip
    expect(
      within(inspector()).getByRole('radiogroup', { name: 'Depth' }),
    ).toHaveAccessibleDescription(/^Cuts through with a flat end mill/)
    expect(within(inspector()).queryByLabelText('Depth', { selector: 'input' })).toBeNull()
    await expectNoAxeViolations(inspector())
    // back to Constant: the default depth
    await user.click(within(inspector()).getByRole('radio', { name: 'Constant' }))
    await waitFor(() => expect(part().operations[0]).toMatchObject({ depth: { kind: 'length' } }))
    // DF1198: Shape mode offers Through too
    await user.click(within(inspector()).getByRole('radio', { name: 'Shape' }))
    await waitFor(() => expect(pathsOf(part())[0]!.shapeId).toBeDefined())
    await user.click(within(inspector()).getByRole('radio', { name: 'Through' }))
    await waitFor(() => expect(part().operations[0]).toMatchObject({ depth: 'through' }))
  })
})

describe('Line inspector: Tabs (DF1198 LC4)', () => {
  it('offers Add tabs for a Cut through along a closed shape, with the count, width and thickness', async () => {
    const { user, d, part, partId } = await renderLine()
    await d.dispatch(
      'design.shape.add',
      { partId, items: [{ kind: 'rectangle', center: ['0', '0'], length: '30', width: '20' }] },
      src,
    )
    // shape1 is open, shape2 closed
    await d.dispatch(
      'design.line.add',
      { partId, paths: [{ shapeId: 'shape1', center: ['50', '30'] }], depth: 'through' },
      src,
    )
    await user.click(await within(navigator()).findByRole('button', { name: /^Line 1/ }))
    await within(inspector()).findByRole('heading', { name: 'Line 1' })
    const add = () => within(inspector()).queryByRole('button', { name: 'Add tabs' })
    expect(add()).toBeNull()
    await choose(user, 'Path 1', 'Shape 2')
    await waitFor(() => expect(add()).not.toBeNull())
    const before = d.history.undoable.length
    await user.click(add()!)
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ tabs: { count: { source: '4' } } }),
    )
    expect(d.history.undoable.length).toBe(before + 1)
    expect(
      (await within(inspector()).findByLabelText('Tab count')) as HTMLInputElement,
    ).toHaveValue('4')
    expect(untipped(inspector()).missing).toEqual([])
    await expectNoAxeViolations(inspector())
    await user.clear(field('Tab width'))
    await user.type(field('Tab width'), '5{Enter}')
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ tabs: { width: { source: '5' } } }),
    )
    await user.click(within(inspector()).getByRole('button', { name: 'Remove tabs' }))
    await waitFor(() => expect('tabs' in part().operations[0]!).toBe(false))
    expect(add()).not.toBeNull()
  })
})

describe('Line inspector: Shape Editor access (DF147 SL1)', () => {
  it('"New shape…" in the Path picker adds an open path, picks it and opens it, one undo step', async () => {
    const { user, d, part, partId, bridge } = await renderLine()
    await d.dispatch(
      'design.line.add',
      { partId, paths: [{ shapeId: 'shape1', center: ['50', '30'] }] },
      src,
    )
    await user.click(await within(navigator()).findByRole('button', { name: /^Line 1/ }))
    await within(inspector()).findByRole('heading', { name: 'Line 1' })
    const before = d.history.undoable.length
    await choose(user, 'Path 1', 'New shape…')
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({
        paths: [{ shapeId: 'shape2', center: [{ source: '50' }, { source: '30' }] }],
      }),
    )
    expect(part().shapes?.[1]?.items[0]).toMatchObject({ kind: 'path', closed: false })
    await waitFor(() =>
      expect(bridge.shapeEditorOpens).toEqual([{ partId: part().id, shapeId: 'shape2' }]),
    )
    expect(d.history.undoable).toHaveLength(before + 1)
    // the Line stays selected with the new shape chosen
    expect(within(inspector()).getByRole('heading', { name: 'Line 1' })).toBeVisible()
    // "Edit shape…" and the button open the picked shape again
    await choose(user, 'Path 1', 'Edit shape…')
    await user.click(within(inspector()).getByRole('button', { name: 'Edit in Shape Editor' }))
    expect(bridge.shapeEditorOpens).toEqual([
      { partId: part().id, shapeId: 'shape2' },
      { partId: part().id, shapeId: 'shape2' },
      { partId: part().id, shapeId: 'shape2' },
    ])
    expect(part().operations[0]).toMatchObject({ paths: [{ shapeId: 'shape2' }] })
    await expectNoAxeViolations(inspector())
  })

  it('the pocket picker lists "Edit shape…" for a named shape', async () => {
    const { user, d, part, partId, bridge } = await renderLine()
    await d.dispatch(
      'design.shape.add',
      { partId, items: [{ kind: 'circle', center: ['0', '0'], diameter: '20' }] },
      src,
    )
    await d.dispatch(
      'design.pocket.add',
      {
        partId,
        shape: { kind: 'named', shapeId: 'shape2', center: ['50', '30'] },
        depth: '2',
      },
      src,
    )
    await user.click(await within(navigator()).findByRole('button', { name: /^Pocket 1/ }))
    await within(inspector()).findByRole('heading', { name: 'Pocket 1' })
    await choose(user, 'Shape', 'Edit shape…')
    expect(bridge.shapeEditorOpens).toEqual([{ partId: part().id, shapeId: 'shape2' }])
    expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', shapeId: 'shape2' } })
  })
})
