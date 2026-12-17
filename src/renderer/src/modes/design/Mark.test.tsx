// @module-tag heavy
// DF234 LZ7: a laser mark in Design against the fake bridge bound to a real project runtime: Add ›
// Mark adds and selects a 20 × 10 rectangle; its inspector wears a Laser chip, has the shape, On
// and Fill but no Tool field; Fill sends `fill` and back. The canvas is stubbed.
// Doc: docs/modes/design-mark.md#ui
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { PartDTO } from '../../../../core/design/part.dto'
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

describe('a laser mark in Design (LZ7)', () => {
  it('Add › Mark: a Laser chip, the shape, On and Fill, no Tool; Fill sends fill and back', async () => {
    const bridge: FakeBridge = createFakeBridge()
    const d = await designDispatcher()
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
      <ShellProvider shell={createShell(bridge)}>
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
})
