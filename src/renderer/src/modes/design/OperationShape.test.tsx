// @module-tag heavy
// The operation inspector for shapes (task U2) against the fake bridge bound to a real dispatcher
// with the node 2D port: the shape picker (inline kinds, named shapes with "Used by", one update
// per choice), rotation and mirror, side On set with an open path's pick, the tab positions (Add
// tab turns the count into positions, Space evenly clears them, typing ends a marker key run; the
// Place tabs dialog, DF676), and Import SVG from
// the Shapes dialog, the shape picker (uses the first shape, one undo step) and the Shape Editor
// window (DF49, DF94; file dialog, options, `design.shape.import`, report). The 3D canvas is stubbed.
// Doc: docs/conventions/ui.md#shape-in-the-operation-inspector, #tab-markers, #import-report,
// #import-svg-where-it-is-looked-for-df49, #place-tabs-dialog-df676
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import { createInProcessWorkers, memoryFiles } from '../../../../core/commands/jobs'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { LastImport } from '../../state/ui-store'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { memorySourceFiles } from '../../../../core/design/import-source.testing'
import { trayTop } from '../../../../core/import/dxf/testing/fixtures'
import { polylineE, roundedRect, writeDxf } from '../../../../core/import/dxf/testing/write'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { registerTabKeyRun } from './tab-key-run'
import type { TabOverlay } from '../../viewport'

/** The tab overlay the viewport last handed the (stubbed) scene, to drive the markers' keys. */
const scene = vi.hoisted(() => ({ tabs: null as TabOverlay | null }))
/** The `tabs` prop of the first element under `node` that has one. */
function tabsIn(node: unknown): TabOverlay | null | undefined {
  if (Array.isArray(node)) {
    for (const n of node) {
      const t = tabsIn(n)
      if (t !== undefined) return t
    }
    return undefined
  }
  if (node === null || typeof node !== 'object' || !('props' in node)) return undefined
  const props = (node as { props: Record<string, unknown> }).props
  if ('tabs' in props) return props['tabs'] as TabOverlay | null
  return tabsIn(props['children'])
}
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, ...rest }: { children: ReactNode; 'data-testid'?: string }) => {
    const t = tabsIn(children)
    if (t !== undefined) scene.tabs = t
    return <div data-testid={rest['data-testid']} />
  },
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const fs = (
  globalThis as unknown as {
    process: {
      getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array }
    }
  }
).process
const read = (p: string) => fs.getBuiltinModule('node:fs').readFileSync(p)
const port = loadRegion2dSync(read('vendor/cavalier-contours/cavalier_contours.wasm')).expect(
  'the vendored 2D module loads',
)
const SVG = '/drawings/enclosure-sections.svg'
const DXF = '/drawings/tray-top.dxf'
const PARTS = '/drawings/parts.dxf'
/** Dense polygons and a polyline (DF220 A6). */
const FLAT = '/drawings/flattened-plate.svg'
/** A linked drawing the Imports test edits (IM5). */
const LINKED = '/drawings/linked.dxf'
const onDisk = new Map<string, Uint8Array>([
  [SVG, new Uint8Array(read('src/core/design/__fixtures__/enclosure-sections.svg'))],
  [DXF, new Uint8Array(read('src/core/import/dxf/__fixtures__/tray-top.dxf'))],
  [PARTS, new Uint8Array(read('src/core/import/dxf/__fixtures__/parts.dxf'))],
  [FLAT, new Uint8Array(read('src/core/import/svg/__fixtures__/flattened-plate.svg'))],
  [LINKED, new Uint8Array(read('src/core/import/dxf/__fixtures__/tray-top.dxf'))],
])
const files = memoryFiles(onDisk)

const src = { kind: 'ui', id: 'test' } as const

/** A project window, or (`shapes`) a Shape Editor window on the same project (DF94). */
async function renderOps(
  kind: 'project' | 'shapes' = 'project',
  /** Runs before the window renders. */
  before?: (d: Dispatcher, bridge: FakeBridge, partId: string) => Promise<void>,
) {
  const bridge: FakeBridge = createFakeBridge(undefined, kind)
  const d: Dispatcher = await designDispatcher('Bracket', 'mm', {
    region2d: port,
    workers: createInProcessWorkers({ files }),
    sourceFiles: memorySourceFiles(onDisk),
  })
  const stock = await d.dispatch(
    'library.stock.add',
    {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    },
    src,
  )
  await d.dispatch(
    'design.part.add',
    { name: 'Bracket', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    src,
  )
  const partId = Object.keys(d.doc.parts)[0]!
  bridge.bind(d, 'p1', { file: '/p/bracket.dfyom' })
  await before?.(d, bridge, partId)
  const shell = createShell(bridge, { region2d: Promise.resolve(Ok(port)) })
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const part = (): PartDTO => Object.values(d.doc.parts)[0]!
  if (kind === 'project') await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  return { ...r, bridge, d, part, partId }
}

const navigator = () => screen.getByRole('navigation', { name: 'Navigator' })
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })

