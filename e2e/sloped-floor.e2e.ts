// DF280 sloped floors in the built app, hidden like every window: a pocket's Floor set to Sloped in
// the Design inspector makes a plane (front edge, 15°) and slopes the floor; at 45° the Plan's
// Add pass › Slope finish takes the matching 90° V-bit by itself (flank passes), the drawing and
// the simulation show it; the ball instead (a raster) too. With DFYOM_SLOPE_SHOTS=<dir> it writes
// the captures: the Design inspector and view, the Plan drawing, the simulation close-ups of the
// V-bit flank and the ball raster.
// Doc: docs/modes/sloped-floor.md#drawing-simulation-and-design
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SLOPE_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(1, 1)
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${SHOTS}/df280-${name}.png` })
}

test('DF280: a sloped pocket floor, its plane, the slope finish with a V-bit flank and a ball', async ({
  dfyom,
}) => {
  test.setTimeout(600_000)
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
  const wood = {
    name: 'Wood',
    materialClass: 'hardwood',
    spindleSpeed: '18000',
    feedRate: '1200',
    plungeRate: '300',
    stepdown: '2',
    stepover: '2.4',
  }
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', diameter: '6', fluteLength: '25' },
    { name: 'Ball 6', type: 'ballEndMill', diameter: '6', fluteLength: '25' },
    { name: 'V 90', type: 'chamferMill', diameter: '12', fluteLength: '25', angle: '90°' },
  ])
    await call('library.tool.add', {
      values: {
        overallLength: '60',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [wood],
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
  await call('project.create', { name: 'Slope', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Seat',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '12',
      cornerRadius: '4',
    },
    depth: '1',
  })

  // ── Design: Floor › Sloped makes a plane (front edge, 15°) and slopes the floor ──────────────
  await page.keyboard.press('ControlOrMeta+1')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  await inspector.getByRole('radio', { name: 'Sloped', exact: true }).click()
  const part = async () =>
    (
      await call<{ part: { operations: { slope?: string }[]; planes?: { id: string }[] } }>(
        'design.part.get',
        { partId },
      )
    ).part
  await expect.poll(async () => (await part()).operations[0]?.slope).toBe('plane1')
  await expect(inspector.locator('[data-slope-plane]')).toContainText('15°')
  // 45°: a 90° V-bit's flank lies on it
  await call('design.plane.set', { partId, planeId: 'plane1', angle: '45°' })
  await expect(inspector.locator('[data-slope-plane]')).toContainText('45°')
  await call('project.apply', {})
  await inspector.locator('[data-slope-plane]').scrollIntoViewIfNeeded()
  await shoot(page, 'design')
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })

  // ── Plan: Add pass › Slope finish takes the V-bit by itself ──────────────────────────────────
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const dock = page.getByRole('region', { name: 'Dock' })
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  await dock.getByRole('tab', { name: 'Passes', exact: true }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await dock.getByRole('button', { name: 'Add pass' }).click()
  await page.getByRole('menuitem', { name: 'Slope finish', exact: true }).click()
  const row = passes.getByRole('button', { name: /^Slope finish/ })
  await expect(row).toContainText('V 90')
  await row.click()
  // nothing blocks the generation
  const errors = async () =>
    (
      await call<{ warnings: { severity: string; message: string }[] }>('plan.warning.list', {
        planId,
      })
    ).warnings.filter((w) => w.severity === 'error')
  expect(await errors()).toEqual([])

  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  const sheet = page.getByRole('region', { name: 'Drawing sheet' })
  const bar = page.getByRole('group', { name: 'Simulation' })
  const generateAndSimulate = async (name: string) => {
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 180_000 })
    await canvas.getByRole('radio', { name: 'Drawing' }).click()
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('No toolpath')).toHaveCount(0)
    await shoot(page, `${name}-drawing`)
    await canvas.getByRole('radio', { name: 'Simulation' }).click()
    await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 120_000 })
    const time = bar.getByTestId('plan-sim-time')
    const total = ((await time.textContent()) ?? '').split(' / ')[1]!
    await bar.getByRole('slider', { name: 'Time' }).focus()
    await page.keyboard.press('End')
    await expect(time).toHaveText(`${total} / ${total}`)
    if (SHOTS !== undefined) {
      await page.mouse.move(565, 330)
      for (let k = 0; k < 2; k++) {
        await page.mouse.wheel(0, -60)
        await page.waitForTimeout(150)
      }
      await shoot(page, `${name}-simulation`)
      for (let k = 0; k < 2; k++) {
        await page.mouse.wheel(0, 60)
        await page.waitForTimeout(150)
      }
    }
  }
  await generateAndSimulate('vbit-flank')
  const ops = async () =>
    (
      await call<{ operations: { id: string; findings?: unknown }[] }>('plan.operation.list', {
        planId,
      })
    ).operations.map((o) => o.id)
  await expect.poll(async () => (await ops()).some((id) => id.endsWith('_slope'))).toBe(true)

  // ── the ball instead: a raster across the slope ──────────────────────────────────────────────
  await dock.getByRole('tab', { name: 'Passes', exact: true }).click()
  await passes.getByRole('button', { name: /^Slope finish/ }).click()
  await dock.getByRole('combobox', { name: 'Tool' }).click()
  await page.getByRole('option', { name: 'Ball 6', exact: true }).click()
  await expect(passes.getByRole('button', { name: /^Slope finish/ })).toContainText('Ball 6')
  await generateAndSimulate('ball-raster')
})
