// Mirrored copies an earlier version misplaced (e2e/fixtures/old-mirrored-copies.dfyom, saved by
// 6a4a51483), in the built app, windows hidden: the export and Start run stop, and Place again in
// Design puts them right. With DFYOM_SHOTS=<dir> it writes light and dark captures there.
// Doc: docs/modes/clones-mirror.md#copies-placed-by-an-earlier-version
import { copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const scheme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const { document } = globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
      document.documentElement.setAttribute('data-theme', t)
    }, scheme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${name}-${scheme}.png` })
  }
}

test('copies an earlier version misplaced stop the program until placed again @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await dfyom.app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({
        canceled: false,
        filePath: `${folder}/old.nc`,
      })) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)
  const file = join(dfyom.dataDir, 'old.dfyom')
  await copyFile(resolve('e2e/fixtures/old-mirrored-copies.dfyom'), file)
  await call(page, 'project.open', { file })
  const { plans } = await call<{ plans: { id: string }[] }>(page, 'plan.list')
  const planId = plans[0]!.id
  const generate = async () => {
    const { jobId } = await call<{ jobId: string }>(page, 'plan.toolpath.generate', { planId })
    await call(page, 'job.wait', { jobId })
  }
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  await page.getByRole('radio', { name: 'Plan' }).click()
  await generate()
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  const stopped = page.getByRole('dialog', { name: 'The gCode could not be exported' })
  await expect(stopped).toBeVisible({ timeout: 60_000 })
  await expect(stopped.getByRole('alert', { name: 'Copies in the wrong place' })).toBeVisible()
  await expect(stopped.getByRole('button', { name: 'Continue anyway' })).toBeVisible()
  await shoot(page, 'old-copies-export')
  await page.keyboard.press('Escape')

  await call(page, 'run.connection.open', { target: 'virtual', planId, prepare: true })
  await page.getByRole('radio', { name: 'Run' }).click()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  const start = page.getByRole('dialog', { name: /^Start/ })
  await expect(start.getByRole('region', { name: 'Copies in the wrong place' })).toBeVisible({
    timeout: 60_000,
  })
  await expect(start.getByRole('button', { name: 'Start simulation' })).toBeDisabled()
  await shoot(page, 'old-copies-start')
  await page.keyboard.press('Escape')
  await expect(start).toBeHidden()

  await page.getByRole('radio', { name: 'Design' }).click()
  await navigator.getByRole('button', { name: /^Pocket 1 clones, ×/ }).click()
  const again = inspector.getByRole('button', { name: 'Place again' })
  await expect(again).toBeVisible({ timeout: 30_000 })
  await shoot(page, 'old-copies-design')
  await again.click()
  await expect(again).toBeHidden()
  await shoot(page, 'old-copies-placed')

  await page.getByRole('radio', { name: 'Plan' }).click()
  await generate()
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  await expect(page.getByRole('dialog', { name: 'gCode exported' })).toBeVisible({
    timeout: 60_000,
  })
  expect(dfyom.rendererErrors).toEqual([])
})
