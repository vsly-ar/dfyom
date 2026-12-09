// @module-tag heavy
// The layer joint inspector (DF185) against the fake bridge bound to a real design runtime: a
// tray (a cut-out profile round a pocket 6 mm in) with a ridge; the read-out (height · inner glue
// flat), Side to Groove (Clearance appears), a width that leaves under 0.5 mm of inner glue flat
// warned at Width, axe. The canvas is stubbed.
// Doc: docs/modes/layer-joints.md#tests, docs/conventions/ui.md#layer-joint-inspector
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { untippedFeature } from '../../test/feature-coverage'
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
const partId = (d: Dispatcher) => Object.keys(d.doc.parts)[0]!
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process
const port = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')
const insp = () => screen.getByRole('complementary', { name: 'Inspector' })

async function renderJoint() {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Tray', 'mm', { region2d: port })
  const run = async (name: string, args: object) => {
    const r = await d.dispatch(name, args, ui)
    if (r.isErr()) throw new Error(JSON.stringify(r.unwrapErr()))
    return r.unwrap().value
  }
  const stock = (await run('library.stock.add', {
    values: {
      name: 'Ply',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '10',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })) as { id: string }
  await run('design.part.add', { name: 'Tray', stockLibraryItemId: stock.id })
  const p = partId(d)
  await run('design.shape.add', {
    partId: p,
    items: [{ kind: 'obround', op: 'add', center: ['0', '0'], length: '80', width: '44' }],
  })
  await run('design.shape.add', {
    partId: p,
    items: [{ kind: 'offset', op: 'add', shapeId: 'shape1', distance: '6', direction: 'inward' }],
  })
  const at = { center: ['50', '30'] }
  await run('design.pocket.add', {
    partId: p,
    depth: '5',
    shape: { kind: 'named', shapeId: 'shape2', ...at },
  })
  await run('design.profile.add', {
    partId: p,
    side: 'outside',
    shape: { kind: 'named', shapeId: 'shape1', ...at },
  })
  await run('design.joint.set', { partId: p, side: 'ridge', inner: 'pocket1' })
  bridge.bind(d, 'p1', { file: '/p/tray.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge, { region2d: Promise.resolve(Ok(port)) })}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const navigator = screen.getByRole('navigation', { name: 'Navigator' })
  await r.user.click(await within(navigator).findByRole('button', { name: /^Layer joint 1, / }))
  await within(insp()).findByRole('heading', { name: 'Layer joint 1' })
  const joint = () =>
    (Object.values(d.doc.parts)[0] as PartDTO).features![0]! as Record<string, unknown>
  return { ...r, d, joint, bridge }
}

describe('layer joint inspector (DF185)', () => {
  it('reads out the height and inner glue flat; Side, Width and the wall check', async () => {
    const { user, joint } = await renderJoint()
    const readout = () => insp().querySelector('[data-joint-readout]')
    await waitFor(() => expect(readout()).toHaveTextContent('Height 2 mm · inner glue flat 1 mm'))
    expect(within(insp()).queryByLabelText('Clearance', { selector: 'input' })).toBeNull()
    await expectNoAxeViolations()

    // Groove: the clearance field appears
    await user.click(within(insp()).getByRole('radio', { name: 'Groove' }))
    await waitFor(() => expect(joint()['side']).toBe('groove'))
    expect(within(insp()).getByLabelText('Clearance', { selector: 'input' })).toBeVisible()
    await user.click(within(insp()).getByRole('radio', { name: 'Ridge' }))
    await waitFor(() => expect(joint()['side']).toBe('ridge'))

    // a width leaving 0.2 mm of inner glue flat: the wall check at Width
    const width = within(insp()).getByLabelText('Width', { selector: 'input' })
    await user.clear(width)
    await user.type(width, '4.8{Enter}')
    await waitFor(() => expect((joint()['width'] as { source: string }).source).toMatch(/^4\.8/))
    const field = insp().querySelector('[data-feature-field="width"]')!
    await waitFor(() => expect(field).toHaveTextContent(/inner glue flat is only 0\.2 mm/))
    await expectNoAxeViolations()
  })

  it('HL6: every joint control has its help tip; More › opens the joint article', async () => {
    const { user, bridge } = await renderJoint()
    // Groove shows Clearance too
    await user.click(within(insp()).getByRole('radio', { name: 'Groove' }))
    await within(insp()).findByLabelText('Clearance', { selector: 'input' })
    const r = untippedFeature(insp())
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(6)
    const field = within(insp())
      .getByLabelText('Width', { selector: 'input' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'layer-joint#profile')
    await user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Typical4 mm (2 mm tall at 90°)')
    await expectNoAxeViolations()
    await user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(bridge.helpOpens.at(-1)).toBe('layer-joint#profile')
  })
})
