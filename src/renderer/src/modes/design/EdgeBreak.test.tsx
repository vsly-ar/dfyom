// @module-tag heavy
// Edge breaks in design mode (proposal-edge-finishes.md EB2) against the fake bridge bound to a real
// project runtime: the row menu's Chamfer adds one, the navigator row with its nested edges, the
// inspector (sizes, the Edges list with remove, Add edge), Add to ▸ on another edge, Make edge
// break on a plain chamfer, Add › Chamfer and the toast naming a dropped edge on remove (undoable).
// EB3: Pick edges (the Scene's loop pick: toggles, the face constraint and its banner, Esc, Alt+P),
// Add › Chamfer picking at once, a taken loop, the face inspector's Chamfer all edges and a groove's
// Chamfer. EB3b: a stock outline side picked in the view, its row label, the dropdown's outline.
// The canvas is stubbed; the Scene's props are captured.
// Doc: docs/conventions/ui.md#edge-break-inspector-eb2, docs/conventions/ui.md#pick-edges-eb3
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { PartDTO } from '../../../../core/design/part.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import type { DfmWarning } from '../../../../core/geometry/model'
import { Ok } from '../../../../shared/result'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher } from '../../test/bridge'
import { untippedFeature } from '../../test/feature-coverage'
import { partAtStep, partAtStepOf } from '../../test/step-edges'
import { expectNoAxeViolations, findToastAction, renderUi } from '../../test/render'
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
/** The length each chamfer breaks, as the evaluation says (mm). */
const LENGTHS = { edgeBreak1_edge1: 56 }
// EB3c: a corner pocket's shape (a path) needs the 2D module (the vendored wasm)
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process
const port = loadRegion2dSync(
  fs.getBuiltinModule('node:fs').readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
).expect('the vendored 2D module loads')
const partId = (d: Dispatcher) => Object.keys(d.doc.parts)[0]!

const rect = (x: string) => ({ kind: 'rectangle', center: [x, '30'], length: '16', width: '12' })

/** Pocket 1, Pocket 2 (rectangles, 4 deep) and Pocket 3 (a circle Ø 10) on the top. */
async function pockets(d: Dispatcher): Promise<void> {
  for (const shape of [
    rect('20'),
    rect('50'),
    { kind: 'circle', center: ['80', '30'], diameter: '10' },
  ])
    (await d.dispatch('design.pocket.add', { partId: partId(d), shape, depth: '4' }, ui)).unwrap()
}

/** Pockets, then an edge break with these targets. */
const withEdgeBreak =
  (edgeOf: string[], name?: string) =>
  async (d: Dispatcher): Promise<void> => {
    await pockets(d)
    ;(
      await d.dispatch(
        'design.edgeBreak.add',
        {
          partId: partId(d),
          ...(name === undefined ? {} : { name }),
          targets: edgeOf.map((e) => ({ edgeOf: e })),
        },
        ui,
      )
    ).unwrap()
  }

