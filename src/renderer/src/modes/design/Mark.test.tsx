// @module-tag heavy
// DF234 LZ7, DF1362: a laser mark in Design against the fake bridge bound to a real project runtime: Add ›
// Mark adds and selects a 20 × 10 rectangle; its inspector wears a Laser chip, has the shape, On
// and Fill but no Tool field; Fill sends `fill` and back; it follows an
// imported drawing or a new shape from its picker. The canvas is stubbed.
// Doc: docs/modes/design-mark.md#ui
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createInProcessWorkers, memoryFiles } from '../../../../core/commands/jobs'
import type { PartDTO } from '../../../../core/design/part.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const ui = { kind: 'ui', id: 'test' } as const
const navigator = () => screen.getByRole('navigation', { name: 'Navigator' })
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="20mm" viewBox="0 0 60 20">' +
  '<rect id="square" x="5" y="5" width="10" height="10"/>' +
  '<path id="stroke" d="M 25 10 L 45 10"/></svg>'

const LOGO = '/drawings/logo.svg'
const files = memoryFiles(new Map([[LOGO, new TextEncoder().encode(SVG)]]))
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process
const port = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')

async function addMark() {
  const bridge: FakeBridge = createFakeBridge()
  const d = await designDispatcher('Sign', 'mm', {
    region2d: port,
    workers: createInProcessWorkers({ region2d: () => Ok(port), files }),
  })
  const stock = await d.dispatch(
    'library.stock.add',
    {
      values: {
        name: 'Board',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: 'Birch plywood', class: 'sheetGood' },
      },
    },
    ui,
  )
  await d.dispatch(
    'design.part.add',
    { name: 'Sign', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    ui,
  )
  bridge.bind(d, 'p1', { file: '/p/sign.dfyom' })
  const { user } = renderUi(
    <ShellProvider shell={createShell(bridge, { region2d: Promise.resolve(Ok(port)) })}>
      <App />
    </ShellProvider>,
  )
  await user.click(screen.getByRole('button', { name: 'Inspector' }))
  const part = (): PartDTO => Object.values(d.doc.parts)[0]!
  within(navigator()).getByRole('button', { name: 'Add' }).focus()
  await user.keyboard('{Enter}')
  const menu = await screen.findByRole('menu')
  await user.click(within(menu).getByRole('menuitem', { name: 'Mark' }))
  await waitFor(() => expect(part().operations).toHaveLength(1))
  return { user, d, part, bridge }
}

const choose = async (
  user: Awaited<ReturnType<typeof addMark>>['user'],
  name: string,
  option: string | RegExp,
) => {
  await user.click(await within(inspector()).findByRole('combobox', { name }))
  await user.click(await screen.findByRole('option', { name: option }))
}

