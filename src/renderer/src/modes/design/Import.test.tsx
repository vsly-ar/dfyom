// @module-tag heavy
// File › Import…, drag and drop, the model dialog and "Recreate operations…" (v0.6 IM9) against
// the fake bridge bound to a real project runtime: the menu asks for the file and the extension
// picks the flow (a DXF the drawing options, an STL the Reference panel), the drop overlay and a
// drop, a DWG refused, no part → set up the stock, the STEP dialog's arguments and the
// recognition list sent in one gesture (the STEP converter itself is covered in core and e2e:
// here its answers are stubbed).
// Doc: docs/modes/import.md#ui, docs/conventions/ui.md#import-files-v06-im9
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createInProcessWorkers, memoryFiles } from '../../../../core/commands/jobs'
import { binaryStl, boxSoup } from '../../../../core/design/stl.testing'
import { AppError } from '../../../../shared/errors/app-error'
import { assetPathOf, type AssetRef } from '../../../../core/project/assets'
import type { ProjectSession } from '../../../../core/project/storage'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { untipped } from '../../test/help-coverage'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import type { Recognised } from './RecreateOperationsDialog'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const BOX = '/models/box.stl'
const BOX_STL = binaryStl(boxSoup(20, 10, 5))
const STEP = '/models/two-bodies.step'
/** 120 × 10 × 80 mm in inch, on its edge (DF1615). */
const INCH = '/models/inch.stl'
const INCH_STL = binaryStl(boxSoup(4.72, 0.39, 3.15))

function fakeProject(sources: Record<string, Uint8Array>) {
  const files = new Map<string, Uint8Array>()
  let n = 0
  const session = {
    importAsset(source: string) {
      const bytes = sources[source]!
      const sha256 = (++n).toString(16).padStart(64, '0')
      const path = assetPathOf(sha256, 'stl')
      files.set(`/work/${path}`, bytes)
      return Promise.resolve(Ok({ path, sha256, size: bytes.length } satisfies AssetRef))
    },
    assetFile: (path: string) => Ok(`/work/${path}`),
  } as unknown as ProjectSession
  return { session, workers: createInProcessWorkers({ files: memoryFiles(files) }) }
}

async function renderWindow({ part = true } = {}) {
  const bridge = createFakeBridge()
  const p = fakeProject({ [BOX]: BOX_STL, [INCH]: INCH_STL })
  const d = await designDispatcher('Bracket', 'mm', { project: p.session, workers: p.workers })
  const src = { kind: 'ui', id: 'test' } as const
  if (part) {
    const stock = await d.dispatch(
      'library.stock.add',
      {
        values: {
          name: 'Block',
          shape: 'block',
          length: '100',
          width: '60',
          thickness: '20',
          material: { name: 'Pine', class: 'softwood' },
        },
      },
      src,
    )
    await d.dispatch(
      'design.part.add',
      { name: 'Bracket', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
      src,
    )
  }
  bridge.bind(d, 'p1', { file: '/p/bracket.dfyom' })
  const shell = createShell(bridge)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await screen.findByRole('navigation', { name: 'Navigator' })
  return { ...r, bridge, d, shell }
}

const importCalls = (bridge: { calls: readonly { name: string; args: unknown }[] }) =>
  bridge.calls.filter((c) => c.name === 'design.reference.import').map((c) => c.args)

/** A file drag over the window, as Chromium sends it (`types` names Files). */
function drag(type: 'dragenter' | 'dragover' | 'dragleave' | 'drop', path?: string): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const files = path === undefined ? [] : [new File([''], path)]
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: ['Files'], files, dropEffect: 'none' },
  })
  act(() => {
    window.dispatchEvent(event)
  })
}

