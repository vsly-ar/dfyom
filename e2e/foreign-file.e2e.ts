// A project file another DFYOM wrote (alpha EX2, EX4), windows hidden: a file of a newer version is
// refused by name, and Save asks before it replaces a file that changed on disk. With
// DFYOM_SHOTS=<dir> it writes screenshots of both dialogs there.
// Doc: docs/architecture/persistence.md#open, #changed-on-disk-ex4, docs/conventions/ui.md#project-files
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, launchApp, closeApp, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  await page.waitForTimeout(500) // a dialog fades in
  await elementShot(page.locator('body'), { path: join(SHOTS, `${name}.png`) })
}

test('Save asks before replacing a changed file; a newer file is refused by name @shell', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { app, dataDir } = dfyom
  const page = await app.firstWindow()
  const file = join(dataDir, 'lid.dfyom')
  await bridgeCall(page, 'project.create', { name: 'Lid', unitSystem: 'mm' })
  // a project without a part asks for its stock first
  const stock = page.getByRole('dialog', { name: 'Stock' })
  await expect(stock).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(stock).toBeHidden()
  await bridgeCall(page, 'project.save', { target: file })
  await bridgeCall(page, 'project.settings.update', { markCutAfterRun: true })
  await expect(page.getByText('Unsaved changes').first()).toBeVisible()
  // the same project, saved by another DFYOM: packed anew
  const theirs = Buffer.from(zipSync(unzipSync(new Uint8Array(await readFile(file))), { level: 1 }))
  await writeFile(file, theirs)
  await page.getByRole('button', { name: /^Save \(/ }).click()
  const changed = page.getByRole('dialog', { name: '“lid.dfyom” changed on disk' })
  await expect(changed).toBeVisible()
  await expect(changed).toContainText('keeps a copy of that version')
  await shot(page, 'save-changed')
  await changed.getByRole('button', { name: 'Cancel' }).click()
  await expect(changed).toBeHidden()
  expect((await readFile(file)).equals(theirs)).toBe(true)
  await page.getByRole('button', { name: /^Save \(/ }).click()
  await changed.getByRole('button', { name: 'Replace' }).click()
  await expect(changed).toBeHidden()
  await expect.poll(async () => (await readFile(file)).equals(theirs)).toBe(false)

  // the file as a newer DFYOM would write it: its version, and an entry this one does not know
  const entries = unzipSync(new Uint8Array(await readFile(file)))
  const manifest = JSON.parse(strFromU8(entries['manifest.json']!)) as object
  entries['manifest.json'] = strToU8(
    JSON.stringify({ ...manifest, schemaVersion: 2, appVersion: '0.9.0' }),
  )
  entries['jobs/first.json'] = strToU8('{}')
  await bridgeCall(page, 'project.close', { confirm: true })
  await writeFile(file, zipSync(entries))
  await closeApp(app)
  const again = await launchApp(dataDir)
  try {
    const p2 = await again.app.firstWindow()
    await p2.getByRole('button', { name: /^Open lid from/ }).click()
    const newer = p2.getByRole('dialog', { name: 'lid.dfyom could not be opened' })
    await expect(newer).toContainText('DFYOM 0.9.0')
    await expect(newer.getByRole('button', { name: /Discard/ })).toHaveCount(0)
    await shot(p2, 'open-newer')
    expect(again.rendererErrors).toEqual([])
  } finally {
    await closeApp(again.app)
  }
})