async function renderDesign(
  setup: (d: Dispatcher) => Promise<void> = pockets,
  /** EB3c: with the 2D module (a corner pocket's path shape) */
  withPort = false,
  /** Findings of the evaluation (the fake bridge has none), before the design's own */
  evaluated: (d: Dispatcher) => readonly DfmWarning[] = () => [],
) {
  const bridge = createFakeBridge()
  const d = await designDispatcher('Bracket', 'mm', withPort ? { region2d: port } : {})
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
    ui,
  )
  await d.dispatch(
    'design.part.add',
    { name: 'Lid', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    ui,
  )
  await setup(d)
  bridge.handle('design.warning.list', (args) => {
    const r = d.query('design.warning.list', args, ui).expect('the warnings')
    const value = r.value as { warnings: readonly DfmWarning[] }
    const warnings = [...evaluated(d), ...value.warnings]
    return { ok: true, value: { ...value, warnings }, revision: r.revision }
  })
  bridge.bind(d, 'p1', { file: '/p/lid.dfyom' })
  // RE5: the pickers offer the solid's own edges
  bridge.setPartAtStep(partAtStepOf(d, port))
  const shell = createShell(bridge, withPort ? { region2d: Promise.resolve(Ok(port)) } : undefined)
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const { mesh } = await partAtStep(
    d.doc,
    partId(d),
    Object.values(d.doc.parts)[0]!.operations.map((o) => o.id),
    port,
  )
  act(() =>
    bridge.emitEvaluation({
      key: 'p1',
      partId: partId(d),
      status: 'done',
      inputHash: 'h1',
      mesh,
      brokenLengths: LENGTHS,
    }),
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const part = (): PartDTO => Object.values(d.doc.parts)[0]!
  const edgeBreak = (): FeatureDTO | undefined =>
    part().features?.find((f) => f.kind === 'edgeBreak')
  const targets = () =>
    (edgeBreak()?.['targets'] as { edgeOf: string }[] | undefined)?.map((x) => x.edgeOf)
  const rowMenu = async (name: string) => {
    const row = await within(navigator()).findByRole('button', {
      name: new RegExp(`^${name}(,|$)`),
    })
    await r.user.pointer({ keys: '[MouseRight]', target: row })
    return screen.findByRole('menu', { name: `Actions for ${name}` })
  }
  return { ...r, bridge, d, shell, part, edgeBreak, targets, rowMenu }
}

const navigator = () => screen.getByRole('navigation', { name: 'Navigator' })
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
const edges = () => within(inspector()).getByRole('list', { name: 'Edges' })
const owned = (p: PartDTO) => p.operations.filter((o) => o.featureId === 'edgeBreak1')

describe('edge breaks (EB2)', () => {
  it('the row menu’s Chamfer adds an edge break: its row, nested edges and inspector', async () => {
    const { user, edgeBreak, targets, rowMenu } = await renderDesign()
    await user.click(within(await rowMenu('Pocket 1')).getByRole('menuitem', { name: 'Chamfer' }))
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
    expect(edgeBreak()).toMatchObject({ name: 'Chamfer 1', on: 'stock.top' })
    expect(await within(inspector()).findByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
    // the navigator: the edge break row, its chamfer nested and named by its edge
    expect(within(navigator()).getByRole('button', { name: /^Chamfer 1,/ })).toBeVisible()
    expect(
      within(navigator()).getByRole('button', {
        name: /^Pocket 1 · rim, edited through Chamfer 1/,
      }),
    ).toBeVisible()
    // the inspector: the sizes, one edge row, the other pockets to add
    expect(within(inspector()).getByLabelText('Width', { selector: 'input' })).toBeVisible()
    expect(within(inspector()).getByLabelText('Depth', { selector: 'input' })).toBeVisible()
    expect(within(inspector()).getByLabelText('Angle', { selector: 'input' })).toBeVisible()
    expect(within(edges()).getAllByRole('listitem')).toHaveLength(1)
    expect(within(edges()).getByRole('button', { name: 'Remove Pocket 1 · rim' })).toBeVisible()
    expect(untippedFeature(inspector()).missing).toEqual([])
    await expectNoAxeViolations()
  })

  it('adds edges from the Add edge dropdown, edits the width once, removes an edge', async () => {
    const { user, part, edgeBreak, targets } = await renderDesign(withEdgeBreak(['pocket1']))
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    const add = await within(inspector()).findByRole('combobox', { name: 'Add edge' })
    add.focus()
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('listbox')
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All top edges', 'Stock top · outline', 'Pocket 2 · rim', 'Pocket 3 · Ø 10 mm'])
    await user.click(within(list).getByRole('option', { name: 'Pocket 2 · rim' }))
    await waitFor(() => expect(targets()).toEqual(['pocket1', 'pocket2']))
    await waitFor(() => expect(within(edges()).getAllByRole('listitem')).toHaveLength(2))
    // the width: one update, both chamfers follow
    const width = within(inspector()).getByLabelText('Width', { selector: 'input' })
    await user.clear(width)
    await user.type(width, '1.5{Enter}')
    await waitFor(() => expect((edgeBreak()!['width'] as { source: string }).source).toBe('1.5'))
    expect(owned(part()).map((o) => (o as { width: { source: string } }).width.source)).toEqual([
      '1.5',
      '1.5',
    ])
    // remove the first edge: its chamfer goes, the second keeps its id
    await user.click(within(edges()).getByRole('button', { name: 'Remove Pocket 1 · rim' }))
    await waitFor(() => expect(targets()).toEqual(['pocket2']))
    expect(owned(part()).map((o) => o.id)).toEqual(['edgeBreak1_edge2'])
    await expectNoAxeViolations()
  })

  it('QoL Q6: All top edges adds every listed top edge in one undo step', async () => {
    const { user, d, targets } = await renderDesign(withEdgeBreak(['pocket1']))
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    const add = await within(inspector()).findByRole('combobox', { name: 'Add edge' })
    add.focus()
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('listbox')
    await user.click(within(list).getByRole('option', { name: 'All top edges' }))
    await waitFor(() => expect(targets()).toEqual(['pocket1', 'stock.top', 'pocket2', 'pocket3']))
    await waitFor(() => expect(within(edges()).getAllByRole('listitem')).toHaveLength(4))
    ;(await d.dispatch('history.undo', {}, ui)).unwrap()
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
  })

  it('Add to ▸ adds another edge to an edge break on its face', async () => {
    const { user, targets, rowMenu } = await renderDesign(
      withEdgeBreak(['pocket1'], 'Top chamfers'),
    )
    const menu = await rowMenu('Pocket 2')
    await user.hover(within(menu).getByRole('menuitem', { name: 'Add to' }))
    await user.keyboard('{ArrowRight}')
    const sub = await screen.findByRole('menu', { name: 'Add to' })
    expect(within(sub).getByRole('menuitem', { name: 'Top chamfers' })).toBeVisible()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(targets()).toEqual(['pocket1', 'pocket2']))
    await user.keyboard('{Escape}')
    // an edge already in it offers no Add to
    const again = await rowMenu('Pocket 1')
    expect(within(again).queryByRole('menuitem', { name: 'Add to' })).toBeNull()
  })

  it('Make edge break turns a plain chamfer into an edge break of its edge, in one undo step', async () => {
    const { user, d, part, edgeBreak, rowMenu } = await renderDesign(async (d) => {
      await pockets(d)
      ;(
        await d.dispatch(
          'design.chamfer.add',
          { partId: partId(d), edgeOf: 'pocket2', width: '0.8' },
          ui,
        )
      ).unwrap()
    })
    const menu = await rowMenu('Chamfer 1')
    await user.click(within(menu).getByRole('menuitem', { name: 'Make edge break' }))
    await waitFor(() => expect(edgeBreak()).toBeDefined())
    expect(edgeBreak()).toMatchObject({ name: 'Chamfer 1' })
    expect((edgeBreak()!['width'] as { source: string }).source).toBe('0.8')
    expect(
      part()
        .operations.filter((o) => o.kind === 'chamfer')
        .map((o) => o.id),
    ).toEqual(['edgeBreak1_edge1'])
    ;(await d.dispatch('history.undo', {}, ui)).unwrap()
    expect(part().features ?? []).toEqual([])
    expect(part().operations.find((o) => o.kind === 'chamfer')?.id).toBe('chamfer1')
  })

  it('Add › Chamfer adds an empty edge break; its row stays and the dropdown fills it', async () => {
    const { user, targets } = await renderDesign()
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Add' })
    await user.click(within(menu).getByRole('menuitem', { name: /^Chamfer/ }))
    await waitFor(() => expect(targets()).toEqual([]))
    expect(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ })).toBeVisible()
    expect(within(edges()).queryAllByRole('listitem')).toHaveLength(0)
    const add = await within(inspector()).findByRole('combobox', { name: 'Add edge' })
    add.focus()
    await user.keyboard('{Enter}')
    await user.click(await screen.findByRole('option', { name: 'Pocket 1 · rim' }))
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
  })

  it('removing an edge’s operation names the dropped edge in the toast; Undo brings both back', async () => {
    const { user, part, targets } = await renderDesign(
      withEdgeBreak(['pocket1', 'pocket2'], 'Top chamfers'),
    )
    const pocket = await within(navigator()).findByRole('button', { name: 'Pocket 2' })
    pocket.focus()
    await user.keyboard('{Delete}')
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
    const undo = await findToastAction('Undo')
    expect(
      screen.getByText(/^Removed Pocket 2 · Top chamfers: Pocket 2.s edge dropped$/),
    ).toBeVisible()
    await user.click(undo)
    await waitFor(() => expect(targets()).toEqual(['pocket1', 'pocket2']))
    expect(part().operations.some((o) => o.id === 'pocket2')).toBe(true)
  })
})