async function choose(
  user: { keyboard(t: string): Promise<void>; click(e: Element): Promise<void> },
  name: string,
  option: RegExp | string,
) {
  within(inspector()).getByRole('combobox', { name }).focus()
  await user.keyboard('{Enter}')
  const list = await screen.findByRole('listbox')
  await user.click(within(list).getByRole('option', { name: option }))
}

describe('operation inspector for shapes', () => {
  it('picks a named shape for a pocket and back, one update each', async () => {
    const { user, d, part, partId, bridge } = await renderOps()
    await d.dispatch(
      'design.shape.add',
      {
        partId,
        items: [{ kind: 'polygon', center: ['0', '0'], sides: '6', diameter: '30' }],
      },
      src,
    )
    await user.click(await within(navigator()).findByRole('button', { name: 'Add pocket' }))
    await within(inspector()).findByRole('heading', { name: 'Pocket 1' })

    within(inspector()).getByRole('combobox', { name: 'Shape' }).focus()
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('listbox')
    const groups = within(list).getAllByRole('group')
    // DF492: the actions sit apart after the shapes, in a group with no heading
    expect(groups.map((g) => g.firstElementChild?.textContent)).toEqual([
      'Inline',
      'Shapes',
      'New shape…',
    ])
    expect(within(groups[1]!).getByRole('option', { name: /Shape 1/ })).toHaveTextContent(
      'Not used',
    )
    expect(within(groups[1]!).queryByRole('option', { name: 'New shape…' })).toBeNull()
    expect(
      within(groups[2]!)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['New shape…', 'Import drawing…'])
    const before = bridge.calls.length
    await user.click(within(groups[1]!).getByRole('option', { name: /Shape 1/ }))
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', shapeId: 'shape1' } }),
    )
    expect(
      bridge.calls.slice(before).filter((c) => c.name === 'design.pocket.update'),
    ).toHaveLength(1)
    // a named shape shows rotation and mirror, and "Edit shape"
    expect(
      within(inspector()).getByLabelText('Rotation', { selector: 'input' }),
    ).toBeInTheDocument()
    const mirror = within(inspector()).getByRole('switch', { name: 'Mirror (flip x)' })
    await user.click(mirror)
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', mirror: true } }),
    )
    expect(within(inspector()).getByRole('button', { name: 'Edit shape' })).toBeInTheDocument()
    // Scale (D2, U3): its own illustration and (i) tip; 1 is not stored, another factor is
    const scale = within(inspector()).getByLabelText('Scale', { selector: 'input' })
    expect(scale).toHaveValue('1')
    const label = within(inspector())
      .getByText('Scale', { selector: 'label [data-label-text] > span' })
      .closest('label')!
    expect(label.querySelector('svg[data-icon="scale"]')).not.toBeNull()
    await user.clear(scale)
    await user.type(scale, '1.02{Enter}', { skipClick: true })
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', scale: 1.02 } }),
    )
    act(() => scale.blur())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await expectNoAxeViolations(inspector())

    // the used shape in the Shapes dialog: its row menu's Remove says why it is refused (DF70),
    // Delete does nothing
    const tools = screen.getByRole('toolbar', { name: 'Part setup' })
    act(() => within(tools).getByRole('button', { name: 'Shapes' }).click())
    const shapes = await screen.findByRole('dialog', { name: 'Shapes' })
    const row = within(shapes).getByRole('button', { name: /^Shape 1/ })
    expect(row).toHaveTextContent('Used by 1')
    expect(row).toHaveAccessibleDescription(
      'Right-click or Shift+F10 for actions. Used by Pocket 1',
    )
    row.focus()
    await user.keyboard('{Delete}')
    expect(part().shapes).toHaveLength(1)
    await user.keyboard('{Shift>}{F10}{/Shift}')
    const menu = await screen.findByRole('menu', { name: 'Actions for Shape 1' })
    const remove = within(menu).getByRole('menuitem', { name: /^Remove/ })
    expect(remove).toHaveAttribute('aria-disabled', 'true')
    expect(remove).toHaveTextContent('Used by Pocket 1')
    await expectNoAxeViolations(document.body)
    await user.click(remove)
    expect(part().shapes).toHaveLength(1)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // back to an inline rectangle sized from the shape's bounding box
    await choose(user, 'Shape', 'Rectangle')
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { kind: 'rectangle' } }),
    )
    expect(within(inspector()).getByRole('button', { name: 'Convert to shape' })).toBeVisible()
  })

  it('"New shape…" adds a shape, places it and opens it as one undo step (U4)', async () => {
    const { user, d, part, bridge } = await renderOps()
    await user.click(await within(navigator()).findByRole('button', { name: 'Add pocket' }))
    await within(inspector()).findByRole('heading', { name: 'Pocket 1' })
    const before = d.history.undoable.length
    await choose(user, 'Shape', 'New shape…')
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', shapeId: 'shape1' } }),
    )
    // opened in the Shape Editor window (DF94); "Edit shape" opens it again
    await waitFor(() =>
      expect(bridge.shapeEditorOpens).toEqual([{ partId: part().id, shapeId: 'shape1' }]),
    )
    await user.click(within(inspector()).getByRole('button', { name: 'Edit shape' }))
    expect(bridge.shapeEditorOpens).toHaveLength(2)
    expect(part().shapes).toHaveLength(1)
    expect(d.history.undoable).toHaveLength(before + 1)
    expect(d.history.undoable.at(-1)?.title).toBe('Add shape')
    await d.dispatch('history.undo', {}, src)
    expect(part().shapes).toBeUndefined()
    expect(part().operations[0]).toMatchObject({ shape: { kind: 'rectangle' } })
  })

  it('"Place as drawn" puts a named shape at its own coordinates, one undo step (X2-2)', async () => {
    const { user, d, part, partId } = await renderOps()
    // a 30 × 20 rectangle whose own min corner is (12.3456, 7.5): where it was drawn
    await d.dispatch(
      'design.shape.add',
      {
        partId,
        items: [{ kind: 'rectangle', center: ['27.3456', '17.5'], length: '30', width: '20' }],
      },
      src,
    )
    await user.click(await within(navigator()).findByRole('button', { name: 'Add pocket' }))
    await within(inspector()).findByRole('heading', { name: 'Pocket 1' })
    await choose(user, 'Shape', /Shape 1/)
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', shapeId: 'shape1' } }),
    )
    const place = within(inspector()).getByRole('button', { name: 'Place as drawn' })
    expect(place).toBeEnabled()
    const before = d.history.undoable.length
    await user.click(place)
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({
        shape: {
          anchor: { u: 'min', v: 'min' },
          center: [{ source: '12.346 mm' }, { source: '7.5 mm' }],
        },
      }),
    )
    expect(d.history.undoable).toHaveLength(before + 1)
    // DF229 HL6: refused, it stays focusable (aria-disabled) and says why; no native title
    await waitFor(() => expect(place).toHaveAttribute('aria-disabled', 'true'))
    expect(place).toHaveAccessibleDescription('Already where it was drawn')
    expect(place).not.toHaveAttribute('title')
    await user.click(place)
    expect(d.history.undoable).toHaveLength(before + 1)
    // a mirrored shape has no own position
    await user.click(within(inspector()).getByRole('switch', { name: 'Mirror (flip x)' }))
    await waitFor(() =>
      expect(place).toHaveAccessibleDescription('Only unrotated, unmirrored, at scale 1'),
    )
    expect(place).toHaveAttribute('aria-disabled', 'true')
    // its control tooltip: the name and the reason as its line
    act(() => place.focus())
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Place as drawnOnly unrotated, unmirrored, at scale 1',
    )
    act(() => place.blur())
    await d.dispatch('history.undo', {}, src)
    await d.dispatch('history.undo', {}, src)
    expect(part().operations[0]).not.toHaveProperty('shape.anchor.u', 'min')
  })

  it('cuts an open named path on the line only', async () => {
    const { user, d, part, partId, bridge } = await renderOps()
    await d.dispatch(
      'design.shape.add',
      {
        partId,
        items: [
          {
            kind: 'path',
            start: ['0', '0'],
            closed: false,
            segments: [
              { kind: 'line', to: ['30', '0'] },
              { kind: 'line', to: ['30', '20'] },
            ],
          },
        ],
      },
      src,
    )
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    const before = bridge.calls.length
    await choose(user, 'Shape', /Shape 1/)
    // picked while the side is Outside: the side turns On in the same update (one undo step),
    // with a notice
    await waitFor(() =>
      expect(part().operations[0]).toMatchObject({
        side: 'on',
        shape: { kind: 'named', shapeId: 'shape1' },
      }),
    )
    const updates = bridge.calls.slice(before).filter((c) => c.name === 'design.profile.update')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.args).toMatchObject({ side: 'on', shape: { kind: 'named' } })
    expect(await screen.findByText('Side set to On line', { exact: true })).toBeVisible()
    expect(within(inspector()).getByRole('radio', { name: 'On line' })).toBeChecked()
    // a through cut says so with the Cut group's Through switch (DF116); off = a blind depth
    const through = within(inspector()).getByRole('switch', { name: 'Through' })
    expect(through).toBeChecked()
    expect(within(inspector()).queryByLabelText('Depth', { selector: 'input' })).toBeNull()
    await user.click(through)
    await waitFor(() =>
      expect(
        bridge.calls.filter((c) => c.name === 'design.profile.update').at(-1)!.args,
      ).toMatchObject({
        depth: expect.any(String),
      }),
    )
    expect(await within(inspector()).findByLabelText('Depth', { selector: 'input' })).toBeVisible()
  })

  it('turns count-spaced tabs into positions and back', async () => {
    const { user, part, bridge } = await renderOps()
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    // "Add tab" sits behind the Tabs group's More row (DF110 S3)
    await user.click(within(inspector()).getByRole('button', { name: 'More (Tab positions)' }))
    const add = await within(inspector()).findByRole('button', { name: 'Add tab' })
    await user.click(add)
    await waitFor(() => {
      const op = part().operations[0]!
      expect(op.kind === 'profile' && op.tabs.positions?.length).toBeGreaterThan(0)
    })
    expect(
      bridge.calls.filter((c) => c.name === 'design.profile.update').at(-1)!.args,
    ).toMatchObject({ tabs: { positions: expect.any(Array) } })
    expect(await within(inspector()).findByText('Positions entered')).toBeVisible()
    expect(within(inspector()).getByLabelText('Tab 1', { selector: 'input' })).toBeVisible()
    await expectNoAxeViolations(inspector())
    await user.click(within(inspector()).getByRole('button', { name: 'Space evenly' }))
    await waitFor(() => {
      const op = part().operations[0]!
      expect(op.kind === 'profile' && op.tabs.positions).toBeUndefined()
    })
    expect(within(inspector()).getByLabelText('Tab count', { selector: 'input' })).toBeVisible()
  })

  it('places tabs per side in a dialog, one update on Apply (DF676)', async () => {
    const { user, part, bridge } = await renderOps()
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    const updates = () => bridge.calls.filter((c) => c.name === 'design.profile.update').length
    const before = updates()
    await user.click(within(inspector()).getByRole('button', { name: 'Place tabs…' }))
    const dialog = await screen.findByRole('dialog', { name: /^Place tabs · Profile 1/ })
    await user.click(within(dialog).getByRole('radio', { name: 'Sides' }))
    // the front and back to begin with, one tab each
    expect(within(dialog).getByRole('checkbox', { name: /^Front/ })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: /^Back/ })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: /^Left/ })).not.toBeChecked()
    await user.click(within(dialog).getByRole('checkbox', { name: /^Left/ }))
    expect(within(dialog).getAllByRole('button', { name: /^Tab \d, / })).toHaveLength(3)
    // a click on a tab removes it: the layout turns Custom
    await user.click(within(dialog).getAllByRole('button', { name: /^Tab \d, / })[2]!)
    expect(within(dialog).getByRole('radio', { name: 'Custom' })).toBeChecked()
    expect(within(dialog).getAllByRole('button', { name: /^Tab \d, / })).toHaveLength(2)
    await expectNoAxeViolations(dialog)
    // nothing is sent before Apply
    expect(updates()).toBe(before)
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() => {
      const op = part().operations[0]!
      expect(op.kind === 'profile' && op.tabs.positions?.length).toBe(2)
    })
    expect(updates()).toBe(before + 1)
    expect(screen.queryByRole('dialog')).toBeNull()
    // back to a count by spacing
    await user.click(within(inspector()).getByRole('button', { name: 'Place tabs…' }))
    const again = await screen.findByRole('dialog', { name: /^Place tabs/ })
    expect(within(again).getByRole('radio', { name: 'Custom' })).toBeChecked()
    await user.click(within(again).getByRole('radio', { name: 'Spacing' }))
    await user.click(within(again).getByRole('button', { name: 'Apply' }))
    await waitFor(() => {
      const op = part().operations[0]!
      expect(op.kind === 'profile' && op.tabs.positions).toBeUndefined()
    })
  })

  it('announces a marker moved by keys politely (U2)', async () => {
    const { user } = await renderOps()
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    // "Add tab" sits behind the Tabs group's More row (DF110 S3)
    await user.click(within(inspector()).getByRole('button', { name: 'More (Tab positions)' }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Add tab' }))
    await waitFor(() => expect(scene.tabs?.markers.length).toBeGreaterThan(0))
    const before = scene.tabs!.markers[0]!.label
    act(() => scene.tabs!.onNudge(0, 10))
    const region = await screen.findByText(/^Tab 1, .* from the start$/)
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region.textContent).not.toBe(before)
  })

  it('a key run that starts before the last one is applied builds on it (DF442)', async () => {
    const { user, part, bridge, d } = await renderOps()
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    await user.click(within(inspector()).getByRole('button', { name: 'More (Tab positions)' }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Add tab' }))
    await waitFor(() => expect(scene.tabs?.markers.length).toBeGreaterThan(1))
    const op = part().operations[0]!
    if (op.kind !== 'profile') throw new Error('expected a profile')
    const start = parseFloat(op.tabs.positions![0]!.source)
    // a slow window: the first run's step is still on its way when the next run starts
    let release: () => void = () => undefined
    const held = new Promise<void>((r) => (release = r))
    bridge.handle('design.profile.update', async (args) => {
      await held
      const r = await d.dispatch('design.profile.update', args as never, src)
      return { ok: true as const, ...r.unwrap() }
    })
    const updates = () => bridge.calls.filter((c) => c.name === 'design.profile.update')
    const before = updates().length
    act(() => scene.tabs!.onNudge(0, 1))
    act(() => scene.tabs!.onNudge(1, 1)) // another tab ends the first run
    act(() => scene.tabs!.onNudge(0, 1)) // tab 1 again: a new run, the first reply still held
    await waitFor(() => expect(updates().length).toBeGreaterThanOrEqual(before + 3))
    // every step of the new run keeps tab 1's first move
    const last = updates().at(-1)!.args as { tabs: { positions: string[] } }
    expect(parseFloat(last.tabs.positions[0]!)).toBeCloseTo(start + 2, 6)
    release()
  })

  it('a key run answered before the operation shows it, then an unrelated edit: the next run still builds on it (DF447)', async () => {
    const { user, part, bridge, d } = await renderOps()
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    await user.click(within(inspector()).getByRole('button', { name: 'More (Tab positions)' }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Add tab' }))
    await waitFor(() => expect(scene.tabs?.markers.length).toBeGreaterThan(1))
    const op = part().operations[0]!
    if (op.kind !== 'profile') throw new Error('expected a profile')
    const start = parseFloat(op.tabs.positions![0]!.source)
    // the reply comes at once, the project change that shows the step later
    const later: (() => Promise<unknown>)[] = []
    bridge.handle('design.profile.update', (args) => {
      later.push(() => d.dispatch('design.profile.update', args as never, src))
      return { ok: true as const, value: {}, revision: d.revision + 1 }
    })
    const updates = () => bridge.calls.filter((c) => c.name === 'design.profile.update')
    const before = updates().length
    act(() => scene.tabs!.onNudge(0, 1))
    // the run ends (500 ms after its key) with its reply in
    await new Promise((r) => setTimeout(r, 700))
    // meanwhile something else changes the profile: a new operation, the old positions
    await act(async () => {
      await d.dispatch(
        'design.profile.update',
        { partId: part().id, operationId: op.id, slotWidth: '7' } as never,
        src,
      )
    })
    await waitFor(() => {
      const o = part().operations[0]!
      expect(o.kind === 'profile' && o.slotWidth.source).toBe('7')
    })
    act(() => scene.tabs!.onNudge(0, 1))
    await waitFor(() => expect(updates().length).toBeGreaterThanOrEqual(before + 2))
    const last = updates().at(-1)!.args as { tabs: { positions: string[] } }
    expect(parseFloat(last.tabs.positions[0]!)).toBeCloseTo(start + 2, 6)
    for (const step of later) await act(step)
  })

  it('a typed tab position ends an open key run of the markers first (X2)', async () => {
    const { user, part, bridge } = await renderOps()
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    // "Add tab" sits behind the Tabs group's More row (DF110 S3)
    await user.click(within(inspector()).getByRole('button', { name: 'More (Tab positions)' }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Add tab' }))
    await waitFor(() => {
      const op = part().operations[0]!
      expect(op.kind === 'profile' && op.tabs.positions?.length).toBeGreaterThan(1)
    })
    const op = part().operations[0]!
    if (op.kind !== 'profile') throw new Error('expected a profile')
    const run = op.tabs.positions!.map((q) => q.source)
    run[run.length - 1] = '55 mm'
    // a key run still applying moved the last tab: typing tab 1 waits for it and keeps its move
    let release: () => void = () => undefined
    const settled = new Promise<void>((r) => (release = r))
    const settle = vi.fn(async () => {
      await settled
      return run
    })
    const unregister = registerTabKeyRun(op.id, settle)
    const before = bridge.calls.length
    const field = within(inspector()).getByLabelText('Tab 1', { selector: 'input' })
    await user.clear(field)
    await user.type(field, '12{Enter}')
    await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
    expect(bridge.calls.slice(before).filter((c) => c.name === 'design.profile.update')).toEqual([])
    release()
    await waitFor(() => {
      const o = part().operations[0]!
      expect(o.kind === 'profile' && o.tabs.positions?.map((q) => q.source)).toEqual([
        '12',
        ...run.slice(1),
      ])
    })
    unregister()
  })

  it('imports an SVG from the Shapes dialog and shows its report', async () => {
    const { user, part, bridge } = await renderOps()
    bridge.setFileChoice({ svg: SVG })
    const tools = screen.getByRole('toolbar', { name: 'Part setup' })
    act(() => within(tools).getByRole('button', { name: 'Shapes' }).click())
    const shapes = await screen.findByRole('dialog', { name: 'Shapes' })
    // no shapes yet: the empty state (its sentence behind the (i), DF453), then "Add shape" and
    // "Import drawing…" (DF49); the dialog's own sentence is behind "About shapes" (DF453)
    expect(within(shapes).getByRole('heading', { name: 'No shapes yet' })).toBeVisible()
    expect(within(shapes).getByRole('button', { name: 'About No shapes yet' })).toBeVisible()
    expect(within(shapes).getByRole('button', { name: 'About shapes' })).toBeVisible()
    // "Choose one to edit it." only once there is one (DF48)
    expect(shapes).toHaveAccessibleDescription('Outlines that pockets and profiles can cut.')
    await expectNoAxeViolations(shapes)
    await user.click(within(shapes).getByRole('button', { name: 'Import drawing…' }))
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    // the options name the file (DF48), the full path as tooltip
    expect(within(options).getByText('enclosure-sections.svg')).toBeVisible()
    const file = within(options).getByText('enclosure-sections.svg')
    expect(file).not.toHaveAttribute('title')
    // the path behind the name: its own Tab stop (TruncatedText with `full`, HL7)
    // the dialog opens with the focus on it, which shows no tip (DF1542); Tab and back does
    await waitFor(() => expect(file).toHaveFocus())
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.tab()
    await user.tab({ shift: true })
    expect(file).toHaveFocus()
    expect(await screen.findByRole('tooltip', { name: SVG })).toBeInTheDocument()
    act(() => file.blur())
    await expectNoAxeViolations(options)
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: /^Imported/ })
    expect(bridge.calls.filter((c) => c.name === 'design.shape.import')).toHaveLength(1)
    expect((part().shapes ?? []).length).toBeGreaterThan(0)
    // shared with the project's Shape Editor window, which reopens the report (DF94)
    expect(bridge.sharedImports.map((s) => s.shapeIds)).toEqual([
      (part().shapes ?? []).map((s) => s.id),
    ])
    // element counts in words (DF48: "2 path")
    expect(within(report).getByText('2 paths')).toBeVisible()
    // the options and report stack over the Shapes dialog; Close leaves it open
    expect(shapes).toBeInTheDocument()
    await user.click(within(report).getByRole('button', { name: 'Close' }))
    // rows: the shape's preview and a read-out "Path · 250 × 178"-like (DF48, DF450)
    const outline = within(shapes).getByRole('button', {
      name: /^outline\s?,\s?Path · 249\.5 × 177\.1$/,
    })
    expect(outline).toBeVisible()
    expect(outline.querySelector('svg[data-shape-preview][data-preview="region"]')).not.toBeNull()
    expect(shapes).toHaveAccessibleDescription(
      'Outlines that pockets and profiles can cut. Choose one to edit it.',
    )
    // choosing a row closes the dialog and opens the Shape Editor window on it (DF94)
    await user.click(within(shapes).getByRole('button', { name: /^outline/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(bridge.shapeEditorOpens).toEqual([{ partId: part().id, shapeId: 'shape1' }])
    expect(screen.queryByRole('region', { name: 'Shape Editor' })).toBeNull()
  })

  it("fits an SVG's polylines and polygons by default and reports them (DF220 A6)", async () => {
    const { user, part, bridge } = await renderOps()
    bridge.setFileChoice({ svg: FLAT })
    const tools = screen.getByRole('toolbar', { name: 'Part setup' })
    act(() => within(tools).getByRole('button', { name: 'Shapes' }).click())
    const shapes = await screen.findByRole('dialog', { name: 'Shapes' })
    await user.click(within(shapes).getByRole('button', { name: 'Import drawing…' }))
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    expect(
      within(options).getByRole('checkbox', { name: 'Fit arcs to dense polylines' }),
    ).toBeChecked()
    // Keep curves on by default (shape-curves.md D-se-5)
    expect(within(options).getByRole('checkbox', { name: 'Keep curves' })).toBeChecked()
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: /^Imported/ })
    expect(within(report).getByText('Polylines refitted')).toBeVisible()
    expect(bridge.calls.find((c) => c.name === 'design.shape.import')?.args).toMatchObject({
      path: FLAT,
      fitPolylines: true,
      keepCurves: true,
    })
    // the stored read options repeat the fit on an update (IM5)
    expect(part().shapes?.[0]?.source?.options).toMatchObject({ fitPolylines: true })
  })

  it('imports a DXF with its own options: mm/in, one shape per layer, the polyline fit (IM2)', async () => {
    const { user, part, bridge, d } = await renderOps()
    bridge.setFileChoice({ svg: DXF })
    const tools = screen.getByRole('toolbar', { name: 'Part setup' })
    act(() => within(tools).getByRole('button', { name: 'Shapes' }).click())
    const shapes = await screen.findByRole('dialog', { name: 'Shapes' })
    await user.click(within(shapes).getByRole('button', { name: 'Import drawing…' }))
    const options = await screen.findByRole('dialog', { name: 'Import DXF' })
    expect(within(options).getByText('tray-top.dxf')).toBeVisible()
    expect(
      within(options).getByRole('combobox', { name: 'Unit when the file has none' }),
    ).toHaveTextContent('mm')
    expect(within(options).getByRole('combobox', { name: 'Shapes' })).toHaveTextContent(
      'One per layer',
    )
    expect(
      within(options).getByRole('checkbox', { name: 'Fit arcs to dense polylines' }),
    ).toBeChecked()
    await expectNoAxeViolations(options)
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: 'Imported 5 shapes' })
    expect(within(report).getByText('Polylines refitted')).toBeVisible()
    await expectNoAxeViolations(report)
    expect(bridge.calls.find((c) => c.name === 'design.shape.import')?.args).toMatchObject({
      path: DXF,
      unit: 'mm',
      split: 'layer',
      fitPolylines: true,
    })
    expect(part().shapes?.map((s) => s.name)).toEqual([
      'CONTORNO_EXTERIOR',
      'PROF_17_00',
      'PASANTE',
      'MUESCA_EJE_FRESA_PROF_3_00',
      'CARA_SUPERIOR',
    ])
    expect(d.history.undoable.at(-1)?.title).toBe('Import DXF')
    // IM3: the layer table – suggestions checked as the import says, nothing added yet
    const layers = within(report).getByRole('region', { name: 'Operations from layers' })
    expect(within(layers).getByRole('checkbox', { name: 'CONTORNO_EXTERIOR' })).toBeChecked()
    expect(within(layers).getByRole('checkbox', { name: 'CARA_SUPERIOR' })).not.toBeChecked()
    expect(within(layers).getByRole('textbox', { name: 'Depth of PROF_17_00' })).toHaveValue('17')
    expect(within(layers).getAllByText(/from the layer name/).length).toBeGreaterThan(0)
    expect(part().operations).toEqual([])
    // checking the flat without a depth holds the button until one is set; unchecked again (it
    // is the round-over's flat, information only) the button is back
    await user.click(within(layers).getByRole('checkbox', { name: 'CARA_SUPERIOR' }))
    const add = within(layers).getByRole('button', { name: 'Add operations' })
    expect(add).toBeDisabled()
    await user.type(within(layers).getByRole('textbox', { name: 'Depth of CARA_SUPERIOR' }), '1.2')
    await user.click(within(layers).getByRole('checkbox', { name: 'CARA_SUPERIOR' }))
    expect(add).toBeEnabled()
    await expectNoAxeViolations(report)
    const before = d.history.undoable.length
    await user.click(add)
    await waitFor(() => expect(part().operations).toHaveLength(4))
    expect(part().operations.map((o) => o.kind)).toEqual(['profile', 'pocket', 'drilling', 'line'])
    expect(within(report).getByText(/Added 4 operations/)).toBeVisible()
    expect(add).toBeDisabled()
    // the import and its operations are one undo step
    expect(d.history.undoable).toHaveLength(before)
    await d.dispatch('history.undo', {}, src)
    expect(part().operations).toEqual([])
    expect(part().shapes ?? []).toEqual([])
  })

  it('imports a sheet of parts: placement options, a part per layer, operations to each (IM4)', async () => {
    const { user, bridge, d } = await renderOps()
    bridge.setFileChoice({ svg: PARTS })
    const tools = screen.getByRole('toolbar', { name: 'Part setup' })
    act(() => within(tools).getByRole('button', { name: 'Shapes' }).click())
    const shapes = await screen.findByRole('dialog', { name: 'Shapes' })
    await user.click(within(shapes).getByRole('button', { name: 'Import drawing…' }))
    const options = await screen.findByRole('dialog', { name: 'Import DXF' })
    expect(within(options).getByRole('combobox', { name: 'Face' })).toHaveTextContent('Top')
    expect(within(options).getByRole('combobox', { name: 'Drawn as seen from' })).toBeVisible()
    expect(within(options).getByRole('combobox', { name: 'Placement' })).toHaveTextContent(
      'Outline centred on the stock',
    )
    expect(within(options).getByRole('combobox', { name: 'Parts' })).toHaveTextContent('Automatic')
    await expectNoAxeViolations(options)
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: /^New parts with their own stock/ })
    expect(bridge.calls.find((c) => c.name === 'design.shape.import')?.args).toMatchObject({
      path: PARTS,
      parts: 'auto',
    })
    expect(within(report).queryByRole('button', { name: /^Edit/ })).toBeNull()
    // the empty open part is the first new part (DF190), the parts named readably
    const ids = Object.keys(d.doc.parts)
    expect(ids).toHaveLength(3)
    expect(ids.map((id) => d.doc.parts[id]!.name)).toEqual([
      'Division trasera',
      'Division larga',
      'Bloque esquina',
    ])
    const layers = within(report).getByRole('region', { name: 'Operations from layers' })
    expect(within(layers).getAllByText(/in Bloque esquina/).length).toBe(1)
    await expectNoAxeViolations(report)
    await user.click(within(layers).getByRole('button', { name: 'Add operations' }))
    await waitFor(() =>
      expect(ids.map((id) => d.doc.parts[id]!.operations.length)).toEqual([1, 1, 2]),
    )
  })

  it('"Import drawing…" in a profile\'s shape picker uses the first shape, one undo step (DF49)', async () => {
    const { user, d, part, bridge } = await renderOps()
    bridge.setFileChoice({ svg: SVG })
    await user.click(await within(navigator()).findByRole('button', { name: 'Add profile' }))
    await within(inspector()).findByRole('heading', { name: 'Profile 1' })
    const before = d.history.undoable.length
    await choose(user, 'Shape', 'Import drawing…')
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: 'Imported 2 shapes' })
    expect(within(report).getByText('Profile 1 now cuts outline.')).toBeVisible()
    await expectNoAxeViolations(report)
    expect(part().operations[0]).toMatchObject({ shape: { kind: 'named', shapeId: 'shape1' } })
    expect(part().shapes?.map((s) => s.name)).toEqual(['outline', 'cavity'])
    // the import and its use are one undo step, named by the import
    expect(d.history.undoable).toHaveLength(before + 1)
    expect(d.history.undoable.at(-1)?.title).toBe('Import SVG')
    await user.click(within(report).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(within(inspector()).getByRole('combobox', { name: 'Shape' })).toHaveTextContent(
      'outline',
    )
    await d.dispatch('history.undo', {}, src)
    expect(part().shapes ?? []).toHaveLength(0)
    expect(part().operations[0]).toMatchObject({ shape: { kind: 'rectangle' } })
  })

  it('"Import drawing…" in the Shape Editor imports new shapes and opens the first (DF49)', async () => {
    // the Shape Editor window (DF94) on Shape 1
    const { user, d, part, partId, bridge } = await renderOps('shapes')
    bridge.setFileChoice({ svg: SVG })
    await d.dispatch(
      'design.shape.add',
      { partId, items: [{ kind: 'circle', center: ['0', '0'], diameter: '20' }] },
      src,
    )
    act(() => bridge.emitShapeEditorTarget({ partId, shapeId: 'shape1' }))
    await within(inspector()).findByRole('heading', { name: 'Shape 1' })
    await user.click(within(inspector()).getByRole('button', { name: 'Import drawing…' }))
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    await user.click(within(options).getByRole('button', { name: 'Import' }))
    const report = await screen.findByRole('dialog', { name: 'Imported 2 shapes' })
    // new shapes; the edited one is unchanged
    expect(part().shapes?.map((s) => s.name)).toEqual(['Shape 1', 'outline', 'cavity'])
    expect(part().shapes?.[0]?.items).toHaveLength(1)
    await user.click(within(report).getByRole('button', { name: 'Edit outline' }))
    expect(await within(inspector()).findByRole('heading', { name: 'outline' })).toBeVisible()
    // later access: the inspector of the window that imported reopens the report
    await user.click(within(inspector()).getByRole('button', { name: 'Import report' }))
    expect(await screen.findByRole('dialog', { name: /^Imported/ })).toBeInTheDocument()
  })
})

