// UX audit 2026-12-08 fixes in the built app, hidden like every window (hardening DF300–DF304):
// a part machined from the top and the bottom, its plan's spindle speed past the machine on two
// operations: one card naming both with one fix (one undo step); the Drawing without a toolpath
// offers Generate; the navigator's plan time; the Add pass menu's groups; Export all setups from
// the export outcome, one file per setup. With DFYOM_UXB_SHOTS=<dir> it writes light and dark
// captures at 1280 × 800. DF650 (UX audit 2026-12-12 H2): an operation no library tool fits shows
// its error on the empty Drawing, not Generate toolpaths.
// Docs: docs/conventions/ui.md#warnings-and-dfm, docs/conventions/ui.md#plan-mode-task-37,
// docs/plans/proposal-plan-workbench.md#implementation-pw9
import { existsSync, statSync } from 'node:fs'
import type { ElectronApplication, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

const SHOTS = process.env['DFYOM_UXB_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures of the window. */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(1, 1)
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
  await page.evaluate(() =>
    (
      globalThis as unknown as {
        document: { documentElement: { removeAttribute(n: string): void } }
      }
    ).document.documentElement.removeAttribute('data-theme'),
  )
}

/** The export dialog answers the suggested file name in `dir`. */
async function stubExportDialog(app: ElectronApplication, dir: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = ((...args: unknown[]) => {
      const options = args.at(-1) as { defaultPath?: string }
      const name = (options.defaultPath ?? 'out.nc').split(/[\\/]/).at(-1)!
      return Promise.resolve({ canceled: false, filePath: `${folder}/${name}` })
    }) as typeof dialog.showSaveDialog
  }, dir)
}