/** The loops the 3D view offers while picking (the captured Scene's `loopPick`). */
/** The loops the 3D view offers (EB3d: not a cut loop's single sides, `sides()`). */
const loops = () => (scene.props?.loopPick?.loops ?? []).filter((l) => l.narrow !== true)
const sides = () => (scene.props?.loopPick?.loops ?? []).filter((l) => l.narrow === true)
const loopNamed = (label: RegExp) => {
  const l = loops().find((x) => label.test(x.label))
  expect(l, `a loop ${label}`).toBeDefined()
  return l!
}
const toggle = (label: RegExp) =>
  act(() => scene.props!.loopPick!.onToggle(loopNamed(label).key, false))
const pickBanner = () =>
  within(screen.getByRole('region', { name: '3D viewport' })).getByRole('status')
const picking = () => scene.props?.loopPick ?? null

/** Pockets and a through outline (its bottom loop on the bottom face), an empty edge break. */
async function withOutline(d: Dispatcher): Promise<void> {
  await pockets(d)
  ;(
    await d.dispatch(
      'design.profile.add',
      {
        partId: partId(d),
        shape: { kind: 'rectangle', center: ['50', '30'], length: '96', width: '56' },
        side: 'outside',
        tabs: { count: '0' },
      },
      ui,
    )
  ).unwrap()
  ;(await d.dispatch('design.edgeBreak.add', { partId: partId(d), targets: [] }, ui)).unwrap()
}

