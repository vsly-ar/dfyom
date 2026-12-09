// @module-tag heavy
// The engraved pattern inspector's help tips (DF229 HL6) against the fake bridge bound to a real
// design runtime: every control of a single motif and of a polar tiling has its tip; a tip open
// passes axe and its More › opens the engraved pattern article. The canvas is stubbed.
// Doc: docs/modes/engraved-patterns.md#ui, docs/plans/proposal-help-tips.md#27-tests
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

async function renderEngraving(args: object) {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Lid', 'mm', { region2d: port })
  const run = async (name: string, a: object) => {
    const r = await d.dispatch(name, a, ui)
    if (r.isErr()) throw new Error(JSON.stringify(r.unwrapErr()))
    return r.unwrap().value
  }
  const stock = (await run('library.stock.add', {
    values: {
      name: 'Oak',
      shape: 'block',
      length: '120',
      width: '120',
      thickness: '12',
      material: { name: 'Oak', class: 'hardwood' },
    },
  })) as { id: string }
  await run('design.part.add', { name: 'Lid', stockLibraryItemId: stock.id })
  await run('design.engraving.add', { partId: partId(d), motif: { preset: 'seigaiha' }, ...args })
  bridge.bind(d, 'p1', { file: '/p/lid.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge, { region2d: Promise.resolve(Ok(port)) })}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const navigator = screen.getByRole('navigation', { name: 'Navigator' })
  const row = await within(navigator).findByRole('button', { name: /^Engraved pattern 1, / })
  await r.user.click(row)
  await within(insp()).findByRole('heading', { name: 'Engraved pattern 1' })
  const engraving = () =>
    (Object.values(d.doc.parts)[0] as PartDTO).features![0]! as Record<string, unknown>
  return { ...r, d, engraving, bridge }
}

/** Opens every More row and closed accordion, then runs the coverage check. */
async function cover(user: Awaited<ReturnType<typeof renderEngraving>>['user']) {
  for (const b of within(insp()).queryAllByRole('button', { name: /^More \(/ }))
    if (b.getAttribute('aria-expanded') === 'false') await user.click(b)
  return untippedFeature(insp())
}

describe('engraved pattern inspector help tips (DF229 HL6)', () => {
  it('every control of a single motif has its tip; More › opens the depth heading', async () => {
    const { user, bridge } = await renderEngraving({ layout: 'single' })
    const r = await cover(user)
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(8)
    const max = within(insp())
      .getAllByRole('combobox')
      .map((c) => c.closest<HTMLElement>('[data-help-article="engraved-pattern#depth"]'))
      .find((f) => f !== null)!
    expect(max).toBeDefined()
    await user.hover(within(max).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent(/Typical/)
    await expectNoAxeViolations()
    await user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(bridge.helpOpens.at(-1)).toBe('engraved-pattern#depth')
  })

  it('every control of a polar tiling has its tip', async () => {
    const { user, engraving } = await renderEngraving({
      layout: { lattice: 'polar', spacing: { gap: '3' } },
    })
    await waitFor(() => expect(engraving()['layout']).toBeDefined())
    const r = await cover(user)
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(10)
  })
})
