// Unsaved work after a crash (alpha QL1, QL9), windows hidden: the app is killed with two unsaved
// projects and started again at once. The start panel names both right away, their buttons wait for
// the dead app's lock (30 s), then Restore brings one back. With DFYOM_SHOTS=<dir> it writes
// screenshots of the start panel there.
// Doc: docs/architecture/persistence.md#crash-recovery, docs/conventions/ui.md#project-files
import { once } from 'node:events'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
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

test('after a crash and a restart at once the start panel offers the unsaved projects by name @shell', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const { app, dataDir } = dfyom
  const page = await app.firstWindow()
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const part = (name: string) =>
    bridgeCall(page, 'design.part.add', { name, stockLibraryItemId: stock.id })
  // one never saved, left with unsaved changes; then one with a file, changed after its save
  await bridgeCall(page, 'project.create', { name: 'Bracket for the long rail', unitSystem: 'mm' })
  await part('Left')
  await part('Right')
  await bridgeCall(page, 'project.close', { confirm: true })
  await bridgeCall(page, 'project.create', { name: 'Lid', unitSystem: 'mm' })
  await bridgeCall(page, 'project.save', { target: join(dataDir, 'lid-v2.dfyom') })
  await part('Lid')
  await page.waitForTimeout(1500) // the working folder is written 500 ms after a commit

  const child = app.process()
  const exited = once(child, 'exit')
  child.kill('SIGKILL')
  await exited

  const again = await launchApp(dataDir)
  try {
    const p2 = await again.app.firstWindow()
    const region = p2.getByRole('region', { name: 'Unsaved changes from an earlier session' })
    const rows = region.getByRole('listitem')
    const lid = region.getByRole('listitem').filter({ hasText: 'lid-v2.dfyom' })
    await expect(lid).toContainText('1 part')
    await expect(lid).toContainText(/Ready in \d+ s/)
    await expect(lid.getByRole('button', { name: 'Restore Lid' })).toBeDisabled()
    // closed before the crash: free at once
    const bracket = region.getByRole('listitem').filter({ hasText: 'Bracket for the long rail' })
    await expect(rows.first()).toContainText('Lid') // changed last
    await expect(bracket).toContainText('2 parts · Never saved')
    await expect(bracket.getByRole('button', { name: /^Restore/ })).toBeEnabled()
    await shot(p2, 'start-just-crashed')
    // its file, from the recent projects: the same wait, then the restore question by itself
    await p2.getByRole('button', { name: /^Open lid-v2 from/ }).click()
    const notFree = p2.getByRole('dialog', { name: 'The project is not free yet' })
    await expect(notFree.getByRole('button', { name: /^Ready in \d+ s$/ })).toBeDisabled()
    await shot(p2, 'open-just-crashed')
    const question = p2.getByRole('dialog', { name: 'Restore unsaved changes?' })
    await expect(question).toBeVisible({ timeout: 45_000 })
    await shot(p2, 'open-ready')
    await p2.keyboard.press('Escape')
    await expect(question).toBeHidden()
    await expect(lid.getByRole('button', { name: 'Restore Lid' })).toBeEnabled({ timeout: 45_000 })
    await shot(p2, 'start-ready')
    await bracket.getByRole('button', { name: /^Discard/ }).click()
    const ask = p2.getByRole('alertdialog')
    await expect(ask).toContainText('Bracket for the long rail')
    await shot(p2, 'start-discard')
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await lid.getByRole('button', { name: 'Restore Lid' }).click()
    await expect(p2).toHaveTitle(/Lid/)
    const { parts } = await bridgeCall<{ parts: unknown[] }>(p2, 'design.part.list')
    expect(parts).toHaveLength(1)
    expect(again.rendererErrors).toEqual([])
  } finally {
    await closeApp(again.app)
  }
})
