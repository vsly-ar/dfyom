// The Plan operation drawing (v0.7 PW9) in the built app, hidden like every window: a selected
// pocket opens on the Drawing (plan view over the section strip, drawn from its toolpath, with
// the clearing's dimensions); a dimension dragged stores its offset on the plan operation, undo
// takes it back and redo restores it, and it survives saving, closing and opening the project;
// a right-click puts it back (undoable); a shared drilling pass draws the other target faint
// inside a dashed box; a deep drilling's peck schedule is dimensioned in a section that fits. With
// DFYOM_PW9_SHOTS=<dir> it writes the review captures (1280 × 800, light and dark).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw9
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

const SHOTS = process.env['DFYOM_PW9_SHOTS']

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
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/pw9-${name}-${t}.png` })
  }
  await theme(null)
}

/**
 * A block with a pocket (40 × 30, r4, 4 deep) and a hole, a flat end mill and a drill, a
 * machine, the plan (as plan-workbench.e2e.ts); `drilling` adds a drilled hole (12 deep, or
 * `depth`) sharing the hole's drill pass. Returns the plan id.
 */
async function drawingPlan(page: Page, drilling = false, depth = '12'): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const alu = {
    name: 'Alu',
    materialClass: 'aluminum',
    spindleSpeed: '18000',
    feedRate: '600',
    plungeRate: '150',
    stepdown: '1',
    stepover: '2.4',
  }
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', diameter: '6', fluteLength: '20' },
    { name: 'Drill 5', type: 'drill', diameter: '5', fluteLength: '30', pointAngle: '118' },
  ])
    await call('library.tool.add', {
      values: {
        overallLength: '60',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [alu],
        ...tool,
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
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
  await call('project.create', { name: 'Drawing', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Bracket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '4',
  })
  await call('design.hole.add', { partId, center: ['80', '30'], diameter: '5' })
  if (drilling)
    await call('design.drilling.add', {
      partId,
      center: ['80', '10'],
      diameter: '5',
      bottom: 'drillPoint',
      depth,
    })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

/** Plan mode, the inspector open, toolpaths generated. */
async function openPlan(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
}

const rowsOf = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('list', { name: 'Plan operations in machining order' })
    .locator(':scope > li > button')

type Op = { id: string; drawing?: Record<string, [number, number]> }
type Plan = {
  setups: {
    operations: Op[]
    passes: { id: string; type: string; targets: { op: string }[] }[]
  }[]
}

test('PW9: the pocket drawing – plan and section, dimensions, a drag kept through undo and reopen @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await drawingPlan(page)
  await openPlan(page)
  const plan = async () => (await bridgeCall<{ plan: Plan }>(page, 'plan.get', { planId })).plan
  const pocket = rowsOf(page).filter({ hasText: /^Pocket 1/ })
  await pocket.click()

  // ── the Drawing by default: plan view, section, the clearing's dimensions ─────────────────
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await expect(canvas.getByRole('radio', { name: 'Drawing' })).toBeChecked()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('drawing-plan')).toBeAttached()
  await expect(sheet.getByTestId('drawing-section')).toBeAttached()
  await expect(sheet.getByTestId('drawing-outdated')).toHaveCount(0)
  const stepover = sheet.locator('g[data-dim$=".stepover"]')
  await expect(stepover).toHaveCount(1)
  await expect(sheet.locator('g[data-dim$=".stepdown"]')).toHaveCount(1)
  await expect(sheet.locator('g[data-dim$=".depth"]')).toHaveCount(1)
  await expect(sheet.locator('g[data-dim$=".depth"] text')).toHaveText('4')
  await shoot(page, 'pocket-clearing')

  // ── the walls pass: its allowance ──────────────────────────────────────────────────────
  await page.mouse.move(1, 1)
  await page.locator('body').press(']')
  await expect(sheet.locator('g[data-dim$=".allowance"]')).toHaveCount(1)
  await shoot(page, 'pocket-walls')
  await page.locator('body').press('[')
  await expect(stepover).toHaveCount(1)

  // ── a drag stores the offset on the operation; undo, redo ──────────────────────────────
  const key = (await stepover.getAttribute('data-dim'))!
  const value = (await stepover.locator('text').boundingBox())!
  const at = { x: value.x + value.width / 2, y: value.y + value.height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x - 30, at.y + 20, { steps: 4 })
  await page.mouse.move(at.x - 60, at.y + 40, { steps: 4 })
  await page.mouse.up()
  const stored = async () =>
    (await plan()).setups
      .flatMap((x) => x.operations)
      .map((o) => o.drawing?.[key])
      .find((v) => v !== undefined)
  await expect.poll(stored).toBeDefined()
  const offset = (await stored())!
  await expect(stepover).toHaveAttribute('data-stored', '')
  const moved = (await stepover.locator('text').boundingBox())!
  expect(Math.abs(moved.x - value.x)).toBeGreaterThan(20)
  await bridgeCall(page, 'history.undo')
  await expect.poll(stored).toBeUndefined()
  await expect(stepover).not.toHaveAttribute('data-stored', '')
  await bridgeCall(page, 'history.redo')
  await expect.poll(stored).toEqual(offset)
  await expect(stepover).toHaveAttribute('data-stored', '')
  // nothing pending: the layout is not a plan change
  await expect(
    page.getByRole('navigation', { name: 'Navigator' }).getByText('All toolpaths up to date'),
  ).toBeVisible()

  // ── saved, closed and opened again: the dimension where it was dragged ─────────────────
  const file = join(dfyom.dataDir, 'drawing.dfyom')
  await bridgeCall(page, 'project.save', { target: file })
  const { projects } = await bridgeCall<{ projects: { key: string }[] }>(page, 'project.list')
  for (const p of projects) await bridgeCall(page, 'project.close', { key: p.key, confirm: true })
  await bridgeCall(page, 'project.open', { file })
  await expect.poll(stored).toEqual(offset)
  await openPlan(page)
  // the selection may have stayed: a click on a selected row would deselect it
  const again = rowsOf(page).filter({ hasText: /^Pocket 1/ })
  if ((await again.getAttribute('aria-pressed')) !== 'true') await again.click()
  await expect(sheet.locator(`g[data-dim="${key}"]`)).toHaveAttribute('data-stored', '')

  // ── a right-click puts it back at its rule position; undo moves it out again ────────────
  await sheet.locator(`g[data-dim="${key}"] text`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Reset position' }).click()
  await expect.poll(stored).toBeUndefined()
  await expect(sheet.locator(`g[data-dim="${key}"]`)).not.toHaveAttribute('data-stored', '')
  await bridgeCall(page, 'history.undo')
  await expect.poll(stored).toEqual(offset)
  await expect(sheet.locator(`g[data-dim="${key}"]`)).toHaveAttribute('data-stored', '')
  expect(dfyom.rendererErrors).toEqual([])
})

test('PW9: a shared drilling pass draws the other target faint @plan', async ({ dfyom }) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await drawingPlan(page, true)
  const shared = async () =>
    (await bridgeCall<{ plan: Plan }>(page, 'plan.get', { planId })).plan.setups
      .flatMap((s) => s.passes)
      .filter((p) => p.targets.length > 1)
  await expect.poll(async () => (await shared()).map((p) => p.type)).toEqual(['drill'])
  await openPlan(page)
  await rowsOf(page)
    .filter({ hasText: /Drilling|Hole/ })
    .last()
    .click()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  // the shown pass is the shared drill pass when it is the first
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passList = dock.getByRole('list', { name: 'Passes of the operation' })
  await passList
    .getByRole('button', { name: /^Drill/ })
    .first()
    .click()
  await expect(sheet.getByTestId('drawing-shared-target')).toHaveCount(1)
  // the other target's hole, faint
  await expect(sheet.getByTestId('drawing-shared-target').first().locator('circle')).toHaveCount(1)
  await expect(sheet.getByTestId('drawing-union')).toBeAttached()
  await expect(sheet.getByText('⧉ 2')).toBeVisible()
  await expect(sheet.locator('g[data-dim$=".firstPeck"], g[data-dim$=".depth"]')).not.toHaveCount(0)
  await shoot(page, 'shared-drill')
  expect(dfyom.rendererErrors).toEqual([])
})

test('PW9: a deep drilling – the peck schedule dimensioned, the section fits @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await drawingPlan(page, true, '18')
  const ops = (
    await bridgeCall<{ operations: { id: string; kind: string }[] }>(page, 'plan.operation.list', {
      planId,
    })
  ).operations
  const drilling = ops.filter((o) => o.kind === 'drilling').at(-1)!
  await bridgeCall(page, 'plan.operation.update', {
    planId,
    planOperationId: drilling.id,
    passes: [{ params: { cycle: 'peck', peckDepth: '4', peckDecrement: '1', minPeck: '1.5' } }],
  })
  await openPlan(page)
  await rowsOf(page)
    .filter({ hasText: /^Drilling 1/ })
    .first()
    .click()
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('g[data-dim$=".firstPeck"] text')).toHaveText('4')
  await expect(sheet.locator('g[data-dim$=".decrement"] text')).toHaveText('1')
  await expect(sheet.locator('g[data-dim$=".minPeck"] text')).toHaveText('1.5')
  // every dimension and the whole cycle inside the section strip
  const strip = (await sheet.getByTestId('drawing-section').boundingBox())!
  const frame = (await sheet.locator('[role="group"]').first().boundingBox())!
  for (const dim of await sheet.locator('g[data-dim]').all()) {
    const b = (await dim.boundingBox())!
    expect(b.y + b.height).toBeLessThanOrEqual(frame.y + frame.height + 1)
  }
  expect(strip.y + strip.height).toBeLessThanOrEqual(frame.y + frame.height + 1)
  await shoot(page, 'deep-drill')
  expect(dfyom.rendererErrors).toEqual([])
})
