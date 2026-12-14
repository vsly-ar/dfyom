// @module-tag heavy
// The pattern inspector's layout (DF110 S4) against the fake bridge bound to a real design
// runtime: the rarely used fields behind their group's More row (cell Rotation; Origin and Flip;
// Boundary cells and Invert), a More row shown open while a field in it holds a non-default
// value, the Chamfer accordion closed unless on (PW8: no Roughing accordion), with their summaries;
// axe. The canvas is stubbed.
// Doc: docs/conventions/inspector-layout.md#s4-implementation-notes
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
// the pattern's cells need the 2D module (the vendored wasm, as SplitParts.test.tsx reads it)
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process
const port = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')
const insp = () => screen.getByRole('complementary', { name: 'Inspector' })

async function renderPattern() {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Panel', 'mm', { region2d: port })
  const stock = await d.dispatch(
    'library.stock.add',
    {
      values: {
        name: 'Ply',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '10',
        material: { name: 'Birch ply', class: 'sheetGood' },
      },
    },
    ui,
  )
  await d.dispatch(
    'design.part.add',
    { name: 'Panel', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    ui,
  )
  const added = await d.dispatch(
    'design.pattern.add',
    { partId: partId(d), lattice: 'square', cell: { kind: 'circle', diameter: '8' } },
    ui,
  )
  if (added.isErr()) throw new Error(JSON.stringify(added.unwrapErr()))
  bridge.bind(d, 'p1', { file: '/p/panel.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge, { region2d: Promise.resolve(Ok(port)) })}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const navigator = screen.getByRole('navigation', { name: 'Navigator' })
  await r.user.click(await within(navigator).findByRole('button', { name: /^Pattern 1, / }))
  await within(insp()).findByRole('heading', { name: 'Pattern 1' })
  const pattern = () =>
    (Object.values(d.doc.parts)[0] as PartDTO).features![0]! as Record<string, unknown>
  return { ...r, d, pattern, bridge }
}

describe('pattern inspector layout (DF110 S4)', () => {
  it('keeps rare fields behind More rows, open while one is set; Chamfer closed unless on', async () => {
    const { user, pattern } = await renderPattern()
    const more = (name: string) => within(insp()).getByRole('button', { name })
    const switchOf = (name: string) => within(insp()).getByRole('switch', { name })
    // closed by default, still mounted
    for (const name of [
      'More (Rotation)',
      'More (Origin, Flip every other cell)',
      'More (Boundary cells, Invert)',
    ])
      expect(more(name)).toHaveAttribute('aria-expanded', 'false')
    expect(within(insp()).getByLabelText('Origin U', { selector: 'input' })).not.toBeVisible()
    // Chamfer: a closed accordion, its summary "Off" (PW8: no Roughing; it is a Plan pass)
    expect(within(insp()).queryByRole('button', { name: /^Roughing/ })).toBeNull()
    const chamfer = within(insp()).getByRole('button', { name: /^Chamfer/ })
    expect(chamfer).toHaveAttribute('aria-expanded', 'false')
    expect(chamfer).toHaveTextContent('Off')
    await expectNoAxeViolations()

    // Flip on: its More row stays shown open (a More row has no summary to tell)
    await user.click(more('More (Origin, Flip every other cell)'))
    await user.click(switchOf('Flip every other cell'))
    await waitFor(() => expect(pattern()['alternate']).toBe('flip'))
    await user.click(more('More (Origin, Flip every other cell)'))
    expect(more('More (Origin, Flip every other cell)')).toHaveAttribute('aria-expanded', 'true')
    expect(switchOf('Flip every other cell')).toBeVisible()

    // the chamfer on: the accordion opens (remembered apart for on and off)
    await user.click(chamfer)
    await user.click(switchOf('Chamfer every cell'))
    await waitFor(() => expect(pattern()['chamfer']).toBeDefined())
    expect(within(insp()).getByLabelText('Chamfer width', { selector: 'input' })).toBeVisible()
    await user.click(within(insp()).getByRole('button', { name: /^Chamfer/ }))
    expect(within(insp()).getByRole('button', { name: /^Chamfer/ })).toHaveTextContent(/°/)
    await expectNoAxeViolations()
  })

  it('Corners: reliefs for every cell, None unless chosen; no picking', async () => {
    const { user, pattern } = await renderPattern()
    await user.click(within(insp()).getByRole('button', { name: /^Corners/ }))
    await user.click(within(insp()).getByRole('combobox', { name: 'Relief' }))
    await user.click(await screen.findByRole('option', { name: 'T-bone' }))
    await waitFor(() => expect(pattern()['reliefs']).toMatchObject({ kind: 'tbone' }))
    await user.click(await within(insp()).findByRole('radio', { name: 'Shorter' }))
    await waitFor(() => expect(pattern()['reliefs']).toMatchObject({ tboneWall: 'shorter' }))
    expect(within(insp()).getByLabelText('Clearance', { selector: 'input' })).toBeVisible()
    expect(within(insp()).queryByRole('radio', { name: 'Pick' })).toBeNull()
    expect(untippedFeature(insp()).missing).toEqual([])
    // the library has no tool here: the finding shows at Relief
    const field = insp().querySelector<HTMLElement>('[data-feature-field="reliefs"]')!
    expect(await within(field).findAllByText(/No tool is chosen yet/)).not.toHaveLength(0)
    await expectNoAxeViolations()
  })

  it('H3: Radial shows Count and Radius in place of the spacing; the first gets 8 cells', async () => {
    const { user, pattern } = await renderPattern()
    const lattice = within(insp()).getByRole('combobox', { name: 'Lattice' })
    await user.click(lattice)
    await user.click(screen.getByRole('option', { name: 'Radial' }))
    await waitFor(() => expect(pattern()['lattice']).toBe('radial'))
    expect(within(insp()).queryByRole('radio', { name: 'Gap' })).toBeNull()
    const count = within(insp()).getByLabelText('Count', { selector: 'input' })
    expect(count).toHaveValue('8')
    // 30 % of the 60 mm side
    expect(within(insp()).getByLabelText('Radius', { selector: 'input' })).toHaveValue('18 mm')
    expect(lattice).toHaveAccessibleDescription(/radial \(one ring, each cell facing out\)/)
    await waitFor(() =>
      expect(insp().querySelector('[data-pattern-readout]')).toHaveTextContent(/^8 cells/),
    )
    await user.clear(count)
    await user.type(count, '6{Enter}')
    await waitFor(() =>
      expect(insp().querySelector('[data-pattern-readout]')).toHaveTextContent(/^6 cells/),
    )
    // back to square: the spacing returns, count and radius kept for the next Radial
    await user.click(within(insp()).getByRole('combobox', { name: 'Lattice' }))
    await user.click(screen.getByRole('option', { name: 'Square' }))
    await waitFor(() => expect(pattern()['lattice']).toBe('square'))
    expect(within(insp()).getByRole('radio', { name: 'Gap' })).toBeInTheDocument()
    expect(pattern()['count']).toBeDefined()
    await expectNoAxeViolations()
  })

  it('HL6: every pattern control has its help tip; More › opens its article', async () => {
    const { user, pattern, bridge } = await renderPattern()
    const missing: string[] = []
    let checked = 0
    const cover = async (state: string) => {
      for (const b of within(insp()).queryAllByRole('button', { name: /^More \(/ }))
        if (b.getAttribute('aria-expanded') === 'false') await user.click(b)
      const r = untippedFeature(insp())
      missing.push(...r.missing.map((x) => `${state}: ${x}`))
      checked += r.checked
    }
    const choose = async (label: string, option: string) => {
      await user.click(within(insp()).getByRole('combobox', { name: label }))
      await user.click(await screen.findByRole('option', { name: option }))
    }
    // the chamfer on and the cells through: every group's fields shown
    await user.click(within(insp()).getByRole('button', { name: /^Chamfer/ }))
    await user.click(within(insp()).getByRole('switch', { name: 'Chamfer every cell' }))
    await waitFor(() => expect(pattern()['chamfer']).toBeDefined())
    await cover('circle')
    await user.click(within(insp()).getByRole('switch', { name: 'Through' }))
    await waitFor(() => expect(pattern()['through']).toBe(true))
    await cover('through')
    for (const [cell, kind] of [
      ['Rectangle', 'rectangle'],
      ['Polygon', 'polygon'],
    ] as const) {
      await choose('Cell', cell)
      await waitFor(() => expect((pattern()['cell'] as { kind: string }).kind).toBe(kind))
      await cover(kind)
    }
    await choose('Lattice', 'Radial')
    await waitFor(() => expect(pattern()['lattice']).toBe('radial'))
    await cover('radial')
    expect(missing).toEqual([])
    expect(checked).toBeGreaterThanOrEqual(60)
    // Count's tip: Typical and More ›, which opens the lattice heading; axe with it open
    const count = within(insp())
      .getByLabelText('Count', { selector: 'input' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(count).toHaveAttribute('data-help-article', 'pattern#lattice')
    // the Lattice field keeps the focus and its tip: Escape closes it
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    await user.hover(within(count).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Typical6–24')
    await expectNoAxeViolations()
    await user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(bridge.helpOpens.at(-1)).toBe('pattern#lattice')
  })
})
