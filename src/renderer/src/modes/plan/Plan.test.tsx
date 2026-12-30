// @module-tag heavy
// Plan mode against the fake bridge bound to a real project runtime (core plan fixture: the test
// part, four library tools and a machine): create a plan, the operation list in machining order,
// the tool picker, feeds and speeds with their source, auto mode and locks, stale notices with
// rebuild, read-only statuses, toolpath generation and the export (job, toolpaths and the export
// itself are scripted: the fixture runtime has no toolpath cache or file port). The viewport
// canvas is stubbed. Doc: docs/conventions/ui.md#plan-mode-task-37, #testing
import { NO_CLASS_STATS } from '../../../../core/toolpath/stats'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { testStock } from '../../../../core/design/design.fixture'
import {
  drillingsWithoutFeeds,
  cutPassArgs,
  flatPassArgs,
  planSetup,
  type PlanSetup,
} from '../../../../core/plan/plan.fixture'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge, type FakeBridge } from '../../test/bridge'
import { openDockTab, planDock, typeInDock } from '../../test/inspector'
import { untipped } from '../../test/help-coverage'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { flatOperation } from '../../../../core/plan/passes/persisted'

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

async function renderPlan(
  opts: {
    plan?: boolean
    setup?: (s: PlanSetup) => Promise<void>
    /** Scripts the bridge and the shell before the first render (DF45: machines, settings). */
    before?: (s: PlanSetup, bridge: FakeBridge, shell: ReturnType<typeof createShell>) => void
    /** Leave the inspector closed (and the focus where the app put it). */
    inspector?: false
  } = {},
) {
  const s = await planSetup()
  if (opts.plan !== false) await s.create({ machineLibraryItemId: s.machineId })
  await opts.setup?.(s)
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  opts.before?.(s, bridge, shell)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  // test windows are narrow: the inspector is an overlay, opened by its toggle
  if (opts.inspector !== false)
    await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  // plan mode without a plan: the Plan start card over the view (DF29)
  const start = () => screen.getByRole('dialog', { name: 'Plan the part' })
  const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
  // PW4: plan.operation.update sends `passes`; read back flat (flatPassArgs)
  const callsOf = (name: string) =>
    bridge.calls
      .filter((c) => c.name === name)
      .map((c) => (name === 'plan.operation.update' ? flatPassArgs(c.args) : c.args))
  const rawCallsOf = (name: string) =>
    bridge.calls.filter((c) => c.name === name).map((c) => c.args)
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  const planId = () => Object.keys(s.d.doc.plans)[0]!
  return { ...r, s, bridge, nav, start, inspector, callsOf, rawCallsOf, rows, planId }
}

// multi-step user flows through the whole mode (~2 s each alone, more under a parallel `npm test`,
// docs/conventions/testing.md#commands)
/** Facing 1 without the floor pass a metal facing starts with (DF988): one feeds group. */
async function clearingOnly(t: Awaited<ReturnType<typeof renderPlan>>): Promise<void> {
  const op = t.s.plan(t.planId()).setups[0]!.operations[0]!
  await act(() =>
    t.s.run('plan.operation.update', {
      planId: t.planId(),
      planOperationId: op.id,
      passes: [{ type: 'floor', remove: true }],
    }),
  )
}

