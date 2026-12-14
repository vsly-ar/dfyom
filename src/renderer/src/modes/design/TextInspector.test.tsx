// @module-tag heavy
// The text inspector, its text box and its font picker against the fake bridge bound to a real
// design runtime (fonts built by the test): typing is live and one undo step, Escape takes it back,
// fonts are found and picked by the keyboard or from a file, the fields' tips, Add › Text, Detach.
// The canvas is stubbed. Doc: docs/modes/text.md#ui
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { PartDTO } from '../../../../core/design/part.dto'
import { FONT, fontServices } from '../../../../core/design/text/text.fixture'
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
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process
const region2d = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')
const insp = () => screen.getByRole('complementary', { name: 'Inspector' })

async function setup(args?: object) {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Lid', 'mm', fontServices(region2d).services)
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
  const partId = Object.keys(d.doc.parts)[0]!
  if (args !== undefined) await run('design.text.set', { partId, text: 'HI', ...args })
  bridge.bind(d, 'p1', { file: '/p/lid.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge, { region2d: Promise.resolve(Ok(region2d)) })}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const part = () => Object.values(d.doc.parts)[0] as PartDTO
  const text = () => part().features?.[0] as unknown as Record<string, unknown> | undefined
  const open = async () => {
    const navigator = screen.getByRole('navigation', { name: 'Navigator' })
    await r.user.click(await within(navigator).findByRole('button', { name: /^Text 1, / }))
    await within(insp()).findByRole('heading', { name: 'Text 1' })
  }
  if (args !== undefined) await open()
  return { ...r, d, run, part, text, bridge }
}
const box = () => within(insp()).getByRole('textbox', { name: 'Text' })

describe('the text box', () => {
  it('sends while typing, all of it one undo step', async () => {
    const t = await setup({})
    const steps = t.d.history.undoable.length
    await t.user.click(box())
    await t.user.keyboard('{End}GH')
    await waitFor(() => expect(t.text()!['text']).toBe('HIGH'))
    await t.user.tab()
    expect(box()).toHaveValue('HIGH')
    expect(t.d.history.undoable.length).toBe(steps + 1)
    await t.run('history.undo', {})
    await waitFor(() => expect(box()).toHaveValue('HI'))
  })

  it('Escape puts back the text it was entered with; an empty box is not sent', async () => {
    const t = await setup({})
    await t.user.click(box())
    await t.user.keyboard('{End}X')
    await waitFor(() => expect(t.text()!['text']).toBe('HIX'))
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(t.text()!['text']).toBe('HI'))
    await waitFor(() => expect(box()).toHaveValue('HI'))
    fireEvent.change(box(), { target: { value: '' } })
    expect(box()).toHaveValue('')
    fireEvent.blur(box())
    await waitFor(() => expect(box()).toHaveValue('HI'))
    expect(t.text()!['text']).toBe('HI')
  })

  it('a change from elsewhere shows while the box has the focus', async () => {
    const t = await setup({})
    await t.user.click(box())
    await t.user.keyboard('{End}X')
    await waitFor(() => expect(t.text()!['text']).toBe('HIX'))
    await t.run('design.text.set', { partId: t.part().id, featureId: 'text1', text: 'OX' })
    await waitFor(() => expect(box()).toHaveValue('OX'))
    await t.user.keyboard('{End}H')
    await waitFor(() => expect(t.text()!['text']).toBe('OXH'))
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(t.text()!['text']).toBe('OX'))
  })
})

describe('the font picker', () => {
  it('finds a font by typing and picks it with the keys; Pocket is then offered', async () => {
    const t = await setup({})
    const pocket = () => within(insp()).getByRole('radio', { name: 'Pocket' })
    expect(pocket()).toBeDisabled()
    expect(pocket()).toHaveAccessibleDescription('A single-line font has no inside to pocket.')
    await t.user.click(within(insp()).getByRole('button', { name: /^Font/ }))
    const search = await screen.findByRole('combobox', { name: 'Search fonts' })
    expect(await screen.findAllByRole('option')).toHaveLength(5)
    expect(screen.getByRole('option', { name: /Hershey Sans Single-line/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expectNoAxeViolations()
    await t.user.type(search, 'test bo')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(t.text()!['font']).toMatchObject({ name: 'Test Sans Bold' }))
    expect(t.text()!['cut']).toBe('pocket')
    await waitFor(() => expect(pocket()).toBeEnabled())
    expect(within(insp()).getByRole('button', { name: /^Font/ })).toHaveTextContent(
      'Test Sans Bold',
    )
  })

  it('takes a font file; one that is no font is refused at the field', async () => {
    const t = await setup({})
    const pickFile = async () => {
      await t.user.click(within(insp()).getByRole('button', { name: /^Font/ }))
      await t.user.click(await screen.findByRole('button', { name: 'Font file…' }))
    }
    t.bridge.setFileChoice({ font: '/fonts/missing.ttf' })
    await pickFile()
    await waitFor(() =>
      expect(within(insp()).getByRole('button', { name: /^Font/ })).toHaveAttribute(
        'aria-invalid',
        'true',
      ),
    )
    expect(t.text()!['font']).toMatchObject({ kind: 'builtin' })
    t.bridge.setFileChoice({ font: FONT })
    await pickFile()
    await waitFor(() => expect(t.text()!['font']).toMatchObject({ kind: 'asset' }))
  })
})

describe('the inspector', () => {
  it('every control has its tip, also with More open', async () => {
    const t = await setup({ rotation: '10', font: { file: FONT } })
    const r = await (async () => {
      for (const b of within(insp()).queryAllByRole('button', { name: /^More \(/ }))
        if (b.getAttribute('aria-expanded') === 'false') await t.user.click(b)
      return untippedFeature(insp())
    })()
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(10)
    await expectNoAxeViolations()
  })

  it('Add › Text puts one in the middle of the face and selects it', async () => {
    const t = await setup()
    await t.user.click(await screen.findByRole('button', { name: 'Add text' }))
    await within(insp()).findByRole('heading', { name: 'Text 1' })
    expect(t.text()).toMatchObject({ text: 'Text', center: [{ source: /60/ }, { source: /60/ }] })
  })

  it('Detach makes it a shape and its operation, selected', async () => {
    const t = await setup({ font: { file: FONT } })
    await t.user.click(within(insp()).getByRole('button', { name: 'Detach' }))
    await waitFor(() => expect(t.part().features ?? []).toEqual([]))
    expect(t.part().shapes).toHaveLength(1)
    await within(insp()).findByRole('heading', { name: 'Text 1 · pocket' })
  })
})