test('UX audit 2026-12-08: one card per cause with its fix, Generate on the empty Drawing, plan time, Add pass groups, Export all setups @plan', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await stubExportDialog(dfyom.app, dfyom.dataDir)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)

  // ── a part with a top facing and pocket and a bottom facing; its plan ────────────────────────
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
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu finish',
          materialClass: 'aluminum',
          spindleSpeed: '10000',
          feedRate: '800',
          plungeRate: '200',
          stepdown: '1',
          stepover: '3',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '12000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Two sides', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Two sides',
    stockLibraryItemId: stock.id,
  })
  await call('design.facing.add', { partId, depth: '0.5' })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '25' },
    depth: '4',
  })
  await call('design.facing.add', { partId, on: 'stock.bottom', depth: '0.5' })
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  // the top's two operations at 18000 rpm, past the machine's 12000
  const ops = (
    await call<{ operations: { id: string; designOperationIds: string[] }[] }>(
      'plan.operation.list',
      { planId },
    )
  ).operations.filter((o) => ['facing1', 'pocket1'].includes(o.designOperationIds[0] ?? ''))
  expect(ops).toHaveLength(2)
  for (const o of ops)
    await call('plan.operation.update', {
      planId,
      planOperationId: o.id,
      passes: [{ feeds: { overrides: { spindleSpeed: '18000' } } }],
    })
  const spindleFindings = async () =>
    (
      await call<{ warnings: { rule?: string }[] }>('plan.warning.list', { planId })
    ).warnings.filter((w) => w.rule === 'spindleRange').length
  expect(await spindleFindings()).toBe(2)

  // ── DF300: one card for both operations, one fix for both, one undo step ────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const checks = inspector.getByRole('list', { name: 'Plan checks' })
  const card = checks.locator(':scope > li').filter({ hasText: 'Spindle speed out of range' })
  await expect(card).toHaveCount(1)
  // DF583: the subject names them once and opens their list
  const subject = card.getByRole('button', { name: /Facing 1, Pocket 1|Pocket 1, Facing 1/ })
  await expect(subject).toBeVisible()
  await expect(card.getByRole('button', { name: /^Show the/ })).toHaveCount(0)
  await subject.click()
  await expect(subject).toHaveAttribute('aria-expanded', 'true')
  await expect(
    card
      .getByRole('list', { name: 'Operations with Spindle speed out of range' })
      .getByRole('button'),
  ).toHaveCount(2)
  await shoot(page, 'df300-grouped-card')
  await card.getByRole('button', { name: 'Use 12000 rpm' }).click()
  await expect.poll(spindleFindings).toBe(0)
  await expect(card).toHaveCount(0)
  // one undo step brings both back
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(spindleFindings).toBe(2)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(spindleFindings).toBe(0)

  // ── DF302: the Drawing without a toolpath offers Generate ─────────────────────────────────────
  const list = navigator.getByRole('list', { name: 'Plan operations of Top in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Drawing' }).click()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  const empty = sheet.getByTestId('drawing-empty')
  await expect(empty).toContainText('No toolpath')
  await shoot(page, 'df302-drawing-empty')
  await empty.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await expect(sheet.getByTestId('drawing-empty')).toHaveCount(0)
  await expect(sheet.locator('[data-dim]').first()).toBeAttached()

  // ── DF301: the whole plan's time in the navigator ─────────────────────────────────────────────
  const total = navigator.locator('[data-plan-total]')
  await expect(total).toContainText(/≈ .+ · 2 setups · 1 tool/)
  await expect(total.getByRole('button', { name: 'About Plan time' })).toHaveAccessibleDescription(
    /Bottom .+, Top /,
  )
  await shoot(page, 'df301-plan-time')

  // ── DF304: the Add pass menu's groups ──────────────────────────────────────────────────────────
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  await dock.getByRole('button', { name: 'Add pass' }).click()
  const menu = page.getByRole('menu', { name: 'Add pass' })
  for (const group of ['Machining', 'Finishing', 'Decorative'])
    await expect(menu.getByRole('group', { name: group })).toBeVisible()
  await expect(
    menu.getByRole('group', { name: 'Finishing' }).getByRole('menuitem', { name: 'Floor' }),
  ).toBeVisible()
  await shoot(page, 'df304-add-pass')
  await page.keyboard.press('Escape')

  // ── DF303: one setup exported, then every setup from the outcome ──────────────────────────────
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  const done = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(done).toBeVisible()
  await done.getByRole('button', { name: 'Export all 2 setups…' }).click()
  // the setup just exported (Top, two-sides-s2.nc) is one of the files: asked before replacing it
  const replaceOne = page.getByRole('alertdialog', { name: 'Replace 1 file?' })
  await expect(replaceOne.getByRole('list', { name: 'Files to replace' })).toHaveText(
    'two-sides-s2.nc',
  )
  await replaceOne.getByRole('button', { name: 'Replace' }).click()
  const all = page.getByRole('dialog', { name: 'gCode exported for every setup' })
  await expect(all).toBeVisible({ timeout: 60_000 })
  const files = all.getByRole('list', { name: 'Exported files' })
  await expect(files).toContainText('Setup Bottom (1 of 2) · two-sides-s1.nc')
  await expect(files).toContainText('Setup Top (2 of 2) · two-sides-s2.nc')
  expect(existsSync(`${dfyom.dataDir}/two-sides-s1.nc`)).toBe(true)
  expect(existsSync(`${dfyom.dataDir}/two-sides-s2.nc`)).toBe(true)
  await shoot(page, 'df303-export-all')
  await all.getByRole('button', { name: 'Close' }).click()
  await expect(all).toHaveCount(0)

  // ── DF303: again, both files are there: asked once, Cancel writes nothing, Replace writes ────
  const written = statSync(`${dfyom.dataDir}/two-sides-s1.nc`).mtimeMs
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  await done.getByRole('button', { name: 'Export all 2 setups…' }).click()
  const ask = page.getByRole('alertdialog', { name: 'Replace 2 files?' })
  await expect(ask.getByRole('list', { name: 'Files to replace' })).toContainText('two-sides-s1.nc')
  await expect(ask.getByRole('list', { name: 'Files to replace' })).toContainText('two-sides-s2.nc')
  await shoot(page, 'df303-replace')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  expect(statSync(`${dfyom.dataDir}/two-sides-s1.nc`).mtimeMs).toBe(written)
  await done.getByRole('button', { name: 'Export all 2 setups…' }).click()
  await ask.getByRole('button', { name: 'Replace' }).click()
  await expect(all).toBeVisible({ timeout: 60_000 })
  expect(statSync(`${dfyom.dataDir}/two-sides-s1.nc`).mtimeMs).toBeGreaterThan(written)
  await all.getByRole('button', { name: 'Close' }).click()
})

test('DF650: the empty Drawing of an operation no tool fits shows the error, not Generate @plan', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '12',
      material: { name: 'Pine', class: 'softwood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Narrow slot', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Narrow slot',
    stockLibraryItemId: stock.id,
  })
  // a 3 mm slot: the library's only end mill is 6 mm
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '3' },
    depth: '2',
  })
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: 'Drawing' })
    .click()
  const empty = page.getByRole('region', { name: 'Drawing sheet' }).getByTestId('drawing-empty')
  await expect(empty).toContainText('No toolpath')
  await expect(empty).toContainText('No library tool fits')
  await expect(empty.getByTestId('drawing-blocked')).toHaveAccessibleName(
    'About No library tool fits',
  )
  await expect(empty.getByRole('button', { name: 'Generate toolpaths' })).toHaveCount(0)
  await shoot(page, 'df650-drawing-blocked')
})
