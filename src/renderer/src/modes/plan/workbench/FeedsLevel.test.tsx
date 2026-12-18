// @module-tag heavy
// The Feeds tab's feeds level (v0.7 PW11) against the fake bridge bound to a real project runtime:
// the level (the machine's by default), choosing one sends the cutting pass's `feeds.level`, the
// load gauge, the level chart behind the line's (i), Why closed by default; the provenance tag
// inside the input box (not on the title row); tips on every control; axe. AC6: an adaptive pass's
// optimal load line and its (i)'s views (optimal load sketch, chip thinning chart).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw11,
// docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Ok } from '../../../../../shared/result'
import { expectOk } from '../../../../../shared/testing/result'
import { createInProcessWorkers } from '../../../../../core/commands/jobs'
import { uiSource } from '../../../../../core/commands/testing'
import { loadRegion2dSync } from '../../../../../core/geometry/2d/cavalier'
import { opsOf, planSetup } from '../../../../../core/plan/plan.fixture'
import { createToolpathCache } from '../../../../../core/toolpath/cache'
import { operationPasses } from '../../../../../core/plan/passes/persisted'
import { App } from '../../../App'
import { createShell, ShellProvider } from '../../../shell/ShellContext'
import { createFakeBridge } from '../../../test/bridge'
import { untipped } from '../../../test/help-coverage'
import { openDockTab } from '../../../test/inspector'
import { expectNoAxeViolations, renderUi } from '../../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

async function renderFeeds(o: { adaptive?: boolean } = {}) {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  if (o.adaptive === true) {
    const op = opsOf(s.plan(planId)).find((x) => x.designOperationIds[0] === 'pocket1')!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ id: `${op.id}.clear`, params: { clearing: 'adaptive' } }],
    })
  }
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  await waitFor(() => expect(rows().length).toBeGreaterThan(0))
  await r.user.click([...rows()].find((b) => (b.textContent ?? '').startsWith('Pocket 1'))!)
  const feeds = await openDockTab('Feeds')
  const pocket = () => opsOf(s.plan(planId)).find((o) => o.designOperationIds[0] === 'pocket1')!
  return { ...r, s, planId, bridge, shell, feeds, pocket }
}

/** A 40 × 30 pocket with the Flat 6's preset and real toolpaths; its Feeds tab. */
async function renderPocket(o: { generated: boolean }) {
  const fs = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: string): Uint8Array } }
    }
  ).process.getBuiltinModule('node:fs')
  const region2d = loadRegion2dSync(
    fs.readFileSync('vendor/cavalier-contours/cavalier_contours.wasm'),
  ).expect('the vendored 2D module loads')
  const s = await planSetup({
    part: false,
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '2',
    floorRadius: '0',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: op.id,
    toolLibraryItemId: s.tools.flat6,
  })
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  if (o.generated) await generate()
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const rows = () =>
    within(nav())
      .getByRole('list', { name: 'Plan operations in machining order' })
      .querySelectorAll(':scope > li > button')
  await waitFor(() => expect(rows().length).toBeGreaterThan(0))
  await r.user.click([...rows()].find((b) => (b.textContent ?? '').startsWith('Pocket 1'))!)
  const feeds = await openDockTab('Feeds')
  return { ...r, s, planId, op, generate, feeds }
}

