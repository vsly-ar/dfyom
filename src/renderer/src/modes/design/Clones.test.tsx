// Clones UI (v0.4 task U3) against the fake bridge bound to a real project runtime: the Make
// Clones… draft (nothing written until Make clones, Escape cancels, the read-out from the
// throttled preview, the 100-instance error), the rows editor, the Clones inspector's read-out,
// Skip / Restore from the navigator's instance rows and the chips, and the instance inspector.
// The canvas is stubbed (the viewport's markers: e2e/features.e2e.ts).
// Doc: docs/conventions/ui.md#clones
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Dispatcher } from '../../../../core/commands/dispatcher'
import type { PartDTO } from '../../../../core/design/part.dto'
import { loadRegion2dSync } from '../../../../core/geometry/2d/cavalier'
import { len, libraryInput } from '../../../../core/library/library.fixture'
import { flat6 } from '../../../../core/plan/plan.fixture'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, designDispatcher, type FakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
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

async function openDraft() {
  const r = await renderDesign(addPocket)
  // the row menu's Make Clones… (DF16: right-click on the row)
  const row = await within(navigator()).findByRole('button', { name: /^Pocket 1/ })
  await r.user.pointer({ keys: '[MouseRight]', target: row })
  const menu = await screen.findByRole('menu', { name: 'Actions for Pocket 1' })
  await r.user.click(within(menu).getByRole('menuitem', { name: 'Make Clones…' }))
  await within(inspector()).findByRole('button', { name: 'Make clones' })
  await waitFor(() => expect(readout()).toHaveTextContent('1 + 1 clone = 2 instances · 0 skipped'))
  return r
}

async function expandInstances(user: ReturnType<typeof renderUi>['user']) {
  const row = await within(navigator()).findByRole('button', { name: /^Clones 1, ×/ })
  row.focus()
  await user.keyboard('{ArrowRight}')
  await user.click(within(navigator()).getByRole('button', { name: /^\d+ clones?$/ }))
}

describe('Clones UI (U3)', () => {
  it('Make Clones… opens a draft: Source, one offset row, read-out; Escape writes nothing', async () => {
    const { user, part, d } = await openDraft()
    const revision = d.revision
    expect(within(inspector()).getByText('New Clones')).toBeInTheDocument()
    expect(within(inspector()).getByText('Pocket 1')).toBeInTheDocument()
    const rows = within(inspector()).getByRole('list', { name: 'Rows in path order' })
    expect(within(rows).getByRole('button', { name: /^Row 1: Offset, / })).toBeInTheDocument()
    await expectNoAxeViolations()
    within(inspector()).getByRole('button', { name: 'Cancel' }).focus()
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(within(inspector()).queryByRole('button', { name: 'Make clones' })).toBeNull(),
    )
    expect(part().features ?? []).toHaveLength(0)
    expect(d.revision).toBe(revision)
  })

  it('DF47: Cancel then Make clones in a footer; row fields name the axis, with hint and drawing', async () => {
    const { user } = await openDraft()
    const footer = within(inspector()).getByRole('group', { name: 'Clones draft actions' })
    expect(
      within(footer)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Cancel', 'Make clones'])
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
    // the last row stays: removing it is refused with its reason
    expect(within(inspector()).getByRole('button', { name: /^Row 1: Offset/ })).toBeInTheDocument()
    await user.click(within(inspector()).getByRole('button', { name: 'Add row' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Grid' }))
    await user.click(within(inspector()).getByRole('button', { name: 'Remove row 1' }))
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
    expect(within(inspector()).getByText('Clone 2 of Clones 1')).toBeInTheDocument()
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
    await user.click(await within(navigator()).findByRole('button', { name: /^Clones 1, ×/ }))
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
    const row = await within(navigator()).findByRole('button', { name: /^Clones 1, ×/ })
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
