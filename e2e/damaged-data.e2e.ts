// Files of the app data that cannot be read (alpha EX5, EX12), windows hidden: the app starts, says
// once what is lost, and keeps the files. With DFYOM_SHOTS=<dir> it writes a screenshot there.
// Doc: docs/architecture/persistence.md#files-that-cannot-be-read
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { closeApp, elementShot, expect, launchApp, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

test('damaged saved data is said once and kept @shell', async ({ dfyom }) => {
  test.setTimeout(120_000)
  const { dataDir } = dfyom
  await dfyom.app.firstWindow()
  await closeApp(dfyom.app)
  const settings = JSON.stringify({
    theme: 'dark',
    jogKeys: 'piano',
    jogFeed: { m1: 800, m2: 'x' },
  })
  await writeFile(join(dataDir, 'settings.json'), settings)
  await writeFile(join(dataDir, 'run-journal.json'), '{"format":1,"state":"run')

  const name = 'Some saved data could not be read'
  const first = await launchApp(dataDir)
  try {
    const page = await first.app.firstWindow()
    const dialog = page.getByRole('dialog', { name })
    await expect(dialog).toContainText('Lost: jog keys, jog feeds (1 entry)')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(dialog).toContainText('It cannot be continued from where it stopped.')
    if (SHOTS) {
      await page.waitForTimeout(500) // the dialog fades in
      await elementShot(page.locator('body'), { path: join(SHOTS, 'damaged-data.png') })
    }
    await dialog.getByRole('button', { name: 'OK' }).click()
    await expect(dialog).toBeHidden()
    const kept = (await readdir(dataDir)).filter((n) => n.startsWith('settings.damaged-'))
    expect(kept).toHaveLength(1)
    expect(await readFile(join(dataDir, kept[0]!), 'utf8')).toBe(settings)
    const run = (await readdir(dataDir)).filter((n) => n.startsWith('run-journal'))
    expect(run).toEqual([expect.stringMatching(/^run-journal\.damaged-/)])
    expect(first.rendererErrors).toEqual([])
  } finally {
    await closeApp(first.app)
  }

  const second = await launchApp(dataDir)
  try {
    const page = await second.app.firstWindow()
    await expect(page.getByRole('button', { name: 'New project' }).first()).toBeVisible()
    await expect(page.getByRole('dialog', { name })).toBeHidden()
  } finally {
    await closeApp(second.app)
  }
})
