// Hardening DF880–DF882 (40_clamp feedback, 2026-12-17): the user's aluminium clamp (fixture: their
// project file) opens in Plan with no "Value not set" (the slope finish's V-bit gets feeds); a
// finding about a pass names its operation and pass ("Pocket 1 · Slope finish") and its subject
// opens the pass's field in the dock; the aluminium clearing built-in on the 1/8" end mill gives
// no check warning. The fixture is copied first (opening writes beside it). With
// DFYOM_DF880_SHOTS=<dir> it writes the review captures (1280 × 800, light).
// Each state is set up before Plan shows: with this part the hidden window stops giving frames
// after its scene's first change (a theme switch, an edit; DF883, pre-existing), so a capture
// after one is skipped, never a failure. Windows stay hidden (app.fixture.ts).
// Docs: docs/conventions/ui.md#warnings-and-dfm,
// docs/architecture/feeds-speeds.md#built-in-presets-fitted-to-the-plan-hardening-df882
import { copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test, type AppFixture, planDockTab } from './app.fixture'

const FIXTURE = resolve('e2e/fixtures/clamp-40.dfyom')
const SHOTS = process.env['DFYOM_DF880_SHOTS']
const POCKET_1 = 'planOp-071645a4-5863-457d-bbf7-b5b3b6ca5644'
const POCKET_3 = 'planOp-ae022ea4-d6c7-4fec-a863-15050a49422a'

/** `name`.png in the default (light) theme, only with DFYOM_DF880_SHOTS; skipped without a frame. */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 15_000 }).catch(() => {
    console.log(`DF883: no frame for ${name}`)
  })
}

type Call = <T>(name: string, args: object) => Promise<T>
type PassList = { id: string; type: string; targets: { op: string }[] }[]

/** The fixture opened (still in Design), its plan id and passes, and a command caller. */
async function open(dfyom: AppFixture): Promise<{
  page: Page
  call: Call
  planId: string
  passes: PassList
}> {
  const file = join(dfyom.dataDir, '40_clamp.dfyom')
  copyFileSync(FIXTURE, file)
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, file)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call: Call = async <T>(name: string, args: object): Promise<T> => {
    const r = await page.evaluate(
      ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
      [name, args] as const,
    )
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return (r as { value: T }).value
  }
  await page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('button', { name: 'Open project' })
    .click()
  await expect(page).toHaveTitle(/40_clamp/)
  const planId = (await call<{ plans: { id: string }[] }>('plan.list', {})).plans[0]!.id
  type Plan = { setups: { passes: PassList }[] }
  const plan = (await call<{ plan: Plan }>('plan.get', { planId })).plan
  return { page, call, planId, passes: plan.setups.flatMap((s) => s.passes) }
}

/** Plan mode with the inspector's Plan checks. */
async function planChecks(page: Page) {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const checks = inspector.getByRole('list', { name: 'Plan checks' })
  await expect(checks).toBeVisible()
  return checks
}

test('40_clamp: the slope finish’s V-bit has feeds, no value left unset (DF880) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { page } = await open(dfyom)
  const checks = await planChecks(page)
  // the 1/8" at 32 mm (10.3 × D) keeps its stickout check; DF884: its calculated 0.186 mm stepdown
  // is within its reach limit (before DF884 the derate allowed 0.046 mm: "Too deep for the stickout")
  await expect(checks.getByText('Stickout longer than needed')).toBeVisible()
  await expect(checks.getByText('Too deep for the stickout')).toHaveCount(0)
  await expect(checks.getByText('Value not set')).toHaveCount(0)
  await expect(checks.getByText('No feeds and speeds data')).toHaveCount(0)
  await shoot(page, 'df880-plan-checks')
  expect(dfyom.rendererErrors).toEqual([])
})

test('40_clamp: a pass’s finding names its operation and pass and opens its field (DF880) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { page, call, planId, passes } = await open(dfyom)
  // a feed far too low on the slope pass: a finding on its own field (`passes.slope.feedRate`)
  const slope = passes.find((p) => p.type === 'slope')!
  await call('plan.operation.update', {
    planId,
    planOperationId: POCKET_1,
    passes: [{ id: slope.id, feeds: { overrides: { feedRate: '20 mm/min' } } }],
  })
  const checks = await planChecks(page)
  const subject = checks.getByRole('button', { name: 'Pocket 1 · Slope finish' }).first()
  await expect(subject).toBeVisible()
  await shoot(page, 'df880-pass-subject')
  expect(dfyom.rendererErrors).toEqual([])
})