describe('an import report in the Shape Editor window (DF94)', () => {
  it('reopens the report of an import made in the project window', async () => {
    const { user, d, part, partId, bridge } = await renderOps('shapes')
    const r = await d.dispatch('design.shape.import', { partId, path: SVG }, src)
    const { shapeIds, report } = r.unwrap().value as LastImport
    act(() => bridge.emitShapeEditorTarget({ partId, shapeId: shapeIds[0]! }))
    await within(inspector()).findByRole('heading', { name: 'outline' })
    // the project window shared it (main passes it on)
    expect(within(inspector()).queryByRole('button', { name: 'Import report' })).toBeNull()
    act(() => bridge.emitSharedImport({ shapeIds, report }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Import report' }))
    const dialog = await screen.findByRole('dialog', { name: 'Imported 2 shapes' })
    expect(within(dialog).getByText('2 paths')).toBeVisible()
    expect(part().shapes?.map((s) => s.name)).toEqual(['outline', 'cavity'])
  })

  it("takes the project's last import when it opens", async () => {
    await renderOps('shapes', async (d, bridge, partId) => {
      const r = await d.dispatch('design.shape.import', { partId, path: SVG }, src)
      const last = r.unwrap().value as LastImport
      bridge.emitSharedImport(last)
      bridge.emitShapeEditorTarget({ partId, shapeId: last.shapeIds[1]! })
    })
    await within(inspector()).findByRole('heading', { name: 'cavity' })
    expect(await within(inspector()).findByRole('button', { name: 'Import report' })).toBeVisible()
  })
})

describe('the navigator\'s "Imports" group (IM5)', () => {
  it('shows a changed file, previews the update, applies it in one undo step', async () => {
    const original = onDisk.get(LINKED)!
    try {
      const { user, d, part, partId } = await renderOps()
      await d.dispatch('design.shape.import', { partId, path: LINKED }, src)
      const ids = part().shapes!.map((s) => s.id)
      const group = await within(navigator()).findByRole('region', { name: 'Imports' })
      expect(within(group).getByText('linked.dxf')).toBeVisible()
      expect(await within(group).findByRole('img', { name: 'Up to date' })).toBeVisible()
      // DF595 (UX audit 3 L14): no chip takes the name's room; the tooltip says the state
      expect(within(group).queryByText('Up to date')).toBeNull()
      await expectNoAxeViolations(group)
      // the cavity 10 mm wider, the flat gone, a new recess
      onDisk.set(
        LINKED,
        new TextEncoder().encode(
          writeDxf({
            ...trayTop,
            layers: [
              ...trayTop.layers.filter((l) => l.name !== 'CARA_SUPERIOR'),
              { name: 'REBAJE_1_00', color: 4 },
            ],
            entities: [
              ...trayTop.entities.filter(
                (e) => e.layer !== 'CARA_SUPERIOR' && e.layer !== 'PROF_17_00',
              ),
              polylineE('PROF_17_00', roundedRect([15, 0], 90, 60, 8, 60), true),
              polylineE('REBAJE_1_00', roundedRect([-40, 25], 20, 10, 2, 8), true),
            ],
          }),
        ),
      )
      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(await within(group).findByText('Changed')).toBeVisible()
      act(() => within(group).getByRole('button', { name: 'Actions for linked.dxf' }).focus())
      await user.keyboard('{Enter}')
      await user.click(await screen.findByRole('menuitem', { name: 'Update…' }))
      const dialog = await screen.findByRole('dialog', { name: 'Update from linked.dxf' })
      expect(within(dialog).getByText('Not in the file any more (kept)')).toBeVisible()
      expect(within(dialog).getByText('New in the file')).toBeVisible()
      await expectNoAxeViolations(dialog)
      const before = d.history.undoable.length
      expect(part().shapes!.map((s) => s.id)).toEqual(ids)
      await user.click(within(dialog).getByRole('button', { name: 'Update' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(d.history.undoable).toHaveLength(before + 1)
      expect(d.history.undoable.at(-1)?.title).toBe('Update from file')
      expect(
        part()
          .shapes!.map((s) => s.id)
          .slice(0, ids.length),
      ).toEqual(ids)
      expect(await within(group).findByRole('img', { name: 'Up to date' })).toBeVisible()
    } finally {
      onDisk.set(LINKED, original)
    }
  })
})
