// @module-tag heavy
// The Plan operation workbench shell (v0.7 PW5) against the fake bridge bound to a real project
// runtime (core plan fixture): the Plan dock and the canvas control show only with a plan
// operation selected; the pass list (machining order, the cutting pass's box locked, a finishing
// pass switched off and on), `[`/`]` stepping the shown pass, `W` and the control toggling the
// operation drawing (the default since PW9; never from a text field), the inspector at the
// operation level; axe on each state. The viewport canvas is stubbed.
// Doc: docs/plans/proposal-plan-workbench.md#layout, #keyboard, #implementation-pw5
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { addRoughPass, opsOf, planSetup } from '../../../../../core/plan/plan.fixture'
import { planOpLabel } from '../../../../../core/plan/labels'
import { operationPasses } from '../../../../../core/plan/passes/persisted'
import { toolDiameter } from '../model'
import { App } from '../../../App'
import { createShell, ShellProvider } from '../../../shell/ShellContext'
import { createFakeBridge } from '../../../test/bridge'
import { openDockTab, showPass, typeInDock } from '../../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../../test/render'
import { untipped } from '../../../test/help-coverage'
import { loadRegion2dSync } from '../../../../../core/geometry/2d/cavalier'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

async function renderWorkbench(
  services?: Parameters<typeof planSetup>[0],
  design?: (s: Awaited<ReturnType<typeof planSetup>>) => Promise<void>,
) {
  const s = await planSetup(services)
  if (design !== undefined) await design(s)
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  const select = async (name: string) => {
    await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    await r.user.click([...rows()].find((b) => (b.textContent ?? '').startsWith(name))!)
    await within(inspector()).findByRole('heading', { name })
  }
  const passList = () => screen.getByRole('list', { name: 'Passes of the operation' })
  const canvas = () => screen.queryByRole('radiogroup', { name: 'Canvas view' })
  const pocket = () => opsOf(s.plan(planId)).find((o) => o.designOperationIds[0] === 'pocket1')!
  return { ...r, shell, s, planId, bridge, inspector, select, passList, canvas, pocket }
}