describe('Plan mode', () => {
  it('creates a plan of the part with the machine and lists its operations in machining order', async () => {
    const t = await renderPlan({ plan: false })
    // DF29: "Plan the part" is a non-modal card over the view, the action in its footer
    const card = await screen.findByRole('dialog', { name: 'Plan the part' })
    expect(card).toHaveAttribute('aria-modal', 'false')
    expect(card).toHaveAccessibleDescription(/A plan turns the part into toolpaths/)
    // RL10: the label on screen, its sentence behind the (i)
    expect(within(t.nav()).getByText('No plan yet')).toBeVisible()
    expect(within(t.nav()).getByText(/^Create the plan in the view/)).not.toBeVisible()
    expect(within(t.nav()).queryByRole('button', { name: 'Create plan' })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(card).getByRole('button', { name: 'Create plan' }))
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    expect(screen.queryByRole('dialog', { name: 'Plan the part' })).toBeNull()
    expect(t.callsOf('plan.create')).toEqual([
      { partId: t.s.partId, machineLibraryItemId: t.s.machineId },
    ])
    // facing, drillings, pocket, profile (default order); tools named on the rows
    const names = [...t.rows()].map((b) => b.textContent ?? '')
    expect(names[0]).toMatch(/^Facing 1Flat 6/)
    expect(names.at(-1)).toMatch(/^Profile 1/)
    expect(within(t.nav()).getByRole('combobox', { name: 'Machine' })).toHaveTextContent('Shapeoko')
    expect(within(t.nav()).getByRole('combobox', { name: 'Plan status' })).toHaveTextContent(
      'Draft',
    )
    await expectNoAxeViolations()
  })

  it('DF310: an empty tool library offers the starter tools; the plan then picks them', async () => {
    const t = await renderPlan({
      plan: false,
      setup: async (s) => {
        for (const id of Object.values(s.tools)) {
          const { revision } = s.query('library.tool.get', { id }) as { revision: number }
          await s.run('library.tool.remove', { id, revision, confirm: true })
        }
        await s.create({ machineLibraryItemId: s.machineId })
      },
    })
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    const add = await within(t.nav()).findByRole('button', { name: 'Add starter tools' })
    // the label on screen, its sentence behind the (i)
    expect(within(t.nav()).getByText('No tools')).toBeVisible()
    expect(untipped(t.nav()).missing).toEqual([])
    await expectNoAxeViolations()
    // (the plan picking them on the rebuild: core starter-tools.test.ts)
    await t.user.click(add)
    await waitFor(() => expect(t.callsOf('plan.rebuild')).toHaveLength(1))
    expect(t.callsOf('library.tool.add')).toHaveLength(4)
    await waitFor(() =>
      expect(within(t.nav()).queryByRole('button', { name: 'Add starter tools' })).toBeNull(),
    )
  })

  // DF657 (QoL 2026-12-12 Q2): the card takes the focus; Enter creates; Escape → mode switcher
  it('focuses Create plan when the card shows; Escape gives the focus to the mode switcher', async () => {
    const t = await renderPlan({ plan: false, inspector: false })
    const card = await screen.findByRole('dialog', { name: 'Plan the part' })
    const create = within(card).getByRole('button', { name: 'Create plan' })
    await waitFor(() => expect(create).toHaveFocus())
    await t.user.keyboard('{Escape}')
    expect(screen.getByRole('radio', { name: 'Plan' })).toHaveFocus()
    create.focus()
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
  })

  it('chooses the machine in the Plan start card: none, several, the last used (DF45)', async () => {
    // an empty machine library: no select, "Create plan" disabled with the reason, New machine…
    let machines: { id: string; name: string }[] = []
    const t = await renderPlan({
      plan: false,
      before: (_s, bridge) => bridge.handle('library.machine.list', () => ok({ items: machines })),
    })
    const card = await screen.findByRole('dialog', { name: 'Plan the part' })
    const create = within(card).getByRole('button', { name: 'Create plan' })
    await waitFor(() => expect(create).toHaveAccessibleDescription(/machine library is empty/))
    expect(create).toBeDisabled()
    expect(within(card).queryByRole('combobox', { name: 'Machine' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'New machine…' })).toBeVisible()
    await expectNoAxeViolations()
    t.unmount()

    // several machines, none remembered: "Choose a machine", disabled with why until chosen
    machines = [
      { id: 'router', name: 'Router' },
      { id: 'mill', name: 'Mill' },
    ]
    const u = await renderPlan({
      plan: false,
      before: (s, bridge) => {
        machines = [{ id: s.machineId, name: 'Shapeoko' }, ...machines]
        bridge.handle('library.machine.list', () => ok({ items: machines }))
      },
    })
    const card2 = await screen.findByRole('dialog', { name: 'Plan the part' })
    const select = await within(card2).findByRole('combobox', { name: 'Machine' })
    expect(select).toHaveTextContent('Choose a machine')
    const create2 = within(card2).getByRole('button', { name: 'Create plan' })
    expect(create2).toBeDisabled()
    expect(create2).toHaveAccessibleDescription('Choose the machine to plan for.')
    await expectNoAxeViolations()
    await u.user.click(select)
    // the first option is highlighted on open; Enter picks it (Radix can swallow the first
    // pointerup after an opening click in jsdom)
    expect(await screen.findByRole('option', { name: 'Shapeoko' })).toHaveAttribute(
      'data-highlighted',
    )
    await u.user.keyboard('{Enter}')
    await waitFor(() => expect(create2).toBeEnabled())
    await u.user.click(create2)
    await waitFor(() => expect(u.rows().length).toBeGreaterThan(0))
    expect(u.callsOf('plan.create')).toEqual([
      { partId: u.s.partId, machineLibraryItemId: u.s.machineId },
    ])
    expect(u.bridge.settingsPatches).toContainEqual({ lastMachine: u.s.machineId })
    u.unmount()

    // the last machine used is preselected
    await renderPlan({
      plan: false,
      before: (s, bridge, shell) => {
        machines = [
          { id: s.machineId, name: 'Shapeoko' },
          { id: 'router', name: 'Router' },
        ]
        bridge.handle('library.machine.list', () => ok({ items: machines }))
        shell.settings.setState({
          settings: { ...shell.settings.getState().settings, lastMachine: 'router' },
        })
      },
    })
    const card3 = await screen.findByRole('dialog', { name: 'Plan the part' })
    expect(await within(card3).findByRole('combobox', { name: 'Machine' })).toHaveTextContent(
      'Router',
    )
    expect(within(card3).getByRole('button', { name: 'Create plan' })).toBeEnabled()
  })

  it('HL5: every Feeds, Tool and navigator control has its help tip; chip load has one; More › opens its article', async () => {
    const t = await renderPlan()
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    await t.user.click(t.rows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Facing 1' })
    await openDockTab('Feeds')
    const feeds = await within(insp).findByRole('region', { name: 'Feeds and speeds' })
    await within(feeds).findByLabelText('Feed rate', { selector: 'input' })
    for (const scope of [feeds, insp, t.nav()]) {
      // the plan list's and the pass list's enable boxes are named by their row (a tooltip, not
      // a field)
      const r = untipped(
        scope,
        (el) =>
          el.closest('[aria-label="Plan operations in machining order"]') !== null ||
          el.closest('[aria-label="Passes of the operation"]') !== null,
      )
      expect(r.missing).toEqual([])
    }
    expect(untipped(feeds).checked).toBeGreaterThanOrEqual(5)
    // the chip load read-out's (i): what it is, with More › to its heading
    expect(
      within(feeds).getByRole('button', { name: 'About chip load' }),
    ).toHaveAccessibleDescription(/per tooth/)
    const field = within(feeds)
      .getByLabelText('Spindle speed', { selector: 'input' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'feeds-and-speeds#spindle-speed')
    await t.user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent(/rpm/)
    await expectNoAxeViolations()
    await t.user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(t.bridge.helpOpens.at(-1)).toBe('feeds-and-speeds#spindle-speed')
  })

  it('shows feeds and speeds with their source; a preset has no locks, an entered value resets', async () => {
    const t = await renderPlan()
    const first = () =>
      flatOperation(t.s.plan(t.planId()), t.s.plan(t.planId()).setups[0]!.operations[0]!)
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    await t.user.click(t.rows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Facing 1' })
    await clearingOnly(t)
    // v0.7 PW5: feeds and speeds are on the Plan dock's Feeds tab
    const feeds = await openDockTab('Feeds')
    const feed = await within(feeds).findByLabelText('Feed rate', { selector: 'input' })
    expect(feed).toHaveValue('800 mm/min')
    // provenance is a tag on the title row, its sentence the field's description (DF105)
    expect(feed).toHaveAccessibleDescription(/From preset “Alu finish”\./)
    // the tool picker offers the ranked suggestions and names why
    expect(within(insp).getByRole('combobox', { name: 'Tool' })).toHaveTextContent('Flat 6')
    expect(within(insp).getByRole('list', { name: 'Why this tool' })).toBeInTheDocument()
    // a preset means fixed values: no locks (stickout has none either)
    expect(within(feeds).queryByRole('button', { name: /^Lock / })).toBeNull()

    await t.user.clear(feed)
    await typeInDock(t.user, feed, '600{Enter}')
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toContainEqual(
        expect.objectContaining({ overrides: { feedRate: '600' } }),
      ),
    )
    // the inspector writes through the operation's cutting pass
    expect(t.rawCallsOf('plan.operation.update')).toContainEqual(
      expect.objectContaining({
        passes: [expect.objectContaining({ feeds: { overrides: { feedRate: '600' } } })],
      }),
    )
    await within(feeds).findByText('Entered')
    // the entry reads in its unit, formatted as the preset's values ("600" → "600 mm/min")
    fireEvent.blur(feed)
    await waitFor(() => expect(feed).toHaveValue('600 mm/min'))
    const op = flatOperation(t.s.plan(t.planId()), t.s.plan(t.planId()).setups[0]!.operations[0]!)
    expect(op.overrides.feedRate?.source).toBe('600')
    await t.user.click(within(feeds).getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(first().overrides.feedRate).toBeUndefined())
    await expectNoAxeViolations()
  })

  it('auto mode: the preset control switches to the calculator; locks pin, follow and unlock to entered', async () => {
    const t = await renderPlan()
    const first = () =>
      flatOperation(t.s.plan(t.planId()), t.s.plan(t.planId()).setups[0]!.operations[0]!)
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    await t.user.click(t.rows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Facing 1' })
    await clearingOnly(t)
    // v0.7 PW5: the cutting preset is on the Plan dock's Presets tab
    const presets = await openDockTab('Presets')
    // (opened from the keyboard: jsdom's 0 × 0 layout gives a click there to the shell's splitter)
    within(presets).getByRole('combobox', { name: 'Tool preset' }).focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('option', { name: 'Auto (calculator)' }))
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toContainEqual(
        expect.objectContaining({ auto: true }),
      ),
    )
    const feeds = await openDockTab('Feeds')
    const spindleLock = await within(feeds).findByRole('button', { name: 'Lock Spindle speed' })
    expect(spindleLock).toHaveAttribute('aria-pressed', 'false')
    // facing: speed, feed, stepdown and stepover can be locked; plunge rate can't
    for (const name of ['Lock Feed rate', 'Lock Stepdown', 'Lock Stepover'])
      expect(within(feeds).getByRole('button', { name })).toBeInTheDocument()
    expect(within(feeds).queryByRole('button', { name: 'Lock Plunge rate' })).toBeNull()
    expect(
      within(feeds).getByLabelText('Feed rate', { selector: 'input' }),
    ).toHaveAccessibleDescription(/Recommended by the calculator\./)

    // locking pins the shown value
    await t.user.click(spindleLock)
    await waitFor(() =>
      expect(t.callsOf('plan.operation.update')).toContainEqual(
        expect.objectContaining({ locks: { spindleSpeed: true } }),
      ),
    )
    await waitFor(() =>
      expect(within(feeds).getByRole('button', { name: 'Lock Spindle speed' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    await within(feeds).findByText('Locked')
    expect(within(feeds).getByText(/Locked: the other values follow it\./)).not.toBeVisible()
    expect(first().locked).toEqual(['spindleSpeed'])

    // unlocking keeps the value as entered, with the way back to the recommendation
    await t.user.click(within(feeds).getByRole('button', { name: 'Lock Spindle speed' }))
    await within(feeds).findByText(/^Entered · recommended \d+ rpm$/)
    await t.user.click(within(feeds).getByRole('button', { name: /^Use \d+ rpm$/ }))
    await waitFor(() => expect(first().overrides.spindleSpeed).toBeUndefined())

    // a value above the machine's spindle: the lock is disabled with the reason shown
    const speed = within(feeds).getByLabelText('Spindle speed', { selector: 'input' })
    await t.user.clear(speed)
    await typeInDock(t.user, speed, '40000{Enter}')
    const reason = "40000 rpm is above this machine's 30000 rpm."
    await within(feeds).findByText(reason)
    const disabled = within(feeds).getByRole('button', { name: 'Lock Spindle speed' })
    expect(disabled).toHaveAttribute('aria-disabled', 'true')
    expect(disabled).toHaveAccessibleDescription(reason)
    await expectNoAxeViolations()
  })

  it('assigns a tool from the picker; a tool without cutting data shows errors until overridden', async () => {
    let unknown = ''
    const t = await renderPlan({
      setup: async (s) => {
        const planId = Object.keys(s.d.doc.plans)[0]!
        const [op] = await drillingsWithoutFeeds(s, planId)
        const plan = s.plan(planId)
        const tool = plan.setups[0]!.operations.find((o) => o.id === op)!.tool
        unknown = plan.snapshots.find((x) => x.id === tool)!.libraryItemId ?? ''
      },
    })
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    const drillRow = [...t.rows()].find((b) => /^Drilling 1/.test(b.textContent ?? ''))!
    await t.user.click(drillRow)
    const insp = t.inspector()
    const assign = async (option: RegExp, id: string) => {
      await t.user.click(await within(insp).findByRole('combobox', { name: 'Tool' }))
      await t.user.click(await screen.findByRole('option', { name: option }))
      await waitFor(() =>
        expect(t.callsOf('plan.tool.assign')).toContainEqual(
          expect.objectContaining({ toolLibraryItemId: id }),
        ),
      )
    }
    // helical boring with the 4 mm end mill, then back to the one of unknown material
    await assign(/^Flat 4(?! unknown)/, t.s.tools.flat4)
    await waitFor(() =>
      expect(within(insp).getByRole('combobox', { name: 'Tool' })).toHaveTextContent(
        /^Flat 4(?! unknown)/,
      ),
    )
    await assign(/^Flat 4 unknown/, unknown)
    // no preset and no calculator data: the fields say so (Plan dock, PW5); Generate skips it (DF305)
    const feeds = await openDockTab('Feeds')
    await within(feeds).findAllByText(/No value: enter one/)
    expect(within(feeds).queryByRole('button', { name: /^Lock / })).toBeNull()
    // auto mode is unavailable, with the reason
    const presets = await openDockTab('Presets')
    await within(presets).findByText('Auto (calculator) unavailable')
    await within(presets).findByText(
      /^Auto \(calculator\) is unavailable\. No feeds-and-speeds data/,
    )
    expect(within(t.nav()).getByRole('button', { name: 'Generate toolpaths' })).toBeEnabled()
    expect(within(t.nav()).getByText(/^Skips \d+ with errors$/)).toBeVisible()
    await openDockTab('Feeds')
    for (const [label, value] of [
      ['Spindle speed', '3000'],
      ['Feed rate', '150'],
      ['Plunge rate', '150'],
    ] as const) {
      const input = within(feeds).getByLabelText(label, { selector: 'input' })
      await typeInDock(t.user, input, `${value}{Enter}`)
      await waitFor(() =>
        expect(t.callsOf('plan.operation.update')).toContainEqual(
          expect.objectContaining({
            overrides: {
              [label === 'Spindle speed'
                ? 'spindleSpeed'
                : label === 'Feed rate'
                  ? 'feedRate'
                  : 'plungeRate']: value,
            },
          }),
        ),
      )
    }
  })

  it('S5: a finding about a field reveals it – the inspector’s feeds field from Checks and from the plan list', async () => {
    const t = await renderPlan({
      setup: async (s) => {
        await drillingsWithoutFeeds(s, Object.keys(s.d.doc.plans)[0]!)
      },
    })
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    const insp = t.inspector()
    // no selection: the plan's checks; the drill's missing spindle speed names its operation
    // (DF654: one card with the two-hole drilling's same finding: its subject lists them)
    const subject = await within(insp).findAllByRole('button', { name: /^Drilling 1, / })
    await t.user.click(subject[0]!)
    await t.user.click(within(insp).getByRole('button', { name: 'Drilling 1' }))
    await within(insp).findByRole('heading', { name: /^Drilling 1/ })
    // the field it is about is shown: focused (DF893 PR8: the feeds group is always open in the
    // inspector, its fields carry their own findings; no tab dot)
    await waitFor(() =>
      expect(document.activeElement).toHaveAccessibleName(
        /^(Spindle speed|Feed rate|Plunge rate)$/,
      ),
    )

    // from the operation's own Checks: focus elsewhere, the finding's field name reveals it again
    ;(document.activeElement as HTMLElement | null)?.blur()
    const checks = within(insp).getByRole('region', { name: 'Checks' })
    await t.user.click(within(checks).getAllByRole('button', { name: 'Spindle speed' })[0]!)
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(planDock()).getByLabelText('Spindle speed', { selector: 'input' }),
      ),
    )
  })

  it('DF653: one machine limit on several operations: "All N" in an operation’s Checks fixes them all as one gesture', async () => {
    let fast: string[] = []
    const t = await renderPlan({
      setup: async (s) => {
        const planId = Object.keys(s.d.doc.plans)[0]!
        const plan = s.d.doc.plans[planId]!
        const ops = plan.setups[0]!.operations.filter(
          (o) => plan.snapshots.find((x) => x.id === o.tool)?.values['name'] === 'Flat 6',
        )
        expect(ops.length).toBeGreaterThanOrEqual(2)
        fast = ops.map((o) => o.id)
        // above the fixture machine's 30000 rpm on every Flat 6 operation
        for (const op of ops)
          await s.run('plan.operation.update', {
            planId,
            planOperationId: op.id,
            passes: [{ feeds: { overrides: { spindleSpeed: '40000' } } }],
          })
      },
    })
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    // the first operation in machining order is one of them
    await t.user.click(t.rows()[0] as HTMLElement)
    const checks = await within(t.inspector()).findByRole('region', { name: 'Checks' })
    const card = within(checks)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('Spindle speed out of range'))!
    // the operation's own fix, and the same fix for all of them beside it
    expect(within(card).getByRole('button', { name: 'Use 30000 rpm' })).toBeVisible()
    const all = within(card).getByRole('button', { name: `All ${fast.length}` })
    // an entered speed: nothing to cap in the library
    expect(within(card).queryByRole('button', { name: 'Cap preset in library' })).toBeNull()
    t.bridge.calls.length = 0
    await t.user.click(all)
    await waitFor(() => expect(t.callsOf('plan.operation.update')).toHaveLength(fast.length))
    const sent = t.bridge.calls.filter((c) => c.name === 'plan.operation.update')
    expect(sent.map((c) => (c.args as { planOperationId: string }).planOperationId).sort()).toEqual(
      [...fast].sort(),
    )
    // one gesture: one undo step
    expect(new Set(sent.map((c) => c.gesture)).size).toBe(1)
    expect(sent[0]!.gesture).toBeDefined()
    for (const c of t.callsOf('plan.operation.update'))
      expect(c).toMatchObject({ overrides: { spindleSpeed: '30000 rpm' } })
  })

  it('generates toolpaths as a job and exports gCode through the save dialog, with the warnings', async () => {
    const t = await renderPlan({
      setup: async (s) => {
        const planId = Object.keys(s.d.doc.plans)[0]!
        for (const op of s.d.doc.plans[planId]!.setups[0]!.operations.filter(
          (o) =>
            s.d.doc.plans[planId]!.snapshots.find((x) => x.id === o.tool)?.values['name'] ===
            'Drill 6',
        ))
          await s.run('plan.operation.update', {
            planId,
            planOperationId: op.id,
            passes: [
              {
                feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } },
              },
            ],
          })
      },
    })
    let generated = false
    t.bridge.handle('plan.toolpath.generate', () => ok({ jobId: 'job-1' }))
    t.bridge.handle('job.get', () => {
      generated = true
      return ok({
        state: 'finished',
        progress: { done: 7, total: 7 },
        outcome: { ok: true, value: { operations: [] } },
      })
    })
    t.bridge.handle('plan.toolpath.get', () =>
      ok({
        toolpath: generated
          ? {
              planOperationId: 'x',
              tool: 't',
              spindleSpeed: 1000,
              passes: [
                {
                  kind: 'rough',
                  moves: [
                    { kind: 'rapid', to: [0, 0, 5] },
                    { kind: 'line', to: [0, 0, -1], feed: 100 },
                  ],
                },
              ],
              stats: { cutLength: 1, rapidLength: 0, estimatedSeconds: 1, byClass: NO_CLASS_STATS },
            }
          : null,
        stale: false,
      }),
    )
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    const generate = within(t.nav()).getByRole('button', { name: 'Generate toolpaths' })
    await waitFor(() => expect(generate).toBeEnabled())
    // DF45: the next step is the primary; Export still works and says it generates first
    const exportButton = within(t.nav()).getByRole('button', { name: 'Export gCode…' })
    expect(generate).toHaveAttribute('data-variant', 'primary')
    expect(exportButton).toHaveAttribute('data-variant', 'default')
    expect(exportButton).toHaveAccessibleDescription(
      /^Export generates the \d+ missing or outdated toolpaths first\.$/,
    )
    await t.user.click(generate)
    await within(t.nav()).findByText('All toolpaths up to date')
    expect(generate).toHaveAttribute('data-variant', 'default')
    expect(exportButton).toHaveAttribute('data-variant', 'primary')
    expect(exportButton).not.toHaveAccessibleDescription()
    expect(t.callsOf('plan.toolpath.generate')).toEqual([{ planId: t.planId(), skipErrors: true }])

    t.bridge.setFileChoice({ export: '/out/Plan 1.nc' })
    // DF654: one machine limit on three operations
    const three = t.s.d.doc.plans[t.planId()]!.setups[0]!.operations.slice(0, 3)
    expect(three).toHaveLength(3)
    t.bridge.handle('plan.export', () =>
      ok({
        filePath: '/out/Plan 1.nc',
        lines: 1234,
        stats: { estimatedSeconds: 725, toolChanges: 2 },
        warnings: [
          ...three.map((o) => ({
            code: 'plan.machine',
            severity: 'warning',
            message: 'spindle speed is outside the spindle range (GRBL clamps silently)',
            planOperationId: o.id,
            field: 'spindleSpeed',
            rule: 'spindleRange',
            params: { spindleSpeed: 40000, min: 0, max: 30000 },
          })),
          {
            code: 'plan.machine',
            severity: 'warning',
            message: 'feed 1200 mm/min exceeds the Z max feed rate 1000 mm/min',
            rule: 'maxFeedRate',
            params: {},
          },
          {
            code: 'plan.machine',
            severity: 'info',
            message: 'Z headroom only partly checked: enter the spoilboard thickness',
            field: 'machine',
            rule: 'zHeadroomUnknown',
            params: { missing: 'spoilboardThickness' },
          },
          {
            code: 'plan.restMaterial',
            severity: 'warning',
            message: '4 regions are not cut',
            planOperationId: three[0]!.id,
            field: 'tool',
            rule: 'regionUncut',
            params: { operation: 'pocket1', count: 4, diameter: 6, places: '10,5;20,5;30,5' },
          },
        ],
        planWarnings: { count: 7, rules: { 'feeds.powerExceeded:power': 7 } },
        softLimitChecked: false,
        regenerated: [],
        linksNote: 'Links between operations run low over the stock (minimum retraction).',
        homingNote: 'Home the machine first.',
      }),
    )
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Export gCode…' }))
    const dialog = await screen.findByRole('dialog', { name: 'gCode exported' })
    // DF64: links run low: one air pass before the first real cut; DF585: as a label, the
    // sentence behind its (i)
    expect(within(dialog).getByText('Air cut first')).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'About Low links' }),
    ).toHaveAccessibleDescription(/run it once in the air with Z0 set 30 mm above/)
    // SF1: the stops lift in machine coordinates
    expect(within(dialog).getByText('Home the machine first')).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'About Homing' }),
    ).toHaveAccessibleDescription(/unhomed, the lift can go down into the stock/)
    expect(within(dialog).getByText('Soft limits at run start')).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'About Soft limits' }),
    ).toHaveAccessibleDescription(/^Soft limits are checked when you start a run/)
    expect(t.bridge.exportDialogNames).toEqual(['bracket']) // short file name (DF62)
    expect(t.callsOf('plan.export')).toEqual([
      { planId: t.planId(), target: '/out/Plan 1.nc', confirm: true },
    ])
    // the file name in the description, its folder on a line; Show in Finder reveals it (DF48)
    expect(dialog).toHaveAccessibleDescription('The GRBL program was written to Plan 1.nc.')
    const folder = within(dialog).getByText('In /out')
    expect(folder).not.toHaveAttribute('title')
    // the full path behind the folder: TruncatedText with `full` (HLQ8), a Tab stop of its own
    await t.user.keyboard('{Shift}') // a dialog nobody has used opens no tip on focus (DF1542)
    act(() => folder.focus())
    expect(await screen.findByRole('tooltip', { name: '/out/Plan 1.nc' })).toBeInTheDocument()
    act(() => folder.blur())
    await t.user.click(within(dialog).getByRole('button', { name: /^Show in (Finder|folder)$/ }))
    expect(t.bridge.shownInFolder).toEqual(['/out/Plan 1.nc'])
    expect(within(dialog).getByText('1234 lines')).toBeInTheDocument()
    expect(within(dialog).getByText('About 12 min 5 s without tool changes')).toBeInTheDocument()
    // SF5, UXP17: the plan's own open warnings are counted beside the program's
    expect(within(dialog).getByText('7 open warnings in the plan')).toBeVisible()
    // DF1399: what stays uncut comes first, with its count and places, and is not said again below
    expect(within(dialog).getByRole('alert')).toHaveTextContent('4 places of the design stay uncut')
    const uncut = within(dialog).getByRole('list', { name: '4 places of the design stay uncut' })
    expect(uncut).toHaveTextContent('near (10.00 mm, 5.00 mm)')
    expect(uncut.compareDocumentPosition(folder) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const exportWarnings = within(dialog).getByRole('list', { name: 'Export warnings' })
    expect(exportWarnings).toHaveTextContent(
      'Feed 1200 mm/min exceeds the Z max feed rate 1000 mm/min.',
    )
    // DF654: the three operations' spindle limit is one card naming them, as Start run?'s checks
    // (the third a two-hole drilling: its one finding joins the card too)
    const cards = [...exportWarnings.querySelectorAll(':scope > li')] as HTMLElement[]
    expect(cards).toHaveLength(2)
    const spindle = cards.find((c) => c.textContent?.includes('Spindle speed out of range'))!
    const count = within(spindle).getByRole('button', { name: '3 operations' })
    await t.user.click(count)
    expect(
      within(spindle)
        .getByRole('list', { name: 'Operations with Spindle speed out of range' })
        .querySelectorAll('li'),
    ).toHaveLength(3)
    // no fix in the dialog: Plan has them
    expect(within(spindle).queryByRole('button', { name: /^Use / })).toBeNull()
    // DF68: the Z headroom note is a line of its own, not an export warning (DF585: a label, the
    // sentence behind its (i))
    expect(within(dialog).getByText('Z headroom without spoilboard')).toBeVisible()
    expect(
      within(dialog).getByRole('button', { name: 'About Z headroom' }),
    ).toHaveAccessibleDescription(
      'Z headroom checked as if there were no spoilboard: enter the spoilboard thickness (0 if none) in the machine.',
    )
    expect(within(dialog).getByRole('list', { name: 'Export warnings' })).not.toHaveTextContent(
      'Z headroom',
    )
    await expectNoAxeViolations()
    await t.user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // DF1374: a refusal of a tile says which pass is missing and what to do
    const missing = 'Pocket 1 · Roughing is cut in tile 1 but missing in Top, tile 2: remove it'
    t.bridge.handle('plan.export', () => ({
      ok: false,
      error: {
        code: 'plan.tiling',
        message: missing,
        issues: [{ path: ['planOp-1_rough'], rule: 'tileGap', message: missing }],
        frames: [],
      },
      retryable: false,
    }))
    await t.user.click(exportButton)
    const refused = await screen.findByRole('dialog')
    expect(within(refused).getAllByText(`${missing}.`)[0]).toBeVisible()
    expect(refused).not.toHaveTextContent('cannot be tiled like this')
    await t.user.keyboard('{Escape}')

    // DF1638: a plan check gives its own reason, past the travel with the ways out
    const refuse = (rule: string, message: string, params: Record<string, unknown>) =>
      t.bridge.handle('plan.export', () => ({
        ok: false,
        error: {
          code: 'plan.check',
          message,
          issues: [{ path: ['machine'], rule, message, params }],
          frames: [],
        },
        retryable: false,
      }))
    for (const [rule, params, said] of [
      [
        'travel',
        { axis: 'x', excess: 206 },
        'Too long. Split the part in Design, or cut the setup in tiles.',
      ],
      ['flute', {}, 'Too long.'],
    ] as const) {
      refuse(rule, 'too long', params)
      await t.user.click(exportButton)
      const check = await screen.findByRole('dialog')
      expect(within(check).getByText(said)).toBeVisible()
      expect(check).not.toHaveTextContent('A check of the plan failed')
      await t.user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }

    // an overcut: its place, and Continue anyway writes the same file
    const op = t.s.d.doc.plans[t.planId()]!.setups[0]!.operations[0]!.id
    const params = { setupId: 's', into: 0.3, depth: 5, width: 0.3, area: 9, x: 12, y: 8, z: -5 }
    const issue = {
      path: [op, 'overcut'],
      rule: 'part',
      message: 'cuts',
      params: { ...params, count: 1, wall: 1 },
    }
    t.bridge.handle('plan.export', (a) =>
      (a as { acceptOvercut?: true }).acceptOvercut === true
        ? ok({
            filePath: '/out/Plan 1.nc',
            lines: 10,
            stats: { estimatedSeconds: 7, toolChanges: 0 },
            warnings: [],
            regenerated: [],
            softLimitChecked: false,
          })
        : {
            ok: false,
            error: { code: 'plan.overcut', message: 'cuts', issues: [issue], frames: [] },
            retryable: false,
          },
    )
    await t.user.click(exportButton)
    const overcut = await screen.findByRole('dialog', { name: 'The gCode could not be exported' })
    expect(within(overcut).getByRole('alert')).toHaveTextContent(
      'About 0.30 mm into a wall of the part, over 5.00 mm of its height at X 12.00 mm, Y 8.00 mm, Z -5.00 mm. Change its tool or passes, then generate again.',
    )
    await expectNoAxeViolations(overcut)
    await t.user.click(within(overcut).getByRole('button', { name: 'Continue anyway' }))
    await screen.findByRole('dialog', { name: 'gCode exported' })
    const sent = { planId: t.planId(), target: '/out/Plan 1.nc', confirm: true }
    expect(t.callsOf('plan.export').slice(-2)).toEqual([sent, { ...sent, acceptOvercut: true }])
    await t.user.keyboard('{Escape}')

    // DF1482: a program that could not be compared is stopped the same way, and says so
    const unknown = { path: ['s', 'overcut'], rule: 'failed', message: 'x', params: { part: 1 } }
    t.bridge.handle('plan.export', () => ({
      ok: false,
      error: { code: 'plan.overcut', message: 'x', issues: [unknown], frames: [] },
      retryable: false,
    }))
    await t.user.click(exportButton)
    const stopped = await screen.findByRole('dialog', { name: 'The gCode could not be exported' })
    const alert = within(stopped).getByRole('alert', { name: 'Not compared with the design' })
    expect(alert).toHaveTextContent('The part’s geometry can’t be made')
    expect(within(stopped).getByRole('button', { name: 'Continue anyway' })).toBeVisible()
    await t.user.keyboard('{Escape}')

    // a piece of an old split of a framed part: stopped the same way, with its way out
    const of = { piece: 'Lid · 2', source: 'Lid', remade: 0 }
    const old = { path: ['s', 'overcut'], rule: 'oldSplit', message: 'x', params: of }
    t.bridge.handle('plan.export', () => ({
      ok: false,
      error: { code: 'plan.overcut', message: 'x', issues: [old], frames: [] },
      retryable: false,
    }))
    await t.user.click(exportButton)
    const wrong = await screen.findByRole('dialog', { name: 'The gCode could not be exported' })
    expect(
      within(wrong).getByRole('alert', { name: 'Holes in the wrong place' }),
    ).toHaveTextContent('In Design, remake the pieces of Lid, then update this plan.')
    expect(within(wrong).getByRole('button', { name: 'Continue anyway' })).toBeVisible()
    await t.user.keyboard('{Escape}')

    // copies an earlier version misplaced (docs/modes/clones-mirror.md)
    const copies = {
      path: ['s', 'overcut'],
      rule: 'misplacedCopies',
      message: 'x',
      params: { clones: 'Pocket 1 clones', part: 'Plate', update: 0 },
    }
    t.bridge.handle('plan.export', () => ({
      ok: false,
      error: { code: 'plan.overcut', message: 'x', issues: [copies], frames: [] },
      retryable: false,
    }))
    await t.user.click(exportButton)
    const mirrored = await screen.findByRole('dialog', { name: 'The gCode could not be exported' })
    expect(
      within(mirrored).getByRole('alert', { name: 'Copies in the wrong place' }),
    ).toHaveTextContent('In Design, select it and choose Place again, then update this plan.')
    expect(within(mirrored).getByRole('button', { name: 'Continue anyway' })).toBeVisible()
  })

  it('offers a rebuild when a settled plan’s design changed', async () => {
    const t = await renderPlan({
      setup: async (s) => {
        const planId = Object.keys(s.d.doc.plans)[0]!
        await s.toStatus(planId, 'settledDesign')
        const facing = s.part().operations.find((o) => o.kind === 'facing')!
        await s.run('design.facing.update', {
          partId: s.partId,
          operationId: facing.id,
          depth: '1',
        })
      },
    })
    const banner = await within(t.nav()).findByText('Design changed')
    expect(banner).toBeInTheDocument()
    expect(within(t.nav()).getAllByText('Changed in design').length).toBeGreaterThan(0)
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Rebuild plan' }))
    await waitFor(() => expect(within(t.nav()).queryByText('Design changed')).toBeNull())
    expect(t.callsOf('plan.rebuild')).toEqual([{ planId: t.planId() }])
  })

  it('DF1578: a rebuild names the settings it dropped, until dismissed or undone', async () => {
    const t = await renderPlan({
      setup: async (s) => {
        const planId = Object.keys(s.d.doc.plans)[0]!
        const op = s
          .plan(planId)
          .setups.flatMap((x) => x.operations)
          .find((o) => o.designOperationIds[0] === 'pocket1')!
        await s.run('plan.operation.update', {
          ...{ planId, planOperationId: op.id, stickout: '25' },
          ...cutPassArgs({ overrides: { feedRate: '500' } }),
        })
        await s.toStatus(planId, 'settledDesign')
        await s.run('design.operation.remove', { partId: s.partId, operationId: 'pocket1' })
      },
    })
    const nav = within(t.nav())
    await nav.findByText('Design changed')
    expect(nav.queryByText('Settings dropped')).toBeNull()
    const rebuild = async () => t.user.click(nav.getByRole('button', { name: 'Rebuild plan' }))
    await rebuild()
    await nav.findByText('Settings dropped')
    expect(t.nav().querySelector('[data-dropped] li')).toHaveTextContent(
      'Pocket 1Stickout · Clearing: Feed rate',
    )
    await expectNoAxeViolations(t.nav())
    await act(() => t.s.run('history.undo', {}))
    await waitFor(() => expect(nav.queryByText('Settings dropped')).toBeNull())
    await rebuild()
    await nav.findByText('Settings dropped')
    await t.user.click(nav.getByRole('button', { name: 'Dismiss' }))
    expect(nav.queryByText('Settings dropped')).toBeNull()
    // in Design a toast says it
    await act(() => t.s.run('history.undo', {}))
    await t.user.click(screen.getByRole('radio', { name: 'Design' }))
    await act(() => t.s.run('plan.rebuild', { planId: t.planId() }))
    expect(await screen.findByText('Plan settings of Pocket 1 dropped')).toBeInTheDocument()
  })

  it('DF697: a settled plan names a changed stock with both sizes; Rebuild takes it', async () => {
    const t = await renderPlan({
      setup: async (s) => {
        await s.toStatus(Object.keys(s.d.doc.plans)[0]!, 'settledDesign')
        await s.run('design.part.update', { partId: s.partId, stock: { thickness: '30' } })
      },
    })
    const nav = within(t.nav())
    await nav.findByText('Stock changed')
    expect(nav.queryByText('Design changed')).toBeNull()
    expect(nav.getByRole('button', { name: 'About Stock changed' })).toHaveAccessibleDescription(
      /cuts 100 × 60 × 20 mm; the stock in Design is now 100 × 60 × 30 mm/,
    )
    expect(screen.getByText('Stock: 100 × 60 × 20 mm')).toBeInTheDocument()
    await t.user.click(nav.getByRole('button', { name: 'Rebuild plan' }))
    await waitFor(() => expect(nav.queryByText('Stock changed')).toBeNull())
    expect(await screen.findByText('Stock: 100 × 60 × 30 mm')).toBeInTheDocument()
  })

  it('DF697: a stock copy updated in the plan alone is named, without a rebuild', async () => {
    const t = await renderPlan({
      setup: async (s) => {
        const planId = Object.keys(s.d.doc.plans)[0]!
        await s.toStatus(planId, 'settledDesign')
        const copy = s.plan(planId).snapshots.find((x) => x.kind === 'stock')!
        const item = s.query('library.stock.get', { id: copy.libraryItemId }) as {
          revision: number
        }
        await s.run('library.stock.update', {
          id: copy.libraryItemId,
          revision: item.revision,
          values: testStock('30'),
        })
        await s.run('plan.libraryItem.update', { planId, snapshotId: copy.id })
      },
    })
    const nav = within(t.nav())
    await nav.findByText('Own stock copy')
    expect(nav.queryByRole('button', { name: 'Rebuild plan' })).toBeNull()
    expect(screen.getByText('Stock: 100 × 60 × 30 mm')).toBeInTheDocument()
  })

  it('names where the tool came from and when the design’s tool field changed (F5)', async () => {
    const t = await renderPlan({
      setup: async (s) => {
        const planId = Object.keys(s.d.doc.plans)[0]!
        await s.toStatus(planId, 'settledDesign')
        const facing = s.part().operations.find((o) => o.kind === 'facing')!
        await s.run('design.operation.tool.set', {
          partId: s.partId,
          operationId: facing.id,
          tool: { kind: 'generalized', type: 'flatEndMill', diameter: '4 mm' },
        })
      },
    })
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    await t.user.click(t.rows()[0]!)
    const insp = t.inspector()
    await within(insp).findByRole('heading', { name: 'Facing 1' })
    // RL10: short notes; the sentences are the Tool group's (i) and the picker's description
    // (DF896: the picker spans the group, its (i) is the group's)
    expect(await within(insp).findByText('Design tool changed')).toBeVisible()
    const picker = within(insp).getByRole('combobox', { name: 'Tool' })
    await waitFor(() =>
      expect(picker).toHaveAccessibleDescription(/From the design’s tool field\./),
    )
    expect(picker).toHaveAccessibleDescription(
      /The design’s tool field changed since this plan was made\./,
    )
    expect(within(insp).getByRole('region', { name: 'Tool' })).toHaveAccessibleDescription(
      /^From the design’s tool field\./,
    )
    // the sentences render once, under the group's (i) (golden path: getByText is strict)
    expect(within(insp).getAllByText(/^From the design’s tool field\./)).toHaveLength(1)
    // a tool chosen in the plan is kept
    await t.user.click(within(insp).getByRole('combobox', { name: 'Tool' }))
    await t.user.click(await screen.findByRole('option', { name: /^Flat 4/ }))
    await waitFor(() =>
      expect(within(insp).getByRole('combobox', { name: 'Tool' })).toHaveAccessibleDescription(
        /Chosen in this plan\. The design’s tool field changed\. This plan keeps the tool chosen here\./,
      ),
    )
  })

  it('shows an operation’s findings first in its inspector; a row’s count focuses them (DF67)', async () => {
    const t = await renderPlan({
      // a tool without cutting data: the drilling has errors (no feeds values)
      setup: async (s) => {
        await drillingsWithoutFeeds(s, Object.keys(s.d.doc.plans)[0]!)
      },
    })
    await waitFor(() => expect(t.rows().length).toBeGreaterThan(0))
    const row = [...t.rows()].find((b) => /^Drilling 1/.test(b.textContent ?? ''))!
    // the count's tooltip says what a click does
    const count = await waitFor(() => {
      const el = row.querySelector<HTMLElement>('[data-findings="error"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(count).not.toHaveAttribute('title')
    await t.user.hover(count)
    expect(
      await screen.findByRole('tooltip', {
        name: /^\d+ errors?: click to show them in the inspector$/,
      }),
    ).toBeInTheDocument()
    await t.user.unhover(count)
    // no action button covers it on hover: the row's actions are its context menu
    expect(within(row.closest('li')!).queryByRole('button', { name: /^Actions for / })).toBeNull()
    // a click selects the operation (not a toggle) and focuses its Checks block, first in the body
    await t.user.click(count)
    const checks = await within(t.inspector()).findByRole('region', { name: 'Checks' })
    await waitFor(() => expect(checks).toHaveFocus())
    expect(row).toHaveAttribute('aria-pressed', 'true')
    const items = within(checks).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent(/^Error:/)
    const groups = within(t.inspector()).getAllByRole('region')
    expect(groups.indexOf(checks)).toBeLessThan(
      groups.indexOf(within(t.inspector()).getByRole('region', { name: 'Tool' })),
    )
    // DF893 PR9: the always-open Feeds group marks its findings (the dock's tab dot before PR8)
    const feeds = within(t.inspector()).getByRole('region', { name: 'Feeds and speeds' })
    expect(
      within(within(feeds).getByRole('heading', { name: /^Feeds and speeds/ })).getByRole('img', {
        name: 'has errors',
      }),
    ).toBeInTheDocument()
    // a second click keeps it selected
    await t.user.click(count)
    expect(row).toHaveAttribute('aria-pressed', 'true')
    await expectNoAxeViolations()
    // a row without counts has at most notes (core `info`, not counted on the row) in its block
    const clean = [...t.rows()].find((b) => b.querySelector('[data-findings]') === null)!
    await t.user.click(clean)
    await waitFor(() => expect(clean).toHaveAttribute('aria-pressed', 'true'))
    const notes = within(t.inspector()).queryByRole('region', { name: 'Checks' })
    for (const item of notes === null ? [] : within(notes).getAllByRole('listitem'))
      expect(item).toHaveTextContent(/^Note:/)
  })

  it('a row’s warning count is the number of cards its click shows; one cause in many places is one (DF761)', async () => {
    // as a pocketed text reports it: one finding per place, each with its own sentence
    const rest = (planOperationId: string, i: number) => ({
      code: 'plan.restMaterial',
      severity: 'warning',
      planOperationId,
      field: 'tool',
      rule: 'restMaterial',
      message: `${i + 1} mm² of pocket1 near (${i}, 5) stays uncut`,
      params: { operation: 'pocket1', area: i + 1, u: i, v: 5 },
    })
    const t = await renderPlan({
      before: (s, bridge) =>
        bridge.handle('plan.warning.list', () => {
          const op = s
            .plan(Object.keys(s.d.doc.plans)[0]!)
            .setups.flatMap((x) => x.operations)
            .find((o) => o.designOperationIds[0] === 'pocket1')!
          const rubs = { code: 'feeds.rubbing', severity: 'warning', planOperationId: op.id }
          return ok({
            warnings: [
              ...Array.from({ length: 25 }, (_, i) => rest(op.id, i)),
              // the same title at two fields: two cards, each reveals its own field
              { ...rubs, field: 'feedRate', rule: 'feeds.rubbing', message: 'rubs', params: {} },
              {
                ...rubs,
                field: 'spindleSpeed',
                rule: 'finishRubbing',
                message: 'rubs',
                params: {},
              },
            ],
          })
        }),
    })
    const count = await waitFor(() => {
      const el = t.nav().querySelector<HTMLElement>('[data-findings="warning"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(count).toHaveTextContent('33 warnings')
    await t.user.click(count)
    const checks = await within(t.inspector()).findByRole('region', { name: 'Checks' })
    const cards = within(checks)
      .getByRole('list', { name: 'Plan checks' })
      .querySelectorAll<HTMLElement>(':scope > li')
    expect(cards).toHaveLength(3)
    // the one card has every place's sentence behind its (i)
    expect(within(cards[0]!).getByText('Material left uncut')).toBeVisible()
    expect(cards[0]!.textContent.match(/stays uncut/g)).toHaveLength(25)
    await expectNoAxeViolations()
  })

  it('DF991: a draft is finalized directly from the status, in one command', async () => {
    const t = await renderPlan({})
    within(t.nav()).getByRole('combobox', { name: 'Plan status' }).focus()
    await t.user.keyboard('{Enter}')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Draft',
      'Settled design',
      'Finalized',
      'Archived',
    ])
    // (by key: Radix can swallow the first pointerup after opening in jsdom)
    await t.user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    await within(t.nav()).findByText(/Finalized plans are read-only/)
    expect(t.callsOf('plan.status.set')).toEqual([
      { planId: expect.any(String), status: 'finalized' },
    ])
  })

  it('shows a finalized plan read-only with the way out', async () => {
    const t = await renderPlan({
      setup: async (s) => s.toStatus(Object.keys(s.d.doc.plans)[0]!, 'finalized'),
    })
    await within(t.nav()).findByText(/Finalized plans are read-only/)
    expect(within(t.nav()).queryByRole('button', { name: /^Move / })).toBeNull()
    expect(within(t.nav()).queryByRole('button', { name: /^Actions for / })).toBeNull()
    // the setup's fields are in the inspector (task F6), read-only too
    await t.user.click(within(t.nav()).getByRole('button', { name: /^Top/ }))
    expect(
      within(t.inspector()).getByLabelText('Clearance height', { selector: 'input' }),
    ).toHaveAttribute('readonly')
  })
})
