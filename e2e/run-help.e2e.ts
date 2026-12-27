// Help tips in Run (DF229 HL4, docs/plans/proposal-help-tips.md#hl4-run-controls): on the virtual
// machine, a control tooltip is the name and one short line (Set X zero), and the Homing section's
// (i) is a compact help tip whose More › opens the Help window on "Homing". Windows stay hidden.
// With DFYOM_HL4_SHOTS=<dir>: hl4-run-control-tip and hl4-run-info-tip, light and dark, 1280 × 800.
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_HL4_SHOTS']

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

/** Shoots the window in light and dark with whatever is open (captures only). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

test('HL4: a Run control tooltip is name + line; a Run (i) More › opens its article @run @shell', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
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
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()

  // a control tooltip: the name and one short line, no sentence
  const setX = inspector.getByRole('table', { name: 'Position' }).getByRole('button', {
    name: 'Set X zero',
  })
  await setX.hover()
  const control = page.locator('[data-control][data-state][data-side]', { hasText: 'Set X zero' })
  await expect(control).toBeVisible()
  // DF1518: with its key
  const key = process.platform === 'darwin' ? '⌥⇧X' : 'Alt+Shift+X'
  await expect(control).toHaveText(`Set X zero${key}Work X 0 here (G54) · nothing moves`)
  await shoot(page, 'hl4-run-control-tip')
  await page.mouse.move(640, 790)
  await expect(control).toHaveCount(0)

  // the Homing (i): a compact help tip; More › opens the Help window on its article
  await navigator.getByRole('button', { name: 'About Homing' }).hover()
  const tip = page.getByRole('tooltip')
  await expect(tip).toContainText('finds machine zero at each limit switch')
  await shoot(page, 'hl4-run-info-tip')
  const opened = dfyom.app.waitForEvent('window')
  await tip.getByRole('button', { name: 'More in Help' }).click()
  const help = await opened
  await help.waitForLoadState('domcontentloaded')
  await expect(help.getByRole('heading', { level: 1 })).toHaveText('Homing')
})