describe('Feeds level in the Plan dock (PW11)', () => {
  it('shows the machine’s level, sets the cutting pass’s own, the gauge, chart and Why', async () => {
    const t = await renderFeeds()
    const level = await within(t.feeds).findByRole('combobox', { name: 'Level' })
    // the machine's level: its name, tagged Machine
    expect(level).toHaveTextContent(/^Normal$/)
    expect(level.querySelector('[data-field-tag]')).toHaveAttribute('data-field-tag', 'Machine')
    expect(level).toHaveAccessibleDescription(/How hard this pass uses the machine’s rigidity/)
    expect(level).toHaveAccessibleDescription(/The plan machine’s feeds level/)
    expect(within(t.feeds).getByRole('meter', { name: 'Load' })).toBeInTheDocument()
    await expectNoAxeViolations()

    // Conservative: one update with the cutting pass's feeds level
    // (opened from the keyboard: jsdom's 0 × 0 layout gives a click there to the shell's splitter)
    level.focus()
    await t.user.keyboard('{Enter}')
    await t.user.click(await screen.findByRole('option', { name: 'Conservative' }))
    await waitFor(() =>
      expect(t.bridge.calls.filter((c) => c.name === 'plan.operation.update')).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({
            passes: [expect.objectContaining({ feeds: { level: 'conservative' } })],
          }),
        }),
      ),
    )
    const cut = operationPasses(t.s.plan(t.planId), t.pocket()).find((p) => p.type === 'clear')!
    expect(cut.feeds?.level).toBe('conservative')
    await waitFor(() =>
      expect(within(t.feeds).getByRole('combobox', { name: 'Level' })).toHaveTextContent(
        'Conservative',
      ),
    )
    // its own level: no Machine tag
    expect(
      within(t.feeds).getByRole('combobox', { name: 'Level' }).querySelector('[data-field-tag]'),
    ).toBeNull()

    // the chart behind the line's (i): one bar per level
    await t.user.click(within(t.feeds).getByRole('button', { name: 'About levels' }))
    const chart = await within(t.feeds).findByTestId('feeds-level-chart')
    expect(within(chart).getByRole('img').getAttribute('aria-label')).toMatch(
      /Conservative.*Semi-conservative.*Normal.*Slightly aggressive/,
    )
    await expectNoAxeViolations()

    // Why: closed, then the factors (the level first)
    const why = within(t.feeds).getByRole('button', { name: 'Why' })
    expect(why).toHaveAttribute('aria-expanded', 'false')
    await t.user.click(why)
    const list = document.getElementById(why.getAttribute('aria-controls')!)!
    expect(list.querySelector('dt')?.textContent).toMatch(/^Level conservative/)
    await expectNoAxeViolations()

    // back to the machine's
    within(t.feeds).getByRole('combobox', { name: 'Level' }).focus()
    await t.user.keyboard('{Enter}')
    // the first Normal is the machine's (described "Machine default")
    await t.user.click((await screen.findAllByRole('option', { name: 'Normal' }))[0]!)
    await waitFor(() =>
      expect(
        operationPasses(t.s.plan(t.planId), t.pocket()).find((p) => p.type === 'clear')!.feeds
          ?.level,
      ).toBeUndefined(),
    )
  })

  it('AC3: the cut load slider sits at the level’s stop, steps 5 % by key and sends feeds.load', async () => {
    const t = await renderFeeds()
    const thumb = await within(t.feeds).findByRole('slider', { name: 'Cut load' })
    expect(thumb).toHaveAttribute('aria-valuenow', '100')
    expect(thumb).toHaveAttribute('aria-valuetext', '100 % · Normal')
    expect(thumb).toHaveAttribute('aria-valuemin', '25')
    expect(thumb).toHaveAttribute('aria-valuemax', '120')
    expect(thumb).toHaveAccessibleDescription(/the levels are its stops/)
    await expectNoAxeViolations()
    thumb.focus()
    await t.user.keyboard('{ArrowLeft}')
    await waitFor(() =>
      expect(t.bridge.calls.filter((c) => c.name === 'plan.operation.update')).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({
            passes: [expect.objectContaining({ feeds: { load: 95 } })],
          }),
        }),
      ),
    )
    await waitFor(() =>
      expect(within(t.feeds).getByTestId('cut-load-value')).toHaveTextContent('95 %'),
    )
    const cut = operationPasses(t.s.plan(t.planId), t.pocket()).find((p) => p.type === 'clear')!
    expect(cut.feeds?.load).toBe(95)
    // between stops: the nearest level, tagged Custom
    const level = within(t.feeds).getByRole('combobox', { name: 'Level' })
    expect(level.querySelector('[data-field-tag]')).toHaveAttribute('data-field-tag', 'Custom')
    // Page Down: ten steps
    within(t.feeds).getByRole('slider', { name: 'Cut load' }).focus()
    await t.user.keyboard('{PageDown}')
    await waitFor(() =>
      expect(within(t.feeds).getByRole('slider', { name: 'Cut load' })).toHaveAttribute(
        'aria-valuetext',
        '45 % · Custom',
      ),
    )
    await expectNoAxeViolations()
  })

  it('AC6: an adaptive pass shows its optimal load; its (i) opens the sketch and the chip chart', async () => {
    const t = await renderFeeds({ adaptive: true })
    const line = await within(t.feeds).findByTestId('optimal-load')
    expect(line).toHaveTextContent(/^Optimal load [\d.]+ mm · φ \d+° · × [\d.]+/)
    const info = within(line).getByRole('button', { name: 'About optimal load' })
    await t.user.click(info)
    const sketch = await within(t.feeds).findByRole('group', { name: 'Optimal load' })
    expect(within(sketch).getByRole('img').getAttribute('aria-label')).toMatch(
      /% of the diameter\) inside its edge/,
    )
    await expectNoAxeViolations()
    // the other view from the views menu
    fireEvent.contextMenu(info)
    await t.user.click(await screen.findByRole('menuitemradio', { name: 'Chip thinning' }))
    const chart = await within(t.feeds).findByTestId('chip-thinning-chart')
    expect(within(chart).getByRole('img').getAttribute('aria-label')).toMatch(
      /the feed is raised [\d.]+ ×/,
    )
    await expectNoAxeViolations()
  })

  it('PW16: turning Show why on opens the Why', async () => {
    const t = await renderFeeds()
    await within(t.feeds).findByRole('combobox', { name: 'Level' })
    const why = within(t.feeds).getByRole('button', { name: 'Why' })
    expect(why).toHaveAttribute('aria-expanded', 'false')
    act(() =>
      t.shell.settings.setState({
        settings: { ...t.shell.settings.getState().settings, showWhy: true },
      }),
    )
    await waitFor(() => expect(why).toHaveAttribute('aria-expanded', 'true'))
  })

  it('AC6: offset clearing has no optimal load line', async () => {
    const t = await renderFeeds()
    await within(t.feeds).findByRole('combobox', { name: 'Level' })
    expect(within(t.feeds).queryByTestId('optimal-load')).toBeNull()
  })

  it('every Feeds control has its tip; the source tag sits in the input box', async () => {
    const t = await renderFeeds()
    await within(t.feeds).findByRole('combobox', { name: 'Level' })
    // DF893 PR8: the feeds group of the inspector (the pass list's own tips are Workbench.test's)
    const group = within(t.feeds).getByRole('region', { name: 'Feeds and speeds' })
    expect(untipped(group).missing).toEqual([])
    const speed = within(t.feeds).getAllByLabelText('Spindle speed', { selector: 'input' })[0]!
    const box =
      speed.closest('span')!.parentElement!.closest('[class*="box"]') ?? speed.parentElement!
    const tag = box.querySelector('[data-field-tag]')
    expect(tag?.getAttribute('data-field-tag')).toMatch(/^(Preset|Recommended|Default|Entered)$/)
    // the title row holds the label only (one line), the tag still in the description
    const label = (speed as HTMLInputElement).labels![0]!
    expect(label.querySelector('[data-field-tag]')).toBeNull()
    expect(speed).toHaveAccessibleDescription(/preset|calculator|default|Entered/i)
  })

  it('DF403: the line shows the rule’s limit, and the factors of a current toolpath only', async () => {
    const { s, planId, op, generate, feeds } = await renderPocket({ generated: false })
    const line = () => within(feeds).getByTestId('feed-by-engagement')
    await waitFor(() => expect(line()).toHaveTextContent('Feed by engagement up to × 1.5'))
    await act(async () => {
      await generate()
    })
    // slower in the corners, faster on the lighter laps
    await waitFor(() =>
      expect(line()).toHaveTextContent(
        /^Feed by engagement × 0\.\d+–1(\.\d+)? · (< )?\d+ % raised/,
      ),
    )
    await expectNoAxeViolations()
    // outdated by a change: no number of the old toolpath
    await act(async () => {
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [{ id: `${op.id}.clear`, feeds: { overrides: { stepover: '2' } } }],
      })
    })
    await waitFor(() => expect(line()).toHaveTextContent('Feed by engagement up to × 1.5'))
  })

  it('DF357: after switching the clearing strategy the Time line shows the other one’s time', async () => {
    const { s, planId, op, generate, feeds } = await renderPocket({ generated: true })
    const time = () => feeds.querySelector('[data-level-time]')!
    await waitFor(() => expect(time()).toHaveTextContent(/^Time ≈ \S/))
    const offset = /≈ (.+)$/.exec(time().textContent ?? '')![1]!
    expect(time()).not.toHaveTextContent('offset')
    // adaptive: the offset toolpath says nothing of its time; the offset time beside
    await act(async () => {
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [{ id: `${op.id}.clear`, params: { clearing: 'adaptive' } }],
      })
    })
    await waitFor(() => expect(time()).toHaveTextContent(`Time – · offset ≈ ${offset}`))
    await act(async () => {
      await generate()
    })
    await waitFor(() => expect(time().textContent).toMatch(/^Time ≈ .+ · offset ≈ /))
    expect(time()).toHaveTextContent(`offset ≈ ${offset}`)
    // back to offset: adaptive's time beside
    await act(async () => {
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [{ id: `${op.id}.clear`, params: { clearing: 'offset' } }],
      })
    })
    await waitFor(() => expect(time()).toHaveTextContent(/· adaptive ≈ /))
  })
})