describe('File › Import… and drops (IM9)', () => {
  it('the menu asks for the file: a DXF opens the drawing options, an STL lands in the Reference panel', async () => {
    const { bridge, user } = await renderWindow()
    // the empty operations list names the way in
    const navigator = screen.getByRole('navigation', { name: 'Navigator' })
    // RL10: a short label; the sentence is its (i)
    expect(within(navigator).getByText(/or drop a file$/)).toBeVisible()
    expect(
      within(navigator).getByRole('button', { name: 'About importing' }),
    ).toHaveAccessibleDescription(/File › Import… .* or drop an SVG, DXF, STL or STEP/)
    expect(
      within(navigator).getByRole('button', { name: 'Import drawing or model…' }),
    ).toBeVisible()

    // cancelled: nothing
    act(() => bridge.emitMenu('file.import'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    bridge.setFileChoice({ import: '/drawings/tray-top.dxf' })
    act(() => bridge.emitMenu('file.import'))
    const options = await screen.findByRole('dialog', { name: 'Import DXF' })
    expect(within(options).getByText('tray-top.dxf')).toBeVisible()
    await expectNoAxeViolations()
    await user.click(within(options).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // the navigator's button runs the same request
    bridge.setFileChoice({ import: BOX })
    await user.click(within(navigator).getByRole('button', { name: 'Import drawing or model…' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await waitFor(() =>
      expect(
        within(inspector).getByText('box', { selector: '[data-truncated-text]' }),
      ).toBeVisible(),
    )
    expect(importCalls(bridge)).toEqual([{ partId: expect.any(String), path: BOX }])
  })

  it('HL6: every drawing option has its help tip; More › opens Import', async () => {
    const { bridge, user } = await renderWindow()
    bridge.setFileChoice({ import: '/drawings/tray-top.dxf' })
    act(() => bridge.emitMenu('file.import'))
    const options = await screen.findByRole('dialog', { name: 'Import DXF' })
    const r = untipped(options)
    expect(r.missing).toEqual([])
    // unit, shapes, fit arcs, face, seen from, placement, parts
    expect(r.checked).toBeGreaterThanOrEqual(7)
    const field = within(options)
      .getByRole('combobox', { name: 'Drawn as seen from' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'import#placement-and-faces')
    // the dialog focused its first field, whose tip shows on focus: hover another one
    await user.hover(within(field).getByTestId('field-info'))
    const tip = await waitFor(() => {
      const shown = screen.getAllByRole('tooltip').find((x) => /mirrored/.test(x.textContent))
      expect(shown).toBeDefined()
      return shown!
    })
    await expectNoAxeViolations()
    await user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(bridge.helpOpens.at(-1)).toBe('import#placement-and-faces')
  })

  it('a file dragged over the window shows the drop overlay; a drop imports it, a DWG is refused', async () => {
    const { bridge, user } = await renderWindow()
    drag('dragenter')
    const overlay = screen.getByTestId('drop-overlay')
    expect(within(overlay).getByText('Drop SVG, DXF, STL or STEP')).toBeVisible()
    await expectNoAxeViolations()
    drag('dragleave')
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument()

    drag('dragenter')
    drag('dragover')
    drag('drop', '/drawings/plate.svg')
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument()
    const options = await screen.findByRole('dialog', { name: 'Import SVG' })
    expect(within(options).getByText('plate.svg')).toBeVisible()
    // DF516: the dialog's sentence is behind the title's (i), still its accessible description
    expect(within(options).getByText(/^Closed loops become shapes/)).not.toBeVisible()
    expect(within(options).getByRole('button', { name: 'About these options' })).toBeVisible()
    expect(options).toHaveAccessibleDescription(/Closed loops become shapes with holes/)
    await user.click(within(options).getByRole('button', { name: 'Cancel' }))

    drag('dragenter')
    drag('drop', '/drawings/plate.dwg')
    const refused = await screen.findByRole('dialog', { name: 'This file cannot be imported' })
    expect(within(refused).getByText(/plate\.dwg is a DWG file\. Save it as DXF/)).toBeVisible()
    await expectNoAxeViolations()
    await user.click(within(refused).getByRole('button', { name: 'Close' }))
    expect(bridge.calls.filter((c) => c.name.endsWith('.import'))).toEqual([])
  })

  // UX audit 3 H1: the reference-first start (docs/modes/reference-model.md#stock-to-model)
  it('without a part a model makes one named after it, its stock sized to the model in one ask', async () => {
    const { bridge, d, user } = await renderWindow({ part: false })
    // a new project opens the Stock dialog by itself: close it first
    const stock = screen.queryByRole('dialog', { name: 'Stock' })
    if (stock !== null) await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    bridge.setFileChoice({ import: BOX })
    act(() => bridge.emitMenu('file.import'))
    expect(await screen.findByText('20 × 10 × 5 mm · 12 triangles')).toBeVisible()
    const dialog = screen.getByRole('dialog', { name: 'Import box.stl' })
    expect(within(dialog).getByRole('combobox', { name: 'Stock' })).toHaveTextContent(
      'Size to model',
    )
    expect(within(dialog).getByRole('combobox', { name: 'Unit' })).toHaveTextContent('mm')
    expect(within(dialog).getByLabelText('Margin')).toHaveValue('9')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Stock 38 × 28 × 5 mm')
    await user.clear(within(dialog).getByLabelText('Stock thickness'))
    await user.type(within(dialog).getByLabelText('Stock thickness'), '6')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Stock 38 × 28 × 6 mm')
    // DF1610: a stock thinner than the model says so
    await user.clear(within(dialog).getByLabelText('Stock thickness'))
    await user.type(within(dialog).getByLabelText('Stock thickness'), '3')
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'Stock 38 × 28 × 3 mm · Sticks out Z 2 mm',
    )
    await user.clear(within(dialog).getByLabelText('Stock thickness'))
    await user.type(within(dialog).getByLabelText('Stock thickness'), '6')
    expect(within(dialog).getByRole('status')).not.toHaveTextContent('Sticks out')
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(importCalls(bridge).at(-1)).toEqual({
      partId: expect.any(String),
      path: BOX,
      sourceUnit: 'mm',
      sizeStock: true,
      thickness: '6 mm',
    })
    const doc = d.doc
    const parts = Object.values(doc.parts)
    expect(parts.map((p) => p.name)).toEqual(['box'])
    const v = doc.snapshots[parts[0]!.stock]!.values as unknown as Record<
      string,
      { source: string }
    >
    expect(['length', 'width', 'thickness'].map((k) => v[k]!.source)).toEqual([
      '38 mm',
      '28 mm',
      '6 mm',
    ])
  })

  it('DF1615: a small model on its edge asks for the unit and the way up, one click each', async () => {
    const { bridge, user } = await renderWindow({ part: false })
    if (screen.queryByRole('dialog', { name: 'Stock' }) !== null) await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    bridge.setFileChoice({ import: INCH })
    act(() => bridge.emitMenu('file.import'))
    const small = await screen.findByText('Small for mm')
    const dialog = screen.getByRole('dialog', { name: 'Import inch.stl' })
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Use inch' }))
    expect(small).not.toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'Unit' })).toHaveTextContent('inch')
    await user.click(within(dialog).getByRole('button', { name: 'Lay flat' }))
    expect(within(dialog).queryByText('Stands on its edge')).toBeNull()
    expect(within(dialog).getByTestId('model-stock-readout')).toHaveTextContent(
      'Stock 137.9 × 98.1 × 9.91 mm',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(importCalls(bridge).at(-1)).toMatchObject({ sourceUnit: 'inch', orientation: 'layFlat' })
  })

  it('DF1615: Recreate operations… sets the unit right, sizes the stock and reads again', async () => {
    const { bridge, d, user } = await renderWindow({ part: false })
    if (screen.queryByRole('dialog', { name: 'Stock' }) !== null) await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    let reads = 0
    // the preview of the first reading: refused, so nothing is on the part
    bridge.handle('design.shape.import', () => ({
      ok: false,
      error: new AppError('internal.unexpected', 'no kernel').toJSON(),
      retryable: false,
    }))
    bridge.handle('design.reference.find', (args) => {
      // the panel's levels and holes
      if ((args as { kind: string }).kind !== 'operations')
        return { ok: true, value: { levels: [], loops: [], groups: [], holeCount: 0 }, revision: 2 }
      const first = reads++ === 0
      return {
        ok: true,
        value: {
          // the first reading has rows, checked: they go with it
          operations: first ? FOUND.operations.slice(0, 1) : [],
          findings: [],
          ...(first ? { misread: { sourceUnit: 'inch', rotation: { x: -90, y: 0, z: 0 } } } : {}),
        },
        revision: 2,
      }
    })
    bridge.setFileChoice({ import: INCH })
    act(() => bridge.emitMenu('file.import'))
    await user.click(await screen.findByRole('button', { name: 'Import and recreate…' }))
    expect(await screen.findByText('Stands on its edge')).toBeVisible()
    const list = screen.getByRole('dialog', { name: /^Recreate operations/ })
    expect(await within(list).findByRole('alert')).toBeVisible()
    await user.click(within(list).getByRole('button', { name: 'Use inch' }))
    await waitFor(() => expect(reads).toBe(2))
    await waitFor(() => expect(within(list).queryByText('Small for mm')).toBeNull())
    const part = Object.values(d.doc.parts)[0]!
    const stock = d.doc.snapshots[part.stock]!.values as unknown as Record<
      string,
      { source: string }
    >
    expect(Object.values(d.doc.references)[0]!.sourceUnit).toBe('inch')
    expect(['length', 'width', 'thickness'].map((k) => stock[k]!.source)).toEqual([
      '137.9 mm',
      '28 mm',
      '80.01 mm',
    ])
  })

  it('DF1616: the Stock dialog of a new project offers the import; the model dialog takes over', async () => {
    const { bridge, d, user } = await renderWindow({ part: false })
    const stock = await screen.findByRole('dialog', { name: 'Stock' })
    bridge.setFileChoice({ import: BOX })
    await expectNoAxeViolations()
    await user.click(within(stock).getByRole('button', { name: 'Import…' }))
    expect(await screen.findByText('20 × 10 × 5 mm · 12 triangles')).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Stock' })).toBeNull()
    // cancelled: no part stays, the navigator names both ways in
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(Object.keys(d.doc.parts)).toEqual([]))
    expect(await screen.findByRole('button', { name: 'Import…' })).toBeVisible()
  })

  it('without a part a drawing opens the Stock dialog and goes on once the part is made', async () => {
    const { bridge, user } = await renderWindow({ part: false })
    const stock = screen.queryByRole('dialog', { name: 'Stock' })
    if (stock !== null) await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    bridge.setFileChoice({ import: '/drawings/tray-top.dxf' })
    act(() => bridge.emitMenu('file.import'))
    const setup = await screen.findByRole('dialog', { name: 'Stock' })
    await user.click(within(setup).getByRole('button', { name: 'Create part' }))
    const options = await screen.findByRole('dialog', { name: 'Import DXF' })
    expect(within(options).getByText('tray-top.dxf')).toBeVisible()
  })
})

const BODIES = [
  { name: 'Body 1', triangles: 1200, size: [50, 40, 10] },
  { name: 'Body 2', triangles: 300, size: [30, 30, 10] },
]

const FOUND: Recognised = {
  operations: [
    {
      kind: 'profile',
      role: 'outline',
      face: 'stock.top',
      shape: {
        bounds: [
          [0, 0],
          [50, 40],
        ],
        area: 2000,
        sharpCount: 0,
      },
      suggest: {
        command: 'design.profile.add',
        args: { shape: { kind: 'named', shapeId: '$from' }, side: 'outside' },
        from: { face: 'stock.top', depth: '5' },
      },
    },
    {
      kind: 'pocket',
      role: 'pocket',
      face: 'stock.bottom',
      depth: 3,
      shape: {
        bounds: [
          [10, 10],
          [20, 20],
        ],
        area: 91,
        minInsideRadius: 3,
        sharpCount: 0,
      },
      suggest: {
        command: 'design.pocket.add',
        args: { shape: { kind: 'named', shapeId: '$from' }, center: '$placeAt', depth: '3' },
        from: { face: 'stock.bottom', depth: '1.5' },
      },
    },
    {
      kind: 'chamfer',
      role: 'edge',
      face: 'stock.top',
      suggest: { command: 'design.chamfer.add', args: { edgeOf: '$op:0', width: '1' } },
    },
  ],
  findings: [
    {
      kind: 'roundOver',
      face: 'stock.top',
      depth: 0,
      bounds: [
        [0, 0],
        [50, 40],
      ],
      radius: 1.5,
      note: 'outer top edge rounded, R ≈ 1.5 mm',
    },
    {
      kind: 'groove',
      face: 'stock.top',
      depth: 0,
      to: 3.018,
      radius: 2.999,
      bounds: [
        [47.001, 0],
        [52.999, 60],
      ],
      note: 'a round groove of R ≈ 3 mm',
    },
  ],
  coverage: { removedVolume: 100, recognisedVolume: 90 },
}

describe('the model dialog and Recreate operations… (IM9)', () => {
  it('a STEP: bodies, orientation, new parts and thickness become the import’s args', async () => {
    const { bridge, user } = await renderWindow()
    bridge.handle('design.reference.import', () => ({
      ok: true,
      value: { sourceUnit: 'mm', bodies: BODIES, warnings: [] },
      revision: 1,
    }))
    drag('dragenter')
    drag('drop', STEP)
    const bodies = await screen.findByRole('region', { name: 'Bodies' })
    const dialog = screen.getByRole('dialog', { name: 'Import two-bodies.step' })
    expect(within(bodies).getByRole('checkbox', { name: 'Body 1' })).toBeChecked()
    expect(within(bodies).getByText('50 × 40 × 10 mm · 1 200 triangles')).toBeVisible()
    await expectNoAxeViolations()
    await user.click(within(bodies).getByRole('checkbox', { name: 'Body 2' }))
    // several bodies: new parts by default, with the thickness field
    await user.type(within(dialog).getByLabelText('Stock thickness'), '9.5')
    // HL6: every option has its help tip (the bodies' list rows share the heading's (i))
    const covered = untipped(dialog, (el) => el.closest('ul') !== null)
    expect(covered.missing).toEqual([])
    expect(covered.checked).toBeGreaterThanOrEqual(4)
    expect(
      within(bodies).getByRole('button', { name: 'About Bodies' }).closest('[data-help-article]'),
    ).toHaveAttribute('data-help-article', 'import#models')
    const stubbed: unknown[] = []
    bridge.handle('design.reference.import', (args) => {
      stubbed.push(args)
      return {
        ok: false,
        error: { code: 'input.malformed', message: 'stub', issues: [], frames: [] },
        retryable: false,
      }
    })
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(stubbed).toHaveLength(1))
    expect(stubbed[0]).toEqual({
      partId: expect.any(String),
      path: STEP,
      bodies: ['Body 1'],
      asParts: true,
      thickness: '9.5 mm',
    })
    expect(await screen.findByText('The model could not be imported.')).toBeVisible()
  })

  // import.md § Bodies kept together
  it('DF1286: several bodies into this part can be fitted as one group; the read-out follows', async () => {
    const { bridge, user } = await renderWindow()
    const value = {
      sourceUnit: 'mm',
      // side by side, 5 mm apart, the second one raised by 4: 85 × 40 × 14 together
      bodies: [
        { ...BODIES[0], min: [500, 200, 0], flatSize: [50, 40, 10], flatBase: [50, 40, 10] },
        { ...BODIES[1], min: [555, 200, 4], flatSize: [30, 30, 10], flatBase: [30, 30, 10] },
      ],
      margin: 10,
      warnings: [],
    }
    bridge.handle('design.reference.import', () => ({ ok: true, value, revision: 1 }))
    drag('dragenter')
    drag('drop', STEP)
    const bodies = await screen.findByRole('region', { name: 'Bodies' })
    const dialog = screen.getByRole('dialog', { name: 'Import two-bodies.step' })
    const field = () => within(dialog).queryByRole('combobox', { name: 'Fit to stock' })
    const choose = async (label: string, option: string) => {
      await user.click(within(dialog).getByRole('combobox', { name: label }))
      await user.click(await screen.findByRole('option', { name: option }))
    }
    // new parts, one per body: nothing to keep together
    expect(field()).toBeNull()
    await choose('Into', 'This part')
    expect(field()).toHaveTextContent('Each body')
    await choose('Stock', 'Size to model')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Stock 70 × 60 × 10 mm')
    await choose('Fit to stock', 'As one group')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Stock 105 × 60 × 14 mm')
    expect(untipped(dialog, (el) => el.closest('ul') !== null).missing).toEqual([])
    await expectNoAxeViolations()
    // lay flat turns each body its own way, one body is no group
    await choose('Orientation', 'Lay flat (largest flat face down)')
    expect(field()).toBeNull()
    await choose('Orientation', 'As in the file')
    await user.click(within(bodies).getByRole('checkbox', { name: 'Body 2' }))
    expect(field()).toBeNull()
    await user.click(within(bodies).getByRole('checkbox', { name: 'Body 2' }))
    expect(field()).toHaveTextContent('As one group')
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() =>
      expect(importCalls(bridge).at(-1)).toEqual({
        partId: expect.any(String),
        path: STEP,
        asGroup: true,
        sizeStock: true,
      }),
    )
  })

  // UX audit 3 H2 (reference-model.md § Stock to model)
  it('Keep says whether the model fits; an empty part it does not fit sizes the stock; the view frames both', async () => {
    const { bridge, user, shell } = await renderWindow()
    const preview = (size: number[]) => ({
      ok: true as const,
      value: { sourceUnit: 'mm', bodies: [{ name: 'Body 1', triangles: 12, size }], margin: 10 },
      revision: 1,
    })
    // exactly the stock's size: fits, margin 0
    bridge.handle('design.reference.import', () => preview([100, 60, 20]))
    bridge.setFileChoice({ import: STEP })
    act(() => bridge.emitMenu('file.import'))
    await screen.findByRole('region', { name: 'Bodies' })
    let dialog = screen.getByRole('dialog', { name: 'Import two-bodies.step' })
    expect(within(dialog).getByRole('combobox', { name: 'Stock' })).toHaveTextContent(
      'Keep 100 × 60 × 20',
    )
    expect(within(dialog).getByRole('status')).toHaveTextContent('Fits · margin 0 mm')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    // larger: Size to model by default; Keep says by how much it sticks out
    bridge.handle('design.reference.import', (args) =>
      (args as { preview?: boolean }).preview === true
        ? preview([120, 60, 20])
        : {
            ok: true,
            value: {
              referenceId: 'ref-1',
              referenceIds: ['ref-1'],
              sourceUnit: 'mm',
              bodies: [
                { name: 'Body 1', triangles: 12, size: [120, 60, 20], referenceId: 'ref-1' },
              ],
              stock: { length: 140, width: 80, thickness: 20 },
              placed: { min: { x: 10, y: 10, z: -20 }, max: { x: 130, y: 70, z: 0 } },
              warnings: [],
            },
            revision: 2,
          },
    )
    act(() => bridge.emitMenu('file.import'))
    await screen.findByRole('region', { name: 'Bodies' })
    dialog = screen.getByRole('dialog', { name: 'Import two-bodies.step' })
    const stock = within(dialog).getByRole('combobox', { name: 'Stock' })
    expect(stock).toHaveTextContent('Size to model')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Stock 140 × 80 × 20 mm')
    await user.click(stock)
    await user.click(await screen.findByRole('option', { name: 'Keep 100 × 60 × 20' }))
    expect(within(dialog).getByRole('status')).toHaveTextContent('Sticks out X 20 mm')
    await user.click(stock)
    await user.click(await screen.findByRole('option', { name: 'Size to model' }))
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    // the view frames the stock and the model
    await waitFor(() =>
      expect(shell.ui.getState().viewportFocus?.box).toEqual({
        min: [0, 0, -20],
        max: [140, 80, 0],
      }),
    )
    expect(importCalls(bridge).at(-1)).toMatchObject({ sizeStock: true })
  })

  it('a suggestion that would cut into the model starts unchecked, with its volume (UXD-01)', async () => {
    const operations = FOUND.operations.map((o, i) =>
      i === 1
        ? {
            ...o,
            overcut: {
              volume: 2184.4,
              bounds: [
                [10, 10],
                [20, 20],
              ] as const,
            },
          }
        : o,
    )
    const { bridge, user } = await renderWindow()
    const body = { ...BODIES[0], referenceId: 'ref-1' }
    bridge.handle('design.reference.import', () => ({
      ok: true,
      value: {
        referenceId: 'ref-1',
        referenceIds: ['ref-1'],
        sourceUnit: 'mm',
        bodies: [body],
        warnings: [],
      },
      revision: 2,
    }))
    bridge.handle('design.reference.find', () => ({
      ok: true,
      value: { ...FOUND, operations },
      revision: 2,
    }))
    bridge.handle('design.shape.import', () => ({
      ok: true,
      value: { shapeIds: ['sh1'], section: { shapes: [{ placeAt: { center: [5, 6] } }] } },
      revision: 3,
    }))
    for (const c of ['design.profile.add', 'design.pocket.add', 'design.chamfer.add'])
      bridge.handle(c, () => ({ ok: true, value: { operationId: `op-${c}` }, revision: 4 }))
    bridge.handle('history.undo', () => ({ ok: true, value: { entrySeq: 1 }, revision: 5 }))
    bridge.setFileChoice({ import: STEP })
    act(() => bridge.emitMenu('file.import'))
    await user.click(await screen.findByRole('button', { name: 'Import and recreate…' }))
    const ops = await screen.findByRole('region', { name: 'Suggested operations' })
    const pocket = within(ops).getByRole('checkbox', { name: '2 · Pocket' })
    expect(pocket).not.toBeChecked()
    expect(within(ops).getByRole('checkbox', { name: '1 · Outline profile' })).toBeChecked()
    expect(within(ops).getByRole('columnheader', { name: /Overcut/ })).toBeVisible()
    expect(within(ops).getByText('2 184 mm³')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Add 2 operations' })).toBeVisible()
    // it may still be chosen
    await user.click(pocket)
    expect(pocket).toBeChecked()
    expect(screen.getByRole('button', { name: 'Add 3 operations' })).toBeVisible()
    await expectNoAxeViolations()
  })

  it('Recreate operations… lists the suggestions and the findings, and adds the checked ones in one gesture', async () => {
    const { bridge, user } = await renderWindow()
    let n = 0
    bridge.handle('design.reference.import', (args) => {
      const a = args as { preview?: boolean }
      return a.preview === true
        ? { ok: true, value: { sourceUnit: 'mm', bodies: [BODIES[0]], warnings: [] }, revision: 1 }
        : {
            ok: true,
            value: {
              referenceId: 'ref-1',
              referenceIds: ['ref-1'],
              sourceUnit: 'mm',
              bodies: [{ ...BODIES[0], referenceId: 'ref-1' }],
              warnings: [],
            },
            revision: 2,
          }
    })
    const outside = {
      by: { x: 0, y: 0, z: 8 },
      leftOut: [{ role: 'pocket', face: 'stock.bottom', depth: 3 }],
    }
    bridge.handle('design.reference.find', () => ({
      ok: true,
      value: { ...FOUND, outside },
      revision: 2,
    }))
    bridge.handle('design.shape.import', () => ({
      ok: true,
      value: { shapeIds: [`sh${++n}`], section: { shapes: [{ placeAt: { center: [5, 6] } }] } },
      revision: 3,
    }))
    for (const c of ['design.profile.add', 'design.pocket.add', 'design.chamfer.add'])
      bridge.handle(c, () => ({ ok: true, value: { operationId: `op-${c}` }, revision: 4 }))
    // DF546: the done state reads the new operations' findings and the tool library
    bridge.handle('design.warning.list', () => ({
      ok: true,
      value: {
        warnings: [
          {
            code: 'dfm.slotLeavesStock',
            severity: 'info',
            message: '',
            operation: 'op-design.profile.add',
            params: { margin: 5, slotWidth: 6, sides: [], tabs: 0 },
          },
        ],
        evaluation: 'pending',
      },
      revision: 4,
    }))
    bridge.handle('design.operation.list', () => ({
      ok: true,
      value: { operations: [{ id: 'op-design.profile.add', name: 'Profile 1' }] },
      revision: 4,
    }))
    bridge.handle('library.tool.list', () => ({ ok: true, value: { items: [] }, revision: 4 }))
    bridge.handle('library.tool.add', () => ({ ok: true, value: { id: 't' }, revision: 4 }))
    // DF591: the preview is a gesture; a change of rows cancels it (discarded) and sends again
    const undos: string[] = []
    bridge.handle('history.undo', (args) => {
      undos.push((args as { gesture: string }).gesture)
      return { ok: true, value: { entrySeq: undos.length }, revision: 5 }
    })
    const adds = () =>
      bridge.calls.filter((c) =>
        /^design\.(shape\.import|profile\.add|pocket\.add|chamfer\.add)$/.test(c.name),
      )
    bridge.setFileChoice({ import: STEP })
    act(() => bridge.emitMenu('file.import'))
    await screen.findByRole('region', { name: 'Bodies' })
    const dialog = screen.getByRole('dialog', { name: 'Import two-bodies.step' })
    // one body: into this part
    expect(within(dialog).queryByLabelText('Stock thickness')).not.toBeInTheDocument()
    // UX audit 3 M9: the primary imports and goes on to Recreate, no "Imported" step; the
    // description sits behind the title's (i)
    expect(within(dialog).queryByText(/Each body becomes a reference model/)).not.toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: 'Import and recreate…' }))

    const list = await screen.findByRole('dialog', { name: 'Recreate operations · two-bodies' })
    const ops = within(list).getByRole('region', { name: 'Suggested operations' })
    expect(within(ops).getByRole('checkbox', { name: '1 · Outline profile' })).toBeChecked()
    expect(within(ops).getByText('R 3 mm')).toBeVisible()
    expect(within(ops).queryByText('Overcut')).toBeNull()
    expect(within(ops).getByText('Bottom')).toBeVisible()
    const findings = within(list).getByRole('region', { name: 'Not recreated' })
    // DF1614: named, with the way to cut it under (i); no "sloped 26.504 deg"
    expect(within(findings).getAllByRole('listitem')).toHaveLength(2)
    expect(within(findings).getByText('Round-over').closest('li')).toHaveTextContent('R 1.5 mm')
    expect(within(findings).getByText('Round groove').closest('li')).toHaveTextContent(
      'Round groove · Top · R 3 mm · 6 × 60 mm · 3 mm deep',
    )
    expect(within(findings).queryByRole('checkbox')).not.toBeInTheDocument()
    // DF1610: what the stock is too small for
    const lost = within(list).getByRole('region', { name: 'Outside the stock' })
    expect(within(lost).getByText('Sticks out Z 8 mm')).toBeVisible()
    expect(within(lost).getByText('Left out').closest('li')).toHaveTextContent(/Pocket · Bottom/)
    // DF591: the checked rows are on the part before Add, with their findings
    await waitFor(() => expect(adds()).toHaveLength(5))
    const preview = within(list).getByRole('region', { name: 'Findings' })
    expect(await within(preview).findByText('Held from below')).toBeVisible()
    expect(within(list).getByText('Covers 90 %')).toBeVisible()
    await expectNoAxeViolations()

    // the chamfer builds on the outline: unchecking the outline takes it out
    await user.click(within(ops).getByRole('checkbox', { name: '1 · Outline profile' }))
    expect(within(ops).getByRole('checkbox', { name: '3 · Edge chamfer' })).toBeDisabled()
    expect(within(ops).getByText(/Needs row 1/)).toBeVisible()
    // the shown set comes off, the pocket alone goes on
    await waitFor(() => expect(adds()).toHaveLength(7))
    expect(undos).toEqual([adds()[0]!.gesture])
    await user.click(within(ops).getByRole('checkbox', { name: '1 · Outline profile' }))
    await waitFor(() => expect(adds()).toHaveLength(12))
    expect(undos).toHaveLength(2)
    await user.click(within(list).getByRole('button', { name: 'Add 3 operations' }))
    // DF546 (UX audit 3 M9): done: Compare on, the count, the findings, starter tools, Done
    expect(await within(list).findByText('3 operations added')).toBeVisible()
    // DF1614: what the suggestions left out is still said
    const left = within(list).getByRole('region', { name: 'Not recreated' })
    expect(within(left).getByText('Round groove')).toBeVisible()
    const found = within(list).getByRole('region', { name: 'Findings' })
    expect(within(found).getByText('Held from below')).toBeVisible()
    expect(within(found).getByText(/Profile 1/)).toBeVisible()
    expect(within(list).queryByRole('region', { name: 'Suggested operations' })).toBeNull()
    await expectNoAxeViolations()
    await user.click(within(list).getByRole('button', { name: 'Add starter tools' }))
    await waitFor(() =>
      expect(bridge.calls.filter((c) => c.name === 'library.tool.add')).toHaveLength(4),
    )
    await user.click(within(list).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Recreate/ })).toBeNull())
    // Add kept the last preview: nothing sent again, nothing cancelled
    expect(adds()).toHaveLength(12)
    expect(undos).toHaveLength(2)

    const sent = adds().slice(7)
    expect(sent.map((c) => c.name)).toEqual([
      'design.shape.import',
      'design.profile.add',
      'design.shape.import',
      'design.pocket.add',
      'design.chamfer.add',
    ])
    expect(new Set(sent.map((c) => c.gesture)).size).toBe(1)
    expect(sent[3]!.args).toMatchObject({ shape: { shapeId: 'sh5' }, center: ['5 mm', '6 mm'] })
    expect(sent[4]!.args).toMatchObject({ edgeOf: 'op-design.profile.add' })
  })
  it('DF1611: updating a reference model says its operations stay, and goes on to Recreate', async () => {
    const { bridge, d, user } = await renderWindow()
    const partId = Object.keys(d.doc.parts)[0]!
    await act(async () => {
      const added = await d.dispatch(
        'design.pocket.add',
        { partId, shape: { kind: 'circle', diameter: '10', center: ['20', '20'] }, depth: '3' },
        { kind: 'ui', id: 'test' },
      )
      added.unwrap()
    })
    bridge.handle('design.source.list', () => ({
      ok: true,
      value: {
        sources: [
          {
            path: BOX,
            name: 'box.stl',
            format: 'stl',
            state: 'changed',
            shapes: [],
            references: [{ partId, referenceId: 'ref-1', name: 'box' }],
          },
        ],
      },
      revision: 1,
    }))
    bridge.handle('design.reference.import', () => ({ ok: true, value: {}, revision: 2 }))
    bridge.handle('design.reference.find', () => ({ ok: true, value: FOUND, revision: 2 }))
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    const more = await screen.findByRole('button', { name: 'Actions for box.stl' })
    act(() => more.focus())
    await user.keyboard('{Enter}')
    await user.click(await screen.findByRole('menuitem', { name: 'Update…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Update from box.stl' })
    expect(dialog).not.toHaveAccessibleDescription(/every operation using them follows/)
    expect(within(dialog).getByText(/Operations made from the model do not follow/)).toBeVisible()
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Update and recreate…' }))
    expect(await screen.findByRole('dialog', { name: /^Recreate operations/ })).toBeVisible()
    expect(importCalls(bridge).at(-1)).toMatchObject({ update: { referenceId: 'ref-1' } })
  })

  it('DF1612: what the part has already is unchecked, a changed one takes its operation’s place', async () => {
    const { bridge, user } = await renderWindow()
    const [outline, pocket, chamfer] = FOUND.operations
    const on = (name: string, more: object) => ({
      existing: { operationId: name.toLowerCase().replace(' ', ''), name, ...more },
    })
    bridge.handle('design.reference.find', () => ({
      ok: true,
      value: {
        ...FOUND,
        operations: [
          { ...outline, ...on('Profile 1', { status: 'same' }) },
          {
            ...pocket,
            ...on('Pocket 1', { status: 'changed', replace: 'update', on: pocket!.face }),
          },
          { ...chamfer, ...on('Chamfer 1', { status: 'changed' }) },
        ],
      },
      revision: 2,
    }))
    bridge.handle('design.shape.import', () => ({
      ok: true,
      value: { shapeIds: ['sh1'], section: { shapes: [{ placeAt: { center: [5, 6] } }] } },
      revision: 3,
    }))
    bridge.handle('design.pocket.update', () => ({ ok: true, value: {}, revision: 4 }))
    bridge.handle('design.reference.import', () => ({
      ok: true,
      value: {
        referenceId: 'ref-1',
        sourceUnit: 'mm',
        bodies: [{ ...BODIES[0], referenceId: 'ref-1' }],
        warnings: [],
      },
      revision: 2,
    }))
    bridge.setFileChoice({ import: STEP })
    act(() => bridge.emitMenu('file.import'))
    await user.click(await screen.findByRole('button', { name: 'Import and recreate…' }))
    const list = await screen.findByRole('dialog', { name: /^Recreate operations/ })
    const [one, two, three] = within(list).getAllByRole('checkbox')
    expect(one).not.toBeChecked()
    expect(one).toBeDisabled()
    expect(within(list).getByText(/Same as Profile 1/)).toBeVisible()
    expect(two).toBeChecked()
    expect(within(list).getByText(/Replaces Pocket 1/)).toBeVisible()
    // its edge is on the part, but other operations build on it: by hand
    expect(three).not.toBeChecked()
    expect(within(list).getByText(/Differs from Chamfer 1/)).toBeVisible()
    await expectNoAxeViolations()
    await user.click(within(list).getByRole('button', { name: 'Replace 1 operation' }))
    expect(await within(list).findByText('1 operation replaced')).toBeVisible()
    expect(bridge.calls.filter((c) => c.name === 'design.pocket.update')).toHaveLength(1)
    expect(bridge.calls.filter((c) => c.name.endsWith('.add'))).toEqual([])
  })

  // DF591: Close takes the preview off the part (the gesture is cancelled, not kept)
  it('Recreate operations… Close cancels the preview; a refused row shows the error and no Add', async () => {
    const { bridge, user } = await renderWindow()
    bridge.handle('design.reference.import', (args) =>
      (args as { preview?: boolean }).preview === true
        ? { ok: true, value: { sourceUnit: 'mm', bodies: [BODIES[0]], warnings: [] }, revision: 1 }
        : {
            ok: true,
            value: {
              referenceId: 'ref-1',
              referenceIds: ['ref-1'],
              sourceUnit: 'mm',
              bodies: [{ ...BODIES[0], referenceId: 'ref-1' }],
              warnings: [],
            },
            revision: 2,
          },
    )
    bridge.handle('design.reference.find', () => ({ ok: true, value: FOUND, revision: 2 }))
    bridge.handle('design.shape.import', () => ({
      ok: true,
      value: { shapeIds: ['sh1'], section: { shapes: [{ placeAt: { center: [5, 6] } }] } },
      revision: 3,
    }))
    bridge.handle('design.profile.add', () => ({
      ok: true,
      value: { operationId: 'op-profile' },
      revision: 4,
    }))
    bridge.handle('design.chamfer.add', () => ({
      ok: true,
      value: { operationId: 'op-chamfer' },
      revision: 4,
    }))
    bridge.handle('design.pocket.add', () => ({
      ok: false,
      error: {
        code: 'model.invariant',
        message: 'stub',
        issues: [
          { path: ['shape', 'length'], rule: 'positive', message: 'must be greater than 0' },
        ],
        frames: [],
      },
      retryable: false,
    }))
    const undos: string[] = []
    bridge.handle('history.undo', (args) => {
      undos.push((args as { gesture: string }).gesture)
      return { ok: true, value: { entrySeq: undos.length }, revision: 5 }
    })
    bridge.setFileChoice({ import: STEP })
    act(() => bridge.emitMenu('file.import'))
    await screen.findByRole('region', { name: 'Bodies' })
    const dialog = screen.getByRole('dialog', { name: 'Import two-bodies.step' })
    await user.click(within(dialog).getByRole('button', { name: 'Import and recreate…' }))
    const list = await screen.findByRole('dialog', { name: 'Recreate operations · two-bodies' })
    // the pocket is refused: what was sent comes off, Add is off
    expect(
      await within(list).findByText('2 · Pocket: shape length must be greater than 0.'),
    ).toBeVisible()
    expect(within(list).getByRole('button', { name: 'Add 3 operations' })).toBeDisabled()
    const gesture = bridge.calls.find((c) => c.name === 'design.profile.add')!.gesture
    expect(undos).toEqual([gesture])
    // without the pocket the preview stands; Close takes it off
    const ops = within(list).getByRole('region', { name: 'Suggested operations' })
    await user.click(within(ops).getByRole('checkbox', { name: '2 · Pocket' }))
    await waitFor(() =>
      expect(bridge.calls.filter((c) => c.name === 'design.chamfer.add')).toHaveLength(1),
    )
    const shown = bridge.calls.filter((c) => c.name === 'design.chamfer.add')[0]!.gesture
    expect(within(list).getByRole('button', { name: 'Add 2 operations' })).toBeEnabled()
    await user.click(within(list).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(undos).toEqual([gesture, shown]))
  })
})
