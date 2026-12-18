// Pass presets in the Plan dock (v0.7 PW12, docs/plans/proposal-plan-workbench.md#presets) in the
// built app, hidden like every window: the Presets tab ranks the shown pass's presets; Save as
// preset… saves Pocket 1's clearing values to the library; Pocket 2 applies it; saving it again
// under the same name (Replace) shows Preset changed in Pocket 2, and Update applies the new
// revision. With DFYOM_PW12_SHOTS=<dir> it writes the review captures (1280 × 800, light and dark).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw12
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, openInspectorGroup } from './app.fixture'

const SHOTS = process.env['DFYOM_PW12_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures of the window as it is. */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.mouse.move(1, 1)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

/** A walnut block with two pockets, a 6 mm flat end mill (auto: the calculator), a machine, the plan. */
async function twoPocketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Walnut block',
      shape: 'block',
      length: '160',
      width: '80',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '22',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router 3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '800' },
      rigidity: 'hobby',
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Presets', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  for (const x of ['40', '120'])
    await call('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center: [x, '40'], length: '50', width: '40', cornerRadius: '4' },
      depth: '6',
    })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

/** Plan mode with pocket `n` selected; its dock's Presets tab. */
async function presetsOf(page: Page, n: number): Promise<Locator> {
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: new RegExp(`^Pocket ${n}`) }).click()
  await expect(inspector.getByRole('heading', { name: `Pocket ${n}` })).toBeVisible()
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  await openInspectorGroup(dock, 'Presets')
  const tab = dock.getByRole('region', { name: 'Presets', exact: true })
  await expect(tab.getByRole('list', { name: 'Clearing presets' })).toBeVisible()
  return tab
}

test('PW12: save a pass as a preset, apply it in another operation, Update after an edit @plan', async ({
  dfyom,
}) => {
  test.setTimeout(200_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await twoPocketPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // Pocket 1: built-ins ranked for its clearing pass (hardwood, flat end mill)
  let tab = await presetsOf(page, 1)
  const list = tab.getByRole('list', { name: 'Clearing presets' })
  await expect(list.getByText('Clearing · Hardwood · flat', { exact: true })).toBeVisible()
  await expect(list.getByText('Built-in').first()).toBeVisible()
  await shoot(page, 'pw12-presets')

  // Save as preset…
  await tab.getByRole('button', { name: 'Save as preset…' }).click()
  let dialog = page.getByRole('dialog', { name: 'Save as preset' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Walnut clearing')
  await shoot(page, 'pw12-save-as-preset')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()
  const mine = tab.getByRole('listitem').filter({ hasText: 'Walnut clearing' })
  // saved from the calculator's values (auto mode, nothing entered): Recommended
  await expect(mine.getByText('Recommended')).toBeVisible()

  // Pocket 2 applies it
  tab = await presetsOf(page, 2)
  const row = tab.getByRole('listitem').filter({ hasText: 'Walnut clearing' })
  await row.getByRole('button', { name: 'Apply Walnut clearing' }).click()
  const applied = tab.getByRole('group', { name: 'Applied preset Walnut clearing' })
  await expect(applied).toBeVisible()
  await expect(row.getByText('Applied')).toBeVisible()

  // edited: Pocket 1 saves it again under its name (Replace)
  tab = await presetsOf(page, 1)
  await tab.getByRole('button', { name: 'Save as preset…' }).click()
  dialog = page.getByRole('dialog', { name: 'Save as preset' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Walnut clearing')
  await dialog.getByRole('button', { name: 'Replace', exact: true }).click()
  await expect(dialog).toBeHidden()

  // Pocket 2: Preset changed, Update applies the new revision
  tab = await presetsOf(page, 2)
  await expect(tab.getByText('Preset changed')).toBeVisible()
  await tab.getByRole('group', { name: 'Applied preset Walnut clearing' }).scrollIntoViewIfNeeded()
  await shoot(page, 'pw12-preset-changed')
  await tab.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(tab.getByText('Preset changed')).toBeHidden()
  await expect(tab.getByRole('group', { name: 'Applied preset Walnut clearing' })).toBeVisible()
})