describe('a laser mark in Design (LZ7)', () => {
  it('Add › Mark: a Laser chip, the shape, On and Fill, no Tool; Fill sends fill and back', async () => {
    const { user, part } = await addMark()
    const op = part().operations[0]!
    expect(op).toMatchObject({ kind: 'mark', on: 'stock.top' })
    const shape = (op.kind === 'mark' ? op.shape : {}) as Record<string, unknown>
    const source = (k: string) => (shape[k] as { source?: string } | undefined)?.source
    expect([shape['kind'], source('length'), source('width'), source('cornerRadius')]).toEqual([
      'rectangle',
      '20 mm',
      '10 mm',
      '0',
    ])
    const panel = inspector()
    expect(await within(panel).findByRole('heading', { name: 'Mark 1' })).toBeInTheDocument()
    expect(within(panel).getByText('Laser')).toBeInTheDocument()
    expect(within(panel).queryByRole('combobox', { name: /Tool/ })).toBeNull()
    expect(within(panel).queryByText('Tool')).toBeNull()
    expect(within(panel).getByRole('heading', { name: 'Mark' })).toBeInTheDocument()
    const outline = within(panel).getByRole('radio', { name: 'Outline' })
    expect(outline).toBeChecked()
    await expectNoAxeViolations()

    await user.click(within(panel).getByRole('radio', { name: 'Fill' }))
    await waitFor(() => expect(part().operations[0]).toMatchObject({ fill: true }))
    await user.click(within(panel).getByRole('radio', { name: 'Outline' }))
    await waitFor(() => expect(part().operations[0]).not.toHaveProperty('fill'))
  })

  it('follows a drawing imported from its picker, one undo step (DF1362)', async () => {
    const { user, d, part, bridge } = await addMark()
    bridge.setFileChoice({ svg: LOGO })
    const before = d.history.undoable.length
    await choose(user, 'Shape', 'Import drawing…')
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    // the areas as one shape, the open paths beside it
    expect(within(options).getByRole('combobox', { name: 'Shapes' })).toHaveTextContent(
      'One per file',
    )
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: 'Imported 2 shapes' })
    // the closed area and the open stroke: one mark of both (DF1364)
    expect(within(report).getByText('Mark 1 now draws 2 shapes as one.')).toBeVisible()
    await user.click(within(report).getByRole('button', { name: 'Close' }))
    expect(part().operations[0]).toMatchObject({
      shape: { kind: 'named', shapeId: 'shape1', moreShapeIds: ['shape2'] },
    })
    expect(d.history.undoable).toHaveLength(before + 1)
    expect(within(inspector()).getByRole('combobox', { name: 'Shape' })).toHaveTextContent(
      '2 shapes',
    )

    // the open stroke: traced, and with Fill the finding that it cannot be filled
    const stroke = part().shapes!.find((x) => x.id === 'shape2')!
    await choose(user, 'Shape', new RegExp(`^${stroke.name}`))
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { shapeId: 'shape2' } }),
    )
    // the shape's own fields: placement and scale, no rectangle's size
    const panel = inspector()
    expect(within(panel).queryByRole('spinbutton', { name: /^Length/ })).toBeNull()
    expect(within(panel).queryByText('Side')).toBeNull()
    expect(within(panel).queryByText(/Corner/)).toBeNull()
    expect(within(panel).getByRole('combobox', { name: 'Scale' })).toBeVisible()
    await user.click(within(panel).getByRole('combobox', { name: 'Shape' }))
    expect(
      await screen.findByRole('option', { name: new RegExp(`^${stroke.name}`) }),
    ).toHaveAccessibleDescription('Used by 1')
    await expectNoAxeViolations()
    await user.keyboard('{Escape}')
    await d.dispatch('history.undo', {}, ui)
    await d.dispatch('history.undo', {}, ui)
    expect(part().shapes ?? []).toHaveLength(0)
    expect(part().operations[0]).toMatchObject({ shape: { kind: 'rectangle' } })
  })

  it('lists the shapes it draws: edited, taken out and added there, one undo step each (DF1364)', async () => {
    const { user, d, part, bridge } = await addMark()
    bridge.setFileChoice({ svg: LOGO })
    await choose(user, 'Shape', 'Import drawing…')
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: 'Imported 2 shapes' })
    await user.click(within(report).getByRole('button', { name: 'Close' }))
    const panel = inspector()
    const list = await within(panel).findByRole('listbox', { name: 'Drawn shapes' })
    const rows = () => within(list).getAllByRole('option')
    expect(rows()).toHaveLength(2)
    expect(rows()[0]).toHaveAttribute('aria-selected', 'true')

    // Fill: the square is filled; what happens to the stroke is said beside it
    await user.click(within(panel).getByRole('radio', { name: 'Fill' }))
    expect(await within(panel).findByText('1 · traced')).toBeVisible()
    await expectNoAxeViolations()

    // the keyboard: down to the stroke, Enter edits it, Delete takes it out of the mark only
    list.focus()
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(bridge.shapeEditorOpens.at(-1)).toMatchObject({ shapeId: 'shape2' }))
    const before = d.history.undoable.length
    await user.keyboard('{Delete}')
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { shapeId: 'shape1' } }),
    )
    expect(part().operations[0]).not.toHaveProperty('shape.moreShapeIds')
    expect(part().shapes).toHaveLength(2)
    expect(d.history.undoable).toHaveLength(before + 1)
    await waitFor(() => expect(within(panel).queryByRole('listbox')).toBeNull())
    expect(within(panel).getByRole('combobox', { name: 'Add shape' })).toHaveFocus()

    // back in, and a new one beside them
    const stroke = part().shapes!.find((x) => x.id === 'shape2')!
    await choose(user, 'Add shape', new RegExp(`^${stroke.name}`))
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { moreShapeIds: ['shape2'] } }),
    )
    await choose(user, 'Add shape', 'New shape…')
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({
        shape: { shapeId: 'shape1', moreShapeIds: ['shape2', 'shape3'] },
      }),
    )
    // another choice in Shape draws that one alone
    await choose(user, 'Shape', 'Circle')
    await waitFor(() => expect(part().operations[0]).toMatchObject({ shape: { kind: 'circle' } }))
  })

  it('New shape… draws a new one and opens it, one undo step; Circle switches back (DF1362)', async () => {
    const { user, d, part, bridge } = await addMark()
    const before = d.history.undoable.length
    await choose(user, 'Shape', 'New shape…')
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', shapeId: 'shape1' } }),
    )
    expect(d.history.undoable).toHaveLength(before + 1)
    await waitFor(() => expect(bridge.shapeEditorOpens.at(-1)).toMatchObject({ shapeId: 'shape1' }))
    await choose(user, 'Shape', 'Circle')
    await waitFor(() => expect(part().operations[0]).toMatchObject({ shape: { kind: 'circle' } }))
  })
})
