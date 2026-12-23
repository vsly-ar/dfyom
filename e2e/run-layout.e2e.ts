// Hardening DF228 RL6 in the built app: the dock's panes side by side on the virtual machine. The
// size classes' default arrangements (three panes at 1920 and 2560), a tab shown beside a pane by
// the split menu, a pane closed by its strip's context menu, the fold of the rightmost pane when
// the window narrows to 1280 and its unfold when it widens again (the folded tab marked), the
// split refused without room, the reflow of a wide pane (Probing's groups side by side), the probe
// cycle view fitting the dock, and the active (i) beside "Homed". Windows stay hidden (fixture).
// With DFYOM_SHOTS=<dir> each state is captured in light and dark as <dir>/rl6-<state>-<theme>.png.
// RL7: tabs dragged with the mouse: into another pane's strip, to a pane's edge making a pane, and
// a drop refused without room (the zone hatched with its label, the tab springing back), captured
// mid-drag as <dir>/rl7-<state>-<theme>.png.
// Doc: docs/modes/run-layout.md#35-panes-two-or-more-tabs-side-by-side, #implementation-rl6,
// #implementation-rl7
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Captures the window, or the `clip` region alone (`<slice>-<state>-<theme>.png`). */
async function capture(page: Page, state: string, clip?: Locator, slice = 'rl6'): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(600)
    const box = clip === undefined ? null : await clip.boundingBox()
    await page.screenshot({
      path: `${SHOTS}/${slice}-${state}-${theme}.png`,
      ...(box === null ? {} : { clip: box }),
    })
  }
}

/**
 * Quick cuts in its pane, maximised for the capture: every field keeps a usable width and the cut
 * leads the form (the RL6 fix: the form's fields had fallen into the wide pane's two columns).
 */
async function quickCutsAt(
  page: Page,
  dock: Locator,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height })
  await dock.getByRole('tab', { name: 'Quick cuts' }).click()
  const panel = dock.getByRole('tabpanel', { name: 'Quick cuts' })
  const form = panel.locator('[data-quick-cuts]')
  await expect(form).toBeVisible()
  await page.waitForTimeout(300)
  const formBox = (await form.boundingBox())!
  const cut = (await form.getByRole('radiogroup', { name: 'Cut' }).boundingBox())!
  expect(Math.abs(cut.x - formBox.x)).toBeLessThan(2)
  const inputs = form.locator('input:visible')
  const n = await inputs.count()
  expect(n).toBeGreaterThan(3)
  for (let i = 0; i < n; i++) {
    const box = (await inputs.nth(i).boundingBox())!
    if ((await inputs.nth(i).getAttribute('type')) === 'checkbox') continue
    expect(box.width, `input ${i} at ${width}`).toBeGreaterThan(56)
  }
  // the field labels side by side do not run into each other
  const labels = form.locator('label:visible')
  const boxes = []
  for (let i = 0; i < (await labels.count()); i++) boxes.push((await labels.nth(i).boundingBox())!)
  for (const a of boxes)
    for (const b of boxes) {
      if (a === b) continue
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
      expect(overlapX > 1 && overlapY > 1, `labels overlap at ${width}`).toBe(false)
    }
  const pane = dock
    .locator('[data-dock-pane]')
    .filter({ has: page.getByRole('tabpanel', { name: 'Quick cuts' }) })
  // DF677: maximise has no key, its strip button
  const maximise = dock.getByRole('button', { name: 'Maximise dock' })
  await maximise.click()
  await expect(dock).toHaveAttribute('data-state', 'maximised')
  await capture(page, `quick-cuts-${width}`, pane)
  await maximise.click()
  await expect(dock).toHaveAttribute('data-state', 'expanded')
}

