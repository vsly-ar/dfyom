// Clones UX (hardening DF240) in the built app: Make Clones ▸ Offset on a pocket opens the draft
// with that row (QoL Q4; removing it leaves an empty draft), one Escape (a tooltip open) makes the Clones ("Pocket 1 clones", the pocket's icon with the Clones
// badge); a second pocket's draft is made by clicking another row; selecting a Clones shows the
// tabs Clones and "Pocket 1", whose inspector edits the pocket's depth for every instance. With
// DFYOM_DF240_DIR set it captures 1280 × 800 light and dark renders of the navigator with both
// Clones rows and of the two-tab inspector (review captures, not asserted). Windows stay hidden
// (app.fixture.ts).
// Docs: docs/modes/features.md#clones-ux-hardening-df240, docs/conventions/ui.md#clones
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, makeClones, test, wholeStockPart } from './app.fixture'

const SHOTS = process.env['DFYOM_DF240_DIR']

/**
 * Adds an Offset row. The Add row menu gives the focus back to its trigger only once its exit
 * animation ends; under load that came after the next field's focus, so the field's Enter reached
 * the trigger and reopened the menu, hiding the navigator (TT6, 2 workers). Wait for the focus
 * to come back before typing.
 */
async function addOffsetRow(page: Page, inspector: Locator): Promise<void> {
  const addRow = inspector.getByRole('button', { name: 'Add row' })
  await addRow.click()
  await page.getByRole('menuitem', { name: 'Offset' }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(addRow).toBeFocused()
}

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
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

/** `name`-light.png and -dark.png of the window (only with DFYOM_DF240_DIR). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const dir = resolve(SHOTS)
  mkdirSync(dir, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(dir, `${name}-${theme}.png`) })
  }
}

test('clones UX: an empty draft made on leaving, source-named rows with its icon, source tabs @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  // ── a 100 × 60 × 12 part with a 10 × 6 pocket at (20, 20) ────────────────────────────────
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Clones')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const stock = page.getByRole('dialog', { name: 'Stock' })
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '100')
  await setField(setup, 'Width (Y)', '60')
  await setField(setup, 'Thickness (Z)', '12')
  await wholeStockPart(stock)
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()
  const addPocket = async (n: number, y: string) => {
    // the empty part's Add pocket, then the Add menu
    if (n === 1) await navigator.getByRole('button', { name: 'Add pocket' }).click()
    else {
      await navigator.getByRole('button', { name: 'Add', exact: true }).click()
      await page.getByRole('menu').getByRole('menuitem', { name: 'Pocket' }).click()
    }
    await expect(inspector.getByRole('heading', { name: `Pocket ${n}` })).toBeVisible()
    await setField(inspector, 'Length (X)', '10')
    await setField(inspector, 'Width (Y)', '6')
    await setField(inspector, 'Depth', '3')
    await setField(inspector, 'Position X', '15')
    await setField(inspector, 'Position Y', y)
  }
  await addPocket(1, '15')

  // ── Make Clones ▸ Offset: the row is there (QoL Q4); without it the draft waits; Escape ─────
  await navigator.getByRole('button', { name: /^Pocket 1/ }).click({ button: 'right' })
  await makeClones(page, 'Offset')
  await expect(inspector.getByText('New Clones')).toBeVisible()
  await expect(inspector.getByRole('button', { name: /^Row 1: Offset/ })).toBeVisible()
  await inspector.getByRole('button', { name: 'Remove row 1' }).click()
  await expect(inspector.getByRole('button', { name: /^Row 1: / })).toHaveCount(0)
  await expect(inspector.getByRole('button', { name: 'Make clones' })).toBeDisabled()
  await addOffsetRow(page, inspector)
  await setField(inspector, 'Count', '3')
  await setField(inspector, 'Step X', '20')
  const readout = inspector.getByText(/instances? ·/).first()
  await expect(readout).toHaveText('1 + 3 clones = 4 instances · 0 skipped')
  // one Escape with a control tooltip open closes it and makes the Clones (DF240 follow-up); an
  // (i)'s help tip the pointer passed first must be gone (it keeps its Escape, WCAG 1.4.13)
  await inspector.getByText('New Clones').hover()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await inspector.getByRole('button', { name: 'Remove row 1' }).hover()
  await expect(page.getByRole('tooltip')).toHaveText(/Remove row 1/)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  const first = navigator.getByRole('button', { name: /^Pocket 1 clones, ×4/ })
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await expect(first.locator('[data-clones-icon="pocket"] [data-icon="clones"]')).toHaveCount(1)

  // ── a second pocket; its draft is made by clicking another row ───────────────────────────
  await addPocket(2, '40')
  await navigator.getByRole('button', { name: /^Pocket 2/ }).click({ button: 'right' })
  await makeClones(page, 'Offset')
  await expect(inspector.getByText('New Clones')).toBeVisible()
  await setField(inspector, 'Count', '3')
  await setField(inspector, 'Step X', '20')
  await expect(readout).toHaveText('1 + 3 clones = 4 instances · 0 skipped')
  await first.click()
  const second = navigator.getByRole('button', { name: /^Pocket 2 clones, ×4/ })
  await expect(second).toBeVisible()
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await expect(inspector.getByText('New Clones')).toHaveCount(0)
  await shoot(page, 'df240-navigator')

  // ── the selected Clones' tabs: Pocket 1 edits the source, every instance follows ─────────
  const tabs = inspector.getByRole('tablist', { name: 'Pocket 1 clones sections' })
  await expect(tabs.getByRole('tab')).toHaveText(['Clones', 'Pocket 1'])
  await tabs.getByRole('tab', { name: 'Pocket 1' }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1', exact: true })).toBeVisible()
  await setField(inspector, 'Depth', '4')
  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  await expect
    .poll(async () => {
      const p = await bridgeCall<{
        part: { operations: { id: string; depth?: { source?: string } }[] }
      }>(page, 'design.part.get', { partId })
      return p.part.operations.find((o) => o.id === 'clones1_4_pocket1')?.depth?.source
    })
    .toMatch(/^4/)
  await shoot(page, 'df240-tabs')
  expect(dfyom.rendererErrors).toEqual([])
})

const QOL = process.env['DFYOM_QOL_C_DIR']

test('QoL 2026-12-12: a hole from the defaults (DF1191), Make Clones ▸ Corners, Add edge per clone source, All top edges @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const shot = async (name: string) => {
    if (QOL !== undefined) await page.screenshot({ path: join(resolve(QOL), `qol-c-${name}.png`) })
  }

  // ── a 200 × 150 × 12 part with an M4 counterbored hole at (15, 15) ───────────────────────
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Lid')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const stock = page.getByRole('dialog', { name: 'Stock' })
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '200')
  await setField(setup, 'Width (Y)', '150')
  await setField(setup, 'Thickness (Z)', '12')
  await wholeStockPart(stock)
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()
  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  await bridgeCall(page, 'design.hole.add', {
    partId,
    center: ['15', '15'],
    type: 'counterbore',
    fastener: 'M4',
  })
  const features = async () =>
    (
      await bridgeCall<{ part: { features?: Record<string, unknown>[] } }>(
        page,
        'design.part.get',
        { partId },
      )
    ).part.features ?? []

  // ── DF1191: Add › Bolt hole starts from the defaults, not the last hole; a third one is clear of it ──
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menu').getByRole('menuitem', { name: 'Bolt hole' }).click()
  await expect(inspector.getByRole('heading', { name: 'Bolt hole 2' })).toBeVisible()
  await expect
    .poll(async () => (await features()).find((f) => f['id'] === 'hole2'))
    .toMatchObject({ type: 'simple', diameter: { source: '6 mm' } })
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menu').getByRole('menuitem', { name: 'Bolt hole' }).click()
  await expect(inspector.getByRole('heading', { name: 'Bolt hole 3' })).toBeVisible()
  await expect.poll(async () => (await features()).length).toBe(3)
  const places = (await features()).map((f) =>
    (f['center'] as { exact: { num: string; den: string } }[]).map(
      (q) => Number(q.exact.num) / Number(q.exact.den),
    ),
  )
  expect(
    Math.hypot(places[1]![0]! - places[2]![0]!, places[1]![1]! - places[2]![1]!),
  ).toBeGreaterThan(10)
  await shot('df1191-third-hole')
  await bridgeCall(page, 'design.feature.remove', { partId, featureId: 'hole3' })
  await bridgeCall(page, 'design.feature.remove', { partId, featureId: 'hole2' })

  // ── Q4: Make Clones ▸ Corners: the four corners, no Add row, no arithmetic ───────────────
  await navigator.getByRole('button', { name: /^Bolt hole 1,/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Make Clones', exact: true }).click()
  const sub = page.getByRole('menu', { name: 'Make Clones' })
  await expect(sub).toBeVisible()
  await shot('q4-make-clones-menu')
  await sub.getByRole('menuitem', { name: 'Corners' }).click()
  const readout = inspector.getByText(/instances? ·/).first()
  await expect(readout).toHaveText(/^1 \+ 3 clones = 4 instances/)
  await shot('q4-corners-draft')
  await inspector.getByRole('button', { name: 'Make clones' }).click()
  await expect(navigator.getByRole('button', { name: /^Bolt hole 1 clones, ×4/ })).toBeVisible()
  // the corners follow the stock: a longer stock keeps them in its corners
  await bridgeCall(page, 'design.part.update', { partId, stock: { length: '240' } })
  await expect
    .poll(async () => {
      const p = await bridgeCall<{
        part: { operations: { id: string; center?: { exact: { num: string; den: string } }[] }[] }
      }>(page, 'design.part.get', { partId })
      const u = p.part.operations.find((o) => o.id === 'clones1_2_hole1_drill')?.center?.[0]
      return u === undefined ? undefined : Number(u.exact.num) / Number(u.exact.den)
    })
    .toBe(225)

  // ── Q6: Add edge lists the copied counterbore once, All top edges first ──────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  await page.keyboard.press('Escape')
  await inspector.getByRole('combobox', { name: 'Add edge' }).click()
  const list = page.getByRole('listbox')
  await expect(list.getByRole('option').first()).toHaveText('All top edges')
  await expect(list.getByRole('option', { name: /counterbore · Ø 8 mm × 4$/ })).toHaveCount(1)
  await expect(list.getByRole('group', { name: 'Single copies' })).toBeVisible()
  await shot('q6-add-edge')
  await list.getByRole('option', { name: 'All top edges' }).click()
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(2)
  await expect(edges.getByText(/counterbore · Ø 8 mm × 4$/)).toBeVisible()
  await shot('q6-all-top-edges')
  expect(dfyom.rendererErrors).toEqual([])
})
