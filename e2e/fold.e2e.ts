// Hardening DF274 in the built app, hidden like every window: a 30° plane over the front edge,
// faced; a pattern's Fold select lists it and folds the lattice onto it (the read-out names the
// plane's share, the plane's pocket is cut in the viewport); an engraved pattern's Connect switch
// joins the ends of tiles 0.4 mm apart (the read-out's "joined") and its Fold continues the motif. With
// DFYOM_FOLD_SHOTS=<dir> it writes the review captures (1280 × 800, light and dark).
// Doc: docs/modes/patterns.md#fold-and-connect-hardening-df274
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_FOLD_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures of the window as it is (the pointer parked in a corner). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const theme = (t: string | null) =>
    page.evaluate((v) => {
      const el = (
        globalThis as unknown as {
          document: {
            documentElement: {
              setAttribute(n: string, v: string): void
              removeAttribute(n: string): void
            }
          }
        }
      ).document.documentElement
      if (v === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', v)
    }, t)
  await page.mouse.move(1, 1)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await page.waitForTimeout(800)
    await page.screenshot({ path: `${SHOTS}/df274-${name}-${t}.png` })
  }
  await theme(null)
}

test('DF274: Fold a pattern and an engraved pattern over a plane; Connect line ends @design', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '30',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('project.create', { name: 'Fold', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Block',
    stockLibraryItemId: stock.id,
  })
  await call('design.plane.set', { partId, face: '-y', hinge: 'vMax', angle: '30' })
  await call('design.facing.add', { partId, on: 'plane1', depth: '0' })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── Pattern: Fold over Plane 1 ─────────────────────────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('group', { name: 'Features' })
    .getByRole('menuitem', { name: 'Pattern', exact: true })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pattern 1' })).toBeVisible()
  const readout = inspector.locator('[data-pattern-readout]')
  await expect(readout).toContainText('cells')
  await expect(readout).not.toContainText('on Plane 1')
  await inspector.getByRole('combobox', { name: 'Fold' }).click()
  await page.getByRole('listbox').getByRole('option', { name: 'Plane 1', exact: true }).click()
  await expect(readout).toContainText(/\d+ on Plane 1/)
  await shoot(page, 'pattern-fold')
  await inspector.getByRole('combobox', { name: 'Fold' }).click()
  await page.getByRole('listbox').getByRole('option', { name: 'Off', exact: true }).click()
  await expect(readout).not.toContainText('on Plane 1')

  // ── Engraved pattern: Connect, then Fold ───────────────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('group', { name: 'Features' })
    .getByRole('menuitem', { name: 'Engraved pattern' })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Engraved pattern 1' })).toBeVisible()
  const lines = inspector.locator('[data-engraving-readout]')
  await expect(lines).toContainText('tiles')
  await expect(lines).not.toContainText('joined')
  // the tiles 0.4 mm apart: their wave ends lie within Connect's 0.5 mm
  const gap = inspector.getByLabel('Gap', { exact: true }).and(inspector.locator('input'))
  await gap.fill('0.4')
  await gap.press('Enter')
  await gap.blur()
  await inspector.getByRole('switch', { name: 'Connect' }).click()
  await expect(inspector.getByLabel('Connect within', { exact: true })).toBeVisible()
  await expect(lines).toContainText(/\d+ joined/)
  await inspector.getByRole('combobox', { name: 'Fold' }).click()
  await page.getByRole('listbox').getByRole('option', { name: 'Plane 1', exact: true }).click()
  await expect(lines).toContainText(/\d+ on Plane 1/)
  await shoot(page, 'engraving-fold')
})
