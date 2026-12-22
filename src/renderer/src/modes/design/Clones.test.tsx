// @module-tag heavy
// Clones UI (v0.4 task U3) against the fake bridge bound to a real project runtime: the Make
// Clones… draft (no rows at first, made by Make clones, Escape or leaving it, DF240; the read-out from the
// throttled preview, the 100-instance error), the rows editor, the Clones inspector's read-out,
// Skip / Restore from the navigator's instance rows and the chips, and the instance inspector.
// The canvas is stubbed (the viewport's markers: e2e/features.e2e.ts).
// Doc: docs/conventions/ui.md#clones
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import { partGeometryInput } from '../../../../core/design/load'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { evaluatePart } from '../../../../core/geometry/evaluate'
import { loadManifold } from '../../../../core/geometry/manifold'
import { len, libraryInput } from '../../../../core/library/library.fixture'
import { flat6 } from '../../../../core/plan/plan.fixture'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { chooseSubmenu, expectNoAxeViolations, renderUi } from '../../test/render'
import { dragTo, gripOf, layOutRows } from '../../test/reorder'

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

// the vendored 2D module read from the repo root (jsdom has no file: import.meta.url), as ZRef.test
const fs = (
  globalThis as unknown as {
    process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
  }
).process.getBuiltinModule('node:fs')
const nodeRegion2d = () =>
  loadRegion2dSync(fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm')).expect(
    'the vendored 2D module loads',
  )

async function renderDesign(
  setup?: (d: Dispatcher) => Promise<void>,
  services: Parameters<typeof designDispatcher>[2] = {},
) {
  const bridge: FakeBridge = createFakeBridge()
  const d = await designDispatcher('Bracket', 'mm', services)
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
    { name: 'Bracket', stockLibraryItemId: (stock.unwrap().value as { id: string }).id },
    ui,
  )
  await setup?.(d)
  bridge.bind(d, 'p1', { file: '/p/bracket.dfyom' })
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const part = (): PartDTO => Object.values(d.doc.parts)[0]!
  const openAdd = async () => {
    within(navigator()).getByRole('button', { name: 'Add' }).focus()
    await r.user.keyboard('{Enter}')
    return screen.findByRole('menu')
  }
  return { ...r, bridge, d, part, openAdd }
}

const navigator = () => screen.getByRole('navigation', { name: 'Navigator' })
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
const partId = (d: Dispatcher) => Object.keys(d.doc.parts)[0]!

const addPocket = async (d: Dispatcher) => {
  await d.dispatch(
    'design.pocket.add',
    {
      partId: partId(d),
      shape: { kind: 'circle', center: ['20', '30'], diameter: '10' },
      depth: '5',
    },
    ui,
  )
}

const readout = () => within(inspector()).getAllByText(/instances? ·|limited to/)[0]!

/**
 * The row menu's Make Clones ▸ Offset on Pocket 1 (QoL Q4: the draft opens with that row, one
 * clone beside the source); `empty` removes the row again (an empty draft, DF240 CU3).
 */
async function openDraft({ empty = false }: { empty?: boolean } = {}) {
  const r = await renderDesign(addPocket)
  // the row menu's Make Clones ▸ (DF16: right-click on the row)
  const row = await within(navigator()).findByRole('button', { name: /^Pocket 1/ })
  await r.user.pointer({ keys: '[MouseRight]', target: row })
  const menu = await screen.findByRole('menu', { name: 'Actions for Pocket 1' })
  await chooseSubmenu(r.user, menu, 'Make Clones', 'Offset')
  await within(inspector()).findByRole('button', { name: 'Make clones' })
  await waitFor(() => expect(readout()).toHaveTextContent('1 + 1 clone = 2 instances · 0 skipped'))
  if (empty) await r.user.click(within(inspector()).getByRole('button', { name: 'Remove row 1' }))
  return r
}

