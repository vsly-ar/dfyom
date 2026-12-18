// Hardening DF891 (TG #1048, 40_clamp): the 90° V-bit slope finish on Pocket 1 refused as "Cut
// under uncut material"; the finding's **Add margin** sets the least slope margin that clears it,
// the refusal goes, the bottom setup exports; the Passes tab shows the Margin row with the side on.
// Since DF904 the slope pass takes the clearing's steps in layers and the clamp as it stands plans
// clean (the first test checks that, and the note), so the refusal comes from an entered 6 mm
// stepdown on the clearing (the slope left to the V-bit): Add margin says 4 mm at Front. The fixture is copied first
// (opening writes beside it). With DFYOM_DF891_SHOTS=<dir> it writes the captures (1280 × 800) in
// DFYOM_DF891_THEME (light, the default, or dark), set before Plan shows: with this part the
// hidden window may stop giving frames after the scene's first change (DF883), so a capture after
// one is skipped, never a failure. Windows stay hidden (app.fixture.ts).
// Docs: docs/modes/sloped-floor.md#add-margin-df891, docs/modes/sloped-floor.md#pass-margin-df891
import { copyFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test, type AppFixture } from './app.fixture'

const FIXTURE = resolve('e2e/fixtures/clamp-40.dfyom')
const SHOTS = process.env['DFYOM_DF891_SHOTS']
const THEME = process.env['DFYOM_DF891_THEME'] === 'dark' ? 'dark' : 'light'
const POCKET_1 = 'planOp-071645a4-5863-457d-bbf7-b5b3b6ca5644'

/** `name`-<theme>.png, only with DFYOM_DF891_SHOTS; skipped without a frame (DF883). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(800)
  await page
    .screenshot({ path: `${SHOTS}/${name}-${THEME}.png`, timeout: 15_000 })
    .catch(() => console.log(`DF883: no frame for ${name}`))
}

type Reply = { ok: boolean; value?: unknown; error?: { code: string } }
type Warning = { rule?: string; planOperationId?: string; params: Record<string, unknown> }

async function open(dfyom: AppFixture) {
  const file = join(dfyom.dataDir, '40_clamp.dfyom')
  copyFileSync(FIXTURE, file)
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, file)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const raw = (name: string, args: object): Promise<Reply> =>
    page.evaluate(
      ([n, a]) =>
        (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a) as Promise<Reply>,
      [name, args] as const,
    )
  const call = async <T>(name: string, args: object): Promise<T> => {
    const r = await raw(name, args)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return r.value as T
  }
  await page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('button', { name: 'Open project' })
    .click()
  await expect(page).toHaveTitle(/40_clamp/)
  await page.evaluate((t) => {
    ;(
      globalThis as unknown as {
        document: { documentElement: { dataset: Record<string, string> } }
      }
    ).document.documentElement.dataset['theme'] = t
  }, THEME)
  const planId = (await call<{ plans: { id: string }[] }>('plan.list', {})).plans[0]!.id
  return { page, raw, call, planId }
}

/** Plan mode, the toolpaths generated, the inspector open on its Plan checks. */
async function planChecks(page: Page) {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const generate = page.getByRole('button', { name: 'Generate toolpaths' })
  if (await generate.isVisible()) await generate.click({ force: true })
  await expect(
    page.getByText(/^All toolpaths up to date$|^(\d+) of \1 toolpaths up to date$/).first(),
  ).toBeVisible({ timeout: 180_000 })
  const checks = inspector.getByRole('list', { name: 'Plan checks' })
  await expect(checks).toBeVisible()
  return checks
}

const refusals = async (
  call: <T>(n: string, a: object) => Promise<T>,
  planId: string,
): Promise<Warning[]> =>
  (await call<{ warnings: Warning[] }>('plan.warning.list', { planId })).warnings.filter(
    (w) => w.rule === 'cutIntoMaterial',
  )

test('40_clamp: Add margin clears the slope finish’s refusal; the setup exports (DF891) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const { page, raw, call, planId } = await open(dfyom)
  // DF904: as it stands the clamp plans clean, the slope pass taking the steps in layers
  const clean = await planChecks(page)
  await expect(
    clean.getByRole('listitem').filter({ hasText: 'Slope steps taken in layers' }),
  ).toBeVisible({
    timeout: 60_000,
  })
  expect(await refusals(call, planId)).toEqual([])
  // an entered stepdown deeper than the slope: more than the V-bit takes even in layers
  await call('plan.operation.update', {
    planId,
    planOperationId: POCKET_1,
    passes: [{ type: 'clear', feeds: { overrides: { stepdown: '6 mm' } } }],
  })
  const checks = await planChecks(page)
  const card = checks.getByRole('listitem').filter({ hasText: 'Cut under uncut material' })
  await expect(card).toBeVisible({ timeout: 60_000 })
  const found = await refusals(call, planId)
  expect(
    found.map((w) => [w.planOperationId, w.params['fixMargin'], w.params['fixSides']]),
  ).toEqual([[POCKET_1, 4, 'vMin']])
  const setupId = found[0]!.params['setupId'] as string
  const target = join(dfyom.dataDir, 'bottom.nc')
  // refused before
  const before = await raw('plan.export', { planId, setupId, target, confirm: true })
  expect(before.ok).toBe(false)
  await shoot(page, 'df891-refused')
  // force: the hidden window may give no frames to wait for stable on (DF883)
  await card.getByRole('button', { name: 'Add margin' }).click({ force: true })
  await expect(card).toHaveCount(0, { timeout: 120_000 })
  await expect.poll(async () => (await refusals(call, planId)).length, { timeout: 60_000 }).toBe(0)
  type Plan = { setups: { passes: { type: string; params?: Record<string, unknown> }[] }[] }
  const slope = (await call<{ plan: Plan }>('plan.get', { planId })).plan.setups
    .flatMap((s) => s.passes)
    .find((p) => p.type === 'slope')!
  expect(slope.params).toMatchObject({ marginSides: ['vMin'] })
  await call('plan.export', { planId, setupId, target, confirm: true })
  expect(existsSync(target)).toBe(true)
  await shoot(page, 'df891-fixed')
  expect(dfyom.rendererErrors).toEqual([])
})

test('40_clamp: the slope pass’s Margin row shows the margin and its side (DF891) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const { page, call, planId } = await open(dfyom)
  // a margin as an agent sets it, before Plan shows
  await call('plan.operation.update', {
    planId,
    planOperationId: POCKET_1,
    passes: [{ type: 'slope', params: { margin: '2.5 mm', marginSides: 'vMin' } }],
  })
  const checks = await planChecks(page)
  await expect(checks.getByText('Cut under uncut material')).toHaveCount(0)
  await expect.poll(async () => (await refusals(call, planId)).length, { timeout: 60_000 }).toBe(0)
  // the note on the pass opens its Margin field
  const note = checks.getByRole('listitem').filter({ hasText: 'Slope left short' })
  await expect(note).toBeVisible({ timeout: 60_000 })
  await shoot(page, 'df891-note')
  await note.getByRole('button', { name: 'Pocket 1 · Slope finish' }).click({ force: true })
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  await expect(dock.getByLabel('Margin', { exact: true })).toHaveValue('2.5 mm')
  const sides = dock.getByRole('group', { name: 'Margin sides' })
  await expect(sides.getByRole('button', { name: 'Front' })).toHaveAttribute('aria-pressed', 'true')
  await expect(sides.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-pressed', 'false')
  await shoot(page, 'df891-margin-row')
  expect(dfyom.rendererErrors).toEqual([])
})
