// @module-tag heavy
// DF890: the plane inspector's Falls toward against the fake bridge bound to a real design
// runtime, the 40_clamp case: a 45° plane on the bottom face hinged on the front reads "falls
// toward back"; choosing an edge writes the opposite hinge in one undo step; axe. The canvas is
// stubbed. Doc: docs/plans/proposal-plane-placement.md#slices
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

async function renderPlane() {
  const bridge = createFakeBridge()
  const d: Dispatcher = await designDispatcher('Clamp', 'mm')
  const run = async (name: string, args: object) => {
    const r = await d.dispatch(name, args, ui)
    if (r.isErr()) throw new Error(JSON.stringify(r.unwrapErr()))
    return r.unwrap().value
  }
  const stock = (await run('library.stock.add', {
    values: {
      name: 'Alu',
      shape: 'block',
      length: '100',
      width: '40',
      thickness: '10.1',
      material: { name: 'Aluminium 6061', class: 'aluminum' },
    },
  })) as { id: string }
  const { partId } = (await run('design.part.add', {
    name: 'Clamp',
    stockLibraryItemId: stock.id,
  })) as { partId: string }
  await run('design.plane.set', { partId, face: '-z', hinge: 'vMax', angle: '45°' })
  bridge.bind(d, 'p1', { file: '/p/clamp.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const navigator = screen.getByRole('navigation', { name: 'Navigator' })
  const row = await waitFor(() => {
    const b = navigator.querySelector<HTMLButtonElement>('[data-plane-row="plane1"] button')
    expect(b).not.toBeNull()
    return b!
  })
  expect(row).toHaveTextContent('Bottom · 45° · falls toward back')
  await r.user.click(row)
  await within(insp()).findByRole('heading', { name: 'Plane 1' })
  const plane = () => (Object.values(d.doc.parts)[0] as PartDTO).planes![0]!
  return { ...r, d, plane, bridge }
}

describe('the Planes list header (DF1189)', () => {
  it('folds the list and hides the planes in the view, both remembered in the settings', async () => {
    const { user, bridge } = await renderPlane()
    const list = screen.getByRole('region', { name: 'Planes' })
    const fold = within(list).getByRole('button', { name: 'Planes' })
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    await user.click(fold)
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(within(list).queryByRole('listitem')).toBeNull()
    expect(bridge.settingsPatches).toContainEqual({
      inspectorGroups: { 'navigator.planes': false },
    })

    const view = screen.getByRole('region', { name: '3D viewport' })
    const eye = within(list).getByRole('button', { name: 'Hide planes' })
    expect(view).toHaveAttribute('data-plane-sheets')
    await user.click(eye)
    expect(eye).toHaveAccessibleName('Show planes')
    expect(view).not.toHaveAttribute('data-plane-sheets')
    expect(bridge.settingsPatches).toContainEqual({ showPlanes: false })
    await expectNoAxeViolations()
    await user.click(eye)
    expect(view).toHaveAttribute('data-plane-sheets')
  })
})

describe('plane inspector: Falls toward (DF890)', () => {
  it('reads the fall, writes the opposite hinge in one undo step', async () => {
    const { user, d, plane } = await renderPlane()
    const readout = () => insp().querySelector('[data-plane-readout]')
    // the clamp's plane: hinged on the part's front, so it falls toward the back
    await waitFor(() => expect(readout()).toHaveTextContent('Bottom · 45° · falls toward back'))
    const toward = within(insp()).getByRole('combobox', { name: 'Falls toward' })
    expect(toward).toHaveTextContent('Back edge')
    expect(within(insp()).queryByText('Hinge edge')).toBeNull()
    await expectNoAxeViolations()

    await user.click(toward)
    await user.click(await screen.findByRole('option', { name: 'Front edge' }))
    await waitFor(() => expect(plane().hinge).toBe('vMin'))
    await waitFor(() => expect(readout()).toHaveTextContent('Bottom · 45° · falls toward front'))
    ;(await d.dispatch('history.undo', {}, ui)).unwrap()
    expect(plane().hinge).toBe('vMax')
    await waitFor(() => expect(readout()).toHaveTextContent('falls toward back'))
  })
})
