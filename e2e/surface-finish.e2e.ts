// DF1359: a surface finish from Design to Plan's simulation in the real app: Add › Surface finish
// finishes the whole top of a 100 × 60 aluminium plate; Area gives it a shape and back; in Plan its
// one pass, Perlée, has the facing's end mill and its defaults, is generated and plays to its end.
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df1359-<name>-dark.png at 1280×800.
// Doc: docs/modes/surface-finish.md
import type { Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']
type Root = { document: { documentElement: { setAttribute(n: string, v: string): void } } }

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function capture(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.evaluate(() =>
    (globalThis as unknown as Root).document.documentElement.setAttribute('data-theme', 'dark'),
  )
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${SHOTS}/df1359-${name}-dark.png` })
}

test('DF1359: Add › Surface finish in Design to its spots in Plan’s simulation @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', minSpeed: '6000', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '1',
      toolMaterial: 'carbide',
    },
  })
  await call(page, 'project.create', { name: 'Dial', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Dial',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.4' })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const finish = async () =>
    (await call<{ part: PartDTO }>(page, 'design.part.get', { partId })).part.operations[1]

  // Design: Add › Surface finish, the whole faced top
  await page.keyboard.press('ControlOrMeta+1')
  await expect(page.getByRole('radio', { name: 'Design' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Surface finish' }).hover()
  await capture(page, 'add-menu')
  await page.getByRole('menuitem', { name: 'Surface finish' }).click()
  await expect
    .poll(finish)
    .toMatchObject({ kind: 'surfaceFinish', on: 'facing1.floor', finish: { kind: 'perlage' } })
  await expect(inspector.getByRole('heading', { name: 'Surface finish 1' })).toBeVisible()
  // no depth, no tool; its face and its area
  await expect(inspector.getByText('Tool', { exact: true })).toHaveCount(0)
  await expect(inspector.getByText('Depth', { exact: true })).toHaveCount(0)
  await expect(inspector.getByRole('radio', { name: 'Whole face' })).toBeChecked()
  await capture(page, 'design')

  // Area › Shape: a rectangle of half the face, with a pocket's shape picker; and back
  await inspector.getByRole('radio', { name: 'Shape' }).click()
  await expect
    .poll(finish)
    .toMatchObject({ shape: { kind: 'rectangle', length: { source: '50 mm' } } })
  const picker = inspector.getByRole('combobox', { name: 'Shape', exact: true })
  await picker.click()
  await page.getByRole('option', { name: 'Circle' }).click()
  await expect.poll(finish).toMatchObject({ shape: { kind: 'circle' } })
  await expect(page.getByText('Evaluation failed')).toHaveCount(0)
  await capture(page, 'design-shape')
  await inspector.getByRole('radio', { name: 'Whole face' }).click()
  await expect.poll(async () => 'shape' in ((await finish()) ?? {})).toBe(false)
  await call(page, 'project.apply')
  type Listed = { warnings: { code: string }[]; evaluation: string }
  const listed = () => call<Listed>(page, 'design.warning.list', { partId })
  await expect.poll(async () => (await listed()).evaluation, { timeout: 60_000 }).toBe('done')
  expect((await listed()).warnings.map((w) => w.code)).toEqual([])

  // Plan: its one pass, the facing's tool, the defaults
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const row = navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Surface finish 1/ })
  await expect(row).toContainText('Flat 6')
  await row.click()
  const passes = inspector.getByRole('list', { name: 'Passes of the operation' })
  await expect(passes.getByRole('button')).toHaveCount(1)
  await expect(passes.getByRole('checkbox', { name: 'Perlée on' })).toBeDisabled()
  // the one Tool is the pass's
  await expect(inspector.getByText('Tool', { exact: true })).toHaveCount(1)
  await expect(inspector.getByText('No fitting tool')).toHaveCount(0)
  await expect(inspector.getByRole('button', { name: 'Add pass' })).toHaveCount(0)
  type Row = { id: string; strategy: Record<string, unknown>; feeds: Record<string, unknown> }
  const made = async () =>
    (await call<{ operations: Row[] }>(page, 'plan.operation.list', { planId })).operations.find(
      (o) => o.id.endsWith('_perlee'),
    )
  await expect
    .poll(async () => (await made())?.strategy)
    .toMatchObject({ spot: 12, pitch: 6, depthMax: 0.05 })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('No toolpath')).toHaveCount(0)
  await expect(inspector.locator('[data-decor-feeds="perlee"]')).toBeVisible()
  await capture(page, 'plan')
  const { toolpath } = await call<{
    toolpath: { stats: { estimatedSeconds: number } }
  }>(page, 'plan.toolpath.get', { planId, planOperationId: (await made())!.id })
  console.log(
    `DF1359 100 x 60 mm: ${(toolpath.stats.estimatedSeconds / 60).toFixed(1)} min, feeds ${JSON.stringify((await made())!.feeds)}`,
  )

  // the simulation plays the whole setup to its end, the spots on the face
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: 'Simulation' })
    .click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  const time = bar.getByTestId('plan-sim-time')
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  await page.waitForTimeout(1000)
  await capture(page, 'simulation')
  expect(dfyom.rendererErrors).toEqual([])
})
