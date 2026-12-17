// Roughing as a Plan pass (PW8; formerly Design's Roughing accordion, hardening DF122 R2): a
// pocket in Design has no roughing setting; in Plan its Passes tab adds a Roughing pass (Add pass ›
// Roughing), which takes the largest library end mill that fits (Auto) and leaves its stock to
// leave; the Roughing row shows its own tool; the program cuts the roughing first with its tool.
// With DFYOM_PW8_SHOTS set it captures the roughing pass in the dock at 1280 × 800, light and dark.
// Windows stay hidden (app.fixture.ts).
// Docs: docs/plans/proposal-plan-workbench.md#implementation-pw8, docs/modes/roughing.md#ui,
// docs/conventions/ui.md
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

const SHOTS = process.env['DFYOM_PW8_SHOTS']

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

/** A carbide flat end mill with an aluminum preset (the new stock's default material). */
const flat = (diameter: number) => ({
  name: `Flat ${diameter}`,
  type: 'flatEndMill',
  diameter: String(diameter),
  fluteLength: '12',
  overallLength: '50',
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [
    {
      name: 'Alu',
      materialClass: 'aluminum',
      spindleSpeed: '18000',
      feedRate: String(150 * diameter),
      plungeRate: '200',
      stepdown: String(diameter / 4),
      stepover: String(diameter * 0.4),
    },
  ],
})

/** `name`-light.png and -dark.png of the window (only with DFYOM_PW8_SHOTS). */
async function shoot(page: Page, name: string, to = SHOTS): Promise<void> {
  if (to === undefined) return
  const dir = resolve(to)
  mkdirSync(dir, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(dir, `${name}-${theme}.png`) })
  }
}

test('roughing: a Plan pass of the pocket, its own tool and stock, export @plan @library', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  await dfyom.app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = ((...args: unknown[]) => {
      const o = (args.at(-1) ?? {}) as { defaultPath?: string }
      const name = (o.defaultPath ?? 'out.nc').split(/[\\/]/).at(-1)!
      return Promise.resolve({ canceled: false, filePath: `${dir}/${name}` })
    }) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = async <T>(name: string, args: object): Promise<T> => {
    const r = await page.evaluate(
      ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
      [name, args] as const,
    )
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return (r as { value: T }).value
  }
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  // a Ø 3 for the pocket's R 1.5 corners and a Ø 8 for its roughing
  for (const d of [3, 8]) await call('library.tool.add', { values: flat(d) })

  // ── a 100 × 72 × 12 part with a 60 × 40 pocket, 6 deep, R 1.5 corners ─────────────────────
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Roughing')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const stock = page.getByRole('dialog', { name: 'Stock' })
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '100')
  await setField(setup, 'Width (Y)', '72')
  await setField(setup, 'Thickness (Z)', '12')
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()
  await navigator.getByRole('button', { name: 'Add pocket' }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await setField(inspector, 'Length (X)', '60')
  await setField(inspector, 'Width (Y)', '40')
  await setField(inspector, 'Depth', '6')
  await setField(inspector, 'Corner radius', '1.5')
  // PW8: Design has no Roughing accordion any more
  await expect(inspector.getByRole('button', { name: /^Roughing/ })).toHaveCount(0)

  // ── Plan: Add pass › Roughing on the pocket ────────────────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'New machine…' }).click()
  const newMachine = page.getByRole('dialog', { name: 'New machine' })
  await newMachine.getByRole('textbox', { name: 'Name' }).fill('Router')
  await setField(newMachine, 'Travel Z', '100')
  await newMachine.getByRole('button', { name: 'Add machine' }).click()
  await expect(newMachine).toBeHidden()
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const list = navigator
    .getByRole('list', { name: 'Setups in machining order' })
    .getByRole('list', { name: 'Plan operations in machining order' })
  // one row: the roughing is a pass of the pocket, not an operation of its own
  await expect(list.getByRole('button', { name: /^Pocket 1/ })).toHaveCount(1)
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await dock.getByRole('button', { name: 'Add pass' }).click()
  await page.getByRole('menuitem', { name: 'Roughing' }).click()
  await expect(passes.getByRole('button')).toHaveText([/Roughing/, /Clearing/, /Walls/])
  // its own tool: the Ø 8 (the auto choice when added), shown on its row
  await expect(passes.getByRole('button', { name: /^Roughing, Flat 8/ })).toBeVisible()
  // the pocket's row: the rest chip (it cuts only what the roughing left)
  await expect(list.getByRole('button', { name: /^Pocket 1/ })).toContainText('rest')
  await passes.getByRole('button', { name: /^Roughing/ }).click()
  await expect(dock.getByRole('combobox', { name: 'Roughing tool' })).toHaveText(/Flat 8/)
  // its clearing values: the Clearing pass's fields
  await expect(
    dock
      .getByRole('region', { name: 'Clearing' })
      .getByRole('radiogroup', { name: 'Cut direction' }),
  ).toBeVisible()
  const radial = dock
    .getByLabel('Stock to leave, walls', { exact: true })
    .and(dock.locator('input'))
  await expect(radial).toHaveAttribute('placeholder', 'Default')
  await setField(dock, 'Stock to leave, walls', '0.4')
  type Plan = {
    setups: { passes: { type: string; params: Record<string, { source?: string }> }[] }[]
  }
  const roughPass = async () =>
    (await call<{ plan: Plan }>('plan.get', { planId: await planIdOf() })).plan.setups
      .flatMap((x) => x.passes)
      .find((p) => p.type === 'rough')
  const planIdOf = async () =>
    (await call<{ plans: { id: string }[] }>('plan.list', {})).plans[0]!.id
  await expect.poll(async () => (await roughPass())?.params['stockRadial']?.source).toBe('0.4')
  await shoot(page, 'pw8-rough-pass')

  // ── generate and export: the Ø 8 roughs first, the Ø 3 cuts the rest ─────────────────────
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await navigator
    .getByRole('button', { name: /^Export (.* )?gCode…$/ })
    .first()
    .click()
  await expect(page.getByRole('dialog', { name: 'gCode exported' })).toBeVisible({
    timeout: 30_000,
  })
  const file = readdirSync(dfyom.dataDir).find((f) => f.endsWith('.nc'))!
  const program = readFileSync(join(dfyom.dataDir, file), 'utf8')
  expect(program).toContain('(Tool 1: Flat 8, dia 8 mm, min stickout ')
  expect(program).toContain('(Tool 2: Flat 3, dia 3 mm, min stickout ')
  expect(program.indexOf('(Pocket 1 - roughing)')).toBeLessThan(program.indexOf('(Pocket 1)'))
  expect(dfyom.rendererErrors).toEqual([])
})
