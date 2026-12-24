// @module-tag heavy
// The engraved pattern inspector's help tips (DF229 HL6) against the fake bridge bound to a real
// design runtime: every control of a single motif and of a polar tiling has its tip; a tip open
// passes axe and its More › opens the engraved pattern article. Its shapes (DF1362): new, imported,
// added and removed ones, and the boundary's. The canvas is stubbed.
// Doc: docs/modes/engraved-patterns.md#ui, docs/plans/proposal-help-tips.md#27-tests
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import { createInProcessWorkers, memoryFiles } from '../../../../core/commands/jobs'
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

/** The drawings a test imports. */
const onDisk = new Map<string, Uint8Array>()

async function renderEngraving(args: object) {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Lid', 'mm', {
    region2d: port,
    workers: createInProcessWorkers({ region2d: () => Ok(port), files: memoryFiles(onDisk) }),
  })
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

describe('engraved pattern shapes (DF1362)', () => {
  type User = Awaited<ReturnType<typeof renderEngraving>>['user']
  const choose = async (user: User, name: string, option: string | RegExp) => {
    await user.click(await within(insp()).findByRole('combobox', { name }))
    await user.click(await screen.findByRole('option', { name: option }))
  }
  const svgOf = (n: number) =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="20mm" viewBox="0 0 200 20">' +
    '<path id="stroke" d="M 1 1 L 1 9"/>' +
    Array.from(
      { length: n - 1 },
      (_, i) => `<rect id="r${i}" x="${3 + i * 3}" y="5" width="2" height="2"/>`,
    ).join('') +
    '</svg>'
  const drawing = (n: number) => {
    const path = `/drawings/logo-${n}.svg`
    onDisk.set(path, new TextEncoder().encode(svgOf(n)))
    return path
  }
  const importIt = async (user: User) => {
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    return screen.findByRole('dialog', { name: /^Imported/ })
  }
  const pick = (bridge: Awaited<ReturnType<typeof renderEngraving>>['bridge'], n: number) =>
    bridge.setFileChoice({ svg: drawing(n) })

  it('without a shape in the part, Shapes leads to New shape… and Import drawing…', async () => {
    const { user, d, engraving, bridge } = await renderEngraving({ layout: 'single' })
    const before = d.history.undoable.length
    await user.click(within(insp()).getByRole('radio', { name: 'Shapes' }))
    expect(within(insp()).queryByRole('combobox', { name: 'Pattern' })).toBeNull()
    expect(within(insp()).getByRole('button', { name: 'New shape…' })).toBeVisible()
    // nothing sent yet, and Preset is the way back
    expect(d.history.undoable).toHaveLength(before)
    await user.click(within(insp()).getByRole('radio', { name: 'Preset' }))
    expect(engraving()['motif']).toEqual({ preset: 'seigaiha' })
    await user.click(within(insp()).getByRole('radio', { name: 'Shapes' }))
    await expectNoAxeViolations()

    pick(bridge, 3)
    await user.click(within(insp()).getByRole('button', { name: 'Import drawing…' }))
    const report = await importIt(user)
    expect(within(report).getByText('Engraved pattern 1 now draws the 3 shapes.')).toBeVisible()
    await user.click(within(report).getByRole('button', { name: 'Close' }))
    expect(engraving()['motif']).toEqual({ shapeIds: ['shape1', 'shape2', 'shape3'] })
    expect(d.history.undoable).toHaveLength(before + 1)
    await d.dispatch('history.undo', {}, ui)
    expect(engraving()['motif']).toEqual({ preset: 'seigaiha' })
  })

  it('adds and removes shapes, each one undo step; layout, fit and width stay', async () => {
    const { user, d, engraving, bridge } = await renderEngraving({ layout: 'single' })
    await user.click(within(insp()).getByRole('radio', { name: 'Shapes' }))
    await user.click(within(insp()).getByRole('button', { name: 'New shape…' }))
    await waitFor(() => expect(engraving()['motif']).toEqual({ shapeIds: ['shape1'] }))
    expect(bridge.shapeEditorOpens.at(-1)).toMatchObject({ shapeId: 'shape1' })
    // one shape: nothing to remove
    expect(within(insp()).queryByRole('button', { name: /^Remove shape/ })).toBeNull()
    await d.dispatch(
      'design.engraving.update',
      { partId: partId(d), featureId: 'engraving1', size: '33' },
      ui,
    )
    const layout = engraving()['layout']
    const before = d.history.undoable.length
    await choose(user, 'Add shape', 'New shape…')
    await waitFor(() => expect(engraving()['motif']).toEqual({ shapeIds: ['shape1', 'shape2'] }))
    expect(d.history.undoable).toHaveLength(before + 1)
    expect(engraving()['size']).toMatchObject({ source: '33' })
    expect(engraving()['layout']).toEqual(layout)
    const r = await cover(user)
    expect(r.missing).toEqual([])
    await expectNoAxeViolations()
    await user.click(within(insp()).getByRole('button', { name: 'Remove shape 1' }))
    await waitFor(() => expect(engraving()['motif']).toEqual({ shapeIds: ['shape2'] }))
    expect(d.history.undoable).toHaveLength(before + 2)
    expect(within(insp()).getByRole('combobox', { name: 'Add shape' })).toHaveFocus()
    await choose(user, 'Add shape', /^Shape 1/)
    await waitFor(() => expect(engraving()['motif']).toEqual({ shapeIds: ['shape2', 'shape1'] }))
  })

  it('a drawing of more than 50 shapes: the first 50, said in the report', async () => {
    const { user, engraving, bridge } = await renderEngraving({ layout: 'single' })
    await user.click(within(insp()).getByRole('radio', { name: 'Shapes' }))
    pick(bridge, 53)
    await user.click(within(insp()).getByRole('button', { name: 'Import drawing…' }))
    const report = await importIt(user)
    expect(within(report).getByText(/now draws 50 of the 53 shapes/)).toBeVisible()
    await user.click(within(report).getByRole('button', { name: 'Close' }))
    expect((engraving()['motif'] as { shapeIds: string[] }).shapeIds).toHaveLength(50)
    expect(within(insp()).getByRole('combobox', { name: 'Add shape' })).toBeDisabled()
  }, 30_000)

  it('Boundary takes a drawing’s first closed shape', async () => {
    const { user, d, engraving, bridge } = await renderEngraving({ layout: 'single' })
    const before = d.history.undoable.length
    pick(bridge, 2)
    await choose(user, 'Boundary', 'Import drawing…')
    const report = await importIt(user)
    expect(within(report).getByText('Engraved pattern 1 now fills r0.')).toBeVisible()
    expect(engraving()['boundary']).toMatchObject({ shapeId: 'shape2' })
    expect(d.history.undoable).toHaveLength(before + 1)
  })
})
