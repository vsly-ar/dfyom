// QoL research 2026-12-08 (hardening DF365–DF370) in the built app, hidden like every window: the
// Stock dialog starts from the last stock (DF366), Add › Pocket starts from the last pocket beside
// it and Ctrl/Cmd+Shift+A opens Add (DF367, DF368), Duplicate in the row menu and Ctrl/Cmd+D
// (DF365), a run's Replace tool (DF369) and Apply and generate (DF370), Ctrl/Cmd+G. With
// DFYOM_UX_SHOTS=<dir> it writes the review captures (light and dark).
// Doc: docs/plans/hardening.md (DF365–DF370)
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, wholeStockPart } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures with DFYOM_UX_SHOTS=<dir> (the pointer parked in a corner). */
async function shoot(page: Page, name: string, park = true): Promise<void> {
  const dir = process.env['DFYOM_UX_SHOTS']
  if (dir === undefined) return
  const theme = (t: string | null) =>
    page.evaluate((v) => {
      const el = (
        globalThis as unknown as {
          document: {
            documentElement: {
              setAttribute(n: string, v: string): void
              removeAttribute(n: string): void
            }
          }
        }
      ).document.documentElement
      if (v === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', v)
    }, t)
  if (park) await page.mouse.move(1, 1)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${dir}/${name}-${t}.png` })
  }
  await theme(null)
}

interface Op {
  id: string
  kind: string
  name: string
  depth?: { source: string }
  shape?: { length?: { source: string }; center: { source: string }[] }
}

test('QoL batch B: stock memory, Add from the last, Duplicate, Replace tool, Apply and generate @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  for (const [name, diameter] of [
    ['Flat 6', '6'],
    ['Flat 3', '3'],
  ] as const)
    await call('library.tool.add', {
      values: {
        name,
        type: 'flatEndMill',
        diameter,
        fluteLength: '15',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '600', y: '400', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '800' },
      rigidity: 'hobby',
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })

  // ── DF366: the second project's Stock dialog starts from the first one's stock ─────────────
  await call('project.create', { name: 'QoL 1', unitSystem: 'mm' })
  let dialog = page.getByRole('dialog', { name: 'Stock' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Length (X)', exact: true }).fill('150')
  await dialog.getByRole('combobox', { name: 'Thickness (Z)' }).fill('18')
  // no memory yet: the library has no stock, so the default is birch plywood (DF358, DF366)
  await expect(dialog.getByRole('textbox', { name: 'Material name' })).toHaveValue('Birch plywood')
  await dialog.getByRole('textbox', { name: 'Material name' }).fill('6061-T6')
  await dialog.getByRole('combobox', { name: 'Material class' }).click()
  await page.getByRole('option', { name: 'Aluminium' }).click()
  await dialog.getByRole('button', { name: 'Create part' }).click()
  await expect(dialog).toBeHidden()
  await call('project.create', { name: 'QoL 2', unitSystem: 'mm' })
  dialog = page.getByRole('dialog', { name: 'Stock' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: 'Length (X)', exact: true })).toHaveValue('150')
  await expect(dialog.getByRole('combobox', { name: 'Thickness (Z)' })).toHaveValue('18')
  await expect(dialog.getByRole('textbox', { name: 'Material name' })).toHaveValue('6061-T6')
  await shoot(page, 'df366-stock-memory')
  // the part is its stock: the copies below are placed beside each other on the whole top
  await wholeStockPart(dialog)
  await dialog.getByRole('button', { name: 'Create part' }).click()
  await expect(dialog).toBeHidden()
  const partId = (await call<{ parts: { id: string }[] }>('design.part.list')).parts[0]!.id
  const ops = async () =>
    (await call<{ operations: Op[] }>('design.operation.list', { partId })).operations
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── DF367/DF368: Ctrl/Cmd+Shift+A opens Add; the second pocket copies the first, beside it ─
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['30', '30'],
      length: '30',
      width: '20',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await page.mouse.click(640, 400)
  await page.keyboard.press('ControlOrMeta+Shift+A')
  await page.getByRole('menu').getByRole('menuitem', { name: 'Pocket', exact: true }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 2' })).toBeVisible()
  await expect
    .poll(async () => {
      const p = (await ops()).find((o) => o.id === 'pocket2')
      return [p?.shape?.length?.source, p?.depth?.source, p?.shape?.center[0]?.source]
    })
    .toEqual(['30', '3', '65'])
  await shoot(page, 'df367-add-from-last')

  // ── DF365: Duplicate in the row menu, then Ctrl/Cmd+D on the selection ─────────────────────
  const row = navigator.getByRole('button', { name: /^Pocket 1/ }).first()
  await row.click({ button: 'right' })
  const duplicate = page.getByRole('menuitem', { name: /^Duplicate/ })
  await expect(duplicate).toBeVisible()
  await shoot(page, 'df365-row-menu', false)
  await duplicate.click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1 copy' })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+d')
  await expect(inspector.getByRole('heading', { name: 'Pocket 1 copy 2' })).toBeVisible()
  const all = await ops()
  expect(all.map((o) => o.name)).toEqual([
    'Pocket 1',
    'Pocket 2',
    'Pocket 1 copy',
    'Pocket 1 copy 2',
  ])
  // every copy beside the others: no two centres alike
  expect(new Set(all.map((o) => o.shape!.center.map((c) => c.source).join(','))).size).toBe(4)
  await shoot(page, 'df365-duplicated')
  await call('project.apply', {})

  // ── Plan: DF369 Replace tool on a run, DF370 Apply and generate, Ctrl/Cmd+G ────────────────
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups
    .getByRole('button', { name: /Top/ })
    .first()
    .click({ position: { x: 64, y: 12 } })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const runs = inspector
    .getByRole('list', { name: 'Tool runs of Top in machining order' })
    .locator(':scope > li')
  await expect(runs.first()).toBeVisible()
  const replace = runs.first().getByRole('button', { name: /^Replace .+ in \d+ operations?$/ })
  const from = (await replace.getAttribute('aria-label'))!
  await replace.click()
  // an enabled item: while the library loads the menu holds a disabled "Loading tools" (DF926)
  const other = page
    .getByRole('menuitem', { disabled: false })
    .filter({ hasNotText: from.replace(/^Replace (.+) in .*$/, '$1') })
    .first()
  await expect(other).toBeVisible()
  await shoot(page, 'df369-replace-tool', false)
  const chosen = ((await other.textContent()) ?? '').split(' · ')[0]!.trim()
  await other.click()
  await expect(runs.first()).toContainText(chosen)
  // one undo step takes the whole run back
  const original = from.replace(/^Replace (.+) in .*$/, '$1')
  // empty space: a click on the part selects the surface's operation (DF1125)
  await page.mouse.click(300, 740)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(runs.first()).toContainText(original)
  await expect(runs).toHaveCount(1)
  // chosen again: the plan keeps Flat 3, which resolves its feeds in aluminium (DF371) and so
  // generates below
  await replace.click()
  await page.getByRole('menuitem').filter({ hasText: chosen }).click()
  await expect(runs.first()).toContainText(chosen)
  expect(chosen).toBe('Flat 3')

  // a design edit leaves the draft plan waiting for Apply: one click applies and generates
  await call('design.pocket.update', { partId, operationId: 'pocket1', depth: '4' })
  const applyAndGenerate = navigator.getByRole('button', { name: 'Apply and generate' })
  await expect(applyAndGenerate).toBeVisible()
  await shoot(page, 'df370-apply-and-generate')
  await applyAndGenerate.click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  await expect(navigator.getByRole('button', { name: 'Generate toolpaths' })).toBeVisible()

  // DF368: Ctrl/Cmd+G presses Generate after a plan edit made a toolpath outdated
  const { operations } = await call<{
    operations: { id: string; designOperationIds: string[] }[]
  }>('plan.operation.list', { planId })
  const pocket = operations.find((o) => o.designOperationIds.includes('pocket1'))!
  await call('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ id: `${pocket.id}.clear`, params: { clearing: 'adaptive' } }],
  })
  await expect(navigator.getByText('All toolpaths up to date')).toBeHidden({ timeout: 30_000 })
  await page.mouse.click(640, 400)
  await page.keyboard.press('ControlOrMeta+g')
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
})