describe('Plan workbench (v0.7 PW5)', () => {
  it('shows the operation editor and the canvas control only with an operation', async () => {
    const t = await renderWorkbench()
    await waitFor(() =>
      expect(
        within(screen.getByRole('navigation', { name: 'Navigator' })).getByRole('list', {
          name: 'Plan operations in machining order',
        }),
      ).toBeInTheDocument(),
    )
    expect(screen.queryByRole('list', { name: 'Passes of the operation' })).toBeNull()
    expect(t.canvas()).toBeNull()

    await t.select('Pocket 1')
    // DF893 PR8: the inspector holds the operation editor: the passes, the feeds, the presets
    // (closed); no tabs
    const insp = t.inspector()
    await within(insp).findByRole('list', { name: 'Passes of the operation' })
    expect(within(insp).queryByRole('tablist')).toBeNull()
    expect(within(insp).getByRole('region', { name: 'Tool' })).toBeInTheDocument()
    expect(within(insp).getByRole('region', { name: 'Passes' })).toBeInTheDocument()
    expect(within(insp).getByRole('region', { name: 'Feeds and speeds' })).toBeInTheDocument()
    expect(
      within(insp).getByRole('combobox', { name: 'Tool preset', hidden: true }),
    ).not.toBeVisible()
    // PW9: the Drawing by default
    expect(within(t.canvas()!).getByRole('radio', { name: 'Drawing' })).toBeChecked()
    await expectNoAxeViolations()

    // the Presets accordion opens to the cutting preset
    const presets = await openDockTab('Presets')
    expect(within(presets).getByRole('combobox', { name: 'Tool preset' })).toBeVisible()
    await expectNoAxeViolations()
  })

  it('lists the passes in machining order; a finishing pass switches off and on, the cutting pass not', async () => {
    const t = await renderWorkbench()
    await t.select('Pocket 1')
    await openDockTab('Passes')
    const list = t.passList()
    const buttons = within(list).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Clearing, /),
      expect.stringMatching(/^Walls, /),
    ])
    expect(buttons[0]).toHaveAttribute('aria-current', 'true')
    expect(within(list).getByRole('checkbox', { name: 'Clearing on' })).toBeDisabled()
    const walls = within(list).getByRole('checkbox', { name: 'Walls on' })
    expect(walls).toBeChecked()

    // Walls off: one `passes` command by its id; the row says Off
    await t.user.click(walls)
    const wallsId = operationPasses(t.s.plan(t.planId), t.pocket()).find(
      (p) => p.type === 'walls',
    )!.id
    await waitFor(() =>
      expect(t.bridge.calls.filter((c) => c.name === 'plan.operation.update')).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({ passes: [{ id: wallsId, enabled: false }] }),
        }),
      ),
    )
    await waitFor(() =>
      expect(within(list).getByRole('button', { name: /^Walls, .*Off$/ })).toBeInTheDocument(),
    )
    // its params stay readable but read-only
    const group = await showPass(t.user, 'Walls')
    expect(
      within(group).getByLabelText('Finishing allowance', { selector: 'input' }),
    ).toHaveAttribute('readonly')
    await expectNoAxeViolations()
    await t.user.click(within(list).getByRole('checkbox', { name: 'Walls on' }))
    await waitFor(() =>
      expect(within(list).getByRole('checkbox', { name: 'Walls on' })).toBeChecked(),
    )
  })

  it('PW6: adds a floor pass; the Feeds tab shows the walls and floor passes’ own feeds, entered per pass', async () => {
    const t = await renderWorkbench()
    await t.select('Pocket 1')
    const passesTab = await openDockTab('Passes')
    // Add pass offers the optional floor pass
    within(passesTab).getByRole('button', { name: 'Add pass' }).focus()
    await t.user.keyboard('{Enter}')
    // DF304: the pass types in groups (a group with nothing to add is left out)
    const menu = await screen.findByRole('menu', { name: 'Add pass' })
    for (const name of ['Machining', 'Finishing', 'Decorative'])
      expect(within(menu).getByRole('group', { name })).toBeInTheDocument()
    expect(
      within(within(menu).getByRole('group', { name: 'Finishing' })).getByRole('menuitem', {
        name: 'Floor',
      }),
    ).toBeInTheDocument()
    await t.user.click(await screen.findByRole('menuitem', { name: 'Floor' }))
    await waitFor(() =>
      expect(t.bridge.calls.filter((c) => c.name === 'plan.operation.update')).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({ passes: [{ type: 'floor' }] }),
        }),
      ),
    )
    await waitFor(() =>
      expect(
        within(t.passList())
          .getAllByRole('button')
          .map((b) => b.getAttribute('aria-label')?.split(',')[0]),
      ).toEqual(['Clearing', 'Walls', 'Floor']),
    )
    // its params: the floor allowance, resolved
    const floorGroup = await showPass(t.user, 'Floor')
    expect(within(floorGroup).getByLabelText('Floor allowance', { selector: 'input' })).toHaveValue(
      '0.2 mm',
    )
    await expectNoAxeViolations()

    const feeds = await openDockTab('Feeds')
    const walls = await within(feeds).findByRole('region', { name: 'Walls feeds' })
    const floor = within(feeds).getByRole('region', { name: 'Floor feeds' })
    // walls: spindle speed and feed rate; floor: also plunge rate and stepover
    const labels = (g: HTMLElement) =>
      [...g.querySelectorAll('input')].map((i) => i.getAttribute('aria-label') ?? '')
    expect(within(walls).getByLabelText('Feed rate', { selector: 'input' })).toBeInTheDocument()
    expect(within(walls).queryByLabelText('Stepover', { selector: 'input' })).toBeNull()
    expect(within(floor).getByLabelText('Stepover', { selector: 'input' })).toBeInTheDocument()
    expect(labels(floor).length).toBeGreaterThan(labels(walls).length)
    await expectNoAxeViolations()

    // an entered floor feed: one passes command by the floor pass's id; the field shows the entry
    // in its unit, as a preset's value
    const floorId = operationPasses(t.s.plan(t.planId), t.pocket()).find(
      (p) => p.type === 'floor',
    )!.id
    const rate = within(floor).getByLabelText('Feed rate', { selector: 'input' })
    await t.user.clear(rate)
    await typeInDock(t.user, rate, '400{Enter}')
    await waitFor(() =>
      expect(t.bridge.calls.filter((c) => c.name === 'plan.operation.update')).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({
            passes: [{ id: floorId, feeds: { overrides: { feedRate: '400' } } }],
          }),
        }),
      ),
    )
    fireEvent.blur(rate)
    await waitFor(() =>
      expect(
        within(within(feeds).getByRole('region', { name: 'Floor feeds' })).getByLabelText(
          'Feed rate',
          {
            selector: 'input',
          },
        ),
      ).toHaveValue('400 mm/min'),
    )
    // DF258: a stepover typed as a percent of the tool diameter commits that length
    const step = within(within(feeds).getByRole('region', { name: 'Floor feeds' })).getByLabelText(
      'Stepover',
      { selector: 'input' },
    )
    await t.user.clear(step)
    await typeInDock(t.user, step, '40%{Enter}')
    const d = toolDiameter(t.s.plan(t.planId), t.pocket().tool)!
    const expected = `${Number((0.4 * d).toFixed(3))} mm`
    await waitFor(() =>
      expect(t.bridge.calls.filter((c) => c.name === 'plan.operation.update')).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({
            passes: [{ id: floorId, feeds: { overrides: { stepover: expected } } }],
          }),
        }),
      ),
    )
  })

  it('PW13: the walls pass’s direction and leads behind More; an edit goes to the walls pass', async () => {
    const t = await renderWorkbench()
    await t.select('Pocket 1')
    await openDockTab('Passes')
    const group = await showPass(t.user, 'Walls')
    // the allowance stays in the open group; the advanced options wait behind More
    expect(within(group).getByLabelText('Finishing allowance', { selector: 'input' })).toBeVisible()
    const more = within(group).getByRole('button', { name: /More/ })
    expect(more).toHaveTextContent(/Cut direction.*Lead-in\/out.*Lead radius/)
    if (more.getAttribute('aria-expanded') !== 'true') await t.user.click(more)
    const d = toolDiameter(t.s.plan(t.planId), t.pocket().tool)!
    expect(within(group).getByLabelText('Lead radius', { selector: 'input' })).toHaveValue(
      `${Number((d / 2).toFixed(3))} mm`,
    )
    // the walls direction shows the clearing's until set
    const direction = within(group).getByRole('radiogroup', { name: 'Cut direction' })
    expect(within(direction).getByRole('radio', { name: 'Climb' })).toBeChecked()
    await expectNoAxeViolations()
    await t.user.click(within(direction).getByRole('radio', { name: 'Conventional' }))
    const wallsId = operationPasses(t.s.plan(t.planId), t.pocket()).find(
      (p) => p.type === 'walls',
    )!.id
    await waitFor(() =>
      expect(
        t.bridge.calls.filter(
          (c) => c.name === 'plan.operation.update' && JSON.stringify(c.args).includes(wallsId),
        ),
      ).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({
            passes: [expect.objectContaining({ params: { finishDirection: 'conventional' } })],
          }),
        }),
      ),
    )
    // Lead-in/out None hides the lead radius
    await t.user.click(
      within(within(group).getByRole('radiogroup', { name: 'Lead-in/out' })).getByRole('radio', {
        name: 'None',
      }),
    )
    await waitFor(() =>
      expect(within(group).queryByLabelText('Lead radius', { selector: 'input' })).toBeNull(),
    )
  })

  it('PW16: the walls pass’s lead radius opens its sketch; the pass (i) offers its article', async () => {
    const t = await renderWorkbench()
    await t.select('Pocket 1')
    const group = await showPass(t.user, 'Walls')
    const more = within(group).getByRole('button', { name: /More/ })
    if (more.getAttribute('aria-expanded') !== 'true') await t.user.click(more)
    const lead = within(group).getByRole('button', { name: 'About Lead radius' })
    await t.user.click(lead)
    const view = await within(group).findByRole('group', { name: 'Leads' })
    expect(within(view).getByRole('img')).toHaveAccessibleName(/quarter arcs of R/)
    // the field keeps its name: the label's text alone
    expect(within(group).getByLabelText('Lead radius', { selector: 'input' })).toHaveAccessibleName(
      'Lead radius',
    )
    await expectNoAxeViolations()
    // the pass's own (i) on the group's title: its views (no toolpath yet: the article)
    expect(within(group).getByRole('button', { name: 'About the Walls pass' })).toBeInTheDocument()
  })

  it('DF1187: Mark as cut on a pass: a Cut chip, its values locked, the row in the list says so; undone', async () => {
    const t = await renderWorkbench()
    await addRoughPass(t.s, t.planId, [t.pocket().id])
    await t.select('Pocket 1')
    await openDockTab('Passes')
    const row = (name: RegExp) => within(t.passList()).getByRole('button', { name })
    const menu = async (name: RegExp) => {
      row(name).focus()
      await t.user.keyboard('{Shift>}{F10}{/Shift}')
    }
    await waitFor(() => expect(row(/^Roughing/)).toBeInTheDocument())
    // passes that are one toolpath go together
    await menu(/^Walls/)
    expect(
      await screen.findByRole('menuitem', { name: /^Mark Clearing, Walls as cut/ }),
    ).toBeVisible()
    await t.user.keyboard('{Escape}')
    await menu(/^Roughing/)
    await t.user.click(await screen.findByRole('menuitem', { name: /^Mark as cut/ }))
    await waitFor(() => expect(row(/^Roughing.*, Cut$/)).toBeInTheDocument())
    expect(within(t.passList()).getByRole('checkbox', { name: 'Roughing on' })).toBeDisabled()
    const nav = screen.getByRole('navigation', { name: 'Navigator' })
    expect(within(nav).getByText('Roughing cut')).toBeInTheDocument()
    await t.user.click(row(/^Roughing/))
    const params = () => document.querySelector<HTMLElement>('[data-pass-params]')!
    await waitFor(() => expect(within(params()).getByText('Cut')).toBeInTheDocument())
    const fields = within(params()).getAllByRole<HTMLInputElement>('textbox')
    expect(fields.length).toBeGreaterThan(0)
    expect(fields.every((f) => f.readOnly || f.disabled)).toBe(true)
    await expectNoAxeViolations()
    await menu(/^Roughing/)
    await t.user.click(await screen.findByRole('menuitem', { name: /^Mark as not cut/ }))
    await waitFor(() => expect(row(/^Roughing/).getAttribute('aria-label')).not.toMatch(/Cut$/))
    // finalized: the item says why it cannot
    await t.s.run('plan.status.set', { planId: t.planId, status: 'finalized' })
    await menu(/^Roughing/)
    const item = await screen.findByRole('menuitem', { name: /^Mark as cut/ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveTextContent('The plan is finalized')
  })

  it('[ and ] step the shown pass, W toggles the Drawing; not from a text field', async () => {
    const t = await renderWorkbench()
    await t.select('Pocket 1')
    await openDockTab('Passes')
    const current = () =>
      within(t.passList())
        .getAllByRole('button')
        .find((b) => b.getAttribute('aria-current') === 'true')
        ?.getAttribute('aria-label')
    expect(current()).toMatch(/^Clearing/)
    fireEvent.keyDown(document.body, { key: ']' })
    await waitFor(() => expect(current()).toMatch(/^Walls/))
    expect(await screen.findByRole('region', { name: 'Walls' })).toBeInTheDocument()
    // the end of the list stops
    fireEvent.keyDown(document.body, { key: ']' })
    expect(current()).toMatch(/^Walls/)
    fireEvent.keyDown(document.body, { key: '[' })
    await waitFor(() => expect(current()).toMatch(/^Clearing/))
    // with a modifier: not a workbench key
    fireEvent.keyDown(document.body, { key: ']', ctrlKey: true })
    expect(current()).toMatch(/^Clearing/)

    // the Drawing (the default, PW9) with its title block; W: 3D, and back
    const sheet = await screen.findByRole('region', { name: 'Drawing sheet' })
    expect(within(t.canvas()!).getByRole('radio', { name: 'Drawing' })).toBeChecked()
    expect(within(sheet).getByText('Pocket 1')).toBeInTheDocument()
    expect(within(sheet).getByText('Clearing')).toBeInTheDocument()
    await expectNoAxeViolations()
    fireEvent.keyDown(document.body, { key: 'W' })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Drawing sheet' })).toBeNull())
    expect(within(t.canvas()!).getByRole('radio', { name: '3D' })).toBeChecked()

    // from a text field: typed, not a key
    const field = t.inspector().querySelector('input')!
    fireEvent.keyDown(field, { key: 'w' })
    fireEvent.keyDown(field, { key: ']' })
    expect(screen.queryByRole('region', { name: 'Drawing sheet' })).toBeNull()
    expect(current()).toMatch(/^Clearing/)

    // the control does the same as W
    await t.user.click(within(t.canvas()!).getByRole('radio', { name: 'Drawing' }))
    expect(await screen.findByRole('region', { name: 'Drawing sheet' })).toBeInTheDocument()
  })

  it('PW8: a shared pass names its targets and separates; a pass of one operation shares again', async () => {
    const t = await renderWorkbench()
    const plan = () => t.s.plan(t.planId)
    const shared = plan()
      .setups.flatMap((x) => x.passes)
      .find((p) => p.targets.length > 1)!
    const second = opsOf(plan()).find((o) => o.id === shared.targets[1]!.op)!
    const name = planOpLabel(plan().design.part, second)
    await t.select(name)
    const passes = await openDockTab('Passes')
    const bar = within(passes).getByRole('group', { name: 'Shared by 2 operations' })
    expect(within(bar).getAllByRole('listitem')).toHaveLength(2)
    await expectNoAxeViolations()
    await t.user.click(within(bar).getByRole('button', { name: 'Separate' }))
    await waitFor(() =>
      expect(operationPasses(plan(), second).every((p) => p.targets.length === 1)).toBe(true),
    )
    const first = planOpLabel(
      plan().design.part,
      opsOf(plan()).find((o) => o.id === shared.targets[0]!.op)!,
    )
    ;(await within(passes).findByRole('button', { name: 'Share with ▾' })).focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('menuitem', { name: first }))
    await waitFor(() =>
      expect(operationPasses(plan(), second).map((p) => p.id)).toEqual([shared.id]),
    )
    await expectNoAxeViolations()
  })

  it('HL5: the Roughing pass, the Presets tab and the pass list have their tips; More › opens the article', async () => {
    const t = await renderWorkbench()
    await addRoughPass(t.s, t.planId, [t.pocket().id])
    await t.select('Pocket 1')
    const tab = await openDockTab('Passes')
    const list = within(tab).getByRole('list', { name: 'Passes of the operation' })
    await t.user.click(await within(list).findByRole('button', { name: /^Roughing\b/ }))
    const r = untipped(
      tab,
      (el) =>
        el.closest('[aria-label="Passes of the operation"]') !== null ||
        /^Shared by /.test(el.getAttribute('aria-label') ?? ''),
      true,
    )
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(4)
    // the pass list's enable boxes: a tooltip names the pass, no native title (HLQ8)
    expect(tab.querySelector('button[title]')).toBeNull()
    const presets = await openDockTab('Presets')
    expect(untipped(presets).missing).toEqual([])
    await openDockTab('Passes')
    const field = within(tab)
      .getByRole('combobox', { name: 'Roughing tool' })
      .closest<HTMLElement>('[data-help-article]')!
    expect(field).toHaveAttribute('data-help-article', 'roughing#roughing-tool')
    await t.user.hover(within(field).getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    await expectNoAxeViolations()
    await t.user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(t.bridge.helpOpens.at(-1)).toBe('roughing#roughing-tool')
  })

  it('DF246: a recut pocket’s Clearing row shows Rework, its depth in the tooltip and the params, with its tip', async () => {
    // the material bands need the 2D port (jsdom: the vendored module read from the repository
    // root, as Shape.test.tsx)
    const fs = (
      globalThis as unknown as {
        process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
      }
    ).process.getBuiltinModule('node:fs')
    const region2d = loadRegion2dSync(
      fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
    ).expect('the vendored 2D module loads')
    const t = await renderWorkbench({ services: { region2d } })
    // the run cut the facing and Pocket 1; Pocket 1 widened since (C4 recut)
    await t.s.run('design.part.update', {
      partId: t.s.partId,
      alreadyCut: ['facing1', 'pocket1'],
      cutByRun: t.planId,
    })
    await t.s.run('project.apply', {})
    await t.s.run('design.pocket.update', {
      partId: t.s.partId,
      operationId: 'pocket1',
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '41',
        width: '26',
        cornerRadius: '4',
      },
    })
    await t.s.run('project.apply', {})
    await t.select('Pocket 1')
    const tab = await openDockTab('Passes')
    const list = within(tab).getByRole('list', { name: 'Passes of the operation' })
    // the old floor 8.5 mm under the raw top, less the 0.5 mm rework margin
    const clearing = await within(list).findByRole('button', {
      name: /^Clearing, .*Rework from 8 mm/,
    })
    expect(within(clearing).getByText('Rework')).toBeInTheDocument()
    expect(
      within(list)
        .getByRole('button', { name: /^Walls\b/ })
        .getAttribute('aria-label'),
    ).not.toMatch(/Rework/)
    await t.user.hover(within(clearing).getByText('Rework'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Rework from 8 mm')
    // the Clearing pass's params: the chip with its (i) to the article
    await t.user.click(clearing)
    expect(await within(tab).findAllByText('Rework from 8 mm')).not.toHaveLength(0)
    await t.user.hover(within(tab).getByRole('button', { name: 'About Rework' }))
    const tip = await screen.findByRole('tooltip')
    await expectNoAxeViolations()
    await t.user.click(within(tip).getByRole('button', { name: /More/ }))
    expect(t.bridge.helpOpens.at(-1)).toBe('plan-passes#rework')
    // no native title tooltips in the pass list or the pass's params (the inspector's own heading
    // keeps its title for a long name)
    expect(list.querySelector('[title]')).toBeNull()
    expect(tab.querySelector('[data-pass-params]')!.querySelector('[title]')).toBeNull()
    await expectNoAxeViolations()
  })

  it('onion skin: the skin pass has the profile’s tool or its own, and its cut’s fields', async () => {
    const t = await renderWorkbench(undefined, async (s) => {
      await s.run('design.profile.add', {
        partId: s.partId,
        shape: { kind: 'circle', center: ['50', '30'], diameter: '50' },
        skin: { thickness: '0.3' },
      })
      await s.run('project.apply', {})
    })
    const skin = () => t.s.plan(t.planId).setups[0]!.passes.find((p) => p.type === 'skin')!
    await t.select('Profile 2')
    const tab = await openDockTab('Passes')
    const list = within(tab).getByRole('list', { name: 'Passes of the operation' })
    await t.user.click(await within(list).findByRole('button', { name: /^Skin pass\b/ }))
    const tool = await within(tab).findByRole('combobox', { name: 'Skin pass tool' })
    expect(tool).toHaveTextContent('Profile’s tool')
    expect(
      untipped(tab, (el) => el.closest('[aria-label="Passes of the operation"]') !== null).missing,
    ).toEqual([])
    await expectNoAxeViolations()
    // by keys: in jsdom the dock's separator takes the pointer (every box is empty)
    const pick = async (name: string) => {
      within(tab).getByRole('combobox', { name: 'Skin pass tool' }).focus()
      await t.user.keyboard('{Enter}')
      ;(await screen.findByRole('option', { name })).focus()
      await t.user.keyboard('{Enter}')
    }
    await pick('Flat 4')
    await waitFor(() => expect(skin().tool).toBeDefined())
    // with its own tool, its own feeds
    const feeds = await openDockTab('Feeds')
    expect(
      await within(feeds).findByRole('region', { name: 'Skin pass feeds' }),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
    await openDockTab('Passes')
    await pick('Profile’s tool')
    await waitFor(() => expect(skin().tool).toBeUndefined())
    const field = within(await showPass(t.user, 'Skin pass')).getByRole('combobox', {
      name: 'Breakthrough',
    })
    await t.user.clear(field)
    await typeInDock(t.user, field, '0.4{Enter}')
    await waitFor(() => expect(skin().params).toHaveProperty('breakthrough.source', '0.4'))
    expect(within(await openDockTab('Presets')).getByText('Skin pass presets')).toBeInTheDocument()
  })

  it('PW8: a Roughing pass shows the Clearing pass’s fields; an edit goes to the rough pass', async () => {
    const t = await renderWorkbench()
    const passId = await addRoughPass(t.s, t.planId, [t.pocket().id])
    await t.select('Pocket 1')
    const tab = await openDockTab('Passes')
    const list = within(tab).getByRole('list', { name: 'Passes of the operation' })
    await t.user.click(await within(list).findByRole('button', { name: /^Roughing\b/ }))
    expect(within(tab).getByRole('combobox', { name: 'Roughing tool' })).toBeInTheDocument()
    // UXP9: titled as the pass, not as the Clearing pass after it
    expect(within(tab).queryByRole('region', { name: 'Clearing' })).toBeNull()
    const group = await within(tab).findByRole('region', { name: 'Roughing' })
    const direction = within(group).getByRole('radiogroup', { name: 'Cut direction' })
    expect(within(group).getByRole('radiogroup', { name: 'Entry' })).toBeInTheDocument()
    // U9: the roughing pass's own fields (tool, stock to leave) lead its group, under its title
    expect(within(group).getByRole('combobox', { name: 'Roughing tool' })).toBeInTheDocument()
    expect(within(group).getByLabelText('Stock to leave, walls')).toBeInTheDocument()
    await expectNoAxeViolations()
    await t.user.click(within(direction).getByRole('radio', { name: 'Conventional' }))
    await waitFor(() =>
      expect(t.bridge.calls.filter((c) => c.name === 'plan.operation.update')).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({
            passes: [{ id: passId, params: { direction: 'conventional' } }],
          }),
        }),
      ),
    )
    const rough = () =>
      t.s
        .plan(t.planId)
        .setups.flatMap((x) => x.passes)
        .find((p) => p.id === passId)!
    await waitFor(() => expect(rough().params).toMatchObject({ direction: 'conventional' }))
    // the target's own clearing pass keeps its direction
    const clear = operationPasses(t.s.plan(t.planId), t.pocket()).find((p) => p.type === 'clear')!
    expect(clear.params['direction']).not.toBe('conventional')
  })

  it('UXP5: Remove pass in the row menu and on Delete; never the cutting pass', async () => {
    const t = await renderWorkbench()
    await addRoughPass(t.s, t.planId, [t.pocket().id])
    await t.select('Pocket 1')
    await openDockTab('Passes')
    const row = (name: RegExp) => within(t.passList()).findByRole('button', { name })
    const types = () => operationPasses(t.s.plan(t.planId), t.pocket()).map((p) => p.type)
    expect(types()).toEqual(['rough', 'clear', 'walls'])

    fireEvent.contextMenu(await row(/^Roughing\b/))
    await t.user.click(await screen.findByRole('menuitem', { name: 'Remove pass' }))
    await waitFor(() => expect(types()).toEqual(['clear', 'walls']))
    await waitFor(() => expect(within(t.passList()).getAllByRole('button')).toHaveLength(2))

    // the cutting pass: no Remove, and Delete does nothing
    const clearing = await row(/^Clearing\b/)
    fireEvent.contextMenu(clearing)
    expect(screen.queryByRole('menuitem', { name: 'Remove pass' })).toBeNull()
    await t.user.keyboard('{Escape}')
    fireEvent.keyDown(clearing, { key: 'Delete' })

    const walls = await row(/^Walls\b/)
    walls.focus()
    await t.user.keyboard('{Delete}')
    await waitFor(() => expect(types()).toEqual(['clear']))
    // the focus stays in the list, on the pass shown now
    await waitFor(() => expect(within(t.passList()).getByRole('button')).toHaveFocus())
    await expectNoAxeViolations()
  })

  it('UXP6: Cmd/Ctrl+Enter on a menu or select trigger applies; in Run the trigger keeps it', async () => {
    const t = await renderWorkbench()
    await t.select('Pocket 1')
    const applies = () => t.bridge.calls.filter((c) => c.name === 'project.apply').length
    const passes = await openDockTab('Passes')
    const add = within(passes).getByRole('button', { name: 'Add pass' })
    const pending = async () => {
      const partId = t.s.partId
      const depth = t.s.part().operations.find((o) => o.id === 'pocket1')!
      const now = (depth as unknown as { depth: { source: string } }).depth.source
      await t.s.run('design.pocket.update', {
        partId,
        operationId: 'pocket1',
        depth: now === '4' ? '3' : '4',
      })
      await screen.findByRole('button', { name: /^Apply \d/ })
    }
    await pending()
    const before = applies()
    add.focus()
    await t.user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(applies()).toBe(before + 1))
    expect(screen.queryByRole('menu')).toBeNull()

    await pending()
    const select = (await openDockTab('Presets')).querySelector<HTMLElement>(
      'button[role=combobox]',
    )!
    select.focus()
    await t.user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(applies()).toBe(before + 2))
    expect(screen.queryByRole('listbox')).toBeNull()

    // in Run the key is Start's: a trigger keeps it
    t.shell.ui.setState({ mode: 'run' })
    const own = document.createElement('button')
    own.setAttribute('aria-haspopup', 'menu')
    document.body.append(own)
    let got = 0
    own.addEventListener('keydown', (e) => {
      got++
      e.preventDefault()
    })
    own.focus()
    await t.user.keyboard('{Control>}{Enter}{/Control}')
    expect(got).toBeGreaterThan(0)
    expect(applies()).toBe(before + 2)
    own.remove()
  })

  it('DF601: a loop chamfer adds a Roughing pass: a flat end mill and the stock on the bevel only', async () => {
    const t = await renderWorkbench(undefined, async (s) => {
      await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'pocket1', width: '1' })
      await s.run('project.apply', {})
    })
    await t.select('Chamfer 1')
    const tab = await openDockTab('Passes')
    within(tab).getByRole('button', { name: 'Add pass' }).focus()
    await t.user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Add pass' })
    await t.user.click(within(menu).getByRole('menuitem', { name: 'Roughing' }))
    const list = within(tab).getByRole('list', { name: 'Passes of the operation' })
    await t.user.click(await within(list).findByRole('button', { name: /^Roughing\b/ }))
    const tool = await within(tab).findByRole('combobox', { name: 'Roughing tool' })
    expect(tool).toBeInTheDocument()
    expect(within(tab).getByLabelText('Stock to leave, bevel')).toBeInTheDocument()
    expect(within(tab).queryByLabelText('Stock to leave, walls')).toBeNull()
    expect(within(tab).queryByRole('region', { name: 'Clearing' })).toBeNull()
    await expectNoAxeViolations()
    // the flat end mills only: no bull nose
    await t.user.click(tool)
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(options).toContain('Flat 6')
    expect(options).not.toContain('Bull 6')
  })
})

describe('notes in Plan (DF1533)', () => {
  it('shows the design note read-only, and the notes of the operation and the shown pass', async () => {
    const t = await renderWorkbench(undefined, async (s) => {
      await s.run('design.part.update', { partId: s.partId, notes: { pocket1: 'why *here*' } })
    })
    const pass = operationPasses(t.s.plan(t.planId), t.pocket())[0]!
    await t.s.run('plan.update', {
      planId: t.planId,
      notes: { [t.pocket().id]: 'mind the clamp', [pass.id]: 'x\n'.repeat(20) },
    })
    await t.select('Pocket 1')
    const design = await within(t.inspector()).findByRole('group', {
      name: 'Design note: Pocket 1',
    })
    expect(design).toHaveTextContent('why here')
    expect(within(design).queryByRole('button', { name: 'Edit note' })).toBeNull()
    const note = (name: string) => within(t.inspector()).getByRole('group', { name })
    expect(note('Note: Pocket 1')).toHaveTextContent('mind the clamp')
    const all = within(note('Note: Clearing')).getByRole('button', { name: 'Show all' })
    await t.user.click(all)
    expect(all).toHaveTextContent('Show less')
    await expectNoAxeViolations()
  })
})
