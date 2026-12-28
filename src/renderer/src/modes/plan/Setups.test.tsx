// @module-tag heavy
// The setup panel (v0.2 task F6) against the fake bridge bound to a real project runtime (core
// plan fixture plus a facing on the bottom: setups Bottom, Top): setup rows with direction, WCS
// corner and rotation, operations nested per setup, reorder from the row menus and Alt+↑/↓, split and
// merge (same direction only), moving an operation across setups, the setup inspector (name,
// rotation, heights), the per-setup export and the per-setup preview placed by the setup's WCS.
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/plan-v0.2.md#merge-split-reorder
import { NO_CLASS_STATS } from '../../../../core/toolpath/stats'
import { act, screen, waitFor, within } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  deg,
  len,
  libraryInput,
  machineValues,
  num,
} from '../../../../core/library/library.fixture'
import {
  drillingsWithoutFeeds,
  planSetup,
  roomForHoles,
  type PlanSetup,
} from '../../../../core/plan/plan.fixture'
import { setupFrame } from '../../../../core/toolpath/wcs'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { cssRule } from '../../test/css'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { openDockTab, openInspectorGroup } from '../../test/inspector'
import { untipped } from '../../test/help-coverage'
import { dragTo, gripOf, layOutRows } from '../../test/reorder'
import type { PlanOperationDTO } from '../../../../core/plan/plan.dto'
import { SEGMENT, type RunScene } from '../../viewport'
import { planStockSize } from './model'
import { usePlanScene } from './usePlanScene'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })

/** The plan scene as the viewport gets it. */
const probe: { scene: RunScene | null } = { scene: null }
function SceneProbe(): null {
  const scene = usePlanScene('plan')
  useEffect(() => {
    probe.scene = scene
  }, [scene])
  return null
}

const toolpath = {
  planOperationId: 'x',
  tool: 't',
  spindleSpeed: 1000,
  passes: [
    {
      kind: 'rough',
      moves: [
        { kind: 'rapid', to: [0, 0, 5] },
        { kind: 'line', to: [10, 0, -1], feed: 100 },
      ],
    },
  ],
  stats: { cutLength: 1, rapidLength: 0, estimatedSeconds: 1, byClass: NO_CLASS_STATS },
}

async function renderSetups(
  setup?: (s: PlanSetup, planId: string) => Promise<void>,
  /** Extra machine values (library command input) for the plan's machine, e.g. DF68's. */
  machineExtra?: object,
) {
  const s = await planSetup()
  await roomForHoles(s)
  await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  const machineId =
    machineExtra === undefined
      ? s.machineId
      : (
          (await s.run('library.machine.add', {
            values: { ...libraryInput(machineValues()), ...machineExtra },
          })) as { id: string }
        ).id
  const planId = await s.create({ machineLibraryItemId: machineId })
  await setup?.(s, planId)
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  bridge.handle('plan.toolpath.get', () => ok({ toolpath, stale: false }))
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
      <SceneProbe />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
  const callsOf = (name: string) => bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const plan = () => s.plan(planId)
  const setupList = () => within(nav()).getByRole('list', { name: 'Setups in machining order' })
  /** The setup rows' buttons, in order. */
  const setupRows = () =>
    [...setupList().querySelectorAll(':scope > li > div > button')] as HTMLElement[]
  const opsOf = (name: string) =>
    within(nav()).getByRole('list', { name: `Plan operations of ${name} in machining order` })
  await waitFor(() => expect(setupRows().length).toBe(plan().setups.length))
  return { ...r, s, bridge, nav, inspector, callsOf, plan, planId, setupRows, opsOf }
}

/** Radix menus open from the keyboard in jsdom (as Design.test.tsx). */
/** Opens a row's context menu from the keyboard (Shift+F10 on the focused row, DF67). */
async function openMenu(t: { user: { keyboard: (k: string) => Promise<void> } }, row: HTMLElement) {
  row.focus()
  await t.user.keyboard('{Shift>}{F10}{/Shift}')
}

