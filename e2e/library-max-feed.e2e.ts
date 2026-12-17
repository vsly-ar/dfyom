// A tool's max feed in the built app (hardening DF860): the Library window's tool editor shows
// Max feed and Max plunge under the presets, empty with "No cap"; typed in and saved, the stored
// tool holds them (as the LLM API reads it) and the editor shows them again after another item.
// With DFYOM_SHOTS=<dir>: <dir>/library-max-feed-{light,dark}.png (DFYOM_SHOTS_ONLY=<name>-<theme>
// for one per run). Windows stay hidden (fixture).
// Docs: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860,
// docs/conventions/testing.md#end-to-end
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, revealField, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const SHOTS = process.env['DFYOM_SHOTS']

/** Both themes of the page, the window kept hidden; `DFYOM_SHOTS_ONLY=<name>-<theme>`: one. */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const only = process.env['DFYOM_SHOTS_ONLY']
  for (const theme of ['dark', 'light'] as const) {
    if (only !== undefined && only !== `${name}-${theme}`) continue
    await page.mouse.move(1, 1)
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(1000)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png`, animations: 'disabled' })
  }
}

const input = (scope: Locator, label: string) =>
  scope.getByLabel(label, { exact: true }).and(scope.locator('input'))

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  await revealField(scope, label)
  const field = input(scope, label)
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('library window: a tool’s Max feed and Max plunge, saved and read back (DF860) @library', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await lib.setViewportSize({ width: 1280, height: 800 })

  await lib.getByRole('button', { name: 'New tool' }).click()
  const editor = lib.getByRole('region', { name: 'Item editor' })
  const grid = lib.getByRole('grid', { name: 'Tools' })
  await editor.getByRole('textbox', { name: 'Name' }).fill('Flat 1/4 XL')
  await setField(editor, 'Diameter', '6.35')
  await setField(editor, 'Flute length', '32')
  await setField(editor, 'Overall length', '75')
  // empty: no cap of its own
  await revealField(editor, 'Max feed')
  await expect(input(editor, 'Max feed')).toHaveValue('')
  await expect(input(editor, 'Max feed')).toHaveAttribute('placeholder', 'No cap')
  await expect(input(editor, 'Max plunge')).toHaveAttribute('placeholder', 'No cap')
  await setField(editor, 'Max feed', '500')
  await setField(editor, 'Max plunge', '150')
  await editor.getByRole('button', { name: 'Save' }).click()
  const row = grid.getByRole('row', { name: /Flat 1\/4 XL/ })
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await expect(row).not.toContainText('Unsaved')

  // stored as typed (what library_tool_get gives an agent)
  const { items } = await bridgeCall<{
    items: { name: string; maxFeedRate?: { source: string }; maxPlungeRate?: { source: string } }[]
  }>(page, 'library.tool.list')
  expect(items.find((t) => t.name === 'Flat 1/4 XL')).toMatchObject({
    maxFeedRate: { source: '500' },
    maxPlungeRate: { source: '150' },
  })

  // another tool has none; back on this one both are shown
  await lib.getByRole('button', { name: 'New tool' }).click()
  await revealField(editor, 'Max feed')
  await expect(input(editor, 'Max feed')).toHaveValue('')
  await editor.getByRole('button', { name: 'Revert' }).click()
  await row.click()
  await revealField(editor, 'Max feed')
  await expect(input(editor, 'Max feed')).toHaveValue(/^500/)
  await expect(input(editor, 'Max plunge')).toHaveValue(/^150/)
  await input(editor, 'Max feed').scrollIntoViewIfNeeded()
  await shots(lib, 'library-max-feed')
  expect(dfyom.rendererErrors).toEqual([])
})
