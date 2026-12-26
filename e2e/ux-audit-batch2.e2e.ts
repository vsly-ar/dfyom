// UX audit 2026-12-08, batch 2 (hardening DF305, DF307–DF310) in the built app, hidden like every
// window: New project's sentence behind its (i) (DF308); Add › Pattern starts modest (DF309);
// the Plan the part card's (i) (DF308); a first plan with an empty tool library offers the starter
// tools and picks them (DF310); Generate skips the operation with an error and generates the rest
// (DF305); the Presets tab opens with the Tool preset apart from the pass presets (DF307). With
// DFYOM_UX_SHOTS=<dir> it writes the review captures (1280 × 800, light and dark).
// Doc: docs/plans/archive/log-2026-12.md (DF305–DF310)
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, openInspectorGroup } from './app.fixture'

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

test('UX audit batch 2: dialog (i)s, a modest pattern, starter tools, Generate skips errors, the Presets tab @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  // ── DF308: New project, its sentence behind the title's (i) ────────────────────────────────
  await page.keyboard.press('ControlOrMeta+n')
  const newProject = page.getByRole('dialog', { name: 'New project' })
  await expect(newProject).toBeVisible()
  await expect(newProject).toHaveAccessibleDescription(/untitled project/)
  await expect(newProject.getByRole('button', { name: 'About new projects' })).toBeVisible()
  await expect(newProject.getByText(/untitled project/)).toBeHidden()
  await shoot(page, 'df308-new-project')
  await page.keyboard.press('Escape')
  await expect(newProject).toBeHidden()

  // a stock and a machine, no tools: the first run
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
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
  await call('project.create', { name: 'First run', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Block',
    stockLibraryItemId: stock.id,
  })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── DF309: Add › Pattern starts on the middle of the face, few cells ───────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('group', { name: 'Features' })
    .getByRole('menuitem', { name: 'Pattern', exact: true })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pattern 1' })).toBeVisible()
  const readout = inspector.locator('[data-pattern-readout]')
  await expect(readout).toHaveText(/^\d+ cells/)
  const cells = Number(/^(\d+)/.exec((await readout.textContent()) ?? '')?.[1])
  expect(cells).toBeGreaterThan(0)
  expect(cells).toBeLessThanOrEqual(60)
  await shoot(page, 'df309-pattern-default')

  // a 2 mm hole no starter tool drills: its operation has an error (DF305)
  await call('design.hole.add', { partId, center: ['15', '15'], diameter: '2' })
  await call('project.apply', {})

  // ── DF308: the Plan the part card's (i) ────────────────────────────────────────────────────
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
  const card = page.getByRole('dialog', { name: 'Plan the part' })
  await expect(card).toHaveAccessibleDescription(/A plan turns the part into toolpaths/)
  await expect(card.getByRole('button', { name: 'About plans' })).toBeVisible()
  await expect(card.getByText(/^A plan turns/)).toBeHidden()
  await shoot(page, 'df308-plan-start')
  await card.getByRole('button', { name: 'Create plan' }).click()

  // ── DF310: No tools, Add starter tools; the plan picks them ────────────────────────────────
  const starter = navigator.getByRole('button', { name: 'Add starter tools' })
  await expect(starter).toBeVisible()
  await expect(navigator.getByText('No tools', { exact: true })).toBeVisible()
  await shoot(page, 'df310-no-tools')
  await starter.click()
  await expect(starter).toBeHidden()
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await expect(list.getByRole('button', { name: /Flat 6|Flat 3/ }).first()).toBeVisible()

  // ── DF305: Generate skips the 2 mm hole and generates the rest ─────────────────────────────
  await expect(navigator.getByText(/^Skips \d+ with errors$/)).toBeVisible()
  const generate = navigator.getByRole('button', { name: 'Generate toolpaths' })
  await expect(generate).toBeEnabled()
  await generate.click()
  await expect(navigator.getByText(/^Skips \d+ with errors$/)).toBeVisible({ timeout: 90_000 })
  await expect(generate).toBeEnabled({ timeout: 90_000 })
  await shoot(page, 'df305-generate-skips')

  // ── DF307: the Presets tab: the Tool preset first, then the pass presets ───────────────────
  await list
    .getByRole('button', { name: /^Pattern 1/ })
    .first()
    .click()
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  await expect(dock).toBeVisible()
  await openInspectorGroup(dock, 'Presets')
  const toolPreset = dock.getByRole('combobox', { name: 'Tool preset' })
  await expect(toolPreset).toBeVisible()
  const passPresets = dock.getByRole('list', { name: /presets$/ })
  await expect(passPresets).toBeVisible()
  await expect(passPresets.getByText('Tool', { exact: true })).toHaveCount(0)
  await shoot(page, 'df307-presets-tab')
})