describe('Setup panel', () => {
  it('lists the setups in machining order with direction, WCS corner and rotation, operations nested', async () => {
    const t = await renderSetups()
    await act(() => drillingsWithoutFeeds(t.s, t.planId))
    const [bottom, top] = t.setupRows()
    expect(bottom).toHaveTextContent('1. Bottom')
    expect(bottom).toHaveTextContent('G54 front left · 0°')
    // the name already says the face, so the subtitle leaves it out
    expect(bottom).not.toHaveTextContent('Bottom · G54')
    expect(top).toHaveTextContent('2. Top')
    expect(top).toHaveTextContent('G54 front left · 0°')
    // the bottom facing under Bottom, the top operations under Top
    const bottomOps = within(t.opsOf('Bottom')).getAllByRole('button', { name: /^Facing/ })
    expect(bottomOps).toHaveLength(1)
    // DF99: the bottom facing's icon is turned over, as in the design navigator
    expect(bottomOps[0]!.querySelector('svg[data-icon="facing"]')).toHaveAttribute(
      'data-rotate',
      '180',
    )
    expect(within(t.opsOf('Top')).getAllByRole('button', { name: /^Profile/ })).toHaveLength(1)
    // the first setup is the one shown and exported
    expect(bottom).toHaveTextContent('Shown in the viewport and exported')
    // only a setup's own errors block its program: the top's drills have no feeds yet
    const exportBottom = within(t.nav()).getByRole('button', { name: 'Export Bottom gCode…' })
    await waitFor(() =>
      expect(within(t.nav()).getAllByText(/^\d+ errors?$/).length).toBeGreaterThan(0),
    )
    expect(exportBottom).toBeEnabled()
    await t.user.click(t.setupRows()[1]!)
    const exportTop = within(t.nav()).getByRole('button', { name: 'Export Top gCode…' })
    expect(exportTop).toBeDisabled()
    // RL10: a reason chip on screen, the sentence its (i) and the button's description
    expect(exportTop).toHaveAccessibleDescription('Fix the errors before exporting.')
    expect(within(t.nav()).getAllByText('Errors', { exact: true })[0]).toBeVisible()
    await expectNoAxeViolations()
  })

  it('Escape clears the selected setup or operation, after an open menu (DF580)', async () => {
    const t = await renderSetups()
    // a setup: Escape on its row clears it; the window keeps showing Top
    await t.user.click(t.setupRows()[1]!)
    await within(t.inspector()).findByRole('heading', { name: 'Setup' })
    await t.user.keyboard('{Escape}')
    await waitFor(() =>
      expect(within(t.inspector()).queryByRole('heading', { name: 'Setup' })).toBeNull(),
    )
    expect(t.setupRows()[1]).toHaveTextContent('Shown in the viewport and exported')
    // an operation: an open menu takes the first Escape, the second clears the selection
    const op = within(t.opsOf('Top')).getAllByRole('button', { name: /^Profile/ })[0]!
    await t.user.click(op)
    await waitFor(() => expect(op).toHaveAttribute('aria-pressed', 'true'))
    await openMenu(t, op)
    await screen.findByRole('menu')
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(op).toHaveAttribute('aria-pressed', 'true')
    // with focus away from the navigator (the body), Escape still clears
    ;(document.activeElement as HTMLElement | null)?.blur()
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(op).toHaveAttribute('aria-pressed', 'false'))
  })

  it('DF893 PR4: the Operations tree – the plan row selects nothing, setups collapse, empty space deselects', async () => {
    const t = await renderSetups()
    const section = within(t.nav()).getByRole('region', { name: 'Operations' })
    const planRow = within(section).getAllByRole('button', { pressed: true })[0]!
    expect(planRow).toHaveTextContent(/2 setups · \d+ operations/)
    // a setup selected: the plan row lets go; a click on it shows the plan's settings again
    await t.user.click(t.setupRows()[1]!)
    await waitFor(() => expect(planRow).toHaveAttribute('aria-pressed', 'false'))
    await t.user.click(planRow)
    await waitFor(() => expect(planRow).toHaveAttribute('aria-pressed', 'true'))
    expect(t.setupRows()[1]).toHaveAttribute('aria-pressed', 'false')
    // a click on the list's empty space deselects too
    await t.user.click(t.setupRows()[1]!)
    await t.user.click(within(t.nav()).getByRole('list', { name: 'Setups in machining order' }))
    await waitFor(() => expect(t.setupRows()[1]).toHaveAttribute('aria-pressed', 'false'))
    // Top collapses by its chevron (← on the row by key) and says what it hides
    const top = t.setupRows()[1]!
    expect(top).toHaveAttribute('aria-expanded', 'true')
    top.focus()
    await t.user.keyboard('{ArrowLeft}')
    await waitFor(() => expect(t.setupRows()[1]).toHaveAttribute('aria-expanded', 'false'))
    expect(t.setupRows()[1]).toHaveTextContent(/\d+ operations?/)
    expect(
      screen.queryByRole('list', { name: 'Plan operations of Top in machining order' }),
    ).toBeNull()
    t.setupRows()[1]!.focus()
    await t.user.keyboard('{ArrowRight}')
    await waitFor(() => expect(t.setupRows()[1]).toHaveAttribute('aria-expanded', 'true'))
    expect(t.opsOf('Top')).toBeVisible()
  })

  it('reorders setups from their menu and with Alt+↑/↓; ↑/↓ move the focus over every row', async () => {
    const t = await renderSetups()
    const [bottom, top] = t.plan().setups
    // the row's only action button is its menu: nothing overlays the name or the subtitle
    expect(within(t.nav()).queryByRole('button', { name: /^Move setup/ })).toBeNull()
    await openMenu(t, within(t.nav()).getByRole('button', { name: /^\d\. Bottom/ }))
    expect(await screen.findByRole('menuitem', { name: /^Move up/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await t.user.click(await screen.findByRole('menuitem', { name: /^Move down/ }))
    await waitFor(() => expect(t.plan().setups.map((s) => s.name)).toEqual(['Top', 'Bottom']))
    expect(t.callsOf('plan.setup.move')).toEqual([
      { planId: t.planId, setupId: bottom!.id, toIndex: 1 },
    ])
    // Alt+↑ on Bottom (now second) moves it back to first
    const row = t.setupRows()[1]!
    row.focus()
    await t.user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await waitFor(() => expect(t.plan().setups.map((s) => s.name)).toEqual(['Bottom', 'Top']))
    // ↑/↓ walk setups and operations in the order shown
    t.setupRows()[0]!.focus()
    await t.user.keyboard('{ArrowDown}')
    expect(document.activeElement).toHaveAccessibleName(/^Facing/)
    await t.user.keyboard('{ArrowDown}')
    expect(document.activeElement).toHaveTextContent('2. Top')
    expect(top).toBeDefined()
  })

  it('reorders setups and plan operations within a setup by their grip (U3)', async () => {
    const t = await renderSetups()
    const [bottom] = t.plan().setups
    const top = t.plan().setups[1]!
    const [facing, drilling1, drilling34] = top.operations as [
      PlanOperationDTO,
      PlanOperationDTO,
      PlanOperationDTO,
    ]
    const restore = layOutRows()
    try {
      // Bottom (setup 1) dragged below Top
      dragTo(gripOf(t.setupRows()[0]!), 75)
      await waitFor(() => expect(t.plan().setups.map((s) => s.name)).toEqual(['Top', 'Bottom']))
      expect(t.callsOf('plan.setup.move')).toEqual([
        { planId: t.planId, setupId: bottom!.id, toIndex: 1 },
      ])
      expect(await screen.findByText('Moved Bottom to position 2 of 2.')).toBeInTheDocument()
      // Drilling 1 (second in Top) dragged below Drilling 3, Drilling 4
      const row = within(t.opsOf('Top')).getAllByRole('button', { name: /^Drilling/ })[0]!
      dragTo(gripOf(row), 90)
      await waitFor(() =>
        expect(
          t
            .plan()
            .setups[0]!.operations.map((o) => o.id)
            .slice(0, 3),
        ).toEqual([facing.id, drilling34.id, drilling1.id]),
      )
      expect(t.callsOf('plan.operation.move').at(-1)).toEqual({
        planId: t.planId,
        planOperationId: drilling1.id,
        toIndex: 2,
      })
    } finally {
      restore()
    }
    await expectNoAxeViolations(t.nav())
  })

  it('moves an operation from its context menu: right-click or Shift+F10 (DF67)', async () => {
    const t = await renderSetups()
    const top = t.plan().setups[1]!
    const [facing, drilling1, drilling34] = top.operations as [
      PlanOperationDTO,
      PlanOperationDTO,
      PlanOperationDTO,
    ]
    // nothing overlays the name or the status icons: no separate move buttons
    expect(within(t.nav()).queryByRole('button', { name: /^Move / })).toBeNull()
    // no action button on the row: its menu is the context menu (DF67)
    expect(within(t.nav()).queryByRole('button', { name: /^Actions for / })).toBeNull()
    const triggers = () => [...t.opsOf('Top').querySelectorAll<HTMLElement>(':scope > li > button')]
    // the row says how to open its menu (DF70)
    expect(triggers()[0]).toHaveAccessibleDescription('Right-click or Shift+F10 for actions.')
    expect(triggers()[0]).toHaveAttribute(
      'aria-keyshortcuts',
      'Alt+ArrowUp Alt+ArrowDown Shift+F10',
    )
    // the first operation of Top cannot go up (Bottom faces another way)
    await openMenu(t, triggers()[0]!)
    expect(await screen.findByRole('menuitem', { name: /^Move up/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await t.user.keyboard('{Escape}')
    // Drilling 1 down past Drilling 3, Drilling 4, from a right-click
    await t.user.pointer({ keys: '[MouseRight]', target: triggers()[1]! })
    await t.user.click(await screen.findByRole('menuitem', { name: /^Move down/ }))
    await waitFor(() =>
      expect(
        t
          .plan()
          .setups[1]!.operations.map((o) => o.id)
          .slice(0, 3),
      ).toEqual([facing.id, drilling34.id, drilling1.id]),
    )
    expect(t.callsOf('plan.operation.move').at(-1)).toMatchObject({
      planId: t.planId,
      planOperationId: drilling1.id,
    })
  })

  it('disables an operation in this plan only and enables it back; lists what Design switched off (DF106)', async () => {
    const t = await renderSetups()
    const top = () => t.plan().setups.find((s) => s.name === 'Top')!
    const drilling = top().operations[1]!
    const designId = drilling.designOperationIds[0]!
    const row = () =>
      within(t.opsOf('Top')).getAllByRole('button', { name: new RegExp(`^${'Drilling 1'}`) })[0]!
    await openMenu(t, row())
    await t.user.click(await screen.findByRole('menuitem', { name: 'Disable in this plan' }))
    await waitFor(() => expect(t.plan().disabled).toEqual([designId]))
    // the row left the setup; it is listed muted under "Off", its menu enables it again
    const off = () => within(t.nav()).getByRole('list', { name: 'Off in this plan or in design' })
    const offRow = within(off()).getByRole('button', { name: /^Drilling 1/ })
    expect(offRow).toHaveTextContent('Off in this plan')
    expect(within(t.opsOf('Top')).queryByRole('button', { name: /^Drilling 1\b/ })).toBeNull()
    expect(await screen.findByText('Drilling 1 is off in this plan')).toBeInTheDocument()
    await openMenu(t, offRow)
    await t.user.click(await screen.findByRole('menuitem', { name: 'Enable in this plan' }))
    await waitFor(() => expect(t.plan()).not.toHaveProperty('disabled'))
    // back at its place, with the same plan operation
    expect(top().operations[1]!.id).toBe(drilling.id)
    expect(
      within(t.nav()).queryByRole('list', { name: 'Off in this plan or in design' }),
    ).toBeNull()

    // switched off in Design: listed read-only (no menu), "Off in design"
    await act(async () => {
      await t.bridge.call('design.part.update', { partId: t.s.partId, disabled: [designId] })
      await t.bridge.call('project.apply', {})
    })
    const inDesign = await within(t.nav()).findByRole('list', {
      name: 'Off in this plan or in design',
    })
    expect(within(inDesign).queryByRole('button')).toBeNull()
    expect(inDesign).toHaveTextContent('Drilling 1')
    expect(inDesign).toHaveTextContent('Off in design')
    await expectNoAxeViolations()
  })

  it('shows a design-disabled operation of a settled plan as "Off in design", not removed (DF106)', async () => {
    const t = await renderSetups(async (s, planId) => {
      await s.toStatus(planId, 'settledDesign')
      const id = s.plan(planId).setups[1]!.operations[1]!.designOperationIds[0]!
      await s.run('design.part.update', { partId: s.partId, disabled: [id] })
      await s.run('project.apply', {})
    })
    const row = within(t.opsOf('Top')).getAllByRole('button', { name: /^Drilling 1/ })[0]!
    await waitFor(() => expect(row).toHaveTextContent('Off in design'))
    expect(row).not.toHaveTextContent('Removed from design')
  })

  it('shows an operation already cut in Design muted with a check; its toolpath only on request (DF135)', async () => {
    const t = await renderSetups(async (s, planId) => {
      const id = s.plan(planId).setups[1]!.operations[0]!.designOperationIds[0]!
      await s.run('design.part.update', { partId: s.partId, alreadyCut: [id] })
      await s.run('project.apply', {})
    })
    const rows = () => within(t.opsOf('Top')).getAllByRole('button')
    const row = rows().find((b) => b.closest('[data-cut]') !== null)!
    expect(row).toBeDefined()
    expect(row).toHaveTextContent(/Cut: Already cut \(marked in Design\)/)
    expect(rows().filter((b) => b.closest('[data-cut]') !== null)).toHaveLength(1)
    // the Top setup is the window's setup once its row is chosen: its toolpaths without the cut one
    await t.user.click(t.setupRows()[1]!)
    await t.user.click(t.setupRows()[1]!)
    const shown = await screen.findByRole('switch', { name: 'Show cut toolpaths' })
    expect(shown).toHaveAttribute('aria-checked', 'false')
    await waitFor(() =>
      expect(probe.scene?.lines?.starts.length).toBe(t.plan().setups[1]!.operations.length - 1),
    )
    await t.user.click(shown)
    expect(shown).toHaveAttribute('aria-checked', 'true')
    await waitFor(() =>
      expect(probe.scene?.lines?.starts.length).toBe(t.plan().setups[1]!.operations.length),
    )
    // DF1125: the cut material is gone from the part at every step; no haze of its own
    expect(screen.queryByRole('switch', { name: 'Show in-process stock' })).toBeNull()
    expect(probe.scene?.inProcessStock).toBeUndefined()
    await expectNoAxeViolations()
  })

  it('splits an operation into a new setup, moves operations across setups of one direction and merges them', async () => {
    const t = await renderSetups()
    const top = t.plan().setups[1]!
    const last = top.operations.at(-1)!
    const lastName = within(t.opsOf('Top')).getAllByRole('button', { name: /^Profile/ })[0]!
    // the last operation of Top into a new setup right after it
    await openMenu(t, within(t.opsOf('Top')).getAllByRole('button', { name: /^Profile/ })[0]!)
    expect(screen.queryByRole('menuitem', { name: 'Move to Bottom' })).toBeNull()
    await t.user.click(await screen.findByRole('menuitem', { name: 'Move to new setup' }))
    await waitFor(() =>
      expect(t.plan().setups.map((s) => s.name)).toEqual(['Bottom', 'Top', 'Top 2']),
    )
    expect(t.callsOf('plan.setup.split')).toEqual([
      { planId: t.planId, setupId: top.id, planOperationIds: [last.id] },
    ])
    expect(lastName).toBeDefined()
    // Alt+↑ on the only operation of Top 2 moves it back to the end of Top (Top 2 goes away)
    const moved = within(t.opsOf('Top 2')).getByRole('button', { name: /^Profile/ })
    moved.focus()
    await t.user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await waitFor(() => expect(t.plan().setups.map((s) => s.name)).toEqual(['Bottom', 'Top']))
    expect(t.callsOf('plan.operation.move').at(-1)).toEqual({
      planId: t.planId,
      planOperationId: last.id,
      toSetupId: top.id,
      toIndex: top.operations.length - 1,
    })
    // split again, then merge from the setup's menu (Bottom offers no merge)
    await openMenu(t, within(t.opsOf('Top')).getAllByRole('button', { name: /^Profile/ })[0]!)
    await t.user.click(await screen.findByRole('menuitem', { name: 'Move to new setup' }))
    await waitFor(() => expect(t.plan().setups).toHaveLength(3))
    const top2 = t.plan().setups[2]!
    await openMenu(t, within(t.nav()).getByRole('button', { name: /^\d\. Bottom/ }))
    expect(
      await screen.findByRole('menuitem', { name: 'No other setup of this face to merge with' }),
    ).toHaveAttribute('aria-disabled', 'true')
    await t.user.keyboard('{Escape}')
    await openMenu(t, within(t.nav()).getByRole('button', { name: /^\d\. Top(?! 2)/ }))
    await t.user.click(await screen.findByRole('menuitem', { name: 'Merge with Top 2' }))
    await waitFor(() => expect(t.plan().setups.map((s) => s.name)).toEqual(['Bottom', 'Top']))
    expect(t.callsOf('plan.setup.merge')).toEqual([
      { planId: t.planId, setupIds: [top.id, top2.id] },
    ])
    // a split that would break the machining order is refused, with the reason
    await openMenu(t, within(t.opsOf('Top')).getAllByRole('button', { name: /^Facing/ })[0]!)
    await t.user.click(await screen.findByRole('menuitem', { name: 'Move to new setup' }))
    expect(await within(t.nav()).findByText('Change not applied')).toBeInTheDocument()
    expect(t.plan().setups).toHaveLength(2)
  })

  it('HL5: every setup, workholding and placement control has its help tip; More › opens its article', async () => {
    const t = await renderSetups()
    await t.user.click(t.setupRows()[1]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Work zero' })
    for (const g of ['Links and heights', 'Alignment points', 'Alignment aids'])
      if (within(insp).queryByRole('region', { name: g }) !== null)
        await openInspectorGroup(t.user, insp, g)
    // the setup's name is exempt, as every Name (HLQ7)
    const r = untipped(
      insp,
      (el) =>
        el.getAttribute('aria-label') === 'Setup name' ||
        (el as HTMLInputElement).labels?.[0]?.textContent === 'Setup name',
      true,
    )
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(6)
    const field = within(insp)
      .getByLabelText('Rotation on the table')
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'plan-setups#rotation')
    await t.user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    await expectNoAxeViolations()
    await t.user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(t.bridge.helpOpens.at(-1)).toBe('plan-setups#rotation')
  })

  it('edits the selected setup in the inspector: name, rotation, heights', async () => {
    const t = await renderSetups()
    const bottom = t.plan().setups[0]!
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Setup' })
    expect(within(insp).getByText('1 of 2')).toBeInTheDocument()
    // DF228: label: value rows, the sentences behind their (i)
    expect(within(insp).getByText('Bottom', { selector: 'dd span' })).toBeVisible()
    expect(within(insp).getByRole('button', { name: 'About Up face' })).toHaveAccessibleDescription(
      'The bottom face points up to the spindle.',
    )
    expect(within(insp).getByText('G54 front left', { selector: 'dd span' })).toBeVisible()
    expect(
      within(insp).getAllByRole('button', { name: 'About Work zero' })[0],
    ).toHaveAccessibleDescription(
      /^G54 front left on the machine: the back-left corner of the bottom/,
    )
    // DF893 PR5: the rotation is On the machine (open), the retract height and links in the
    // closed "Links and heights" accordion
    expect(
      within(within(insp).getByRole('region', { name: 'On the machine' })).getByRole('radiogroup', {
        name: 'Rotation on the table',
      }),
    ).toBeVisible()
    await openInspectorGroup(t.user, insp, 'Links and heights')
    // DF45: a labelled field, its hint in the support area describes the choice
    expect(
      within(insp).getByText('Rotation on the table', {
        selector: 'label [data-label-text] > span',
      }),
    ).toBeVisible()
    expect(
      within(insp).getByRole('radiogroup', { name: 'Rotation on the table' }),
    ).toHaveAccessibleDescription(
      'About the spindle axis; the work zero keeps its offset from the new front-left corner.',
    )
    await t.user.click(within(insp).getByRole('radio', { name: '90°' }))
    await waitFor(() => expect(t.plan().setups[0]!.rotation).toBe(90))
    expect(t.callsOf('plan.setup.update')).toContainEqual({
      planId: t.planId,
      setupId: bottom.id,
      rotation: 90,
    })
    await waitFor(() => expect(t.setupRows()[0]).toHaveTextContent('· 90°'))
    const name = within(insp).getByLabelText('Setup name', { selector: 'input' })
    await t.user.clear(name)
    await t.user.type(name, 'Datum{Enter}')
    await waitFor(() => expect(t.plan().setups[0]!.name).toBe('Datum'))
    const clearance = within(insp).getByLabelText('Clearance height', { selector: 'input' })
    await t.user.clear(clearance)
    await t.user.type(clearance, '12{Enter}')
    await waitFor(() =>
      expect(t.callsOf('plan.setup.update')).toContainEqual({
        planId: t.planId,
        setupId: bottom.id,
        clearanceHeight: '12',
      }),
    )
    await expectNoAxeViolations()
  })

  // DF59: docs/modes/plan-v0.2.md#tool-reach-past-the-stock-and-clamps-hardening-df59-interim
  it('shows how far the tool reaches past the stock and keeps clamps below the clearance', async () => {
    const t = await renderSetups()
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Setup' })
    // toolpaths without a reach (outdated or none): not known yet
    expect(within(insp).getByText('Past the stock')).toBeInTheDocument()
    expect(
      within(insp).getByRole('button', { name: 'About Past the stock' }),
    ).toHaveAccessibleDescription('Generate toolpaths to see where the tool leaves the stock.')
    expect(
      within(insp).getAllByText('Not generated', { selector: 'dd span' }).length,
    ).toBeGreaterThan(0)
    // the clamp note on the clearance field (no workholding items); DF64's on the clamp height
    expect(
      within(insp).getByLabelText('Clearance height', { selector: 'input' }),
    ).toHaveAccessibleDescription(
      'Keep clamps lower than 10 mm above the stock top, or add them under Workholding.',
    )
    expect(
      within(insp).getByLabelText('Clamp height', { selector: 'input' }),
    ).toHaveAccessibleDescription(
      'Unknown: links stay inside the cut area or at the clearance height.',
    )
    await expectNoAxeViolations()
  })

  // DF64: docs/modes/safe-links.md#agent-api-and-settings
  it('sets the links and the clamp height; shows the time the links save', async () => {
    const t = await renderSetups()
    const bottom = t.plan().setups[0]!
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Setup' })
    expect(
      within(insp).getByRole('button', { name: 'About Link time' }),
    ).toHaveAccessibleDescription('Generate toolpaths to see the links between operations.')
    await openInspectorGroup(t.user, insp, 'Links and heights')
    const links = within(insp).getByRole('radiogroup', { name: 'Links' })
    expect(within(links).getByRole('radio', { name: 'Minimum' })).toBeChecked()
    expect(links).toHaveAccessibleDescription(
      'Between operations of one tool, the tool crosses low over the cut stock, at the retract height above it.',
    )
    await t.user.click(within(links).getByRole('radio', { name: 'Full' }))
    await waitFor(() => expect(t.plan().setups[0]!.retraction).toBe('full'))
    expect(t.callsOf('plan.setup.update')).toContainEqual({
      planId: t.planId,
      setupId: bottom.id,
      retraction: 'full',
    })
    const clamp = within(insp).getByLabelText('Clamp height', { selector: 'input' })
    expect(clamp).toHaveAttribute('placeholder', 'Unknown')
    await t.user.type(clamp, '12{Enter}')
    await waitFor(() => expect(t.plan().setups[0]!.clampHeight?.source).toBe('12'))
    await waitFor(() =>
      expect(clamp).toHaveAccessibleDescription(
        'How far clamps rise above the stock top: links between operations pass over them by the retract height.',
      ),
    )
    // DF59's remaining warning: 12 mm clamps under a 10 mm clearance
    expect(
      await within(insp).findByText(
        /the clearance height is less than the retract height above the clamps/i,
      ),
    ).toBeInTheDocument()
    // emptied: unknown again
    await t.user.clear(clamp)
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(t.plan().setups[0]).not.toHaveProperty('clampHeight'))
    expect(t.callsOf('plan.setup.update')).toContainEqual({
      planId: t.planId,
      setupId: bottom.id,
      clampHeight: null,
    })
    await expectNoAxeViolations()
  })

  it('shows how many links run low and the time saved (DF64)', async () => {
    const t = await renderSetups()
    const bottom = t.plan().setups[0]!.id
    t.bridge.handle('plan.warning.list', () =>
      ok({
        warnings: [],
        zRefs: [],
        links: [
          {
            setupId: bottom,
            links: { count: 3, low: 2, atClearance: 1, seconds: 4.2, savedSeconds: 12.4 },
          },
        ],
      }),
    )
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    const name = await within(insp).findByLabelText('Setup name', { selector: 'input' })
    await t.user.clear(name)
    await t.user.type(name, 'Datum{Enter}')
    expect(within(insp).getByText('Link time')).toBeInTheDocument()
    expect(await within(insp).findByText(/^2 of 3 links low, .* saved$/)).toBeVisible()
  })

  // DF68: docs/architecture/grbl.md#z-headroom-hardening-df68
  it('says whether the laser module is on while the setup is milled, only with a laser head (DF832)', async () => {
    const plain = await renderSetups()
    await plain.user.click(plain.setupRows()[0]!)
    await openInspectorGroup(plain.user, plain.inspector(), 'Links and heights')
    expect(
      within(plain.inspector()).queryByRole('radiogroup', { name: 'Laser module' }),
    ).not.toBeInTheDocument()
    plain.unmount()

    const t = await renderSetups(undefined, {
      laser: {
        name: 'IR',
        power: '2 W',
        wavelength: '1064',
        offset: { x: '-45', y: '0' },
        spotSize: '0.1',
      },
    })
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await openInspectorGroup(t.user, insp, 'Links and heights')
    const module = within(insp).getByRole('radiogroup', { name: 'Laser module' })
    expect(within(module).getByRole('radio', { name: 'Mounted' })).toBeChecked()
    expect(module).toHaveAccessibleDescription(/as 40 mm wide from its nozzle up/)
    await t.user.click(within(module).getByRole('radio', { name: 'Taken off' }))
    await waitFor(() => expect(t.plan().setups[0]!.moduleOff).toBe(true))
    expect(t.plan().setups[1]).not.toHaveProperty('moduleOff')
    await waitFor(() =>
      expect(module).toHaveAccessibleDescription(/stops before the laser works, to mount it again/),
    )
    await expectNoAxeViolations()
    await t.user.click(within(module).getByRole('radio', { name: 'Mounted' }))
    await waitFor(() => expect(t.plan().setups[0]).not.toHaveProperty('moduleOff'))
  })

  it('shows the Z headroom: what to enter, too little for a tool, or enough', async () => {
    const headroom = async (t: Awaited<ReturnType<typeof renderSetups>>) => {
      await t.user.click(t.setupRows()[0]!)
      const insp = t.inspector()
      await within(insp).findByRole('heading', { name: 'Setup' })
      expect(within(insp).getByText('Z headroom')).toBeInTheDocument()
      return insp
    }
    const plain = await headroom(await renderSetups())
    expect(within(plain).getByText('Not checked', { selector: 'dd span' })).toBeVisible()
    expect(
      within(plain).getByRole('button', { name: 'About Z headroom' }),
    ).toHaveAccessibleDescription(
      'Not checked: enter the spindle nose to table distance and the spoilboard thickness (0 if none) in the machine.',
    )
    await expectNoAxeViolations()
  })

  it('names the tool that hits the Z+ limit in the setup checks (DF68)', async () => {
    const t = await renderSetups(undefined, { noseToTable: '40', spoilboardThickness: '5' })
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    expect(await within(insp).findByText('Too little', { selector: 'dd span' })).toBeVisible()
    const checks = within(insp).getByRole('region', { name: 'Setup checks' })
    expect(
      within(checks).getAllByText(/would hit the Z\+ limit: lower the clearance height/).length,
    ).toBeGreaterThan(0)
    await expectNoAxeViolations()
  })

  it('says the Z headroom is enough on a machine with room (DF68)', async () => {
    const t = await renderSetups(undefined, { noseToTable: '120', spoilboardThickness: '5' })
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    expect(await within(insp).findByText('Enough', { selector: 'dd span' })).toBeVisible()
  })

  it('names the sides the tool reaches past, rounded up, once every toolpath is current', async () => {
    const t = await renderSetups()
    t.bridge.handle('plan.toolpath.get', () =>
      ok({
        toolpath,
        stale: false,
        overreach: { xMin: 4.2426, xMax: 4.2426, yMin: 0, yMax: 0 },
      }),
    )
    // a revision re-reads the toolpaths
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    const name = await within(insp).findByLabelText('Setup name', { selector: 'input' })
    await t.user.clear(name)
    await t.user.type(name, 'Datum{Enter}')
    expect(await within(insp).findByText('Left 4.3 mm, right 4.3 mm')).toBeVisible()
    t.bridge.handle('plan.toolpath.get', () =>
      ok({ toolpath, stale: false, overreach: { xMin: 0, xMax: 0, yMin: 0, yMax: 0 } }),
    )
    await t.user.clear(name)
    await t.user.type(name, 'Bottom{Enter}')
    expect(await within(insp).findByText('None', { selector: 'dd span' })).toBeVisible()
  })

  // DF64 L3: docs/modes/safe-links.md#where-it-runs
  it('draws the lowered links between operations as rapids once every toolpath is current', async () => {
    const t = await renderSetups()
    const top = t.plan().setups[1]!
    expect(top.operations.length).toBeGreaterThan(1)
    // the link into the second operation: up and across low instead of its approach from 5 mm
    const lowered = [
      {
        from: top.operations[0]!.id,
        into: top.operations[1]!.id,
        trim: 1,
        tail: [
          [10, 0, 2],
          [0, 0, 2],
        ],
        head: [],
        savedSeconds: 0.5,
      },
    ]
    t.bridge.handle('plan.warning.list', () =>
      ok({
        warnings: [],
        zRefs: [],
        links: [
          {
            setupId: top.id,
            links: { count: 1, low: 1, atClearance: 0, seconds: 0.1, savedSeconds: 0.5, lowered },
          },
        ],
      }),
    )
    await t.user.click(t.setupRows()[1]!)
    const insp = t.inspector()
    const name = await within(insp).findByLabelText('Setup name', { selector: 'input' })
    // a revision re-reads the plan
    await t.user.clear(name)
    await t.user.type(name, 'Datum{Enter}')
    const at = (i: number) => [...probe.scene!.lines!.positions.slice(6 * i + 3, 6 * i + 6)]
    await waitFor(() => expect(at(1)).toEqual([0, 0, 2]))
    const lines = probe.scene!.lines!
    expect([lines.kind[0], lines.kind[1]]).toEqual([SEGMENT.rapid, SEGMENT.rapid])
    expect(lines.segments).toBe(2 * top.operations.length - 1)
    // an outdated toolpath: drawn as generated (the links belong to the current ones)
    t.bridge.handle('plan.toolpath.get', () => ok({ toolpath, stale: true }))
    await t.user.clear(name)
    await t.user.type(name, 'Top{Enter}')
    await waitFor(() => expect(at(0)).toEqual([10, 0, -1]))
  })

  it('exports the window’s setup and previews only its toolpaths, placed by its WCS', async () => {
    // drill feeds entered, so the top setup has no errors (as Plan.test.tsx)
    const t = await renderSetups(async (s, planId) => {
      const plan = s.plan(planId)
      for (const op of plan.setups.flatMap((x) => x.operations))
        if (plan.snapshots.find((x) => x.id === op.tool)?.values['name'] === 'Drill 6')
          await s.run('plan.operation.update', {
            planId,
            planOperationId: op.id,
            passes: [
              {
                feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } },
              },
            ],
          })
    })
    const [bottom, top] = t.plan().setups
    const stock = planStockSize(t.s.d.doc, t.plan())!
    // the first setup by default: its one operation, through the bottom's frame
    await waitFor(() => expect(probe.scene?.lines?.segments).toBe(1))
    expect(probe.scene?.frame).toEqual(setupFrame('-z', 0, stock))

    // choosing Top previews and exports Top (and stays after the selection is cleared)
    await t.user.click(t.setupRows()[1]!)
    await t.user.click(t.setupRows()[1]!)
    await waitFor(() => expect(probe.scene?.lines?.segments).toBe(2 * top!.operations.length - 1))
    expect(probe.scene?.frame).toEqual(setupFrame('+z', 0, stock))
    t.bridge.setFileChoice({ export: '/out/Plan 1 Top.nc' })
    t.bridge.handle('plan.export', () =>
      ok({
        filePath: '/out/Plan 1 Top.nc',
        setupId: top!.id,
        lines: 120,
        stats: { estimatedSeconds: 60, toolChanges: 1 },
        warnings: [],
        softLimitChecked: false,
        regenerated: [],
      }),
    )
    const exportTop = within(t.nav()).getByRole('button', { name: 'Export Top gCode…' })
    await waitFor(() => expect(exportTop).toBeEnabled())
    await t.user.click(exportTop)
    const dialog = await screen.findByRole('dialog', { name: 'gCode exported' })
    expect(within(dialog).getByText('Setup Top (2 of 2)')).toBeInTheDocument()
    expect(t.bridge.exportDialogNames).toEqual(['bracket-s2']) // project slug + setup number (DF62)
    expect(t.callsOf('plan.export')).toEqual([
      { planId: t.planId, setupId: top!.id, target: '/out/Plan 1 Top.nc', confirm: true },
    ])
    expect(bottom).toBeDefined()

    // DF303: every setup from the dialog, one file each beside the chosen name
    t.bridge.setFileChoice({ export: '/out/bracket.nc' })
    t.bridge.handle('plan.export', (args) => {
      const a = args as { setupId: string; target: string }
      return ok({
        filePath: a.target,
        setupId: a.setupId,
        lines: a.setupId === top!.id ? 120 : 80,
        stats: { estimatedSeconds: 60, toolChanges: 1 },
        // DF702: the plan's changed stock comes with every setup's file
        warnings: [
          {
            code: 'plan.stockChanged',
            severity: 'warning',
            rule: 'stockSize',
            message: 'changed',
            params: {
              status: 'settledDesign',
              planLength: 100,
              planWidth: 60,
              planThickness: 18,
              designLength: 100,
              designWidth: 60,
              designThickness: 12,
            },
          },
        ],
        softLimitChecked: false,
        regenerated: [],
      })
    })
    // the Top file is already there: asked once, naming it; Cancel writes nothing
    t.bridge.setFileChoice({ existing: ['/out/bracket-s2.nc'] })
    await t.user.click(within(dialog).getByRole('button', { name: 'Export all 2 setups…' }))
    const ask = await screen.findByRole('alertdialog', { name: 'Replace 1 file?' })
    expect(within(ask).getByRole('list', { name: 'Files to replace' })).toHaveTextContent(
      'bracket-s2.nc',
    )
    await expectNoAxeViolations()
    await t.user.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(t.callsOf('plan.export')).toHaveLength(1)
    // again, Replace: every setup
    await t.user.click(within(dialog).getByRole('button', { name: 'Export all 2 setups…' }))
    await t.user.click(
      within(await screen.findByRole('alertdialog', { name: 'Replace 1 file?' })).getByRole(
        'button',
        { name: 'Replace' },
      ),
    )
    const all = await screen.findByRole('dialog', { name: 'gCode exported for every setup' })
    expect(t.bridge.exportDialogNames.at(-1)).toBe('bracket')
    expect(t.callsOf('plan.export').slice(1)).toEqual([
      { planId: t.planId, setupId: bottom!.id, target: '/out/bracket-s1.nc', confirm: true },
      { planId: t.planId, setupId: top!.id, target: '/out/bracket-s2.nc', confirm: true },
    ])
    const files = within(all).getByRole('list', { name: 'Exported files' })
    expect(files).toHaveTextContent('Setup Bottom (1 of 2) · bracket-s1.nc')
    expect(files).toHaveTextContent('Setup Top (2 of 2) · bracket-s2.nc')
    expect(files).toHaveTextContent('80 lines')
    // said once for the plan, with both sizes
    expect(within(all).getAllByText('Stock changed')).toHaveLength(1)
    expect(all).toHaveTextContent(
      'This plan cuts 100 × 60 × 18 mm; the stock in Design is now 100 × 60 × 12 mm. Rebuild the plan to take it.',
    )
    await expectNoAxeViolations()
  })
})

// DF78: docs/modes/alignment.md#plan-ui
describe('Setup work zero and alignment points', () => {
  it('moves the zero (negative too), adds a point, zeroes on it and resets to the corner', async () => {
    const t = await renderSetups()
    const top = t.plan().setups[1]!
    const stock = planStockSize(t.s.d.doc, t.plan())!
    await t.user.click(t.setupRows()[1]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Work zero' })
    // design review R11: the static hint is the group's (i), no note under Work zero Y
    expect(within(insp).getByRole('region', { name: 'Work zero' })).toHaveAccessibleDescription(
      /^From the front-left corner of the up face/,
    )
    // HL5: the field's own tip, not the group's hint again
    expect(
      within(insp).getByLabelText('Work zero Y', { selector: 'input' }),
    ).toHaveAccessibleDescription(/^Where Y0 of this setup’s program is/)
    expect(within(insp).getByRole('button', { name: 'Reset to corner' })).toBeDisabled()
    expect(
      within(insp).getByRole('button', { name: 'About Alignment points' }),
    ).toHaveAccessibleDescription(/^After zeroing/)

    // X −20: the zero lies left of the stock
    const x = within(insp).getByLabelText('Work zero X', { selector: 'input' })
    await t.user.clear(x)
    await t.user.type(x, '-20{Enter}')
    await waitFor(() => expect(t.plan().setups[1]!.zero).toEqual({ at: [-20, 0] }))
    expect(t.callsOf('plan.setup.update')).toContainEqual({
      planId: t.planId,
      setupId: top.id,
      zero: { at: ['-20', '0 mm'] },
    })
    await waitFor(() => expect(t.setupRows()[1]).toHaveTextContent('G54 X -20 mm Y 0 mm'))
    expect(within(insp).getByText('G54 X -20 mm Y 0 mm', { selector: 'dd span' })).toBeVisible()
    // the preview's frame has its origin at the zero
    await waitFor(() => expect(probe.scene?.frame).toEqual(setupFrame('+z', 0, stock, [-20, 0])))

    // add the top front-left corner from the menu: its WCS position is X 20 Y 0
    within(insp).getByRole('button', { name: 'Add an alignment point' }).focus()
    await t.user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Add an alignment point' })
    await t.user.click(within(menu).getByRole('menuitem', { name: /Top front-left corner/ }))
    await waitFor(() => expect(t.plan().setups[1]!.alignment).toHaveLength(1))
    const list = within(insp).getByRole('list', {
      name: 'Alignment points in the order the spindle visits them',
    })
    await waitFor(() =>
      expect(within(list).getByLabelText('Point 1 name', { selector: 'input' })).toHaveValue(
        'Top front-left corner',
      ),
    )
    await waitFor(() => expect(within(list).getByText(/X 20 mm\s+Y 0 mm/)).toBeInTheDocument())
    await waitFor(() =>
      expect(probe.scene?.alignment).toEqual([
        expect.objectContaining({ at: [20, 0], n: 1, error: false }),
      ]),
    )

    // zero on that point: the inspector names it; removing it is refused in the menu
    within(list).getByRole('button', { name: 'Actions for Top front-left corner' }).focus()
    await t.user.keyboard('{Enter}')
    const actions = await screen.findByRole('menu')
    await t.user.click(within(actions).getByRole('menuitem', { name: 'Zero on this point' }))
    await waitFor(() =>
      expect(t.plan().setups[1]!.zero).toEqual({ point: t.plan().setups[1]!.alignment![0]!.id }),
    )
    await waitFor(() =>
      expect(
        within(insp).getByText('G54 on Top front-left corner', { selector: 'dd span' }),
      ).toBeVisible(),
    )
    await expectNoAxeViolations()

    await t.user.click(within(insp).getByRole('button', { name: 'Reset to corner' }))
    await waitFor(() => expect(t.plan().setups[1]!.zero).toBeUndefined())
    await waitFor(() => expect(t.setupRows()[1]).toHaveTextContent('G54 front left'))
  })
})

// DF78 slice 2: docs/modes/alignment.md#implementation-slice-2
describe('Alignment aids and picking points', () => {
  it('adds marks for the next setup, edits and removes an aid, and picks a point in the viewport', async () => {
    const t = await renderSetups()
    const [first, second] = t.plan().setups
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('region', { name: 'Alignment aids' })
    await openInspectorGroup(t.user, insp, 'Alignment aids')
    expect(within(insp).getByText(`For ${second!.name}`)).toBeVisible()
    await t.user.click(within(insp).getByRole('button', { name: 'Add witness marks' }))
    await waitFor(() =>
      expect(t.callsOf('plan.aid.set')).toContainEqual({
        planId: t.planId,
        setupId: first!.id,
        place: 'marks',
        forSetupId: second!.id,
      }),
    )
    await waitFor(() => expect(t.plan().setups[1]!.alignment).toHaveLength(2))
    // the aid rows: their own name and the aid edge
    const aidRows = () =>
      within(t.opsOf(first!.name))
        .getAllByRole('listitem')
        .filter((r) => r.hasAttribute('data-aid'))
    await waitFor(() => expect(aidRows()).toHaveLength(2))
    expect(aidRows()[0]).toHaveTextContent('Witness mark 1')
    expect(aidRows()[0]).toHaveAttribute('data-aid', 'witnessMark')

    // its inspector: rename, then remove
    const id = t.plan().setups[0]!.operations.find((o) => o.aid?.name === 'Witness mark 1')!.id
    await t.user.click(within(aidRows()[0]!).getAllByRole('button')[0]!)
    const aidInsp = await within(t.inspector()).findByRole('region', { name: 'Alignment aid' })
    const name = within(aidInsp).getByLabelText('Name', { selector: 'input' })
    await t.user.clear(name)
    await t.user.type(name, 'Front mark{Enter}')
    await waitFor(() =>
      expect(t.plan().setups[0]!.operations.find((o) => o.id === id)?.aid?.name).toBe('Front mark'),
    )
    await expectNoAxeViolations()
    await t.user.click(within(aidInsp).getByRole('button', { name: 'Remove aid' }))
    await waitFor(() => expect(t.plan().setups[0]!.operations.some((o) => o.id === id)).toBe(false))

    // picking in the second setup: targets in the scene, a click adds the point, Esc ends it
    await t.user.click(t.setupRows()[1]!)
    const pick = await within(t.inspector()).findByRole('button', { name: 'Pick in viewport' })
    await t.user.click(pick)
    await waitFor(() => expect(probe.scene?.alignmentTargets?.length ?? 0).toBeGreaterThan(0))
    const corner = probe.scene!.alignmentTargets!.find((x) => x.label.includes('front-left'))!
    expect(corner.label).toMatch(/^Add Top front-left corner \(X 0 mm\s+Y 0 mm\)$/)
    const before = t.plan().setups[1]!.alignment!.length
    corner.onPick()
    await waitFor(() => expect(t.plan().setups[1]!.alignment).toHaveLength(before + 1))
    expect(within(t.inspector()).getByRole('button', { name: 'Done picking' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(probe.scene?.alignmentTargets).toBeUndefined())
    // DF580: that Escape ended the pick only; the setup stays selected
    expect(within(t.inspector()).getByRole('heading', { name: 'Setup' })).toBeInTheDocument()
  })
})

// Q106 (assumed): docs/modes/alignment.md#implementation-follow-ups-q106q108
describe('Registration holes on the flip axis', () => {
  it('says the holes go on the flip axis and draws it dashed in both setups, in their WCS', async () => {
    const t = await renderSetups()
    const [first, second] = t.plan().setups
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('region', { name: 'Alignment aids' })
    await openInspectorGroup(t.user, insp, 'Alignment aids')
    expect(
      within(insp).getByText(new RegExp(`go on the flip axis to ${second!.name}`)),
    ).toBeInTheDocument()
    await t.user.click(within(insp).getByRole('button', { name: 'Add registration holes' }))
    await waitFor(() => expect(t.plan().setups[1]!.alignment).toHaveLength(2))
    await waitFor(() => expect(probe.scene?.flipAxes).toHaveLength(1))
    expect(probe.scene!.flipAxes![0]).toMatchObject({
      key: second!.id,
      label: `Flip axis with ${second!.name}`,
    })
    const axis = probe.scene!.flipAxes![0]!
    // both holes on it (the first setup's zero is at its corner: WCS = setup frame)
    const holes = t
      .plan()
      .setups[0]!.operations.flatMap((o) =>
        o.aid?.kind === 'registrationHole' ? [o.aid.center] : [],
      )
    const onLine = (p: readonly number[]) =>
      Math.abs(
        (p[0]! - axis.from[0]) * (axis.to[1] - axis.from[1]) -
          (p[1]! - axis.from[1]) * (axis.to[0] - axis.from[0]),
      ) < 1e-6
    expect(holes).toHaveLength(2)
    expect(holes.every(onLine)).toBe(true)
    await expectNoAxeViolations()
    // the later setup: the same line, shifted by its moved zero
    await t.user.click(t.setupRows()[1]!)
    await waitFor(() => expect(probe.scene?.flipAxes?.[0]?.key).toBe(first!.id))
    const before = probe.scene!.flipAxes![0]!
    const x = within(t.inspector()).getByLabelText('Work zero X', { selector: 'input' })
    await t.user.clear(x)
    await t.user.type(x, '10{Enter}')
    await waitFor(() =>
      expect(probe.scene?.flipAxes?.[0]?.from).toEqual([before.from[0] - 10, before.from[1]]),
    )
  })
})

// DF1606: docs/modes/alignment.md#holes-clear-of-the-cuts-df812
describe('Registration holes without a clear place', () => {
  it('says why under the buttons, until an attempt works', async () => {
    const t = await renderSetups(async (s, planId) => {
      // the outline fills the stock: no waste for a hole
      await s.run('design.profile.update', {
        partId: s.partId,
        operationId: s.part().operations.find((o) => o.kind === 'profile')!.id,
        shape: { kind: 'rectangle', center: ['50', '30'], length: '96', width: '56' },
      })
      await s.run('project.apply', {})
      await s.run('plan.rebuild', { planId })
    })
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    const aids = await within(insp).findByRole('region', { name: 'Alignment aids' })
    await openInspectorGroup(t.user, insp, 'Alignment aids')
    await t.user.click(within(insp).getByRole('button', { name: 'Add registration holes' }))
    const alert = await within(aids).findByRole('alert')
    expect(alert).toHaveTextContent('No clear place for the holes')
    expect(alert).toHaveTextContent(/keeps two Ø[\d.]+ mm registration holes clear/)
    await expectNoAxeViolations()
    await t.user.click(within(insp).getByRole('button', { name: 'Add witness marks' }))
    await waitFor(() => expect(within(aids).queryByRole('alert')).toBeNull())
  })
})

// DF83: docs/modes/alignment.md#implementation-df83
describe('Aid parameters (DF83)', () => {
  const vbit = {
    name: 'V-bit 90',
    type: 'chamferMill' as const,
    diameter: len('6'),
    angle: deg('90'),
    fluteLength: len('8'),
    overallLength: len('50'),
    fluteCount: num('2'),
    toolMaterial: 'carbide' as const,
    presets: [],
  }
  const withVBit = async (s: PlanSetup) => {
    await s.run('library.tool.add', { values: libraryInput(vbit) })
  }

  it('the helpers take edges, holes at corners and an inset', async () => {
    const t = await renderSetups(withVBit)
    const [first, second] = t.plan().setups
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('region', { name: 'Alignment aids' })
    await openInspectorGroup(t.user, insp, 'Alignment aids')
    await t.user.click(within(insp).getByRole('radio', { name: 'Left and right' }))
    await t.user.click(within(insp).getByRole('radio', { name: 'At corners' }))
    const inset = within(insp).getByLabelText('Inset', { selector: 'input' })
    await t.user.type(inset, '5{Enter}')
    await t.user.click(within(insp).getByRole('button', { name: 'Add witness marks' }))
    await waitFor(() =>
      expect(t.callsOf('plan.aid.set')).toContainEqual({
        planId: t.planId,
        setupId: first!.id,
        place: 'marks',
        forSetupId: second!.id,
        edges: 'leftRight',
        inset: '5',
      }),
    )
    await t.user.click(within(insp).getByRole('button', { name: 'Add registration holes' }))
    await waitFor(() =>
      expect(t.callsOf('plan.aid.set')).toContainEqual({
        planId: t.planId,
        setupId: first!.id,
        place: 'holes',
        forSetupId: second!.id,
        holesAt: 'corners',
        inset: '5',
      }),
    )
    await waitFor(() => expect(t.plan().setups[1]!.alignment).toHaveLength(4))
    await expectNoAxeViolations()
  })

  it("edits a mark's depth and line length and a hole's depth, with tool, strategy and feeds", async () => {
    const t = await renderSetups(withVBit)
    const first = t.plan().setups[0]!
    await t.s.run('plan.aid.set', {
      planId: t.planId,
      setupId: first.id,
      aid: { kind: 'witnessMark', from: ['10', '4'], to: ['10', '-2'] },
    })
    await t.s.run('plan.aid.set', {
      planId: t.planId,
      setupId: first.id,
      aid: { kind: 'registrationHole', center: ['8', '8'], diameter: '6', spoilboardDepth: '5' },
    })
    const ops = () => t.plan().setups[0]!.operations
    const mark = ops().find((o) => o.aid?.kind === 'witnessMark')!.id
    const hole = ops().find((o) => o.aid?.kind === 'registrationHole')!.id
    const aidRows = () =>
      within(t.opsOf(first.name))
        .getAllByRole('listitem')
        .filter((r) => r.hasAttribute('data-aid'))
    await waitFor(() => expect(aidRows()).toHaveLength(2))

    // the mark: depth by the 90° V-bit sets the width; the length moves the end
    await t.user.click(
      within(aidRows().find((r) => r.textContent?.includes('Witness'))!).getAllByRole('button')[0]!,
    )
    const markInsp = await within(t.inspector()).findByRole('region', { name: 'Alignment aid' })
    expect(within(markInsp).getByText(/With the 90° V-bit/)).toBeInTheDocument()
    const depth = within(markInsp).getByLabelText('Mark depth', { selector: 'input' })
    await t.user.clear(depth)
    await t.user.type(depth, '1{Enter}')
    await waitFor(() =>
      expect(ops().find((o) => o.id === mark)?.aid).toMatchObject({ markDiameter: 2 }),
    )
    const length = within(markInsp).getByLabelText('Line length', { selector: 'input' })
    await t.user.clear(length)
    await t.user.type(length, '8{Enter}')
    await waitFor(() =>
      expect(ops().find((o) => o.id === mark)?.aid).toMatchObject({ to: [10, -4] }),
    )
    // its cut is fixed: its pass has no params (Plan dock, v0.7 PW5)
    const markPasses = await openDockTab('Passes')
    const markParams = markPasses.querySelector<HTMLElement>('[data-pass-params]')!
    expect(within(markParams).getByText('No parameters')).toBeInTheDocument()
    await expectNoAxeViolations()

    // the hole: depth into the spoilboard, and the drilling's tool, strategy and feeds groups
    await t.user.click(
      within(aidRows().find((r) => r.textContent?.includes('Registration'))!).getAllByRole(
        'button',
      )[0]!,
    )
    const holeInsp = await within(t.inspector()).findByRole('region', { name: 'Alignment aid' })
    const sb = within(holeInsp).getByLabelText('Into the spoilboard', { selector: 'input' })
    await t.user.clear(sb)
    await t.user.type(sb, '3{Enter}')
    await waitFor(() =>
      expect(ops().find((o) => o.id === hole)?.aid).toMatchObject({ spoilboardDepth: 3 }),
    )
    expect(within(t.inspector()).getByRole('region', { name: 'Tool' })).toBeInTheDocument()
    // its pass params and feeds in the Plan dock (v0.7 PW5)
    const holePasses = await openDockTab('Passes')
    await waitFor(() => expect(within(holePasses).getAllByRole('region').length).toBeGreaterThan(0))
    const holeFeeds = await openDockTab('Feeds')
    expect(within(holeFeeds).getByRole('region', { name: 'Feeds and speeds' })).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('drags a hole in the viewport: it snaps onto the flip axis and commits on release', async () => {
    const t = await renderSetups(withVBit)
    const first = t.plan().setups[0]!
    await t.user.click(t.setupRows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('region', { name: 'Alignment aids' })
    await openInspectorGroup(t.user, insp, 'Alignment aids')
    await t.user.click(within(insp).getByRole('button', { name: 'Add registration holes' }))
    await waitFor(() => expect(probe.scene?.aids?.handles).toHaveLength(2))
    await waitFor(() => expect(probe.scene?.flipAxes).toHaveLength(1))
    const axis = probe.scene!.flipAxes![0]!
    const h = probe.scene!.aids!.handles[0]!
    expect(h.kind).toBe('hole')
    expect(probe.scene!.aids!.draggable).toBe(true)
    // 1 mm off the axis (perpendicular): snaps back onto it
    const dx = axis.to[0] - axis.from[0]
    const dy = axis.to[1] - axis.from[1]
    const l = Math.hypot(dx, dy)
    const along: [number, number] = [h.at[0] + (dx / l) * 4, h.at[1] + (dy / l) * 4]
    const off: [number, number] = [along[0] - (dy / l) * 1, along[1] + (dx / l) * 1]
    act(() => probe.scene!.aids!.onDrag('start', h.id, h.at))
    act(() => probe.scene!.aids!.onDrag('move', h.id, off))
    await waitFor(() => expect(probe.scene!.aids!.handles[0]!.caption).toMatch(/on the flip axis/))
    act(() => probe.scene!.aids!.onDrag('end', h.id, off))
    await waitFor(() => {
      const c = t.plan().setups[0]!.operations.find((o) => o.id === h.id)?.aid
      expect(c?.kind === 'registrationHole' ? c.center : undefined).toEqual([
        expect.closeTo(along[0], 3),
        expect.closeTo(along[1], 3),
      ])
    })
    // still on the axis: no offAxis finding; a click selects it
    act(() => probe.scene!.aids!.onSelect(h.id))
    await within(t.inspector()).findByRole('region', { name: 'Alignment aid' })
    expect(first.id).toBeDefined()
  })
})

describe('Long names in the sidebar (DF103)', () => {
  it('ends a long setup name in the export button with "…", the whole label as its title', async () => {
    const long = 'Bottom of the enclosure lid with the long gCode file name'
    const t = await renderSetups(async (s, planId) => {
      const bottom = s.plan(planId).setups[0]!
      await s.run('plan.setup.update', { planId, setupId: bottom.id, name: long })
    })
    const button = within(t.nav()).getByRole('button', { name: `Export ${long} gCode…` })
    // the label is its own box, so it can end in an ellipsis inside the button; while clipped it
    // shows in full in the shared Tooltip (TruncatedText, HLQ8), never a native title
    const label = button.querySelector<HTMLElement>('[data-truncated-text]')!
    expect(label).toHaveTextContent(`Export ${long} gCode…`)
    expect(label).not.toHaveAttribute('title')
    expect(button).not.toHaveAttribute('title')
    const css = 'src/renderer/src/modes/plan/Plan.module.css'
    expect(cssRule(css, `.${label.className}`)).toMatchObject({
      overflow: 'hidden',
      'text-overflow': 'ellipsis',
      'min-width': '0',
    })
    // one column as wide as the panel: the navigator, its sections and the toolpath actions
    for (const rule of ['.navigator, .inspector', '.section', '.actions'])
      expect(cssRule(css, rule)).toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
    expect(
      cssRule('src/renderer/src/modes/run/Run.module.css', '.section')['grid-template-columns'],
    ).toBe('minmax(0, 1fr)')
  })
})
