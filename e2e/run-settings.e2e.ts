// Run's "Machine settings" (v0.5 RV2) in the real app on the virtual machine (no hardware): the
// settings edit the library machine (Save), and the controller's $$ shows read-only with names,
// units and a line to copy where the machine differs. Hardening DF228 RL8: the settings are the
// dock's last tab, not a group in the inspector; one column in a narrow pane, their sub-groups
// flowing into columns in a wide one (one pane after the others merge into it), at 2400 and 1600 (1920 and 1280 at the old 13 px root, DF393).
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: rl8-{narrow,wide}-{2400,1600}-{light,dark}.png
// there (the dock maximised). Doc: docs/conventions/ui.md#run-settings-v05-rv2,
// docs/modes/run-layout.md#implementation-rl8
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

// the virtual machine reports GRBL's defaults with this machine's travel and rates ($110 = 5000);
// X travel 790 here differs from the controller's 800
const ROUTER = {
  name: 'Router',
  controller: 'grbl',
  travel: { x: '800', y: '600', z: '100' },
  maxFeedRate: { x: '5000', y: '5000', z: '1000' },
  spindle: { control: 'gcode', minSpeed: '6200', maxSpeed: '24000' },
  programUnits: 'mm',
  toolChanger: 'none',
  homingCorner: 'backRight',
  pullOff: '1',
  softLimits: true,
  probePlateThickness: '10',
}

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

/** The distinct left edges (px, rounded) of the tab's sub-groups: one per column. */
async function columns(panel: Locator): Promise<number> {
  const lefts = await panel
    .locator('[data-settings-columns] > *')
    .evaluateAll((els) =>
      els.map((e) =>
        Math.round(
          (e as unknown as { getBoundingClientRect(): { left: number } }).getBoundingClientRect()
            .left,
        ),
      ),
    )
  return new Set(lefts).size
}

/**
 * Scrolls the tab's body to its top or its bottom. Playwright's scrollIntoViewIfNeeded also scrolls
 * the viewport element (overflow hidden, but scrollable by script), which would shift the whole
 * dock out of place; this scrolls the tab alone and puts every ancestor back.
 */
async function scrollTab(panel: Locator, to: 'top' | 'bottom'): Promise<void> {
  await panel.locator('[data-run-tab]').evaluate((el, end) => {
    type Box = { scrollTop: number; scrollHeight: number; parentElement: Box | null }
    const tab = el as unknown as Box
    tab.scrollTop = end === 'top' ? 0 : tab.scrollHeight
    for (let e = tab.parentElement; e !== null; e = e.parentElement) e.scrollTop = 0
  }, to)
}

