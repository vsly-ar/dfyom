// QoL research 2026-12-12 (hardening DF656–DF660), keyboard only, in the built app, hidden like
// every window: Cmd/Ctrl+Enter in the Stock dialog presses Create part after the typed field
// commits (Q3, DF656), and on the fresh part Cmd/Ctrl+Shift+A, "p", Enter adds Pocket 1, not a
// Facing (Q9, DF659); Add › Pocket by click leaves the focus in the new pocket's first field
// (Q5, DF658); Cmd/Ctrl+2 shows Plan start with Create plan focused and Enter creates the plan
// (Q2, DF657). Doc: docs/conventions/ui.md#keyboard-and-focus
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

test('Keyboard: Cmd/Ctrl+Enter creates the part, Cmd/Ctrl+Shift+A then "p" adds a pocket @design', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  // one machine in the library: Plan start preselects it (Q2)
  const machine = await page.evaluate(() =>
    // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call('library.machine.add', {
      values: {
        name: '3020',
        controller: 'grbl',
        travel: { x: '300', y: '200', z: '80' },
        maxFeedRate: { x: '2000', y: '2000', z: '600' },
        spindle: { control: 'gcode', maxSpeed: '12000' },
        programUnits: 'mm',
        toolChanger: 'none',
      },
    }),
  )
  expect(machine.ok).toBe(true)
  await page.keyboard.press('ControlOrMeta+N')
  const project = page.getByRole('dialog', { name: 'New project' })
  await project.getByRole('textbox', { name: 'Project name' }).fill('Keys')
  await page.keyboard.press('Enter')
  const stock = page.getByRole('dialog', { name: 'Stock' })
  await expect(stock).toBeVisible()
  const create = stock.getByRole('button', { name: 'Create part' })
  await expect(create).toHaveAttribute('aria-keyshortcuts', /^Enter (Meta|Control)\+Enter$/)
  // ── Q3: a typed length, then Cmd/Ctrl+Enter: the length commits and the part is created ──
  await stock.getByRole('combobox', { name: 'Length (X)', exact: true }).focus()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('120')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(stock).toBeHidden()
  await expect(navigator.getByText(/^Stock: 120 × /)).toBeVisible()

  // ── Q9: focus wherever the dialog left it; the first typed letter reaches the Add menu ──
  await page.keyboard.press('ControlOrMeta+Shift+A')
  await page.keyboard.press('p')
  await page.keyboard.press('Enter')
  await expect(navigator.getByRole('button', { name: /^Pocket 1/ }).first()).toBeVisible()
  await expect(navigator.getByRole('button', { name: /^Facing/ })).toHaveCount(0)

  // ── Q5 (DF658): Add › item by click focuses the new item's first field, as the keys do; the
  // closing menu's focus trap took it back to the body ──
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Pocket', exact: true }).click()
  const inspector = page.locator('[data-inspector-for="pocket2"]')
  await expect(inspector.locator('input').first()).toBeFocused()
  await page.waitForTimeout(300)
  await expect(inspector.locator('input').first()).toBeFocused()

  // ── Q2 (DF657): Cmd/Ctrl+2 shows Plan start with Create plan focused; Enter creates the plan ──
  // from a navigator row (a field takes Cmd+2 as typing): the row goes with Design mode
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .focus()
  await page.keyboard.press('ControlOrMeta+2')
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await expect(start.getByRole('button', { name: 'Create plan' })).toBeFocused()
  const shots = process.env['DFYOM_UX_SHOTS']
  if (shots !== undefined) {
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${shots}/df657-plan-start-focus.png` })
  }
  await page.keyboard.press('Enter')
  await expect(start).toBeHidden()
  expect(dfyom.rendererErrors).toEqual([])
})
