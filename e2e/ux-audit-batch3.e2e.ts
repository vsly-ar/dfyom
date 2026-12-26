// UX audit 2026-12-08 2, batch 3 (hardening DF350–DF358) in the built app, hidden like every
// window. Library window, first run: Add starter tools under the empty Tools list (DF358), the
// narrow editor stacks the drawing (DF355), an emptied Diameter is Unsaved with Revert (DF354), a
// new stock is birch plywood (DF358). Main window: Add › Engraved pattern starts on the face's
// middle and reports grooves cutting into the pocket (DF350), the fold portion is named by its
// plane (DF352), an undo in Plan of a Design edit says so with Show (DF356), the Feeds Time line
// shows the offset time beside adaptive's (DF357). With DFYOM_UX_SHOTS=<dir> it writes the review
// captures (light and dark).
// Doc: docs/plans/archive/log-2026-12.md (DF350–DF358)
import type { Page } from '@playwright/test'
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

/** Light and dark captures with DFYOM_UX_SHOTS=<dir> (the pointer parked in a corner). */
async function shoot(page: Page, name: string): Promise<void> {
  const dir = process.env['DFYOM_UX_SHOTS']
  if (dir === undefined) return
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
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${dir}/${name}-${t}.png` })
  }
  await theme(null)
}

test('UX audit batch 3: Library first run, engraving, plane names, undo toast, strategy time @library @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  // ── Library window, first run (empty data dir) ─────────────────────────────────────────────
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await lib.setViewportSize({ width: 1280, height: 800 })
  const grid = lib.getByRole('grid', { name: 'Tools' })
  const editor = lib.getByRole('region', { name: 'Item editor' })
  // DF358: Add starter tools under the empty list
  await expect(lib.getByText('No tools yet')).toBeVisible()
  const starter = lib.getByRole('button', { name: 'Add starter tools' })
  await expect(starter).toBeVisible()
  await shoot(lib, 'df358-tools-empty')
  await starter.click()
  await expect(grid.getByRole('row', { name: /Flat 6/ })).toBeVisible()
  await expect(grid.getByRole('row', { name: /Flat|Drill|V-bit/ })).toHaveCount(4)
  await expect(starter).toBeHidden()
  await grid.getByRole('row', { name: /Flat 6/ }).click()
  await expect(editor.getByRole('heading', { name: 'Flat 6' })).toBeVisible()

  // DF355: at 1000 px the drawing stacks above the fields; the inputs keep their width
  await lib.setViewportSize({ width: 1000, height: 700 })
  const diameter = editor.getByLabel('Diameter', { exact: true }).and(editor.locator('input'))
  await expect(diameter).toBeVisible()
  await expect.poll(async () => (await diameter.boundingBox())?.width ?? 0).toBeGreaterThan(120)
  await shoot(lib, 'df355-library-narrow')

  // DF354: an emptied Diameter is Unsaved, Revert enabled; Revert restores
  await diameter.fill('')
  await diameter.press('Tab')
  await expect(grid.getByRole('row', { name: /Flat 6/ })).toContainText('Unsaved')
  const revert = editor.getByRole('button', { name: 'Revert' })
  await expect(revert).toBeEnabled()
  await shoot(lib, 'df354-invalid-unsaved')
  await revert.click()
  await expect(grid.getByRole('row', { name: /Flat 6/ })).not.toContainText('Unsaved')
  await expect(
    editor.getByLabel('Diameter', { exact: true }).and(editor.locator('input')),
  ).toHaveValue('6')

  // DF358: a new stock is birch plywood, not 6061
  await lib.setViewportSize({ width: 1280, height: 800 })
  await lib.getByRole('tab', { name: 'Stock' }).click()
  await lib.getByRole('button', { name: 'New stock' }).click()
  await expect(editor.getByRole('textbox', { name: 'Material name' })).toHaveValue('Birch plywood')
  await shoot(lib, 'df358-new-stock')
  await editor.getByRole('button', { name: 'Revert' }).click()
  await lib.close()

  // ── Main window: walnut 120 × 80 × 25, a 30° Plane 1 on the front edge faced, a pocket ────
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Walnut',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '25',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Audit 2', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call('design.plane.set', { partId, face: '-y', hinge: 'vMax', angle: '30' })
  await call('design.facing.add', { partId, on: 'plane1', depth: '0' })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['60', '40'], length: '40', width: '30' },
    depth: '4',
  })
  // DF352: a pattern folded over Plane 1: its portion is named by the plane
  await call('design.pattern.add', {
    partId,
    lattice: 'square',
    cell: { kind: 'rectangle', length: '6', width: '6' },
    spacing: { pitch: ['10', '10'] },
    margin: '0',
    fit: 'clip',
    depth: '1',
    fold: 'plane1',
  })
  await call('project.apply', {})
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── DF350: Add › Engraved pattern starts on the face's middle; its grooves cut the pocket ──
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('group', { name: 'Features' })
    .getByRole('menuitem', { name: 'Engraved pattern', exact: true })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Engraved pattern 1' })).toBeVisible()
  await expect
    .poll(async () => {
      const { warnings } = await call<{ warnings: { code: string }[] }>('design.warning.list', {
        partId,
      })
      return warnings.map((w) => w.code)
    })
    .toContain('dfm.engravingCutsInto')
  await shoot(page, 'df350-engraving-default')
  await call('project.apply', {})

  // ── Plan: the fold portion by its plane's name (DF352) ─────────────────────────────────────
  // DF658: Add › item left focus in its first field, which takes a synthetic Cmd/Ctrl+2 as
  // typing (the native menu's accelerator switches modes in the app)
  // (no element may have it: a ':focus' locator would wait for one forever)
  await page.evaluate(() =>
    (
      globalThis as unknown as { document: { activeElement: { blur?: () => void } | null } }
    ).document.activeElement?.blur?.(),
  )
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  await page
    .getByRole('dialog', { name: 'Plan the part' })
    .getByRole('button', { name: 'Create plan' })
    .click()
  // two setups (Top, Plane 1): a list each
  const folded = navigator.getByRole('button', { name: /^Pattern 1 · Plane 1 pocket/ })
  await expect(folded).toBeVisible()
  await expect(navigator.getByText(/plane1/)).toHaveCount(0)
  await shoot(page, 'df352-plane-names')

  // ── DF356: an undo in Plan that reverts a Design edit says so; Show switches ───────────────
  await call('design.hole.add', { partId, center: ['15', '15'], diameter: '6' })
  // empty space: a click on the part selects the surface's operation (DF1125)
  await page.mouse.click(300, 740)
  await page.keyboard.press('ControlOrMeta+z')
  const toast = page.getByText(/^Undid .+ · Design$/)
  await expect(toast).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  await shoot(page, 'df356-undo-elsewhere')
  await page.getByRole('button', { name: 'Show', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Design' })).toBeChecked()
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()

  // ── DF357: offset generated, then adaptive: the Time line shows the offset time beside ─────
  const { plans } = await call<{ plans: { id: string }[] }>('plan.list')
  const planId = plans[0]!.id
  const { operations } = await call<{
    operations: { id: string; designOperationIds: string[] }[]
  }>('plan.operation.list', { planId })
  const pocket = operations.find((o) => o.designOperationIds.includes('pocket1'))!
  const generate = navigator.getByRole('button', { name: 'Generate toolpaths' })
  await expect(generate).toBeEnabled()
  await generate.click()
  await expect(generate).toBeEnabled({ timeout: 120_000 })
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  await expect(dock).toBeVisible()
  const time = dock.locator('[data-level-time]').first()
  await expect(time).toHaveText(/^Time ≈ /, { timeout: 60_000 })
  await call('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ id: `${pocket.id}.clear`, params: { clearing: 'adaptive' } }],
  })
  await expect(time).toContainText('· offset ≈ ')
  await generate.click()
  await expect(generate).toBeEnabled({ timeout: 180_000 })
  await expect(time).toHaveText(/^Time ≈ .+ · offset ≈ /, { timeout: 60_000 })
  await shoot(page, 'df357-strategy-time')
})
