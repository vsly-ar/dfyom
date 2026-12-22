// @module-tag heavy
// Corner reliefs in the inspector and the 3D view, against the fake bridge bound to a real project
// runtime: the Corners group's Relief, Notch wall, All or Pick and the list of corners; Pick
// corners (the Scene's loop pick: a corner's ring toggles it, a T-bone's second ring moves its
// notch, one undo step each, Escape ends); an outside profile. The canvas is stubbed; the Scene's
// props are captured.
// Doc: docs/modes/corner-reliefs.md#ui
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO, ReliefsDTO } from '../../../../core/design/part.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { openInspectorGroup } from '../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import type { SceneProps } from '../../viewport/Scene'

const scene: { props: SceneProps | undefined } = { props: undefined }

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']}>{children}</div>
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: (props: SceneProps) => {
    scene.props = props
    return null
  },
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))
vi.mock('../../viewport/ViewCube', () => ({ ViewCube: () => null }))

const ui = { kind: 'ui', id: 'test' } as const
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process
const port = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')
const partId = (d: Dispatcher) => Object.keys(d.doc.parts)[0]!

/** A sharp 40 × 20 pocket. */
async function pocket(d: Dispatcher): Promise<void> {
  const run = async (name: string, args: object) =>
    (await d.dispatch(name, { partId: partId(d), ...args }, ui)).unwrap()
  await run('design.pocket.add', {
    shape: {
      kind: 'rectangle',
      center: ['30', '20'],
      length: '40',
      width: '20',
      cornerRadius: '0',
    },
    depth: '4',
  })
}

async function renderPocket() {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Bracket', 'mm', { region2d: port })
  const run = async (name: string, args: object) => (await d.dispatch(name, args, ui)).unwrap()
  const stock = await run('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  await run('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  await run('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: (stock.value as { id: string }).id,
  })
  await pocket(d)
  bridge.bind(d, 'p1', { file: '/p/lid.dfyom' })
  const shell = createShell(bridge, { region2d: Promise.resolve(Ok(port)) })
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  await r.user.click(await within(navigator()).findByRole('button', { name: /^Pocket 1/ }))
  await within(inspector()).findByRole('heading', { name: 'Pocket 1' })
  const reliefs = (): ReliefsDTO | undefined => {
    const op = (Object.values(d.doc.parts)[0] as PartDTO).operations.find((o) => o.id === 'pocket1')
    return op?.kind === 'pocket' ? op.reliefs : undefined
  }
  const choose = async (label: string, option: string) => {
    await r.user.click(await within(inspector()).findByRole('combobox', { name: label }))
    await r.user.click(await screen.findByRole('option', { name: option }))
  }
  return { ...r, bridge, d, shell, reliefs, choose }
}

const navigator = () => screen.getByRole('navigation', { name: 'Navigator' })
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
const corners = () => within(inspector()).getByRole('list', { name: 'Corners' })
const loops = () => scene.props?.loopPick?.loops ?? []
const click = (label: string) => {
  const l = loops().find((x) => x.label === label)
  expect(l, `${label} of ${loops().map((x) => x.label)}`).toBeDefined()
  act(() => scene.props!.loopPick!.onToggle(l!.key, false))
}

