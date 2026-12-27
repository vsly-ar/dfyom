// Files with content this DFYOM does not know (alpha stage 4, A1), windows hidden: the project is
// refused, the library item is listed as a newer version's, the run's record is kept, and every
// file stays byte for byte. With DFYOM_SHOTS=<dir> it writes screenshots there.
// Doc: docs/architecture/file-versions.md
import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { closeApp, elementShot, expect, launchApp, test } from './app.fixture'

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

const withLater = (text: string) =>
  JSON.stringify({ ...(JSON.parse(text) as object), laterField: 1 })

test('files with content of a newer DFYOM are refused and stay as they are @shell', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { dataDir } = dfyom
  const page = await dfyom.app.firstWindow()
  const file = join(dataDir, 'lid.dfyom')
  await bridgeCall(page, 'project.create', { name: 'Lid', unitSystem: 'mm' })
  await bridgeCall(page, 'project.save', { target: file })
  await bridgeCall(page, 'library.stock.add', {
    values: {
      name: 'Bar 30',
      shape: 'block',
      length: '100',
      width: '30',
      thickness: '30',
      material: { class: 'aluminum', name: '6063' },
    },
  })
  await bridgeCall(page, 'project.close', { confirm: true })
  await closeApp(dfyom.app)

  const entries = unzipSync(new Uint8Array(await readFile(file)))
  const doc = strToU8(withLater(strFromU8(entries['project.json']!)))
  const manifest = JSON.parse(strFromU8(entries['manifest.json']!)) as {
    files: { path: string }[]
  }
  const sha256 = createHash('sha256').update(doc).digest('hex')
  entries['project.json'] = doc
  entries['manifest.json'] = strToU8(
    JSON.stringify({
      ...manifest,
      files: manifest.files.map((f) =>
        f.path === 'project.json' ? { path: f.path, size: doc.length, sha256 } : f,
      ),
    }),
  )
  const newer = Buffer.from(zipSync(entries))
  await writeFile(file, newer)
  const stockDir = join(dataDir, 'library', 'stock')
  const stock = join(
    stockDir,
    (await readdir(stockDir)).find((n) => n.endsWith('.json'))!,
  )
  const item = withLater(await readFile(stock, 'utf8'))
  await writeFile(stock, item)
  await writeFile(join(dataDir, 'run-journal.json'), '{"format":1,"laterField":1}')

  const again = await launchApp(dataDir)
  try {
    const p = await again.app.firstWindow()
    const told = p.getByRole('dialog', { name: 'Some saved data could not be read' })
    await expect(told).toContainText('Written by a newer DFYOM.')
    await shot(p, 'newer-record')
    await told.getByRole('button', { name: 'OK' }).click()
    await p.getByRole('button', { name: /^Open lid from/ }).click()
    const refused = p.getByRole('dialog', { name: 'lid.dfyom could not be opened' })
    await expect(refused).toContainText('made by a newer version of DFYOM')
    await expect(refused.getByRole('button', { name: /Discard/ })).toHaveCount(0)
    await shot(p, 'newer-project')
    await refused.getByRole('button', { name: 'Close' }).last().click()
    const opened = again.app.waitForEvent('window')
    await p.getByRole('button', { name: 'Library', exact: true }).click()
    const lib = await opened
    await lib.setViewportSize({ width: 1280, height: 800 })
    await lib.getByRole('tab', { name: 'Stock' }).click()
    await expect(lib.getByRole('grid', { name: 'Stock' })).toContainText('Newer DFYOM')
    await shot(lib, 'newer-item')
    await lib.setViewportSize({ width: 820, height: 700 })
    await shot(lib, 'newer-item-narrow')
    expect((await readFile(file)).equals(newer)).toBe(true)
    expect(await readFile(stock, 'utf8')).toBe(item)
    expect(again.rendererErrors).toEqual([])
  } finally {
    await closeApp(again.app)
  }
})