test('a decorative pass’s finding opens its pass’s Feeds with the field focused (DF880) @plan', async ({
  dfyom,
}) => {
  // a small part of our own: this part's scene keeps giving frames, which the reveal waits for
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call: Call = async <T>(name: string, args: object): Promise<T> => {
    const r = await page.evaluate(
      ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
      [name, args] as const,
    )
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return (r as { value: T }).value
  }
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Walnut block',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  for (const values of [
    {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '22',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
    {
      name: 'V-bit 90',
      type: 'chamferMill',
      diameter: '6.35',
      angle: '90',
      fluteLength: '8',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  ])
    await call('library.tool.add', { values })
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
  await call('project.create', { name: 'Crosshatch', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '40'],
      length: '60',
      width: '40',
      cornerRadius: '4',
    },
    depth: '4',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  type Plan = { setups: { operations: { id: string }[]; passes: PassList }[] }
  const opId = (await call<{ plan: Plan }>('plan.get', { planId })).plan.setups[0]!.operations[0]!
    .id
  await call('plan.operation.update', {
    planId,
    planOperationId: opId,
    passes: [{ type: 'crosshatch' }],
  })
  const hatch = (await call<{ plan: Plan }>('plan.get', { planId })).plan.setups[0]!.passes.find(
    (p) => p.type === 'crosshatch',
  )!
  // a feed far too low on the crosshatch's own feeds: `passes.crosshatch.feedRate`
  await call('plan.operation.update', {
    planId,
    planOperationId: opId,
    passes: [{ id: hatch.id, feeds: { overrides: { feedRate: '20 mm/min' } } }],
  })
  const checks = await planChecks(page)
  const subject = checks
    .getByRole('listitem')
    .filter({ hasText: 'Tool rubs' })
    .getByRole('button', { name: 'Pocket 1 · Crosshatch' })
  await expect(subject).toBeVisible()
  await subject.click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await expect(dock.getByRole('tab', { name: /^Feeds/ })).toHaveAttribute('aria-selected', 'true')
  const feeds = dock.locator('[data-decor-feeds="crosshatch"]')
  await expect(feeds).toBeVisible()
  // the crosshatch's own Feed rate holds the focus (its first control), not the cutting pass's
  await expect(feeds.locator('[data-plan-field="feedRate"] :focus')).toHaveCount(1)
  await shoot(page, 'df880-field-revealed')
  expect(dfyom.rendererErrors).toEqual([])
})

test('40_clamp: the aluminium built-in on the 1/8" end mill trips no check (DF882) @plan', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { page, call, planId, passes } = await open(dfyom)
  const clear = passes.find((p) => p.type === 'clear' && p.targets.some((t) => t.op === POCKET_3))!
  await call('plan.operation.update', {
    planId,
    planOperationId: POCKET_3,
    passes: [{ id: clear.id, feeds: { preset: 'builtin-clear-flatendmill-aluminum' } }],
  })
  type Feeds = { fields: Record<string, { value: number; source: string } | null> }
  const got = await call<Feeds>('plan.operation.feeds.get', { planId, planOperationId: POCKET_3 })
  // 200 m/min on Ø3.1 (revision 1: 12 322 rpm; on the 1/4": the 6200 rpm floor)
  expect(got.fields['spindleSpeed']).toMatchObject({ value: 20536, source: 'preset' })
  type Warnings = { warnings: { code: string; planOperationId?: string }[] }
  const found = await call<Warnings>('plan.warning.list', { planId })
  expect(
    found.warnings.filter((w) => w.planOperationId === POCKET_3 && w.code.startsWith('feeds.')),
  ).toEqual([])
  const checks = await planChecks(page)
  await expect(checks.getByText('Tool rubs')).toHaveCount(0)
  await shoot(page, 'df882-plan-checks')
  await page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('button', { name: /^Pocket 3 × 2/ })
    .first()
    .click({ force: true })
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click({ force: true })
  await shoot(page, 'df882-preset-feeds')
  expect(dfyom.rendererErrors).toEqual([])
})