describe('corner reliefs', () => {
  it('Relief adds dogbones, T-bones on a wall and takes them away again', async () => {
    const { user, reliefs, choose } = await renderPocket()
    expect(reliefs()).toBeUndefined()
    // DF1195: the field pictures the choice, a dogbone without one
    const picture = () =>
      inspector().querySelector('svg[data-icon^="relief"]')?.getAttribute('data-icon')
    await within(inspector()).findByRole('combobox', { name: 'Relief' })
    expect(picture()).toBe('reliefDogbone')
    await choose('Relief', 'Dogbone')
    await waitFor(() => expect(reliefs()).toMatchObject({ kind: 'dogbone' }))
    expect(picture()).toBe('reliefDogbone')
    expect(reliefs()).not.toHaveProperty('corners')
    // dogbones of every corner: nothing to list
    expect(within(inspector()).queryByRole('list', { name: 'Corners' })).toBeNull()
    const clearance = within(inspector()).getByLabelText('Clearance', { selector: 'input' })
    await user.clear(clearance)
    await user.type(clearance, '0.1{Enter}')
    await waitFor(() => expect(reliefs()).toHaveProperty('clearance.source', '0.1'))

    await choose('Relief', 'T-bone')
    await waitFor(() => expect(reliefs()).toMatchObject({ kind: 'tbone' }))
    await waitFor(() => expect(picture()).toBe('reliefTbone'))
    expect(reliefs()).toHaveProperty('clearance.source', '0.1')
    await waitFor(() => expect(within(corners()).getAllByRole('listitem')).toHaveLength(4))
    const wall = (corner: string) =>
      within(corners()).getByRole('radiogroup', { name: `${corner}: notch wall` })
    expect(within(wall('Front left')).getByRole('radio', { name: 'Along X' })).toBeChecked()
    await user.click(within(wall('Front left')).getByRole('radio', { name: 'Along Y' }))
    await waitFor(() => expect(reliefs()?.cornerWalls).toEqual([{ corner: 0, wall: 'a' }]))
    expect(within(wall('Front right')).getByRole('radio', { name: 'Along X' })).toBeChecked()
    await expectNoAxeViolations()
    // the wall of all of them: the corner's own goes
    await user.click(within(inspector()).getByRole('radio', { name: 'Shorter' }))
    await waitFor(() => expect(reliefs()).toMatchObject({ tboneWall: 'shorter' }))
    expect(reliefs()).not.toHaveProperty('cornerWalls')
    expect(within(wall('Front right')).getByRole('radio', { name: 'Along Y' })).toBeChecked()

    await choose('Relief', 'None')
    await waitFor(() => expect(reliefs()).toBeUndefined())
  })

  it('Pick: the rings in the 3D view and the list choose corners, one undo step each', async () => {
    const { user, d, reliefs, choose } = await renderPocket()
    await choose('Relief', 'T-bone')
    await waitFor(() => expect(reliefs()).toBeDefined())
    expect(scene.props?.loopPick ?? null).toBeNull()
    await user.click(within(inspector()).getByRole('radio', { name: 'Pick' }))
    await waitFor(() => expect(reliefs()?.corners).toEqual([0, 1, 2, 3]))
    await waitFor(() => expect(loops()).toHaveLength(8))
    expect(
      within(screen.getByRole('region', { name: '3D viewport' })).getByRole('status'),
    ).toHaveTextContent('Pick corners for Pocket 1 · the second ring moves a notch · Esc to finish')

    click('Back right')
    await waitFor(() => expect(reliefs()?.corners).toEqual([0, 1, 3]))
    await waitFor(() => expect(loops().find((l) => l.label === 'Back right')?.state).toBe('free'))
    // a corner left out has no notch to move
    expect(loops().map((l) => l.label)).not.toContain('Back right · along Y')
    expect(within(corners()).getByRole('checkbox', { name: 'Back right' })).not.toBeChecked()
    click('Front right · along Y')
    await waitFor(() => expect(reliefs()?.cornerWalls).toEqual([{ corner: 1, wall: 'b' }]))
    ;(await d.dispatch('history.undo', {}, ui)).unwrap()
    await waitFor(() => expect(reliefs()).not.toHaveProperty('cornerWalls'))
    expect(reliefs()?.corners).toEqual([0, 1, 3])

    // the same from the list, by keyboard
    within(corners()).getByRole('checkbox', { name: 'Back right' }).focus()
    await user.keyboard(' ')
    await waitFor(() => expect(reliefs()?.corners).toEqual([0, 1, 2, 3]))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(scene.props?.loopPick ?? null).toBeNull())
    expect(reliefs()?.corners).toEqual([0, 1, 2, 3])
    const pick = within(inspector()).getByRole('button', { name: 'Pick corners' })
    await user.click(pick)
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    await expectNoAxeViolations()
    await user.click(within(inspector()).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(scene.props?.loopPick ?? null).toBeNull())
    await user.click(within(inspector()).getByRole('radio', { name: 'All' }))
    await waitFor(() => expect(reliefs()).not.toHaveProperty('corners'))
  })

  it('an outside profile has Corners too; one on the line has not', async () => {
    const { user, d } = await renderPocket()
    ;(
      await d.dispatch(
        'design.profile.add',
        {
          partId: partId(d),
          shape: { kind: 'rectangle', center: ['50', '30'], length: '80', width: '50' },
          side: 'outside',
        },
        ui,
      )
    ).unwrap()
    await user.click(await within(navigator()).findByRole('button', { name: /^Profile 1/ }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    const group = await openInspectorGroup(user, inspector(), 'Corners')
    expect(within(group).getByRole('combobox', { name: 'Relief' })).toHaveTextContent('None')
    await user.click(within(inspector()).getByRole('radio', { name: 'On line' }))
    await waitFor(() =>
      expect(within(inspector()).queryByRole('button', { name: /^Corners/ })).toBeNull(),
    )
  })
})
