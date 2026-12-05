// Bed bolts in Plan in the real app (hardening DF198 BH4): a 3020 (300 × 200 travel) with the
// bed-hole-pattern doc's worked example (BQ1 open: a fixture, not the user's bed), the board placed
// at X 22.8, Y 17. The setup inspector's Workholding: Add › Bolt in a bed hole puts a screw in B2
// (the free hole nearest the stock corner); the Hole field moves it to C3; the [⌖] pick then sets
// D4 from the viewport's hole targets. Each change is one `plan.workholding.set` with `hole`, which
// `plan.get` shows. Windows stay hidden (fixture).
// With DFYOM_BH4_SHOTS=<dir>: bh4-pick (the hole targets) and bh4-bolt (the bolt drawn in its
// hole), light and dark, 1280 wide.
// Doc: docs/modes/bed-hole-pattern.md#4-bolts-on-the-holes-as-obstacles
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_BH4_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** With DFYOM_BH4_SHOTS: `name`-light.png and -dark.png (the theme set as Settings does). */
async function shots(page: Page, name: string, show?: Locator): Promise<void> {
  if (SHOTS === undefined) return
  await show?.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

interface PlanView {
  plan: { setups: { id: string; workholding?: { kind: string; hole?: string }[] }[] }
}

test('bed bolts (DF198 BH4): a bolt in a bed hole, by the Hole field and by the viewport pick', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '288',
      width: '160',
      thickness: '12',
      material: { name: 'Birch ply', class: 'softwood' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      stickout: '30',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      bed: {
        grids: [{ at: ['16.8', '10'], pitch: ['20', '20'], count: [15, 10] }],
        holeDiameter: '6.5',
        thread: 'M6',
        bolt: { headDiameter: '10', headHeight: '8' },
      },
    },
  })
  await call(page, 'project.create', { name: 'Jewellery box', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Box layer',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.5' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const get = () => call<PlanView>(page, 'plan.get', { planId })
  const setupId = (await get()).plan.setups[0]!.id
  await call(page, 'plan.setup.update', { planId, setupId, placement: { x: '22.8', y: '17' } })
  const holes = async () =>
    ((await get()).plan.setups[0]!.workholding ?? []).map((i) => `${i.kind} ${i.hole ?? ''}`)

  // ── Plan: the setup's Workholding ─────────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 24, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const section = inspector.getByRole('region', { name: /^Workholding/ })
  await expect(section).toBeVisible()

  // ── Add › Bolt in a bed hole: B2, the free hole nearest the stock corner ──────────────────
  await section.getByRole('button', { name: 'Add' }).click()
  await page.getByRole('menuitem', { name: 'Bolt in a bed hole' }).click()
  await expect.poll(holes).toEqual(['screw B2'])
  const fields = section.getByRole('group', { name: 'Item Screw 1' })
  await expect(fields.locator('[data-bed-bolt-at="stock"]')).toHaveText(/X 14 mm · Y 13 mm/)

  // ── 1. By the Hole field: C3 ──────────────────────────────────────────────────────────────
  await fields.getByRole('combobox', { name: 'Hole' }).click()
  await page.getByRole('option', { name: /^C3 · / }).click()
  await expect.poll(holes).toEqual(['screw C3'])
  await expect(fields.locator('[data-bed-bolt-at="stock"]')).toHaveText(/X 34 mm · Y 33 mm/)

  // ── 2. By the viewport pick: D4 ───────────────────────────────────────────────────────────
  await fields.getByRole('button', { name: 'Pick the hole in the view' }).click()
  const viewport = page.getByRole('region', { name: '3D viewport' })
  const targets = viewport.locator('[data-pick="bedHole"]')
  await expect(targets).toHaveCount(150)
  await expect(viewport.locator('[data-pick-key="C3"]')).toHaveAttribute('aria-pressed', 'true')
  await shots(page, 'bh4-pick', section)
  await viewport.locator('[data-pick-key="D4"]').click()
  await expect.poll(holes).toEqual(['screw D4'])
  await expect(targets).toHaveCount(0)
  await expect(fields.locator('[data-bed-bolt-at="stock"]')).toHaveText(/X 54 mm · Y 53 mm/)
  await expect(fields.getByRole('combobox', { name: 'Hole' })).toHaveText(/D4/)
  await shots(page, 'bh4-bolt', section)
})
