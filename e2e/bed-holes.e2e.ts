// The bed's holes in the real app (hardening DF198 BH2) on the virtual machine: a 3020 (300 × 200
// travel, homing to the back right) with the bed-hole-pattern doc's worked example (BQ1 open: a
// fixture, not the user's bed), the board placed at X 22.8, Y 17 (its stock hole (14, 13) over
// B2). Plan: the Views menu offers Bed holes, on; switching it off and on. Run: home, set X/Y zero
// at the stock corner; the Views menu offers Bed holes there too. Windows stay hidden (fixture).
// With DFYOM_BH2_SHOTS=<dir>: bh2-plan and bh2-run, light and dark, at 1280 wide.
// Doc: docs/modes/bed-hole-pattern.md#2-see-the-bed
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_BH2_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** With DFYOM_BH2_SHOTS: `name`-light.png and -dark.png (the theme set as Settings does). */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

/** The Views menu's Bed holes toggle: checked or not; the menu closed after. */
async function bedToggle(page: Page): Promise<string | null> {
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.getByRole('button', { name: 'Views' }).click()
  const item = page.getByRole('menuitemcheckbox', { name: 'Bed holes' })
  await expect(item).toBeVisible()
  const checked = await item.getAttribute('aria-checked')
  await page.keyboard.press('Escape')
  return checked
}

test('bed holes (DF198 BH2): drawn in Plan through the placement and in Run in the machine frame @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '288',
      width: '160',
      thickness: '12',
      material: { name: 'Birch ply', class: 'softwood' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      maxStickout: '30',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      bed: {
        grids: [{ at: ['16.8', '10'], pitch: ['20', '20'], count: [15, 10] }],
        holeDiameter: '6.5',
        thread: 'M6',
        bolt: { headDiameter: '10', headHeight: '8' },
      },
    },
  })
  await call(page, 'project.create', { name: 'Jewellery box', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Box layer',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.5' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const setupId = (await call<{ plan: { setups: { id: string }[] } }>(page, 'plan.get', { planId }))
    .plan.setups[0]!.id
  await call(page, 'plan.setup.update', { planId, setupId, placement: { x: '22.8', y: '17' } })

  // ── Plan: the holes through the placement; the toggle ────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 64, y: 12 } })
  expect(await bedToggle(page)).toBe('true')
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Bed holes' }).click()
  expect(await bedToggle(page)).toBe('false')
  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Bed holes' }).click()
  expect(await bedToggle(page)).toBe('true')
  await viewport.getByRole('button', { name: 'Views' }).click()
  await page.getByRole('menuitem', { name: 'Top' }).click()
  await shots(page, 'bh2-plan')

  // ── Run: home, X/Y zero at the stock corner; the holes in the machine frame ─────────────
  await page.getByRole('radio', { name: 'Run' }).click()
  const machineGroup = page.getByRole('group', { name: 'Machine', includeHidden: true })
  const runInspector = page.getByRole('complementary', { name: 'Inspector', includeHidden: true })
  const dro = runInspector.getByRole('table', { name: 'Position', includeHidden: true })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(navigator.getByText('Homed', { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(machineGroup.getByText('Idle')).toBeVisible()
  // the stock corner at the placement: MPos (−300 + 22.8, −200 + 17)
  await call(page, 'run.machine.jog', { to: [-277.2, -183, -40], feed: 5000 })
  await expect
    .poll(async () => (await call<{ mpos: number[] }>(page, 'run.status.get')).mpos)
    .toEqual([-277.2, -183, -40])
  await expect(machineGroup.getByText('Idle')).toBeVisible()
  for (const axis of ['X', 'Y']) await dro.getByRole('button', { name: `Set ${axis} zero` }).click()
  expect(await bedToggle(page)).toBe('true')
  await viewport.getByRole('button', { name: 'Fit' }).click()
  await shots(page, 'bh2-run')
})
