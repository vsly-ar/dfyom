// A split part smaller than its stock, in the real app (stage 4 item 2): lines count from the part
// and the exploded preview stands at the part's place in the stock; a project split before that
// opens with its pieces as they were, its plan's export waits for "Continue anyway", and "Remake
// pieces at the same cuts" repairs it. Windows stay hidden (fixture). DFYOM_SPLIT_SHOTS=<dir>
// writes the review captures.
// Doc: docs/modes/split-parts.md#measured-from-the-part, #old-splits-of-a-framed-part
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { writeArchive } from '../src/main/persistence/archive'
import { nodeFs } from '../src/main/persistence/fs'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const OLD = resolve('src/core/design/split/__fixtures__/old-framed-butt.json')
const SHOTS = process.env['DFYOM_SPLIT_SHOTS']

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

test('a framed part splits from its own corner; an old split warns at export and is remade @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const line = inspector.getByRole('combobox', { name: 'Line at X' })

  // ── an old split ────────────────────────────────────────────────────────────────────────
  const file = join(dfyom.dataDir, 'Old split.dfyom')
  const docs = JSON.parse(readFileSync(OLD, 'utf8')) as Record<string, unknown>
  const written = await writeArchive(
    nodeFs,
    file,
    new Map(Object.entries(docs).map(([k, v]) => [k, JSON.stringify(v)])),
    [],
    { projectId: 'old-split', appVersion: '0.6.0', savedAt: '2026-12-01T00:00:00Z', revision: 1 },
  )
  written.unwrap()
  await dfyom.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
    dialog.showSaveDialog = (() =>
      Promise.resolve({ canceled: false, filePath: `${f}.nc` })) as typeof dialog.showSaveDialog
  }, file)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Open project' }).click()
  await expect(page).toHaveTitle(/Bracket/)
  await page.getByRole('radio', { name: 'Design' }).click()
  // it opens on the planned piece
  await navigator.getByRole('button', { name: /^Parts/ }).click()
  await page
    .getByRole('menu', { name: /^Parts/ })
    .getByRole('menuitemradio', { name: /^Bracket(?! ·)/ })
    .click()
  await expect(inspector.getByText('Lines count from the stock')).toBeVisible()
  await expect(line).toHaveCount(0)
  await inspector.getByText('Lines count from the stock').scrollIntoViewIfNeeded()
  await shoot(page, 'old-split')

  // the program of its piece waits for Continue anyway
  const { plans } = await call<{ plans: { id: string }[] }>('plan.list')
  const planId = plans[0]!.id
  await page.getByRole('radio', { name: 'Plan' }).click()
  await call('plan.toolpath.generate', { planId })
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  const stopped = page.getByRole('dialog', { name: 'The gCode could not be exported' })
  await expect(stopped.getByRole('alert')).toContainText('Holes in the wrong place')
  await expect(stopped.getByRole('button', { name: 'Continue anyway' })).toBeVisible()
  await shoot(page, 'old-split-export')
  await page.keyboard.press('Escape')

  // ── remade at the same cuts: 350 mm from the stock is 305 mm from the part ─────────────────
  await page.getByRole('radio', { name: 'Design' }).click()
  await inspector
    .getByRole('button', { name: /^Remake pieces at the same cuts/ })
    .first()
    .click()
  await expect(line).toHaveValue('305 mm')
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(viewport.locator('[data-split-cut="line-0"]')).toHaveCount(1)
  await shoot(page, 'framed-split')
  expect(dfyom.rendererErrors).toEqual([])
})
