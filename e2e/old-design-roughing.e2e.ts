// A project file saved before PW8 part 2 (Design roughing on a pocket: its `roughingPass` and the
// `pocket1_roughing` operation; written by the app's core at commit 172e1e93, before roughing
// left Design) opens in the built app: the "Roughing moved to Plan" notice names the part, Design
// lists the pocket alone, and in Plan the roughing comes back as the pocket's Roughing pass (Add
// pass › Roughing, the Ø 8 auto tool) with the "rest" chip on the pocket's row and the Clearing
// fields in the Roughing pass's dock. The fixture is copied first (opening writes beside it).
// With DFYOM_PW8_DIR set it captures the rest chip and the Roughing pass dock (1280 × 800, light).
// Windows stay hidden (app.fixture.ts).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw8
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

const FIXTURE = resolve('e2e/fixtures/pre-pw8-design-roughing.dfyom')
// the same lid saved with its plan (the roughing machined as a plan operation of its own)
const PLAN_FIXTURE = resolve('e2e/fixtures/pre-pw8-design-roughing-plan.dfyom')
const SHOTS = process.env['DFYOM_PW8_DIR']

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

/** A carbide flat end mill with a hardwood preset (the fixture's stock is walnut). */
const flat = (diameter: number) => ({
  name: `Flat ${diameter}`,
  type: 'flatEndMill',
  diameter: String(diameter),
  fluteLength: '15',
  overallLength: '50',
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [
    {
      name: 'Hardwood',
      materialClass: 'hardwood',
      spindleSpeed: '12000',
      feedRate: String(400 * diameter),
      plungeRate: '300',
      stepdown: String(diameter / 2),
      stepover: String(diameter * 0.4),
    },
  ],
})