/** The window with the dock maximised, light and dark (`rl8-<state>-<theme>.png`). */
async function capture(page: Page, dock: Locator, state: string): Promise<void> {
  if (SHOTS === undefined) return
  const maximise = dock.getByRole('button', { name: 'Maximise dock' })
  await maximise.click()
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/rl8-${state}-${theme}.png` })
  }
  await maximise.click()
  await expect(maximise).toHaveAttribute('aria-pressed', 'false')
}

/** Merges every pane into the first (each pane's first tab's context menu, keyboard). */
async function onePane(page: Page, dock: Locator): Promise<void> {
  for (let n = await dock.getByRole('tablist').count(); n > 1; n--) {
    await dock
      .getByRole('tablist')
      .nth(n - 1)
      .getByRole('tab')
      .first()
      .focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Merge pane into the left one' }).click()
    await expect(dock.getByRole('tablist')).toHaveCount(n - 1)
  }
}

test('RV2, DF228 RL8: the Machine settings tab saves the library machine and shows the controller $$ @run @library', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // 2400 px: at the designed 16 px root (DF393) a 1920 px window gives the third pane about 38 rem
  await page.setViewportSize({ width: 2400, height: 1350 })
  const added = await call(page, 'library.machine.add', { values: ROUTER })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  const id = (added as { value: { id: string } }).value.id

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const dock = page.getByRole('region', { name: 'Dock' })
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByRole('group', { name: 'Machine' })).toBeVisible()

  // RL8: not in the inspector; the last tab of the extra-wide third pane, Quick cuts selected there
  await expect(inspector.getByRole('region', { name: 'Run' })).toBeVisible()
  await expect(inspector.getByText('Machine settings')).toHaveCount(0)
  const third = dock.getByRole('tablist', { name: 'Dock tabs, pane 3 of 3' })
  await expect(third.getByRole('tab')).toHaveText([
    'Quick cuts',
    'gCode',
    'Console',
    'Machine settings',
  ])
  await expect(third.getByRole('tab', { name: 'Quick cuts' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const tab = dock.getByRole('tab', { name: 'Machine settings' })
  await tab.click()
  const group = dock.getByRole('tabpanel', { name: 'Machine settings' })
  // the third pane (28 of 64 rem of minimums, about 47 rem here) already takes two columns
  await expect(group.getByRole('heading', { name: 'Probe' })).toBeVisible()
  expect(await columns(group)).toBe(2)
  // a narrow pane (moved beside Spindle, about 30 rem): one column
  await tab.focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Move to the pane on the left' }).click()
  await expect(
    dock.getByRole('tablist', { name: 'Dock tabs, pane 2 of 3' }).getByRole('tab'),
  ).toHaveText(['Spindle', 'Machine settings'])
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => columns(group)).toBe(1)

  // an edit is a draft until saved: the library machine gets it
  const travelX = group.getByRole('combobox', { name: 'Travel X' })
  await travelX.fill('790')
  await travelX.press('Enter')
  await expect(group.getByText('Unsaved')).toBeVisible()
  await group.getByRole('button', { name: 'Save' }).click()
  await expect(group.getByText('Unsaved')).toHaveCount(0)
  const got = (await call(page, 'library.machine.get', { id })) as {
    ok: boolean
    value: { travel: { x: { source: string } } }
  }
  expect(got.ok).toBe(true)
  expect(got.value.travel.x.source).toBe('790')
  // DF581: the acceleration, the assumed value shown in an empty field (DF562)
  await expect(group.getByRole('combobox', { name: 'Acceleration Z' })).toHaveAttribute(
    'placeholder',
    'Assumed: 100',
  )

  // the controller's $$: names, units, the difference and its line to copy
  const table = group.getByRole('table', { name: 'Controller settings' })
  await expect(table.getByRole('rowheader', { name: /\$110 X max rate/ })).toBeAttached()
  await expect(table.getByRole('rowheader', { name: /\$22 Homing cycle enable/ })).toBeAttached()
  const x = table.getByRole('row', { name: /\$130/ })
  await expect(x).toHaveAttribute('data-differs', '')
  await expect(x.getByRole('button', { name: 'Copy $130=790' })).toBeAttached()
  await expect(table.getByRole('row', { name: /\$110/ })).not.toHaveAttribute('data-differs', '')
  // DF229 HL2: each setting with its name and an (i) holding its help tip (it was the visible
  // description, DF175)
  await expect(
    table.getByRole('button', { name: 'About $27 Homing switch pull-off distance' }),
  ).toBeVisible()
  await expect(table.locator('[data-setting-description]')).toHaveCount(0)
  // DF174: the controller's $I (the virtual machine's default build)
  const info = group.getByRole('region', { name: 'Controller' })
  await expect(info.getByText(/^Grbl 1\.1h\./)).toBeAttached()
  await expect(info.getByText(/V Variable spindle/)).toBeAttached()
  await expect(info.getByText('planner 15 blocks · RX buffer 128 bytes')).toBeAttached()
  await expect(info.locator('[data-forced-origin]')).toHaveCount(0)
  await scrollTab(group, 'top')
  await capture(page, dock, 'narrow-2400')

  // a wide pane: the other panes merged into the first, the sub-groups flow into columns
  await onePane(page, dock)
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => columns(group)).toBeGreaterThanOrEqual(3)
  // the bar stays at the top: Save is in view after the tab scrolls
  await scrollTab(group, 'bottom')
  await expect(group.getByRole('heading', { name: 'Probe' })).not.toBeInViewport()
  await expect(group.getByRole('button', { name: 'Save' })).toBeInViewport()
  await scrollTab(group, 'top')
  await capture(page, dock, 'wide-2400')

  // 1600 (wide class, its own layout; 1280 px at the old 13 px root, DF393: at 16 px a 1280 px
  // dock folds its third pane into one, RL6): the first of two panes holds the tab, narrow
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect(dock.getByRole('tablist')).toHaveCount(2)
  await tab.click()
  await expect(dock.getByRole('tablist').first().getByRole('tab').last()).toHaveText(
    'Machine settings',
  )
  expect(await columns(group)).toBe(1)
  await scrollTab(group, 'top')
  await capture(page, dock, 'narrow-1600')
  await onePane(page, dock)
  await tab.click()
  await expect.poll(() => columns(group)).toBeGreaterThanOrEqual(2)
  await scrollTab(group, 'top')
  await capture(page, dock, 'wide-1600')

  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