describe('Pick edges (EB3)', () => {
  it('toggles loops from the 3D view; a bottom edge after top ones is cut from below (DF669); Esc ends it', async () => {
    const { user, targets, edgeBreak } = await renderDesign(withOutline)
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    const pick = await within(inspector()).findByRole('button', { name: 'Pick edges' })
    expect(pick).toHaveAttribute('aria-pressed', 'false')
    await user.click(pick)
    expect(within(inspector()).getByRole('button', { name: 'Done' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    expect(pickBanner()).toHaveTextContent(
      'Pick edges for Chamfer 1 · Alt for one side · Esc to finish',
    )
    // nothing picked yet: every face's loops free
    expect(new Set(loops().map((l) => l.state))).toEqual(new Set(['free']))
    expect(loopNamed(/^Profile 1.*bottom$/).state).toBe('free')

    toggle(/^Pocket 1/)
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
    // RE5: the row says how much of the edge the chamfer breaks
    expect(await within(edges()).findByText('56 mm')).toBeVisible()
    await waitFor(() => expect(loopNamed(/^Pocket 1/).state).toBe('picked'))
    // DF669: an edge on another face stays pickable: the bottom loop, cut from below
    expect(loopNamed(/^Profile 1.*bottom$/).state).toBe('free')
    expect(pickBanner()).toHaveTextContent(
      'Pick edges for Chamfer 1 · Alt for one side · Esc to finish',
    )
    toggle(/^Profile 1.*bottom$/)
    await waitFor(() => expect(targets()).toEqual(['pocket1', 'profile1']))
    expect(edgeBreak()).toMatchObject({
      on: 'stock.top',
      targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'profile1', on: 'stock.bottom' }],
    })
    await waitFor(() => expect(loopNamed(/^Profile 1.*bottom$/).state).toBe('picked'))
    expect(loopNamed(/^Profile 1(?!.*bottom)/).state).toBe('free')
    expect(within(edges()).getByText(/^Profile 1.*bottom$/)).toBeVisible()
    toggle(/^Profile 1.*bottom$/)
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
    toggle(/^Pocket 3/)
    await waitFor(() => expect(targets()).toEqual(['pocket1', 'pocket3']))
    await expectNoAxeViolations()
    // a click on a picked loop takes it out
    toggle(/^Pocket 1/)
    await waitFor(() => expect(targets()).toEqual(['pocket3']))
    expect(within(edges()).getAllByRole('listitem')).toHaveLength(1)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(picking()).toBeNull())
    expect(within(inspector()).getByRole('button', { name: 'Pick edges' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await expectNoAxeViolations()
  })

  it('Add › Chamfer starts picking at once; the first pick sets its face; Done ends it', async () => {
    const { user, edgeBreak, targets } = await renderDesign()
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Add' })
    await user.click(within(menu).getByRole('menuitem', { name: /^Chamfer/ }))
    // three pockets' rims, the stock outline's sides (EB3b), top and bottom, its corners (EB3c)
    await waitFor(() => expect(loops()).toHaveLength(3 + 8 + 4))
    // DF645: no "No edges" finding while picking them; the section is drawn from the start
    expect(within(inspector()).queryByText('No edges')).toBeNull()
    expect(within(inspector()).getByRole('img', { name: /^Section: chamfer/ })).toBeVisible()
    toggle(/^Pocket 2/)
    await waitFor(() => expect(targets()).toEqual(['pocket2']))
    expect(edgeBreak()).toMatchObject({ on: 'stock.top' })
    await user.click(within(inspector()).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(picking()).toBeNull())
  })

  it('EB3b: picks two sides of the stock outline; the row names them; the bottom stays free', async () => {
    const { user, edgeBreak, part } = await renderDesign(async (d) => {
      await pockets(d)
      ;(await d.dispatch('design.edgeBreak.add', { partId: partId(d), targets: [] }, ui)).unwrap()
    })
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Pick edges' }))
    await waitFor(() => expect(loops()).toHaveLength(3 + 8 + 4))
    toggle(/^Stock top · front$/)
    await waitFor(() =>
      expect(edgeBreak()!['targets']).toEqual([{ n: 1, edgeOf: 'stock.top', sides: [0] }]),
    )
    toggle(/^Stock top · right$/)
    await waitFor(() =>
      expect(edgeBreak()!['targets']).toEqual([{ n: 1, edgeOf: 'stock.top', sides: [0, 1] }]),
    )
    expect(edgeBreak()).toMatchObject({ on: 'stock.top' })
    await waitFor(() => expect(loopNamed(/^Stock top · right$/).state).toBe('picked'))
    expect(loopNamed(/^Stock top · back$/).state).toBe('free')
    expect(loopNamed(/^Stock bottom · front$/).state).toBe('free')
    expect(within(edges()).getByText('Stock top · front, right')).toBeVisible()
    expect(owned(part())).toMatchObject([{ kind: 'chamfer', edgeOf: 'stock.top', sides: [0, 1] }])
  })

  it('EB3c: picks two vertical stock corners; the row names them; the outline stays free', async () => {
    const { user, edgeBreak, part } = await renderDesign(async (d) => {
      await pockets(d)
      ;(await d.dispatch('design.edgeBreak.add', { partId: partId(d), targets: [] }, ui)).unwrap()
    }, true)
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Pick edges' }))
    await waitFor(() => expect(loops()).toHaveLength(3 + 8 + 4))
    // (with the 2D module the pockets' rims offer their sides too: `narrow`, not counted)
    toggle(/^Stock · front-left corner$/)
    await waitFor(() =>
      expect(edgeBreak()!['targets']).toEqual([{ n: 1, edgeOf: 'stock.top', corners: [0] }]),
    )
    toggle(/^Stock · back-right corner$/)
    await waitFor(() =>
      expect(edgeBreak()!['targets']).toEqual([{ n: 1, edgeOf: 'stock.top', corners: [0, 2] }]),
    )
    expect(edgeBreak()).toMatchObject({ on: 'stock.top' })
    await waitFor(() => expect(loopNamed(/^Stock · back-right corner$/).state).toBe('picked'))
    expect(loopNamed(/^Stock top · front$/).state).toBe('free')
    expect(within(edges()).getByText('Stock · front-left, back-right corners')).toBeVisible()
    expect(owned(part())).toMatchObject([
      { kind: 'pocket', through: true, stockCorner: { corner: 0 } },
      { kind: 'pocket', through: true, stockCorner: { corner: 2 } },
    ])
  })

  it('EB3d: picks one side of a pocket rim (Alt in the 3D view); the row names it; the whole loop replaces it', async () => {
    const { user, edgeBreak, part } = await renderDesign(async (d) => {
      await pockets(d)
      ;(await d.dispatch('design.edgeBreak.add', { partId: partId(d), targets: [] }, ui)).unwrap()
    })
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Pick edges' }))
    await waitFor(() => expect(sides().length).toBeGreaterThan(0))
    expect(pickBanner()).toHaveTextContent(
      'Pick edges for Chamfer 1 · Alt for one side · Esc to finish',
    )
    const side = sides().find((l) => l.label === 'Pocket 1 · rim · side 2')!
    expect(side).toMatchObject({ state: 'free', open: true, narrow: true })
    act(() => scene.props!.loopPick!.onToggle(side.key, false))
    await waitFor(() =>
      expect(edgeBreak()!['targets']).toEqual([
        { n: 1, edgeOf: 'pocket1', loops: [0], sides: [1], sideCount: 8 },
      ]),
    )
    await waitFor(() => expect(sides().find((l) => l.key === side.key)!.state).toBe('picked'))
    expect(loopNamed(/^Pocket 1 · rim$/).state).toBe('free')
    expect(within(edges()).getByText('Pocket 1 · rim · side 2')).toBeVisible()
    expect(owned(part())).toMatchObject([
      { kind: 'chamfer', edgeOf: 'pocket1', loops: [0], sides: [1], sideCount: 8 },
    ])
    toggle(/^Pocket 1 · rim$/)
    await waitFor(() => expect(edgeBreak()!['targets']).toEqual([{ n: 1, edgeOf: 'pocket1' }]))
  })

  it('Alt+P in the inspector starts picking; selecting something else ends it', async () => {
    const { user } = await renderDesign(withEdgeBreak(['pocket1']))
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    ;(await within(inspector()).findByRole('button', { name: 'Pick edges' })).focus()
    await user.keyboard('{Alt>}p{/Alt}')
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    await user.click(within(navigator()).getByRole('button', { name: /^Pocket 2(,|$)/ }))
    await waitFor(() => expect(picking()).toBeNull())
  })

  it('a loop another chamfer breaks is taken: its chip names that chamfer', async () => {
    const { user } = await renderDesign(async (d) => {
      await pockets(d)
      ;(
        await d.dispatch('design.chamfer.add', { partId: partId(d), edgeOf: 'pocket2' }, ui)
      ).unwrap()
      ;(
        await d.dispatch(
          'design.edgeBreak.add',
          { partId: partId(d), name: 'Top chamfers', targets: [{ edgeOf: 'pocket1' }] },
          ui,
        )
      ).unwrap()
    })
    await user.click(await within(navigator()).findByRole('button', { name: /^Top chamfers,/ }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Pick edges' }))
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    const taken = loopNamed(/^Pocket 2/)
    expect(taken.state).toBe('taken')
    expect(taken.label).toMatch(/Chamfer 1$/)
  })

  it('the face inspector’s Chamfer all edges makes an edge break of the face’s free edges', async () => {
    const { user, shell, edgeBreak, targets } = await renderDesign(async (d) => {
      await pockets(d)
      ;(
        await d.dispatch('design.chamfer.add', { partId: partId(d), edgeOf: 'pocket2' }, ui)
      ).unwrap()
    })
    act(() => shell.ui.getState().select('design', 'face:stock.top'))
    await user.click(await within(inspector()).findByRole('button', { name: 'Chamfer all edges' }))
    // pocket2 already has a chamfer there: left out
    await waitFor(() => expect(targets()).toEqual(['stock.top', 'pocket1', 'pocket3']))
    expect(edgeBreak()).toMatchObject({ on: 'stock.top' })
    expect(
      await within(inspector()).findByRole('heading', { name: edgeBreak()!.name }),
    ).toBeVisible()
  })

  it('a groove’s row menu Chamfer adds an edge break of its left wall; Pick edges adds the right', async () => {
    const { user, part, edgeBreak, rowMenu } = await renderDesign(async (d) => {
      ;(
        await d.dispatch(
          'design.line.add',
          {
            partId: partId(d),
            paths: [{ segment: { start: ['10', '30'], end: ['80', '30'] } }],
            depth: '2',
          },
          ui,
        )
      ).unwrap()
    })
    await user.click(within(await rowMenu('Line 1')).getByRole('menuitem', { name: 'Chamfer' }))
    await waitFor(() =>
      expect(edgeBreak()?.['targets']).toEqual([{ n: 1, edgeOf: 'line1', edgeSide: 'left' }]),
    )
    expect(
      part().operations.filter((o) => o.kind === 'chamfer' && o.featureId === undefined),
    ).toEqual([])
    expect(within(edges()).getByRole('button', { name: /^Remove Line 1.* · Left$/ })).toBeVisible()
    await user.click(within(inspector()).getByRole('button', { name: 'Pick edges' }))
    // its two walls, the stock outline's sides (EB3b) and its corners (EB3c)
    await waitFor(() => expect(loops()).toHaveLength(2 + 8 + 4))
    expect(loopNamed(/Left$/).state).toBe('picked')
    toggle(/Right$/)
    await waitFor(() =>
      expect(edgeBreak()?.['targets']).toEqual([
        { n: 1, edgeOf: 'line1', edgeSide: 'left' },
        { n: 2, edgeOf: 'line1', edgeSide: 'right' },
      ]),
    )
  })
})

/** Pocket 1 cloned twice along u (copies at 50 and 80). */
async function clonedPocket(d: Dispatcher): Promise<void> {
  ;(
    await d.dispatch('design.pocket.add', { partId: partId(d), shape: rect('20'), depth: '4' }, ui)
  ).unwrap()
  ;(
    await d.dispatch(
      'design.clones.add',
      {
        partId: partId(d),
        source: { operationIds: ['pocket1'] },
        rows: [{ kind: 'offset', count: 2, du: '30', dv: '0' }],
      },
      ui,
    )
  ).unwrap()
}

describe('edge breaks on Clones (EB5)', () => {
  it('the row menu’s Chamfer on a Clones source bevels every copy: one edge row × 3', async () => {
    const { user, part, edgeBreak, targets, rowMenu } = await renderDesign(clonedPocket)
    // the source sits nested in the Clones row: open it
    ;(await within(navigator()).findByRole('button', { name: /^Pocket 1 clones, ×/ })).focus()
    await user.keyboard('{ArrowRight}')
    await user.click(within(await rowMenu('Pocket 1')).getByRole('menuitem', { name: 'Chamfer' }))
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
    expect(edgeBreak()).toMatchObject({ on: 'stock.top' })
    // no plain chamfer taken into the Clones source (DF603's way): the edge break's own chamfers
    expect(
      part()
        .operations.filter((o) => o.kind === 'chamfer')
        .map((o) => o.edgeOf),
    ).toEqual(['pocket1', 'clones1_2_pocket1', 'clones1_3_pocket1'])
    expect(within(edges()).getAllByRole('listitem')).toHaveLength(1)
    expect(within(edges()).getByRole('button', { name: /^Remove Pocket 1.* × 3$/ })).toBeVisible()
    expect(within(navigator()).getByRole('button', { name: /^Chamfer 1, 3 edges/ })).toBeVisible()
    // EB5 review: the Edges summary counts the copies, as the navigator does
    expect(within(inspector()).getByText('3 edges')).toBeVisible()
    await expectNoAxeViolations()
  })

  it("Pick edges: a click on a copy's loop picks the source, so every copy", async () => {
    const { user, targets } = await renderDesign(async (d) => {
      await clonedPocket(d)
      ;(await d.dispatch('design.edgeBreak.add', { partId: partId(d), targets: [] }, ui)).unwrap()
    })
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    await user.click(await within(inspector()).findByRole('button', { name: 'Pick edges' }))
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    const copy = loops().find((l) => l.key.startsWith('clones1_3_pocket1|'))!
    // EB5 review: its chip says a click picks every copy
    expect(copy.label).toMatch(/ · all 3$/)
    act(() => scene.props!.loopPick!.onToggle(copy.key, false))
    await waitFor(() => expect(targets()).toEqual(['pocket1']))
    await waitFor(() =>
      expect(
        loops()
          .filter((l) => /pocket1\|/.test(l.key))
          .map((l) => l.state),
      ).toEqual(['picked', 'picked', 'picked']),
    )
  })
})

describe('Edges selection filter (EB4)', () => {
  const filterButton = () =>
    within(screen.getByRole('region', { name: '3D viewport' })).getByRole('button', {
      name: /^Select edges/,
    })
  const select = (key: string, extend = false) =>
    act(() => scene.props!.loopPick!.onToggle(key, extend))
  const keyOf = (label: RegExp) => loopNamed(label).key
  const header = () => within(inspector()).getByRole('heading', { level: 2 })

  it('E turns it on: click and Shift-click select edges, Chamfer makes one edge break of them', async () => {
    const { user, edgeBreak, targets } = await renderDesign()
    await user.click(await within(navigator()).findByRole('button', { name: 'Pocket 1' }))
    const button = filterButton()
    expect(button).toHaveAttribute('aria-pressed', 'false')
    screen.getByRole('region', { name: '3D viewport' }).focus()
    await user.keyboard('e')
    expect(filterButton()).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    // the item selection ends: nothing in the document yet
    expect(await within(inspector()).findByText('No edges selected')).toBeVisible()
    expect(within(inspector()).getByRole('button', { name: 'Chamfer' })).toBeDisabled()
    expect(pickBanner()).toHaveTextContent(
      'Select edges · Shift-click adds · Alt for one side · Esc to finish',
    )
    select(keyOf(/^Pocket 1 · rim/))
    select(keyOf(/^Pocket 3/), true)
    await waitFor(() => expect(header()).toHaveTextContent('2 edges selected'))
    // a plain click selects alone
    select(keyOf(/^Pocket 2 · rim/))
    await waitFor(() => expect(header()).toHaveTextContent('1 edge selected'))
    select(keyOf(/^Pocket 1 · rim/), true)
    await waitFor(() => expect(header()).toHaveTextContent('2 edges selected'))
    expect(
      within(within(inspector()).getByRole('list', { name: 'Edges' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([expect.stringMatching(/^Pocket 2 · rim/), expect.stringMatching(/^Pocket 1 · rim/)])
    expect(within(inspector()).getByRole('button', { name: 'Fillet' })).toBeEnabled()
    await expectNoAxeViolations()
    await user.click(within(inspector()).getByRole('button', { name: 'Chamfer' }))
    await waitFor(() => expect(targets()).toEqual(['pocket2', 'pocket1']))
    expect(edgeBreak()).toMatchObject({ on: 'stock.top' })
    // the new edge break is selected; the filter is off
    expect(await within(inspector()).findByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
    expect(filterButton()).toHaveAttribute('aria-pressed', 'false')
    expect(picking()).toBeNull()
  })

  it('edges on two faces: Chamfer waits ("Several faces"); a click on nothing clears; Esc ends it', async () => {
    const { user } = await renderDesign()
    await user.click(filterButton())
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    select(keyOf(/^Pocket 1 · rim/))
    select(keyOf(/^Stock bottom · front/), true)
    await waitFor(() => expect(header()).toHaveTextContent('2 edges selected'))
    expect(within(inspector()).getByRole('button', { name: 'Chamfer' })).toBeDisabled()
    expect(within(inspector()).getByText('Several faces')).toBeVisible()
    expect(within(inspector()).getByRole('button', { name: 'Add to' })).toBeDisabled()
    // Shift-click on nothing keeps, a plain click clears
    act(() => scene.props!.loopPick!.onMiss!(true))
    expect(header()).toHaveTextContent('2 edges selected')
    act(() => scene.props!.loopPick!.onMiss!(false))
    await waitFor(() => expect(header()).toHaveTextContent('No edges selected'))
    select(keyOf(/^Pocket 2 · rim/))
    await waitFor(() => expect(header()).toHaveTextContent('1 edge selected'))
    // Esc clears the edges first, then ends the filter
    await user.keyboard('{Escape}')
    await waitFor(() => expect(header()).toHaveTextContent('No edges selected'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(picking()).toBeNull())
    expect(filterButton()).toHaveAttribute('aria-pressed', 'false')
  })

  it('Add to ▸ an edge break on the face adds the selected edges and selects it', async () => {
    const { user, targets } = await renderDesign(withEdgeBreak(['pocket1'], 'Top chamfers'))
    await user.click(filterButton())
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    // Pocket 1's rim is taken by Top chamfers: never selected
    expect(loopNamed(/^Pocket 1 · rim/).state).toBe('taken')
    select(keyOf(/^Pocket 2 · rim/))
    select(keyOf(/^Pocket 3/), true)
    // DF643: Esc closes the menu only; the edges stay selected
    await user.click(await within(inspector()).findByRole('button', { name: 'Add to' }))
    await screen.findByRole('menu', { name: 'Add to' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Add to' })).toBeNull())
    expect(header()).toHaveTextContent('2 edges selected')
    await user.click(await within(inspector()).findByRole('button', { name: 'Add to' }))
    const menu = await screen.findByRole('menu', { name: 'Add to' })
    await user.click(within(menu).getByRole('menuitem', { name: 'Top chamfers' }))
    await waitFor(() => expect(targets()).toEqual(['pocket1', 'pocket2', 'pocket3']))
    expect(await within(inspector()).findByRole('heading', { name: 'Top chamfers' })).toBeVisible()
  })

  it('a Clones copy selects its source with every copy; Chamfer bevels all three', async () => {
    const { user, part } = await renderDesign(clonedPocket)
    await user.click(filterButton())
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    const copy = loops().find((l) => l.key.startsWith('clones1_3_pocket1|'))!
    expect(copy.label).toMatch(/ · all 3$/)
    select(copy.key)
    await waitFor(() => expect(header()).toHaveTextContent('3 edges selected'))
    expect(within(inspector()).getByText(/^Pocket 1 · rim.* × 3$/)).toBeVisible()
    await user.click(within(inspector()).getByRole('button', { name: 'Chamfer' }))
    await waitFor(() =>
      expect(
        part()
          .operations.filter((o) => o.kind === 'chamfer')
          .map((o) => o.edgeOf),
      ).toEqual(['pocket1', 'clones1_2_pocket1', 'clones1_3_pocket1']),
    )
  })
})

describe('fillets (EB7)', () => {
  /** Pockets, a drilling (its mouth: chamfer only) and an edge break of Pocket 1 and Pocket 3. */
  const withDrilling = async (d: Dispatcher) => {
    await pockets(d)
    ;(
      await d.dispatch(
        'design.drilling.add',
        { partId: partId(d), center: ['80', '10'], diameter: '5' },
        ui,
      )
    ).unwrap()
    ;(
      await d.dispatch(
        'design.edgeBreak.add',
        { partId: partId(d), targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket3' }] },
        ui,
      )
    ).unwrap()
  }

  it('Form switches to Fillet: Radius and the round section replace the bevel’s sizes', async () => {
    const { user, edgeBreak, part } = await renderDesign(withDrilling)
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    const form = await within(inspector()).findByRole('radiogroup', { name: 'Form' })
    await user.click(within(form).getByRole('radio', { name: 'Fillet' }))
    await waitFor(() => expect(edgeBreak()).toMatchObject({ form: 'fillet' }))
    // a default name follows the form; the default radius 1 mm
    expect(edgeBreak()).toMatchObject({ name: 'Fillet 1' })
    expect(await within(inspector()).findByRole('heading', { name: 'Fillet 1' })).toBeVisible()
    expect(within(inspector()).queryByLabelText('Width', { selector: 'input' })).toBeNull()
    expect(within(inspector()).queryByLabelText('Angle', { selector: 'input' })).toBeNull()
    expect(within(inspector()).queryByRole('switch', { name: 'Corner lift' })).toBeNull()
    const radius = within(inspector()).getByLabelText('Radius', { selector: 'input' })
    await user.clear(radius)
    await user.type(radius, '2{Enter}')
    await waitFor(() =>
      expect((edgeBreak()?.['radius'] as { source: string } | undefined)?.source).toBe('2'),
    )
    // each owned chamfer is a round of R 2 (its bounding bevel 2 × 90°)
    await waitFor(() =>
      expect(
        owned(part()).map((o) => (o.kind === 'chamfer' ? o.radius?.source : undefined)),
      ).toEqual(['2', '2']),
    )
    expect(
      await within(inspector()).findByRole('img', { name: /^Section: fillet R 2 mm/ }),
    ).toBeVisible()
    await expectNoAxeViolations()
    // back to a chamfer: its name and sizes come back
    await user.click(within(form).getByRole('radio', { name: 'Chamfer' }))
    await waitFor(() => expect(edgeBreak()).toMatchObject({ form: 'chamfer', name: 'Chamfer 1' }))
    expect(await within(inspector()).findByLabelText('Width', { selector: 'input' })).toBeVisible()
  })

  it('no rounding tool: one warning at Radius whose fix opens a corner rounding end mill R1', async () => {
    const { user } = await renderDesign(async (d) => {
      ;(
        await d.dispatch(
          'library.tool.add',
          {
            values: {
              name: 'Flat 6',
              type: 'flatEndMill',
              diameter: '6',
              fluteLength: '25',
              overallLength: '60',
              fluteCount: '2',
            },
          },
          ui,
        )
      ).unwrap()
      await pockets(d)
      ;(
        await d.dispatch(
          'design.edgeBreak.add',
          {
            partId: partId(d),
            form: 'fillet',
            radius: '1',
            targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket2' }],
          },
          ui,
        )
      ).unwrap()
    })
    await user.click(await within(navigator()).findByRole('button', { name: /^Fillet 1,/ }))
    // DF642: a warning (Plan cannot cut it), once for both edges, never under an edge's row
    expect(await within(inspector()).findAllByText('No rounding tool')).toHaveLength(1)
    expect(within(edges()).queryByText('No rounding tool')).toBeNull()
    await user.click(
      within(inspector()).getByRole('button', { name: 'New corner rounding end mill R1 mm…' }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('combobox', { name: 'Type' })).toHaveTextContent(
      'Corner rounding end mill',
    )
  })

  it('RE3: an edge a later pocket lowers is a finding at its row; its fix moves the chamfer after it', async () => {
    const { user, part } = await renderDesign(
      async (d) => {
        await withEdgeBreak(['pocket1'])(d)
        const shape = { ...rect('20'), length: '30', width: '20' }
        const late = { partId: partId(d), shape, depth: '2' }
        ;(await d.dispatch('design.pocket.add', late, ui)).unwrap()
      },
      false,
      (d) =>
        d.doc.parts[partId(d)]!.operations.at(-1)!.id === 'pocket4'
          ? [
              {
                code: 'dfm.edgeBreakCutAway',
                severity: 'warning',
                message: '',
                operation: 'edgeBreak1_edge1',
                parameter: 'edgeOf',
                params: { edgeOf: 'pocket1', by: 'pocket4', lowered: true },
              },
            ]
          : [],
    )
    await user.click(await within(navigator()).findByRole('button', { name: /^Chamfer 1,/ }))
    expect(await within(edges()).findByText('Edge cut away later')).toBeVisible()
    await user.click(within(edges()).getByRole('button', { name: 'Move after Pocket 4' }))
    await waitFor(() => expect(part().operations.at(-1)!.id).toBe('edgeBreak1_edge1'))
    await waitFor(() => expect(within(edges()).queryByText('Edge cut away later')).toBeNull())
  })

  it('a name the user gave stays across a form switch', async () => {
    const { user, edgeBreak } = await renderDesign(withEdgeBreak(['pocket1'], 'Top edges'))
    await user.click(await within(navigator()).findByRole('button', { name: /^Top edges,/ }))
    const form = await within(inspector()).findByRole('radiogroup', { name: 'Form' })
    await user.click(within(form).getByRole('radio', { name: 'Fillet' }))
    await waitFor(() => expect(edgeBreak()).toMatchObject({ form: 'fillet', name: 'Top edges' }))
  })

  it('Add › Fillet adds "Fillet 1" and picks at once; a drilling’s mouth is dimmed', async () => {
    const { user, part, targets } = await renderDesign(withDrilling)
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Add' })
    await user.click(within(menu).getByRole('menuitem', { name: /^Fillet/ }))
    const fillet = () => part().features?.find((f) => f.id === 'edgeBreak2')
    await waitFor(() => expect(fillet()).toMatchObject({ name: 'Fillet 1', form: 'fillet' }))
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    expect(loopNamed(/^Drilling 1/).state).toBe('dimmed')
    expect(loopNamed(/^Pocket 2/).state).toBe('free')
    toggle(/^Pocket 2/)
    await waitFor(() =>
      expect((fillet()?.['targets'] as { edgeOf: string }[]).map((x) => x.edgeOf)).toEqual([
        'pocket2',
      ]),
    )
    expect(targets()).toEqual(['pocket1', 'pocket3'])
  })

  it('the row menu offers Fillet on a pocket, not on a drilling', async () => {
    const { user, part, rowMenu } = await renderDesign(withDrilling)
    await user.click(within(await rowMenu('Pocket 2')).getByRole('menuitem', { name: 'Fillet' }))
    await waitFor(() =>
      expect(part().features?.find((f) => f.id === 'edgeBreak2')).toMatchObject({
        form: 'fillet',
        targets: [{ n: 1, edgeOf: 'pocket2' }],
      }),
    )
    const menu = await rowMenu('Drilling 1')
    expect(within(menu).getByRole('menuitem', { name: 'Chamfer' })).toBeVisible()
    expect(within(menu).queryByRole('menuitem', { name: 'Fillet' })).toBeNull()
  })

  it('selected edges: Fillet rounds them; a drilling’s mouth holds it back ("Chamfer only")', async () => {
    const { user, part } = await renderDesign(withDrilling)
    const viewport = screen.getByRole('region', { name: '3D viewport' })
    await user.click(within(viewport).getByRole('button', { name: /^Select edges/ }))
    await waitFor(() => expect(loops().length).toBeGreaterThan(0))
    act(() => scene.props!.loopPick!.onToggle(loopNamed(/^Pocket 2 · rim/).key, false))
    act(() => scene.props!.loopPick!.onToggle(loopNamed(/^Drilling 1/).key, true))
    await waitFor(() => expect(within(inspector()).getByText('Chamfer only')).toBeVisible())
    expect(within(inspector()).getByRole('button', { name: 'Fillet' })).toBeDisabled()
    expect(within(inspector()).getByRole('button', { name: 'Chamfer' })).toBeEnabled()
    act(() => scene.props!.loopPick!.onToggle(loopNamed(/^Drilling 1/).key, true))
    await waitFor(() => expect(within(inspector()).queryByText('Chamfer only')).toBeNull())
    await user.click(within(inspector()).getByRole('button', { name: 'Fillet' }))
    await waitFor(() =>
      expect(part().features?.find((f) => f.id === 'edgeBreak2')).toMatchObject({
        name: 'Fillet 1',
        form: 'fillet',
        on: 'stock.top',
      }),
    )
  })

  it('the face inspector’s Fillet all edges rounds its pockets, not the drilling', async () => {
    const { user, part, shell } = await renderDesign(async (d) => {
      await pockets(d)
      ;(
        await d.dispatch(
          'design.drilling.add',
          { partId: partId(d), center: ['80', '10'], diameter: '5' },
          ui,
        )
      ).unwrap()
    })
    act(() => shell.ui.getState().select('design', 'face:stock.top'))
    await user.click(await within(inspector()).findByRole('button', { name: 'Fillet all edges' }))
    await waitFor(() =>
      expect(
        (part().features?.[0]?.['targets'] as { edgeOf: string }[]).map((x) => x.edgeOf),
      ).toEqual(['stock.top', 'pocket1', 'pocket2', 'pocket3']),
    )
    expect(part().features?.[0]).toMatchObject({ form: 'fillet', name: 'Fillet 1' })
  })
})