/** `name`.png of the window in the light theme (only with DFYOM_PW8_DIR). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const dir = resolve(SHOTS)
  mkdirSync(dir, { recursive: true })
  await page.evaluate(() => {
    const doc = (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document
    doc.documentElement.setAttribute('data-theme', 'light')
  })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(dir, `${name}.png`) })
}

test('a pre-PW8 file with Design roughing: the notice, then the roughing as a Plan pass @design @plan @library', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const file = join(dfyom.dataDir, 'Old roughing lid.dfyom')
  copyFileSync(FIXTURE, file)
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, file)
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
  for (const d of [3, 8]) await call('library.tool.add', { values: flat(d) })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  // ── open: the notice names the part; the design keeps the pocket, without its roughing ──────
  await navigator.getByRole('button', { name: 'Open project' }).click()
  const notice = page.getByRole('dialog', { name: 'Roughing moved to Plan' })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('had roughing set in Design')
  await expect(notice).toContainText('Add pass › Roughing')
  await notice.getByRole('button', { name: 'OK' }).click()
  await expect(notice).toBeHidden()
  await expect(page).toHaveTitle(/Old roughing lid/)
  const designRows = page
    .getByRole('list', { name: 'Operations in design order' })
    .getByRole('button', { name: /^Pocket \d/ })
  await expect(designRows).toHaveText([/^Pocket 1/])
  await expect(navigator.getByRole('button', { name: /with roughing/ })).toHaveCount(0)
  // the fixture's part (part-3): the roughing operation and the pocket's roughing are gone
  const listed = await call<{ operations: Record<string, unknown>[] }>('design.operation.list', {
    partId: 'part-3',
  })
  expect(listed.operations.map((o) => o['id'])).toEqual(['pocket1'])
  expect(listed.operations[0]).not.toHaveProperty('roughingPass')

  // ── Plan: a new plan, the pocket's Roughing pass (Add pass › Roughing) ────────────────────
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
  const pocketRow = list.getByRole('button', { name: /^Pocket 1/ })
  // one row, no rest chip yet: the dropped roughing is not machined
  await expect(pocketRow).toHaveCount(1)
  await expect(pocketRow).not.toContainText('rest')
  await pocketRow.click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await dock.getByRole('button', { name: 'Add pass' }).click()
  await page.getByRole('menuitem', { name: 'Roughing' }).click()
  await expect(passes.getByRole('button')).toHaveText([/Roughing/, /Clearing/, /Walls/])
  await expect(passes.getByRole('button', { name: /^Roughing, Flat 8/ })).toBeVisible()
  // the pocket's row carries the rest chip again (from the machining view)
  await expect(pocketRow).toContainText('rest')
  await expect(pocketRow).toHaveAccessibleName(/Cuts only what Pocket 1 · roughing left/)
  await shoot(page, 'pw8-rest-chip')

  // the Roughing pass: its tool, its stock and the Clearing pass's fields
  await passes.getByRole('button', { name: /^Roughing/ }).click()
  await expect(dock.getByRole('combobox', { name: 'Roughing tool' })).toHaveText(/Flat 8/)
  const clearing = dock.getByRole('region', { name: 'Clearing' })
  await expect(clearing.getByRole('radiogroup', { name: 'Cut direction' })).toBeVisible()
  await expect(clearing.getByRole('radiogroup', { name: 'Entry' })).toBeVisible()
  await clearing.getByRole('radio', { name: 'Conventional' }).click()
  type Plan = { setups: { passes: { type: string; params: Record<string, unknown> }[] }[] }
  const planId = (await call<{ plans: { id: string }[] }>('plan.list', {})).plans[0]!.id
  await expect
    .poll(
      async () =>
        (await call<{ plan: Plan }>('plan.get', { planId })).plan.setups
          .flatMap((x) => x.passes)
          .find((p) => p.type === 'rough')?.params['direction'],
    )
    .toBe('conventional')
  await clearing.getByRole('radiogroup', { name: 'Entry' }).scrollIntoViewIfNeeded()
  await shoot(page, 'pw8-rough-pass-clearing')
  expect(dfyom.rendererErrors).toEqual([])
})

test('a pre-PW8 plan with roughing: one Roughing pass, the same cut, one roughing section @design @plan @library', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const file = join(dfyom.dataDir, 'Old roughing lid with plan.dfyom')
  copyFileSync(PLAN_FIXTURE, file)
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, file)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const call = async <T>(name: string, args: object): Promise<T> => {
    const r = await page.evaluate(
      ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
      [name, args] as const,
    )
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return (r as { value: T }).value
  }
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Open project' }).click()
  const notice = page.getByRole('dialog', { name: 'Roughing moved to Plan' })
  await expect(notice).toContainText('had roughing set in Design')
  await expect(notice).toContainText('the cut is unchanged')
  await notice.getByRole('button', { name: 'OK' }).click()
  await expect(notice).toBeHidden()

  // Plan: the pocket alone, with its Roughing pass (the old roughing's Ø 8 tool) and rest chip
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const list = navigator
    .getByRole('list', { name: 'Setups in machining order' })
    .getByRole('list', { name: 'Plan operations in machining order' })
  const rows = list.getByRole('button', { name: /^Pocket 1/ })
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('rest')
  await rows.click()
  const dock = page.getByRole('region', { name: 'Dock' })
  // DF880: the Roughing pass's finding (wall margin below its stock to leave) dots the Passes tab
  const passesTab = dock.getByRole('tab', { name: planDockTab('Passes') })
  await expect(passesTab).toHaveAccessibleName(/has warnings/)
  await passesTab.click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await expect(passes.getByRole('button')).toHaveText([/Roughing/, /Clearing/, /Walls/])
  await expect(passes.getByRole('button', { name: /^Roughing, Flat 8/ })).toBeVisible()

  // the program: one roughing section (Flat 8), before the pocket's own clearing
  const planId = (await call<{ plans: { id: string }[] }>('plan.list', {})).plans[0]!.id
  const target = join(dfyom.dataDir, 'lid.nc')
  await call('plan.export', { planId, target })
  const lines = readFileSync(target, 'utf8').split('\n')
  expect(lines.filter((l) => l === '(Pocket 1 - roughing)')).toHaveLength(1)
  expect(lines.indexOf('(Pocket 1 - roughing)')).toBeLessThan(lines.indexOf('(Pocket 1)'))
  expect(lines.filter((l) => /^\(Tool \d+:/.test(l))).toHaveLength(2)
  expect(dfyom.rendererErrors).toEqual([])
})
