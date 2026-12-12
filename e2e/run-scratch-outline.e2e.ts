// Scratch outline SO4 in the built app: a one-pocket plan on the simulated machine (Simulate's
// `prepare`: the stock laid and G54 on its corner, as an operator who zeroed on it), Home, Run ›
// Probing › "Scratch outline…": the dialog takes the plan's stock and the tool in the spindle,
// checks the `outline` quick cut and previews it in the 3D view; Scratch cuts it and the simulated
// stock shows the groove (its removed volume: the 6 mm wide, 0.1 mm deep line around the stock);
// "Scratch again" after. Windows stay hidden (fixture). With DFYOM_SHOTS=<dir> captures of the
// dialog over the 3D view (preview) and after the scratch go to <dir>/so4-*.png.
// Doc: docs/plans/proposal-scratch-outline.md#the-scratch-dialog
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, selectDockTab, test } from './app.fixture'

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

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/so4-${name}-${theme}.png` })
  }
}

/** A pocket in a 100 × 60 × 20 block, one flat end mill, a library machine, and the plan. */
async function pocketPlan(page: Page): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Birch plywood', class: 'softwood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Wood',
          materialClass: 'softwood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '400',
          stepdown: '2',
          stepover: '2.4',
        },
      ],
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
  await call('project.create', { name: 'Scratch', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '30',
      cornerRadius: '4',
    },
    depth: '6',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('run: scratch the stock outline on the simulated machine (SO4) @run', async ({ dfyom }) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const planId = await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('region', { name: 'Dock' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

  // the simulation, G54 on the laid stock's corner (the zero); Home
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  expect((await status()).workZero.some((v) => v !== 0)).toBe(true)
  expect((await status()).simulation?.removedVolume).toBe(0)

  // Run › Probing › Scratch outline…
  await selectDockTab(page, 'Probing')
  await dock.getByRole('button', { name: 'Scratch outline…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Scratch outline' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: 'Tool' })).toHaveText(/Flat 6 · in the spindle/)
  // checked and previewed: the summary (groove 6 mm, the stock 100 × 60) and Scratch enabled
  await expect(dialog.getByText(/^Stock 100\.000 × 60\.000 mm · gap/)).toBeVisible({
    timeout: 30_000,
  })
  await expect(dialog.locator('[data-summary] [data-travel]')).toHaveAttribute(
    'data-travel',
    'true',
  )
  const scratch = dialog.getByRole('button', { name: 'Scratch', exact: true })
  await expect(scratch).toBeEnabled()
  await shot(page, 'dialog-preview')
  if (SHOTS !== undefined) await dialog.screenshot({ path: `${SHOTS}/so4-dialog.png` })

  // Scratch: the simulated stock loses the groove
  await scratch.click()
  await expect(dialog.getByRole('button', { name: 'Scratch again' })).toBeVisible({
    timeout: 120_000,
  })
  await expect(dialog.getByText('Done', { exact: true })).toBeVisible()
  const s = await status()
  expect(s.state).toBe('Idle')
  // 6 mm wide, 0.1 mm deep around a 92 × 52 loop (≈ 288 mm): ≈ 173 mm³
  const removed = s.simulation?.removedVolume ?? 0
  expect(removed).toBeGreaterThan(120)
  expect(removed).toBeLessThan(260)
  await shot(page, 'after-scratch')

  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
})