async function plan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      fluteLength: '20',
      diameter: '6',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '900',
          plungeRate: '300',
          stepdown: '1',
          stepover: '2.4',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      probePlateThickness: '10',
      probePlateSize: '30',
      toolSetter: { x: '-700', y: '-20' },
    },
  })
  await call('project.create', { name: 'Dock panes', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '24',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

/** The dock's panes: their tab lists' names, left to right. */
async function paneNames(dock: Locator): Promise<string[]> {
  return dock
    .getByRole('tablist')
    .evaluateAll((lists) => lists.map((l) => l.getAttribute('aria-label') ?? ''))
}

test('run: dock panes side by side, split, close, fold and unfold (DF228 RL6) @run', async () => {
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const { app, rendererErrors } = await launchApp(dataDir)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 2400, height: 1350 })
    await plan(page)
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    const dock = page.getByRole('region', { name: 'Dock' })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })
    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText('Simulation · 10×')).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText('Idle')).toBeVisible()

    // 1920 (extra wide): three panes; Simulation (selected at the first simulation, RL2) · Spindle
    // · Quick cuts, gCode not selected
    await expect(dock.getByRole('tablist')).toHaveCount(3)
    expect(await paneNames(dock)).toEqual([
      'Dock tabs, pane 1 of 3',
      'Dock tabs, pane 2 of 3',
      'Dock tabs, pane 3 of 3',
    ])
    for (const name of ['Simulation', 'Spindle', 'Quick cuts'])
      await expect(dock.getByRole('tab', { name, exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      )
    await expect(dock.getByRole('tab', { name: 'gCode' })).toHaveAttribute('aria-selected', 'false')
    await capture(page, 'panes-1920')

    // Quick cuts reflows without squashing a field: its own pane at 1920, a wider one at 2560, in
    // the first of two panes at 1280 (the wide class's default)
    await quickCutsAt(page, dock, 2400, 1350)
    await quickCutsAt(page, dock, 3200, 1800)
    await quickCutsAt(page, dock, 1600, 1000)
    await page.setViewportSize({ width: 2400, height: 1350 })
    await expect(dock.getByRole('tablist')).toHaveCount(3)

    // the active (i) beside "Homed": outlined, its accent only a small mark (not a "!")
    const homing = navigator.getByRole('region', { name: 'Homing' })
    await expect(homing.getByText('Homed')).toBeVisible()
    await capture(page, 'glyph-homed', homing)

    // the strip's context menu closes the third pane into the second: two panes
    const third = dock.getByRole('tablist', { name: 'Dock tabs, pane 3 of 3' })
    const strip3 = dock.locator('[data-tab-strip]').nth(2)
    // the panes settle after the resize: measure once the strip's width stops changing
    let last = -1
    await expect
      .poll(async () => {
        const w = (await strip3.boundingBox())?.width ?? 0
        const settled = w > 0 && Math.abs(w - last) < 0.5
        last = w
        return settled
      })
      .toBe(true)
    const box = (await strip3.boundingBox())!
    await page.mouse.click(box.x + box.width - 160, box.y + box.height / 2, { button: 'right' })
    await page.getByRole('menuitem', { name: 'Close pane (merge into the left one)' }).click()
    await expect(third).toHaveCount(0)
    expect(await paneNames(dock)).toEqual(['Dock tabs, pane 1 of 2', 'Dock tabs, pane 2 of 2'])
    await expect(dock.getByRole('status').filter({ hasText: '2 panes' })).toHaveCount(1)
    await capture(page, 'two-1920')

    // a tab's context menu (keyboard: Shift+F10) moves gCode to a new pane on the right
    const gcodeTab = dock.getByRole('tab', { name: 'gCode' })
    await gcodeTab.focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Move to new pane on the right' }).click()
    await expect(dock.getByRole('tablist')).toHaveCount(3)
    await expect(gcodeTab).toHaveAttribute('aria-selected', 'true')

    // 2560: the split menu of pane 2 lists the tabs not visible; Calibration opens beside it
    await page.setViewportSize({ width: 3200, height: 1800 })
    await expect(dock.getByRole('tablist')).toHaveCount(3)
    // the wide Probing pane flows its groups into columns: the routines beside Probe Z
    await dock.getByRole('tab', { name: 'Probing' }).click()
    const probing = dock.getByRole('tabpanel', { name: 'Probing' })
    const zero = (await probing.locator('[data-probe-group="zero"]').boundingBox())!
    const xy = (await probing.locator('[data-probe-group="xy"]').boundingBox())!
    await capture(page, 'panes-2560')
    expect(xy.x).toBeGreaterThan(zero.x + zero.width - 1)
    const split2 = dock.locator('[data-dock-split]').nth(1)
    await split2.click()
    const menu = page.getByRole('menu', { name: 'Show beside' })
    await expect(menu.getByRole('menuitem', { name: 'Calibration' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Spindle' })).toHaveCount(0)
    await capture(page, 'split-menu-2560')
    await menu.getByRole('menuitem', { name: 'Calibration' }).click()
    await expect(dock.getByRole('tablist')).toHaveCount(4)
    await expect(dock.getByRole('tab', { name: 'Calibration' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await capture(page, 'four-2560')
    // four panes: the split is refused, its reason as its description
    const refused = dock.locator('[data-dock-split]').first()
    await expect(refused).toHaveAttribute('aria-disabled', 'true')
    await expect(refused).toHaveAccessibleDescription('At most 4 panes')

    // 1660 (wide): the wide class's own layout, two panes; at the designed 16 px root (DF393) a
    // wide window has no room for a third (1440 px made three at the old 13 px root)
    await page.setViewportSize({ width: 1660, height: 1040 })
    await expect(dock.getByRole('tablist')).toHaveCount(2)
    await dock.getByRole('tab', { name: 'Spindle' }).click({ button: 'right' })
    await expect(
      page.getByRole('menuitem', { name: 'Move to new pane on the right' }),
    ).toHaveAttribute('aria-disabled', 'true')
    await page.keyboard.press('Escape')
    // 1280: the rightmost pane folds into its neighbour, its tabs marked; the layout stays
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(dock.getByRole('tablist')).toHaveCount(1)
    await expect(dock.locator('[role="tab"][data-folded]')).toHaveCount(2)
    await capture(page, 'folded-1280')
    // no room for another pane: the split is refused with its reason
    await expect(dock.locator('[data-dock-split]').first()).toHaveAccessibleDescription(
      'No room: widen the window or narrow the side panels',
    )
    // the width returns: the pane unfolds as it was
    await page.setViewportSize({ width: 1660, height: 1040 })
    await expect(dock.getByRole('tablist')).toHaveCount(2)
    await expect(dock.locator('[role="tab"][data-folded]')).toHaveCount(0)

    // the probe cycle view fits the dock: wholly inside the pane, no part clipped
    await page.setViewportSize({ width: 1600, height: 1000 })
    await dock.getByRole('tab', { name: 'Probing' }).click()
    const pane = dock.getByRole('tabpanel', { name: 'Probing' })
    await pane.getByTestId('probe-z-info').click({ button: 'right' })
    await page.getByRole('menuitemradio', { name: 'Probe cycle' }).click()
    const cycle = pane.getByRole('group', { name: 'Probe cycle' })
    await expect(cycle).toBeVisible()
    await page.waitForTimeout(800)
    const scroller = (await pane.locator('[data-run-tab="probing"]').boundingBox())!
    const view = (await cycle.boundingBox())!
    expect(view.y).toBeGreaterThanOrEqual(scroller.y - 1)
    expect(view.y + view.height).toBeLessThanOrEqual(scroller.y + scroller.height + 1)
    await capture(page, 'probe-cycle')

    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

/** The middle of `l`'s box. */
async function middle(l: Locator): Promise<{ x: number; y: number }> {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

/** Waits for the dock's motion to end (tabs travelling, a pane sliding in): boxes are final. */
async function settled(dock: Locator): Promise<void> {
  await expect
    .poll(() =>
      dock.evaluate(
        (el) =>
          (el as unknown as { getAnimations(o: object): unknown[] }).getAnimations({
            subtree: true,
          }).length,
      ),
    )
    .toBe(0)
}

/** Presses `tab` and moves the mouse to (`x`, `y`) in steps (the button stays down). */
async function dragTo(page: Page, tab: Locator, x: number, y: number): Promise<void> {
  const from = await middle(tab)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 })
  await page.mouse.move(x, y, { steps: 12 })
}

/** Each pane's tabs (by name), left to right. */
async function paneTabs(dock: Locator): Promise<string[][]> {
  return dock
    .locator('[data-dock-pane]')
    .evaluateAll((panes) =>
      panes.map((p) =>
        [...p.querySelectorAll('[data-tab-strip] [role="tab"]')].map(
          (t) => t.getAttribute('data-value') ?? '',
        ),
      ),
    )
}

test('run: drag tabs between panes and to an edge; a refused drop springs back (DF228 RL7) @run', async () => {
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const { app, rendererErrors } = await launchApp(dataDir)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 2400, height: 1350 })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const dock = page.getByRole('region', { name: 'Dock' })
    const zone = dock.locator('[data-drop-kind]')
    const panes = dock.locator('[data-dock-pane]')
    // 1920 (extra wide): [Probing, Calibration] · [Spindle] · [Quick cuts, gCode, Machine settings]
    await expect(dock.getByRole('tablist')).toHaveCount(3)
    expect(await paneTabs(dock)).toEqual([
      ['probing', 'calibration'],
      ['spindle'],
      ['quickCuts', 'gcode', 'console', 'machineSettings'],
    ])

    // Spindle onto the first pane's strip, after Calibration: the insertion line, then two panes
    const spindle = dock.getByRole('tab', { name: 'Spindle' })
    await settled(dock)
    const cal = (await dock.getByRole('tab', { name: 'Calibration' }).boundingBox())!
    await dragTo(page, spindle, cal.x + cal.width - 4, cal.y + cal.height / 2)
    await expect(zone).toHaveAttribute('data-drop-kind', 'strip')
    await expect(zone).not.toHaveAttribute('data-refused')
    await expect(dock).toHaveAttribute('data-tab-dragging')
    await capture(page, 'strip-1920', undefined, 'rl7')
    await page.mouse.up()
    await expect(zone).toHaveCount(0)
    await expect(dock.getByRole('tablist')).toHaveCount(2)
    expect(await paneTabs(dock)).toEqual([
      ['probing', 'calibration', 'spindle'],
      ['quickCuts', 'gcode', 'console', 'machineSettings'],
    ])
    await expect(spindle).toHaveAttribute('aria-selected', 'true')
    await expect(
      dock.getByRole('status').filter({ hasText: 'Spindle with Calibration' }),
    ).toHaveCount(1)

    // Calibration to the first pane's right edge: a new pane between the two
    await settled(dock)
    const first = (await panes.first().boundingBox())!
    const edge = { x: first.x + first.width - 12, y: first.y + first.height * 0.6 }
    await dragTo(page, dock.getByRole('tab', { name: 'Calibration' }), edge.x, edge.y)
    await expect(zone).toHaveAttribute('data-drop-kind', 'edge')
    await expect(zone).toHaveAttribute('data-side', 'right')
    await expect(zone).not.toHaveAttribute('data-refused')
    await capture(page, 'edge-1920', undefined, 'rl7')
    await page.mouse.up()
    await expect(dock.getByRole('tablist')).toHaveCount(3)
    expect(await paneTabs(dock)).toEqual([
      ['probing', 'spindle'],
      ['calibration'],
      ['quickCuts', 'gcode', 'console', 'machineSettings'],
    ])
    await expect(
      dock.getByRole('status').filter({ hasText: 'Calibration beside Spindle' }),
    ).toHaveCount(1)

    // gCode to the first pane's left edge: a fourth pane (28 + 18 + 16 + 24 rem fit at 1920)
    await settled(dock)
    const left = (await panes.first().boundingBox())!
    await dragTo(
      page,
      dock.getByRole('tab', { name: 'gCode' }),
      left.x + 12,
      left.y + left.height * 0.6,
    )
    await expect(zone).toHaveAttribute('data-drop-kind', 'edge')
    await expect(zone).toHaveAttribute('data-side', 'left')
    await expect(zone).not.toHaveAttribute('data-refused')
    await page.mouse.up()
    await expect(dock.getByRole('tablist')).toHaveCount(4)
    expect(await paneTabs(dock)).toEqual([
      ['gcode'],
      ['probing', 'spindle'],
      ['calibration'],
      ['quickCuts', 'console', 'machineSettings'],
    ])

    // Spindle to its own pane's right edge would make a fifth pane: the zone is hatched with its
    // label, the drop springs back and says why
    await settled(dock)
    const second = (await panes.nth(1).boundingBox())!
    await dragTo(page, spindle, second.x + second.width - 12, second.y + second.height * 0.6)
    await expect(zone).toHaveAttribute('data-drop-kind', 'edge')
    await expect(zone).toHaveAttribute('data-refused')
    await expect(zone).toHaveText('At most 4 panes')
    await expect(dock).toHaveAttribute('data-drop-refused')
    await capture(page, 'refused-1920', undefined, 'rl7')
    await page.mouse.up()
    await expect(zone).toHaveCount(0)
    await expect(dock.locator('[data-back]')).toHaveCount(0)
    await expect(dock.getByRole('tablist')).toHaveCount(4)
    await expect(
      dock.getByRole('status').filter({ hasText: 'Not moved: At most 4 panes' }),
    ).toHaveCount(1)

    // 1280 (the wide class's own two panes): gCode to the first pane's left edge needs 28 + 24 +
    // 18 rem, more than the dock has (the panes fold at this width, RL6): refused, no room
    await page.setViewportSize({ width: 1600, height: 1000 })
    await expect(dock.getByRole('tablist')).toHaveCount(2)
    expect((await dock.boundingBox())!.width / 16).toBeLessThan(28 + 24 + 18 + 0.2)
    await settled(dock)
    const narrow = (await panes.first().boundingBox())!
    await dragTo(
      page,
      dock.getByRole('tab', { name: 'gCode' }),
      narrow.x + 12,
      narrow.y + narrow.height * 0.6,
    )
    await expect(zone).toHaveAttribute('data-refused')
    await expect(zone).toHaveText('No room')
    await capture(page, 'refused-1280', undefined, 'rl7')
    await page.mouse.up()
    await expect(zone).toHaveCount(0)
    await expect(dock.getByRole('tablist')).toHaveCount(2)
    await expect(dock.getByRole('status').filter({ hasText: 'Not moved: No room' })).toHaveCount(1)

    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
