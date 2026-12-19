// @module-tag heavy
// Stock and part PF2 in Design, against the fake bridge bound to a real project runtime: the Stock
// dialog's Part group (an unframed part shows its whole stock; a new size and a corner go with
// Update stock as one undo step; back to Centred), the navigator line, the 3D view's frame (its
// rect, the handles only while the part itself is selected, a drag's commit and the overlays
// moved with the frame), and a part with cut operations keeping its frame. The canvas is stubbed;
// the Scene's props are captured.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2, docs/conventions/ui.md#stock-dialog-df11df13
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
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
const partOf = (d: Dispatcher) => Object.values(d.doc.parts)[0] as PartDTO

/** A 100 × 60 × 20 part without a frame, a 40 × 20 pocket at (30, 20). */
async function renderPart(cut = false) {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Bracket', 'mm', { region2d: port })
  const run = async (name: string, args: object) => (await d.dispatch(name, args, ui)).unwrap()
  await run('design.part.add', {
    name: 'Lid',
    stock: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  const partId = partOf(d).id
  await run('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['30', '20'], length: '40', width: '20' },
    depth: '4',
  })
  if (cut) {
    await run('design.part.update', { partId, frame: { size: ['80', '50'] } })
    await run('design.part.update', { partId, alreadyCut: ['pocket1'] })
  }
  bridge.bind(d, 'p1', { file: '/p/lid.dfyom' })
  const shell = createShell(bridge, { region2d: Promise.resolve(Ok(port)) })
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await within(navigator()).findByRole('button', { name: /^Pocket 1/ })
  return { ...r, d, partId }
}

const navigator = () => screen.getByRole('navigation', { name: 'Navigator' })
const readout = () => within(navigator()).getByRole('button', { name: /^Stock: / })

describe('the part frame in Design (stock and part PF2)', () => {
  it('sets the part on its stock in the Stock dialog; the navigator and the 3D view follow', async () => {
    const { user, d, partId } = await renderPart()
    // an unframed part: the line names the stock only, the view draws no frame
    expect(readout()).toHaveTextContent(/^Stock: 100 × 60 × 20 · Birch ply$/)
    await waitFor(() => expect(scene.props?.partFrame).toBeNull())

    await user.click(readout())
    const dialog = await screen.findByRole('dialog', { name: 'Stock' })
    const part = within(dialog).getByRole('region', { name: 'Part' })
    // the whole stock, centred
    expect(within(part).getByRole('combobox', { name: 'Part length (X)' })).toHaveValue('100')
    expect(within(part).getByRole('combobox', { name: 'Part width (Y)' })).toHaveValue('60')
    expect(within(part).getByRole('radio', { name: 'Centred' })).toBeChecked()
    // a smaller part at a corner of its own
    const retype = async (name: string, value: string) => {
      const field = within(part).getByRole('combobox', { name })
      await user.clear(field)
      await user.type(field, `${value}{Enter}`)
    }
    await retype('Part length (X)', '80')
    await retype('Part width (Y)', '40')
    await user.click(within(part).getByRole('radio', { name: 'At corner' }))
    // At corner starts where the centred part was
    expect(within(part).getByRole('combobox', { name: 'Corner X' })).toHaveValue('10')
    expect(within(part).getByRole('combobox', { name: 'Corner Y' })).toHaveValue('10')
    await retype('Corner X', '6')
    await expectNoAxeViolations()
    const revision = d.revision
    await user.click(within(dialog).getByRole('button', { name: 'Update stock' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    // one command, one undo step: the frame as typed
    expect(d.revision).toBe(revision + 1)
    expect(partOf(d).frame?.size.map((q) => q.source)).toEqual(['80', '40'])
    expect(partOf(d).frame?.at?.map((q) => q.source)).toEqual(['6', '10'])
    await waitFor(() =>
      expect(readout()).toHaveTextContent(/^Stock: 100 × 60 × 20 · Part 80 × 40 · Birch ply$/),
    )

    // the 3D view: the frame, its handles while the part itself is selected
    await waitFor(() =>
      expect(scene.props?.partFrame?.rect).toEqual({ x: 6, y: 10, length: 80, width: 40 }),
    )
    expect(scene.props?.partFrame?.editable).toBe(true)
    await user.click(within(navigator()).getByRole('button', { name: /^Pocket 1/ }))
    await waitFor(() => expect(scene.props?.partFrame?.editable).toBe(false))
    // the pocket's overlays moved with the frame: its anchor (centre) at (30, 20) + (6, 10)
    expect(scene.props?.anchor?.at).toEqual([36, 30, 0])
    expect(scene.props?.frame?.origin).toEqual([6, 10, 0])

    // a drag of the frame is one `design.part.update`: snapped to the centre it is centred again
    await user.click(within(navigator()).getByRole('button', { name: 'Lid' }))
    await waitFor(() => expect(scene.props?.partFrame?.editable).toBe(true))
    const moved = scene.props!.partFrame!.onCommit!({
      x: 10,
      y: 10,
      length: 80,
      width: 40,
      centred: true,
    })
    await act(async () => {
      expect(await moved).toBe(true)
    })
    expect(d.revision).toBe(revision + 2)
    expect(partOf(d).frame?.at).toBeUndefined()
    await waitFor(() =>
      expect(scene.props?.partFrame?.rect).toEqual({ x: 10, y: 10, length: 80, width: 40 }),
    )

    // back to the whole stock in the dialog: the frame goes
    await user.click(readout())
    const again = await screen.findByRole('dialog', { name: 'Stock' })
    const group = within(again).getByRole('region', { name: 'Part' })
    expect(within(group).getByRole('radio', { name: 'Centred' })).toBeChecked()
    const length = within(group).getByRole('combobox', { name: 'Part length (X)' })
    await user.clear(length)
    await user.type(length, '100{Enter}')
    const width = within(group).getByRole('combobox', { name: 'Part width (Y)' })
    await user.clear(width)
    await user.type(width, '60{Enter}')
    await user.click(within(again).getByRole('button', { name: 'Update stock' }))
    await waitFor(() => expect(again).not.toBeInTheDocument())
    expect(partOf(d).frame).toBeUndefined()
    await waitFor(() => expect(scene.props?.partFrame).toBeNull())
    expect(partId).toBe(partOf(d).id)
  })

  it('keeps the frame of a part with cut operations (read-only, no handles)', async () => {
    const { user } = await renderPart(true)
    await waitFor(() => expect(scene.props?.partFrame?.rect).toBeDefined())
    expect(scene.props?.partFrame?.editable).toBe(false)
    await user.click(readout())
    const dialog = await screen.findByRole('dialog', { name: 'Stock' })
    const part = within(dialog).getByRole('region', { name: 'Part' })
    expect(within(part).getByText(/Already cut on this stock/)).toBeVisible()
    expect(within(part).getByLabelText('Part length (X)')).toHaveAttribute('readonly')
    expect(within(part).getByRole('radio', { name: 'Centred' })).toBeDisabled()
    await expectNoAxeViolations()
  })
})
