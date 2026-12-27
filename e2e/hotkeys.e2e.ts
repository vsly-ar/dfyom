// App hotkeys (hardening DF677) in the real app: the jog overlay over Design on the virtual
// machine (Ctrl/Cmd+J opens it with the focus, D jogs X+, Ctrl/Cmd+J closes it; Stop's key in
// Design), and Settings › Hotkeys (record a key, a refusal, Reset all). Windows stay hidden
// (fixture). With DFYOM_HK_SHOTS=<dir> each test writes one capture (light): hk-overlay.png,
// hk-settings.png.
// Docs: docs/conventions/ui.md#app-hotkeys-df677, #jog-overlay-df677, docs/plans/proposal-hotkeys.md
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_HK_SHOTS']
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('the jog overlay (DF677): Ctrl/Cmd+J over Design, D jogs X+, Ctrl/Cmd+J closes @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 800 })
  const added = await call(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '600', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      probePlateThickness: '10',
    },
  })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await expect(navigator.getByRole('combobox', { name: 'Machine' })).toHaveText('Router')
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()

  // DF1477, Run: the jog step's keys, and a key that only opens its dialog
  await navigator.getByRole('radio', { name: '1 mm', exact: true }).click()
  await page.keyboard.press('Alt+2')
  await expect(navigator.getByRole('radio', { name: '1 mm', exact: true })).not.toBeChecked()
  await expect(page.locator('[data-hotkey-notice]')).toContainText('Jog step larger')
  await shot(page, 'hk-step')
  await page.keyboard.press('Alt+1')
  await expect(navigator.getByRole('radio', { name: '1 mm', exact: true })).toBeChecked()
  for (const [key, name] of [
    ['Alt+z', 'Set work position'],
    ['Alt+x', 'Set X/Y zero'],
  ] as const) {
    await page.keyboard.press(key)
    const dialog = page.getByRole('dialog', { name })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }

  // Design: its letters are its own until the overlay has the focus
  await page.getByRole('radio', { name: 'Design' }).click()
  await page.keyboard.press(`${MOD}+j`)
  const overlay = page.getByRole('dialog', { name: 'Jog' })
  await expect(overlay).toBeVisible()
  await expect(overlay).toBeFocused()
  const x = overlay.getByRole('cell', { name: 'Machine position X' })
  const before = parseFloat((await x.textContent()) ?? '')
  await overlay.getByRole('radio', { name: '1 mm', exact: true }).click()
  await overlay.focus()
  await page.keyboard.press('d')
  await expect
    .poll(async () => parseFloat((await x.textContent()) ?? ''))
    .toBeCloseTo(before + 1, 3)
  await expect(overlay.getByRole('button', { name: 'Go to work zero' })).toBeVisible()
  await expect(overlay.getByRole('button', { name: 'Probe Z' })).toBeVisible()
  await shot(page, 'hk-overlay')
  await page.keyboard.press(`${MOD}+j`)
  await expect(overlay).toHaveCount(0)
})

test('Settings › Hotkeys (DF677): record a key, a refused key, Reset all @shell', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  const group = dialog.getByRole('region', { name: 'Hotkeys' })
  await group.scrollIntoViewIfNeeded()
  await group.getByRole('button', { name: 'Record a key for Home' }).click()
  await page.keyboard.press('Alt+k')
  await expect(group.locator('[data-hotkey-row="action-home"]')).toContainText(
    process.platform === 'darwin' ? '⌥K' : 'Alt+K',
  )
  await group.getByRole('button', { name: 'Reset all' }).click()
  await expect(group.locator('[data-hotkey-row="action-home"]')).toContainText(
    process.platform === 'darwin' ? '⌥H' : 'Alt+H',
  )
  // a changed key and a refusal, for the capture (taken last: a hidden window paints no more after it)
  await group.getByRole('button', { name: 'Record a key for Home' }).click()
  await page.keyboard.press('Alt+k')
  await group.getByRole('button', { name: 'Record a key for Probe Z' }).click()
  await page.keyboard.press('Alt+Shift+k')
  await expect(group.locator('[data-hotkey-row="action-probeZ"]')).toContainText(
    'No Shift on a machine key',
  )
  await shot(page, 'hk-settings')
})
