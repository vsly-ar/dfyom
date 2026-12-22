// @module-tag heavy
// The operation list by side (hardening DF1197) against the fake bridge bound to a real project
// runtime: one side is one flat list; with two the rows stand under foldable side headers, each
// side in design order; ↑/↓ walk rows and headers, a move stays in its side and lands next to its
// neighbour there, whatever lies between them in the design order; a folded side opens for a new
// selection; a multi-selection over sides keeps the design order. The canvas is stubbed.
// DF1200: the view turns to the selected item's side.
// Doc: docs/conventions/ui.md#operations-by-side-df1197, #the-selected-side-up-df1200
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { designPart } from './model'
import { selectedSide, sideUp } from './sides'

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

/** Pockets on the given faces, in design order. */
async function renderPockets(faces: readonly string[]) {
  const bridge: FakeBridge = createFakeBridge()
  const d: Dispatcher = await designDispatcher()
  const run = async (name: string, args: object) => {
    const r = await d.dispatch(name, args, ui)
    if (r.isErr()) throw new Error(JSON.stringify(r.unwrapErr()))
    return r.unwrap().value
  }
  const stock = (await run('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })) as { id: string }
  const { partId } = (await run('design.part.add', {
    name: 'Block',
    stockLibraryItemId: stock.id,
  })) as { partId: string }
  for (const [i, on] of faces.entries())
    await run('design.pocket.add', {
      partId,
      on,
      shape: { kind: 'rectangle', center: [`${12 + 15 * i}`, '30'], length: '10', width: '10' },
      depth: '3',
    })
  bridge.bind(d, 'p1', { file: '/p/block.dfyom' })
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const navigator = screen.getByRole('navigation', { name: 'Navigator' })
  const row = (n: number) =>
    within(navigator).findByRole('button', { name: new RegExp(`^Pocket ${n}\\b`) })
  await row(1)
  const order = () => (Object.values(d.doc.parts)[0] as PartDTO).operations.map((o) => o.id)
  const list = (side: string) =>
    within(navigator).getByRole('list', { name: `Operations in design order: ${side}` })
  const names = (side: string) =>
    within(list(side))
      .getAllByRole('button', { name: /^Pocket/ })
      .map((b) => /^Pocket \d/.exec(b.textContent)![0])
  const header = (side: string) =>
    within(navigator).getByRole('button', { name: new RegExp(`^${side} \\(\\d+\\)$`) })
  return { ...r, d, bridge, shell, navigator, row, order, names, header }
}

const T = 'stock.top'
const B = 'stock.bottom'

describe('operations by side (DF1197)', () => {
  it('one side: one flat list, no header', async () => {
    const { navigator } = await renderPockets([T, T])
    expect(
      within(navigator).getByRole('list', { name: 'Operations in design order' }),
    ).toBeInTheDocument()
    expect(navigator.querySelector('[data-side]')).toBeNull()
  })

  it('groups by side in design order; a floor belongs to its side; headers fold', async () => {
    const { user, names, header, navigator, row, shell } = await renderPockets([
      B,
      T,
      B,
      'pocket2.floor',
    ])
    expect(names('Top')).toEqual(['Pocket 2', 'Pocket 4'])
    expect(names('Bottom')).toEqual(['Pocket 1', 'Pocket 3'])
    expect([...navigator.querySelectorAll('[data-side]')].map((e) => e.getAttribute('data-side')))
      // the top first, whichever was made first
      .toEqual(['+z', '-z'])
    await expectNoAxeViolations()

    await user.click(header('Bottom'))
    expect(header('Bottom')).toHaveAttribute('aria-expanded', 'false')
    expect(within(navigator).queryByRole('button', { name: /^Pocket 1\b/ })).toBeNull()
    // selected elsewhere (the 3D view): its side opens
    act(() => shell.ui.getState().select('design', 'pocket3'))
    expect(await row(3)).toHaveAttribute('aria-pressed', 'true')
    expect(header('Bottom')).toHaveAttribute('aria-expanded', 'true')
  })

  it('arrow keys walk rows and headers; ← and → fold', async () => {
    const { user, header, row } = await renderPockets([T, B])
    ;(await row(1)).focus()
    await user.keyboard('{ArrowDown}')
    expect(header('Bottom')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(await row(2)).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowLeft}')
    expect(header('Bottom')).toHaveAttribute('aria-expanded', 'false')
    await user.keyboard('{ArrowDown}')
    expect(header('Bottom')).toHaveFocus()
    await user.keyboard('{ArrowRight}{ArrowDown}')
    expect(await row(2)).toHaveFocus()
  })

  it('a move stays in its side, over what other sides have between', async () => {
    const { user, names, order, row } = await renderPockets([T, B, B, T])
    ;(await row(4)).focus()
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await waitFor(() => expect(names('Top')).toEqual(['Pocket 4', 'Pocket 1']))
    expect(order()).toEqual(['pocket4', 'pocket1', 'pocket2', 'pocket3'])
    expect(await row(4)).toHaveFocus()
    // the first of its side goes no further
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    ;(await row(3)).focus()
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    expect(order()).toEqual(['pocket4', 'pocket1', 'pocket2', 'pocket3'])
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await waitFor(() => expect(names('Bottom')).toEqual(['Pocket 3', 'Pocket 2']))
    expect(order()).toEqual(['pocket4', 'pocket1', 'pocket3', 'pocket2'])
  })

  it('a range over sides selects what lies between in the list, kept in design order', async () => {
    const { user, row, shell } = await renderPockets([B, T, B])
    await user.click(await row(2))
    await user.keyboard('{Shift>}')
    await user.click(await row(1))
    await user.keyboard('{/Shift}')
    expect(shell.ui.getState().designMulti?.ids).toEqual(['pocket1', 'pocket2'])
  })
})

describe('the selected side up (DF1200)', () => {
  const view = () => screen.getByRole('region', { name: '3D viewport' })

  it('selecting turns the view to the side; nothing selected keeps it, the part row resets', async () => {
    const { user, row, navigator, shell } = await renderPockets([T, B, 'stock.side[1]'])
    await user.click(await row(1))
    expect(view()).not.toHaveAttribute('data-posed')
    await user.click(await row(2))
    expect(view()).toHaveAttribute('data-pose-up', '-z')
    expect(screen.getByTestId('pose-chip')).toHaveTextContent('Bottom up')
    act(() => shell.ui.getState().select('design', null))
    expect(view()).toHaveAttribute('data-pose-up', '-z')
    await user.click(await row(3))
    expect(view()).toHaveAttribute('data-pose-up', '+x')
    await user.click(within(navigator).getByRole('button', { name: 'Block' }))
    expect(view()).not.toHaveAttribute('data-posed')
  })

  it('off in the settings: the top stays up', async () => {
    const { user, row, shell } = await renderPockets([T, B])
    act(() => shell.settings.getState().update({ turnToSide: false }))
    await user.click(await row(2))
    expect(view()).not.toHaveAttribute('data-posed')
  })

  it('takes a floor’s side; the top needs no pose', async () => {
    const { d } = await renderPockets([B, 'pocket1.floor', T])
    const part = designPart(d.doc)!
    expect(selectedSide(part, 'pocket2')?.key).toBe('-z')
    expect(selectedSide(part, 'face:stock.bottom')).toBeUndefined()
    expect(sideUp(part, '-z')).toMatchObject({ label: 'Bottom up', pose: { n: [0, 0, -1] } })
    expect(sideUp(part, '+z')).toBeNull()
    expect(sideUp(part, 'gone')).toBeNull()
  })
})
