// @module-tag heavy
// DF1196: a sloped floor's negative depth in the Design inspector, against the fake bridge bound to
// a real design runtime: the Depth field takes a minus while the floor is Sloped, Runs out says how
// far from the shallow end the slope meets the surface, Flat is refused at Depth and changes
// nothing; axe. The canvas is stubbed. Doc: docs/modes/sloped-floor.md#implementation-nd-3
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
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
const insp = () => screen.getByRole('complementary', { name: 'Inspector' })

async function renderPocket() {
  const bridge = createFakeBridge()
  const d: Dispatcher = await designDispatcher('Seat', 'mm')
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
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })) as { id: string }
  const { partId } = (await run('design.part.add', {
    name: 'Seat',
    stockLibraryItemId: stock.id,
  })) as { partId: string }
  await run('design.plane.set', { partId, hinge: 'vMin', angle: '15°' })
  await run('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '20' },
    depth: '1',
    slope: 'plane1',
  })
  bridge.bind(d, 'p1', { file: '/p/seat.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const navigator = screen.getByRole('navigation', { name: 'Navigator' })
  await r.user.click((await within(navigator).findAllByRole('button', { name: /^Pocket 1/ }))[0]!)
  await within(insp()).findByRole('heading', { name: 'Pocket 1' })
  const pocket = () =>
    (Object.values(d.doc.parts)[0] as PartDTO).operations[0] as {
      depth: { source: string }
      slope?: string
    }
  return { ...r, pocket }
}

describe('a sloped floor with a negative depth (DF1196)', () => {
  it('Edit plane opens the plane the floor lies on (UXD-09)', async () => {
    const { user } = await renderPocket()
    await user.click(within(insp()).getByRole('button', { name: 'Edit plane' }))
    expect(await within(insp()).findByRole('heading', { name: 'Plane 1' })).toBeInTheDocument()
    expect(insp().querySelector('[data-plane-inspector="plane1"]')).not.toBeNull()
  })

  it('takes a minus, reads where it runs out, and stays when Flat is refused', async () => {
    const { user, pocket } = await renderPocket()
    const readout = () => insp().querySelector('[data-run-out]')
    const depth = () => within(insp()).getByRole('combobox', { name: 'Depth' })
    expect(readout()).toBeNull()
    await user.clear(depth())
    await user.type(depth(), '-2{Enter}')
    await waitFor(() => expect(pocket().depth.source).toMatch(/^-2/))
    await waitFor(() => expect(readout()).toHaveTextContent('Runs out 7.46 mm'))
    await expectNoAxeViolations()

    // a flat floor needs its depth below the surface: said at Depth, nothing changed
    await user.click(within(insp()).getByRole('radio', { name: 'Flat' }))
    await waitFor(() => expect(depth()).toHaveAccessibleDescription(/greater than 0/))
    expect(pocket().slope).toBe('plane1')
    expect(within(insp()).getByRole('radio', { name: 'Sloped' })).toBeChecked()

    // so high that nothing is cut any more: the refusal says from where on it cuts
    await user.clear(depth())
    await user.type(depth(), '-9{Enter}')
    await waitFor(() =>
      expect(depth()).toHaveAccessibleDescription(/cuts nothing: .* starts to cut/i),
    )
    expect(pocket().depth.source).toMatch(/^-2/)
  })
})
