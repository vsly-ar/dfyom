// Project variables in the real app (docs/modes/variables.md#ui, FR7): [+] in Design's Variables
// group adds `var1 = 0` with its name selected; it is renamed `wall` and set to 3 mm in place. A
// formula variable `lid_gap = wall / 10` shows its result. The pocket's Depth offers `wall` while
// a name is typed and takes it; the row then counts 2 uses (the depth and lid_gap), and wall = 4 mm
// deepens the pocket in one undo step. Delete is disabled while used. With DFYOM_SHOTS=<dir>:
// <dir>/variables-{group,autocomplete}-{light,dark}.png, one per run (DFYOM_SHOTS_ONLY=<name>-<theme>;
// an autocomplete run ends at its capture). Windows stay hidden (fixture).
// Doc: docs/modes/variables.md, docs/conventions/testing.md#end-to-end
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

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

/**
 * Both themes of the page, the window kept hidden. `DFYOM_SHOTS_ONLY=<name>-<theme>` takes that
 * one alone: a hidden window paints only once, so one run per capture.
 */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const only = process.env['DFYOM_SHOTS_ONLY']
  for (const theme of ['dark', 'light'] as const) {
    if (only !== undefined && only !== `${name}-${theme}`) continue
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(1000)
    await page.screenshot({
      path: `${SHOTS}/variables-${name}-${theme}.png`,
      animations: 'disabled',
    })
  }
}

async function commit(field: Locator, value: string): Promise<void> {
  await field.fill(value)
  await field.press('Enter')
}

interface Part {
  part: { operations: { id: string; depth?: { source: string; value?: number } }[] }
}

test('variables: add, rename and set one in Design; a pocket depth follows it @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '18',
      material: { name: 'Oak', class: 'hardwood' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Enclosure', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Box',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: { kind: 'rectangle', center: ['60', '40'], length: '80', width: '50' },
    depth: '5',
  })
  await bridgeCall(page, 'project.apply')
  await page.keyboard.press('ControlOrMeta+1')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── [+]: var1 = 0, its name selected; rename to wall, value 3 mm ──────────────────────────
  const group = navigator.getByTestId('variables-group')
  await group.getByRole('button', { name: 'Add variable' }).click()
  const name = group.getByRole('textbox', { name: 'var1 name' })
  await expect(name).toBeFocused()
  await commit(name, 'wall')
  const value = group.getByRole('textbox', { name: 'wall value' })
  await expect(value).toHaveValue('0')
  await commit(value, '3 mm')
  await expect(value).toHaveValue('3 mm')
  const row = group.locator('[data-variable-row="wall"]')
  await expect(row.getByTestId('variable-uses')).toHaveText('unused')

  // a formula variable shows its result
  await group.getByRole('button', { name: 'Add variable' }).click()
  await commit(group.getByRole('textbox', { name: 'var2 name' }), 'lid_gap')
  await commit(group.getByRole('textbox', { name: 'lid_gap value' }), 'wall / 10')
  await expect(
    group.locator('[data-variable-row="lid_gap"]').getByTestId('variable-result'),
  ).toHaveText('0.3 mm')

  // a refused name stays in the box with its reason
  const gapName = group.getByRole('textbox', { name: 'lid_gap name' })
  await commit(gapName, 'mm')
  await expect(gapName).toHaveAttribute('aria-invalid', 'true')
  await gapName.press('Escape')
  await expect(gapName).toHaveValue('lid_gap')

  // ── the pocket's Depth offers wall and takes it ──────────────────────────────────────────
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  const depth = inspector.getByLabel('Depth', { exact: true }).and(inspector.locator('input'))
  // Depth near the top, so its list of names shows below it
  await depth.evaluate((el) =>
    (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'start' }),
  )
  await depth.fill('wa')
  const option = page.getByRole('option', { name: /wall/ })
  await expect(option).toBeVisible()
  await shots(page, 'autocomplete')
  // a hidden window paints only once after a capture: later clicks would wait for it forever
  if (process.env['DFYOM_SHOTS_ONLY']?.startsWith('autocomplete-') === true) return
  await option.click()
  await expect(depth).toHaveValue('wall')
  await depth.press('Enter')
  // the pocket's depth and lid_gap's formula
  await expect(row.getByTestId('variable-uses')).toHaveText('2 uses')
  const uses = await bridgeCall<{ variables: { name: string; uses: string[] }[] }>(
    page,
    'project.variable.list',
  )
  expect(uses.variables.find((v) => v.name === 'wall')?.uses.sort()).toEqual([
    `parts.${partId}.operations.pocket1.depth`,
    'variables.lid_gap',
  ])
  let got = await bridgeCall<Part>(page, 'design.part.get', { partId })
  expect(got.part.operations[0]!.depth!.source).toBe('wall')

  // delete is disabled while used
  await row.getByRole('button', { name: 'wall actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Delete variable' })).toBeDisabled()
  await page.keyboard.press('Escape')

  // ── wall = 4 mm: the pocket follows, one undo step takes it back ─────────────────────────
  await commit(value, '4 mm')
  await expect(
    group.locator('[data-variable-row="lid_gap"]').getByTestId('variable-result'),
  ).toHaveText('0.4 mm')
  const list = await bridgeCall<{ variables: { name: string; exact: number }[] }>(
    page,
    'project.variable.list',
  )
  expect(list.variables.find((v) => v.name === 'wall')?.exact).toBe(4)
  await row.scrollIntoViewIfNeeded()
  await page.mouse.move(1, 1)
  await shots(page, 'group')
  await bridgeCall(page, 'history.undo')
  await expect(value).toHaveValue('3 mm')
  got = await bridgeCall<Part>(page, 'design.part.get', { partId })
  expect(got.part.operations[0]!.depth!.source).toBe('wall')
  expect(dfyom.rendererErrors).toEqual([])
})