async function expandInstances(user: ReturnType<typeof renderUi>['user']) {
  const row = await within(navigator()).findByRole('button', { name: /^Pocket 1 clones, ×/ })
  row.focus()
  await user.keyboard('{ArrowRight}')
  await user.click(within(navigator()).getByRole('button', { name: /^\d+ clones?$/ }))
}

describe('Clones UI (U3)', () => {
  it('QoL Q4: Make Clones ▸ Corners opens the draft with the four corners; Make clones writes them', async () => {
    const { user, part } = await renderDesign(async (d) => {
      await d.dispatch(
        'design.pocket.add',
        {
          partId: partId(d),
          shape: { kind: 'circle', center: ['15', '12'], diameter: '10' },
          depth: '5',
        },
        ui,
      )
    })
    const row = await within(navigator()).findByRole('button', { name: /^Pocket 1/ })
    await user.pointer({ keys: '[MouseRight]', target: row })
    const menu = await screen.findByRole('menu', { name: 'Actions for Pocket 1' })
    await chooseSubmenu(user, menu, 'Make Clones', 'Corners')
    // no Add row: two mirror rows about the part's centre, 4 instances
    await waitFor(() => expect(readout()).toHaveTextContent('1 + 3 clones = 4 instances'))
    await user.click(within(inspector()).getByRole('button', { name: 'Make clones' }))
    await waitFor(() => expect(part().features?.[0]?.kind).toBe('clones'))
    expect(part().features![0]!['rows']).toMatchObject([
      { kind: 'mirror', flip: 'u' },
      { kind: 'mirror', flip: 'v' },
    ])
  })

  it('QoL Q4: Make Clones ▸ Grid starts 2 × 2 from the source’s inset', async () => {
    const { user } = await renderDesign(async (d) => {
      await d.dispatch(
        'design.pocket.add',
        {
          partId: partId(d),
          shape: { kind: 'circle', center: ['15', '12'], diameter: '10' },
          depth: '5',
        },
        ui,
      )
    })
    const row = await within(navigator()).findByRole('button', { name: /^Pocket 1/ })
    await user.pointer({ keys: '[MouseRight]', target: row })
    const menu = await screen.findByRole('menu', { name: 'Actions for Pocket 1' })
    await chooseSubmenu(user, menu, 'Make Clones', 'Grid')
    await waitFor(() => expect(readout()).toHaveTextContent('1 + 3 clones = 4 instances'))
    // 100 − 2 × 15 and 60 − 2 × 12, not the footprint plus a gap
    expect(within(inspector()).getByDisplayValue('70 mm')).toBeInTheDocument()
    expect(within(inspector()).getByDisplayValue('36 mm')).toBeInTheDocument()
  })

  it('a draft without rows: Source, Make clones disabled; leaving it empty writes nothing (DF240)', async () => {
    const { user, part, d } = await openDraft({ empty: true })
    const revision = d.revision
    expect(within(inspector()).getByText('New Clones')).toBeInTheDocument()
    expect(within(inspector()).getByText('Pocket 1')).toBeInTheDocument()
    const rows = within(inspector()).getByRole('list', { name: 'Rows in path order' })
    expect(within(rows).queryAllByRole('listitem')).toHaveLength(0)
    expect(within(inspector()).getByRole('button', { name: 'Make clones' })).toBeDisabled()
    await expectNoAxeViolations()
    within(inspector()).getByRole('button', { name: 'Add row' }).focus()
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(within(inspector()).queryByRole('button', { name: 'Make clones' })).toBeNull(),
    )
    expect(part().features ?? []).toHaveLength(0)
    expect(d.revision).toBe(revision)
  })

  it('Escape makes the Clones as they are, named after the source, one undo step (DF240)', async () => {
    const { user, part, d } = await openDraft()
    const revision = d.revision
    within(inspector()).getByRole('button', { name: 'Add row' }).focus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(part().features?.[0]?.kind).toBe('clones'))
    expect(part().features?.[0]?.name).toBe('Pocket 1 clones')
    expect(d.revision).toBe(revision + 1)
    // the new Clones is selected: its row shows the pocket's icon with the Clones badge
    const row = await within(navigator()).findByRole('button', { name: /^Pocket 1 clones, ×2/ })
    expect(row.querySelector('[data-clones-icon="pocket"] [data-icon="clones"]')).not.toBeNull()
    expect(row).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(within(inspector()).getByRole('tab', { name: 'Clones' })).toBeInTheDocument(),
    )
  })

  it('one Escape with a control tooltip open closes it and makes the Clones (DF240 follow-up)', async () => {
    const { user, part } = await openDraft()
    await user.hover(within(inspector()).getByRole('button', { name: 'Remove row 1' }))
    await screen.findByRole('tooltip')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(part().features?.[0]?.kind).toBe('clones'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('leaving the draft by selecting another row makes it; Discard throws it away (DF240)', async () => {
    const { user, part } = await openDraft()
    // a click elsewhere in the navigator: the draft is made, the clicked row stays selected
    await user.click(within(navigator()).getAllByRole('button', { name: /^Bracket/ })[0]!)
    await waitFor(() => expect(part().features?.[0]?.kind).toBe('clones'))
    expect(within(inspector()).queryByRole('button', { name: 'Make clones' })).toBeNull()
    // a second draft (of the Clones itself: Clones v2) thrown away writes nothing
    const row = await within(navigator()).findByRole('button', { name: /^Pocket 1 clones, ×/ })
    await user.pointer({ keys: '[MouseRight]', target: row })
    const menu = await screen.findByRole('menu', { name: 'Actions for Pocket 1 clones' })
    await chooseSubmenu(user, menu, 'Make Clones', 'Offset')
    await user.click(await within(inspector()).findByRole('button', { name: 'Discard' }))
    await waitFor(() =>
      expect(within(inspector()).queryByRole('button', { name: 'Make clones' })).toBeNull(),
    )
    expect(part().features).toHaveLength(1)
  })

  it('a selected Clones has tabs: Clones and its source, whose inspector edits the source (DF240)', async () => {
    const { user, part, d } = await renderDesign(async (d) => {
      await addPocket(d)
      await d.dispatch(
        'design.clones.add',
        {
          partId: partId(d),
          source: { operationIds: ['pocket1'] },
          rows: [{ kind: 'offset', count: 2, du: '20', dv: '0' }],
        },
        ui,
      )
    })
    await user.click(
      await within(navigator()).findByRole('button', { name: /^Pocket 1 clones, ×3/ }),
    )
    const tabs = within(inspector()).getByRole('tablist', { name: 'Pocket 1 clones sections' })
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['Clones', 'Pocket 1'])
    expect(within(tabs).getByRole('tab', { name: 'Clones' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await expectNoAxeViolations()
    // the keyboard path: → to the source tab (Radix: arrow keys move and select)
    within(tabs).getByRole('tab', { name: 'Clones' }).focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() =>
      expect(within(tabs).getByRole('tab', { name: 'Pocket 1' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    )
    const depth = within(inspector()).getByRole('combobox', { name: 'Depth' })
    await user.clear(depth)
    await user.type(depth, '4{Enter}')
    await waitFor(() =>
      expect(
        (
          part().operations.find((o) => o.id === 'clones1_3_pocket1') as {
            depth?: { source?: string }
          }
        )?.depth?.source,
      ).toMatch(/^4/),
    )
    await expectNoAxeViolations()
    // the tab is remembered for this Clones while the window is open
    await user.click(within(navigator()).getByRole('button', { name: /^Pocket 1,|^Pocket 1$/ }))
    await user.click(within(navigator()).getByRole('button', { name: /^Pocket 1 clones, ×3/ }))
    expect(within(inspector()).getByRole('tab', { name: 'Pocket 1' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(d.revision).toBeGreaterThan(0)
  })

  it('DF47: Discard then Make clones in a footer; row fields name the axis, with hint and drawing', async () => {
    const { user } = await openDraft()
    const footer = within(inspector()).getByRole('group', { name: 'Clones draft actions' })
    expect(
      within(footer)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Discard', 'Make clones'])
    // the offset row on the top face: Step X / Step Y, each with its (i) hint and illustration
    const stepX = within(inspector()).getByRole('combobox', { name: 'Step X' })
    expect(stepX).toHaveAccessibleDescription(/How far each clone sits from the one before/)
    const field = (name: string) =>
      within(inspector())
        .getByText(name, { selector: 'label [data-label-text] > span' })
        .closest('label')!
    expect(field('Step X').querySelector('svg[data-icon="cloneStepU"]')).not.toBeNull()
    expect(field('Step Y').querySelector('svg[data-icon="cloneStepV"]')).not.toBeNull()
    expect(field('Count').querySelector('svg[data-icon="cloneCount"]')).not.toBeNull()
    await user.click(within(inspector()).getByRole('button', { name: 'Add row' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Grid' }))
    const spacing = await within(inspector()).findByRole('combobox', { name: 'Column spacing (X)' })
    expect(spacing).toHaveAccessibleDescription(/Distance between neighbouring columns/)
    expect(
      within(inspector()).getByRole('combobox', { name: 'Row spacing (Y)' }),
    ).toHaveAccessibleDescription(/Distance between neighbouring rows/)
    expect(field('Columns').querySelector('svg[data-icon="cloneColumns"]')).not.toBeNull()
    expect(within(inspector()).queryByText(/^Spacing [uv]$/)).toBeNull()
    await expectNoAxeViolations()
  })

  it('rows reorder by their grip and Alt+↑/↓, announced; no move buttons (D45)', async () => {
    const { user } = await openDraft()
    await user.click(within(inspector()).getByRole('button', { name: 'Add row' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Grid' }))
    const rows = within(inspector()).getByRole('list', { name: 'Rows in path order' })
    const names = () =>
      within(rows)
        .getAllByRole('button', { name: /^Row \d: / })
        .map((b) => /^Row \d: (\w+)/.exec(b.getAttribute('aria-label') ?? '')?.[1])
    await waitFor(() => expect(names()).toEqual(['Offset', 'Grid']))
    expect(within(rows).queryByRole('button', { name: /^Move row/ })).toBeNull()
    const restore = layOutRows()
    try {
      dragTo(gripOf(within(rows).getByRole('button', { name: /^Row 2: Grid/ })), 2)
      await waitFor(() => expect(names()).toEqual(['Grid', 'Offset']))
      expect(screen.getByText('Moved row 2 to position 1 of 2.')).toBeInTheDocument()
    } finally {
      restore()
    }
    within(rows)
      .getByRole('button', { name: /^Row 1: Grid/ })
      .focus()
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    await waitFor(() => expect(names()).toEqual(['Offset', 'Grid']))
    expect(screen.getByText('Moved row 1 to position 2 of 2.')).toBeInTheDocument()
  })

  it('a grid row, Make clones, then skip from an instance row and restore from the chip', async () => {
    const { user, part } = await openDraft()
    await user.click(within(inspector()).getByRole('button', { name: `Remove row 1` }))
    // a draft may go back to no rows (DF240 CU3); a stored Clones keeps its last one
    await waitFor(() =>
      expect(within(inspector()).queryByRole('button', { name: /^Row 1: / })).toBeNull(),
    )
    await user.click(within(inspector()).getByRole('button', { name: 'Add row' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Grid' }))
    await waitFor(() =>
      expect(within(inspector()).getByRole('button', { name: /^Row 1: Grid/ })).toBeInTheDocument(),
    )
    await waitFor(() =>
      expect(readout()).toHaveTextContent('1 + 3 clones = 4 instances · 0 skipped'),
    )
    await user.click(within(inspector()).getByRole('button', { name: 'Make clones' }))
    await waitFor(() => expect(part().features?.[0]?.kind).toBe('clones'))
    await within(inspector()).findByRole('textbox', { name: 'Name' })
    expect(readout()).toHaveTextContent('1 + 3 clones = 4 instances · 0 skipped')
    // the Clones group of the navigator: Skip clone 3
    // the stored Clones keeps its last row
    expect(within(inspector()).getByRole('button', { name: 'Remove row 1' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await expandInstances(user)
    await user.click(within(navigator()).getByRole('button', { name: 'Skip clone 3' }))
    await waitFor(() =>
      expect(readout()).toHaveTextContent('1 + 2 clones = 3 instances · 1 skipped'),
    )
    expect(part().features?.[0]?.['rows']).toMatchObject([{ kind: 'grid', skip: [1] }])
    await user.click(within(inspector()).getByRole('button', { name: 'Restore clone 3' }))
    await waitFor(() => expect(readout()).toHaveTextContent('0 skipped'))
    await expectNoAxeViolations()
  })

  it('an instance selects to its read-only inspector with Skip this clone', async () => {
    const { user, part } = await openDraft()
    await user.click(within(inspector()).getByRole('button', { name: 'Make clones' }))
    await waitFor(() => expect(part().features?.[0]?.kind).toBe('clones'))
    await expandInstances(user)
    await user.click(within(navigator()).getByRole('button', { name: 'Clone 2' }))
    expect(within(inspector()).getByText('Clone 2 of Pocket 1 clones')).toBeInTheDocument()
    expect(within(inspector()).getByText(/^u \d+\.\d{2} mm, v 30\.00 mm$/)).toBeInTheDocument()
    expect(within(inspector()).getByText('Pocket 1 · 2')).toBeInTheDocument()
    await expectNoAxeViolations()
    await user.click(within(inspector()).getByRole('button', { name: 'Skip this clone' }))
    await waitFor(() => expect(part().features?.[0]?.['rows']).toMatchObject([{ skip: [0] }]))
    expect(await within(inspector()).findByText(/This clone is skipped/)).toBeInTheDocument()
    await user.click(within(inspector()).getByRole('button', { name: 'Restore' }))
    await waitFor(() =>
      expect((part().features?.[0]?.['rows'] as { skip?: number[] }[])[0]?.skip ?? []).toEqual([]),
    )
  })

  it('Add to source… joins a hole feature to the group; its remove button takes it out (DF40)', async () => {
    const { user, part } = await renderDesign(async (d) => {
      await addPocket(d)
      await d.dispatch(
        'design.hole.add',
        { partId: partId(d), center: ['50', '30'], fastener: 'M3' },
        ui,
      )
      await d.dispatch(
        'design.clones.add',
        {
          partId: partId(d),
          source: { operationIds: ['pocket1'] },
          rows: [{ kind: 'offset', count: 1, du: '0', dv: '20' }],
        },
        ui,
      )
    })
    await user.click(
      await within(navigator()).findByRole('button', { name: /^Pocket 1 clones, ×/ }),
    )
    await user.click(await within(inspector()).findByRole('button', { name: 'Add to source…' }))
    const hole = part().features!.find((f) => f.kind === 'hole')!
    await user.click(await screen.findByRole('menuitem', { name: hole.name }))
    await waitFor(() =>
      expect(part().features?.find((f) => f.id === 'clones1')?.['source']).toEqual({
        featureIds: ['hole1'],
        operationIds: ['pocket1'],
      }),
    )
    const items = within(inspector()).getByRole('list', { name: 'Source items' })
    await waitFor(() =>
      expect(
        within(items)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['Pocket 1', hole.name]),
    )
    await user.click(
      within(items).getByRole('button', { name: `Remove ${hole.name} from the source` }),
    )
    await waitFor(() =>
      expect(part().features?.find((f) => f.id === 'clones1')?.['source']).toEqual({
        operationIds: ['pocket1'],
      }),
    )
  })

  it('over 100 instances: the read-out says by how many and Make clones is refused', async () => {
    const { user, part } = await openDraft()
    await user.click(within(inspector()).getByRole('button', { name: 'Add row' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Grid' }))
    const cols = within(inspector()).getByRole('combobox', { name: 'Columns' })
    await user.clear(cols)
    await user.type(cols, '10{Enter}')
    const rowsField = within(inspector()).getByRole('combobox', { name: 'Rows' })
    await user.clear(rowsField)
    await user.type(rowsField, '10{Enter}')
    await waitFor(() =>
      expect(readout()).toHaveTextContent(
        '101 instances: Clones are limited to 100. Remove or skip 1.',
      ),
    )
    // the crossing row says it too
    expect(within(inspector()).getAllByText(/limited to 100/)).toHaveLength(2)
    await user.click(within(inspector()).getByRole('button', { name: 'Make clones' }))
    expect(part().features ?? []).toHaveLength(0)
    await expectNoAxeViolations()
  })

  // hardening DF182: the developer's cloned M5 hex recesses with a locked 1/16" whose 5 mm
  // flutes are too short: one Findings row for the group, not one per clone
  it('the same finding on every clone is one row with its instances (DF182)', async () => {
    const run = async (d: Dispatcher, name: string, args: object) =>
      (await d.dispatch(name, args, ui)).unwrap().value as { id?: string }
    const { user } = await renderDesign(
      async (d) => {
        const sixteenth = await run(d, 'library.tool.add', {
          values: libraryInput({
            ...flat6(),
            name: 'Flat 1/16',
            diameter: len('1/16"'),
            fluteLength: len('5'),
            shankDiameter: len('3/16"'),
            presets: [],
          }),
        })
        await run(d, 'design.hole.add', {
          partId: partId(d),
          center: ['15', '15'],
          type: 'hexRecess',
          fastener: 'M5',
        })
        await run(d, 'design.operation.tool.set', {
          partId: partId(d),
          operationId: 'hole1_hex',
          tool: { kind: 'specific', toolLibraryItemId: sixteenth.id },
        })
        await run(d, 'design.clones.add', {
          partId: partId(d),
          source: { featureId: 'hole1' },
          rows: [{ kind: 'offset', count: 3, du: '15', dv: '0' }],
        })
      },
      { region2d: nodeRegion2d() },
    )
    const row = await within(navigator()).findByRole('button', { name: /^Bolt hole 1 clones, ×/ })
    await user.click(row)
    // the Clones inspector's findings: its instances 2–4 (the source's are the hole's)
    const findings = await within(inspector()).findByRole('list', { name: 'Warnings' })
    const group = within(findings).getByRole('button', {
      name: 'Bolt hole 1 · hex recess — 3 instances',
    })
    expect(within(findings).getAllByText(/has 5 mm flutes/)).toHaveLength(1)
    const item = group.closest('li')!
    await user.click(within(item).getByRole('button', { name: 'Show the 3 instances' }))
    const instances = within(item).getByRole('list', {
      name: 'Instances of Bolt hole 1 · hex recess',
    })
    expect(
      within(instances)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Bolt hole 1 · hex recess · 2',
      'Bolt hole 1 · hex recess · 3',
      'Bolt hole 1 · hex recess · 4',
    ])
    await expectNoAxeViolations()
    // an instance selects its operation
    await user.click(
      within(instances).getByRole('button', { name: 'Bolt hole 1 · hex recess · 3' }),
    )
    await waitFor(() =>
      expect(
        within(inspector()).getAllByText('Bolt hole 1 · hex recess · 3').length,
      ).toBeGreaterThan(0),
    )
  })
})

describe('the inspector of a feature that is a Clones source (DF681)', () => {
  /** Two facings, then what `setup` adds, its feature `featureId` cloned once beside it. */
  async function renderSource(
    name: string,
    source: object,
    setup: (add: (command: string, args: object) => Promise<void>) => Promise<void>,
  ) {
    const port = nodeRegion2d()
    const r = await renderDesign(
      async (d) => {
        const add = async (command: string, args: object) => {
          ;(await d.dispatch(command, { partId: partId(d), ...args }, ui)).unwrap()
        }
        await add('design.facing.add', { depth: '1' })
        await add('design.facing.add', { on: 'stock.bottom', depth: '1' })
        await setup(add)
        await add('design.clones.add', {
          source,
          rows: [{ kind: 'offset', count: 1, du: '50', dv: '0' }],
        })
      },
      { region2d: port },
    )
    ;(await within(navigator()).findByRole('button', { name: /clones, ×2/ })).focus()
    await r.user.keyboard('{ArrowRight}')
    await r.user.click(
      await within(navigator()).findByRole('button', { name: new RegExp(`^${name},`) }),
    )
    await within(inspector()).findByRole('heading', { name })
    const open = async (field: string) => {
      await r.user.click(within(inspector()).getByRole('combobox', { name: field }))
      return screen.findByRole('listbox')
    }
    const on = (id: string) => r.part().operations.find((o) => o.id === id)?.on
    return { ...r, port, open, on }
  }
  const optionNames = (list: HTMLElement) =>
    within(list)
      .getAllByRole('option')
      .map((o) => o.textContent)
  /** A 30 × 30 square, the area of a pattern or an engraving at (25, 30). */
  const square = {
    items: [{ kind: 'rectangle', op: 'add', center: ['0', '0'], length: '30', width: '30' }],
  }
  const boundary = { shapeId: 'shape1', center: ['25', '30'], rotation: '0' }

  it('a bolt hole starts from an earlier facing’s floor: its clones follow, the cut-away warning goes', async () => {
    const kernel = (await loadManifold()).expect('the solid kernel loads')
    const { user, d, port, part, open, on } = await renderSource(
      'Bolt hole 1',
      { featureId: 'hole1' },
      (add) =>
        add('design.hole.add', {
          on: 'stock.top',
          center: ['20', '20'],
          type: 'counterbore',
          fastener: 'M5',
        }),
    )
    const cutAway = () => {
      const input = partGeometryInput(d.doc, partId(d), port).unwrap()
      return kernel
        .withSolids((solids) => evaluatePart(input, solids, undefined, port))
        .unwrap()
        .warnings.filter((w) => w.code === 'dfm.surfaceCutAway')
        .map((w) => w.operation)
    }
    expect(cutAway()).toEqual(['hole1_counterbore', 'clones1_2_hole1_counterbore'])

    const list = await open('On')
    expect(optionNames(list)).toContain('Facing 1 floor')
    await user.click(within(list).getByRole('option', { name: 'Facing 1 floor' }))
    await waitFor(() => expect(on('hole1_counterbore')).toBe('facing1.floor'))
    expect(on('clones1_2_hole1_counterbore')).toBe('facing1.floor')
    expect(part().features?.map((f) => f.on)).toEqual(['facing1.floor', 'facing1.floor'])
    expect(cutAway()).toEqual([])
  })

  it('DF685: a source of several items moves to the new face as one', async () => {
    const { user, open, on, part } = await renderSource(
      'Bolt hole 1',
      { featureIds: ['hole1'], operationIds: ['pocket1'] },
      async (add) => {
        await add('design.hole.add', {
          on: 'stock.top',
          center: ['20', '20'],
          type: 'counterbore',
          fastener: 'M5',
        })
        await add('design.pocket.add', {
          on: 'stock.top',
          shape: { kind: 'circle', center: ['20', '40'], diameter: '8' },
          depth: '2',
        })
      },
    )
    const list = await open('On')
    await user.click(within(list).getByRole('option', { name: 'Facing 1 floor' }))
    await waitFor(() => expect(on('hole1_counterbore')).toBe('facing1.floor'))
    expect(on('pocket1')).toBe('facing1.floor')
    expect(on('clones1_2_pocket1')).toBe('facing1.floor')
    expect(part().features?.find((f) => f.id === 'clones1')?.on).toBe('facing1.floor')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a bolt hole shows the findings and tools of its own operations', async () => {
    await renderSource('Bolt hole 1', { featureId: 'hole1' }, (add) =>
      add('design.hole.add', { center: ['20', '20'], diameter: '1' }),
    )
    expect(within(inspector()).getByText(/The hole is 18 mm deep at Ø1 mm/)).toBeInTheDocument()
    // its Tools group has the field of its own drilling
    expect(within(inspector()).getByRole('combobox', { name: 'Drill' })).toBeVisible()
  })

  it.each([
    ['Pattern 1', 'pattern1', 'pattern1_pocket', 'design.pattern.add'],
    ['Engraved pattern 1', 'engraving1', 'engraving1_line', 'design.engraving.add'],
  ])('%s starts from an earlier facing’s floor', async (name, featureId, op, command) => {
    const { user, open, on } = await renderSource(name, { featureId }, async (add) => {
      await add('design.shape.add', square)
      await add(command, {
        on: 'stock.top',
        boundary,
        ...(command === 'design.pattern.add'
          ? { lattice: 'square', cell: { kind: 'circle', diameter: '8' } }
          : { motif: { preset: 'seigaiha' } }),
      })
    })
    const list = await open('On')
    await user.click(within(list).getByRole('option', { name: 'Facing 1 floor' }))
    await waitFor(() => expect(on(op)).toBe('facing1.floor'))
    expect(on(`clones1_2_${op}`)).toBe('facing1.floor')
  })

  it('a chamfer feature cloned with its edge is one row and offers an earlier facing’s floor', async () => {
    const { open, user, part } = await renderSource(
      'Chamfer 1',
      { featureIds: ['edgeBreak1'], operationIds: ['pocket1'] },
      async (add) => {
        await add('design.pocket.add', {
          on: 'stock.top',
          shape: { kind: 'circle', center: ['20', '30'], diameter: '10' },
          depth: '5',
        })
        await add('design.edgeBreak.add', { targets: [{ edgeOf: 'pocket1' }] })
      },
    )
    // one row, inside the Clones: not a second, empty one at the end of the list
    expect(within(navigator()).getAllByRole('button', { name: /^Chamfer 1,/ })).toHaveLength(1)
    expect(optionNames(await open('On'))).toContain('Facing 1 floor')
    await user.keyboard('{Escape}')
    // DF684: its edits are taken (they were refused), the copy follows
    const width = within(inspector()).getByLabelText('Width', { selector: 'input' })
    await user.clear(width)
    await user.type(width, '0.8{Enter}')
    const widthOf = (id: string) =>
      (part().operations.find((o) => o.id === id) as { width?: { source: string } } | undefined)
        ?.width?.source
    await waitFor(() => expect(widthOf('edgeBreak1_edge1')).toBe('0.8'))
    expect(widthOf('clones1_2_edgeBreak1_edge1')).toBe('0.8')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a layer joint never offers its own steps as walls', async () => {
    const at = { center: ['25', '30'] }
    const { open } = await renderSource('Layer joint 1', { featureId: 'joint1' }, async (add) => {
      await add('design.shape.add', {
        items: [{ kind: 'obround', op: 'add', center: ['0', '0'], length: '40', width: '30' }],
      })
      await add('design.shape.add', {
        items: [
          { kind: 'offset', op: 'add', shapeId: 'shape1', distance: '8', direction: 'inward' },
        ],
      })
      await add('design.pocket.add', {
        depth: '5',
        shape: { kind: 'named', shapeId: 'shape2', ...at },
      })
      await add('design.profile.add', {
        side: 'outside',
        shape: { kind: 'named', shapeId: 'shape1', ...at },
      })
      await add('design.joint.set', { side: 'ridge', inner: 'pocket1' })
    })
    const names = optionNames(await open('Outline'))
    expect(names).toEqual(expect.arrayContaining(['Pocket 1', 'Profile 1']))
    expect(names.filter((n) => /^Layer joint 1 · [^·]+$/.test(n ?? ''))).toEqual([])
  })
})
