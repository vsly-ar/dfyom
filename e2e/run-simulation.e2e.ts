// Hardening DF227 SM1 in the built app (simulation mode's entry and presence): Run with a plan,
// not connected, shows Simulate beside Connect; one click opens the simulation (the virtual
// machine, no port): the toolbar chip "Simulation · 10×", the banner over the 3D view with the
// violet frame, the navigator's Restart and Stop simulation, the pre-flight's "Start simulation"
// with the "Simulated" tag. Stop simulation removes the banner and frame. With DFYOM_RENDERS=1
// light and dark renders go to design/features/renders/df227-run-{disconnected,simulation}-*.png;
// with DFYOM_SHOTS=<dir> to <dir>/sm1-run-{disconnected,simulation}-{light,dark}.png. Windows stay
// hidden (fixture). Selectors are roles and accessible names.
// Doc: docs/modes/run-simulation.md#implementation-sm1 (the later slices extend this spec)
import { resolve } from 'node:path'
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

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const SHOTS = process.env['DFYOM_SHOTS']
const rendersDir = resolve(__dirname, '../design/features/renders')

async function capture(page: Page, what: 'disconnected' | 'simulation'): Promise<void> {
  if (!RENDERS && SHOTS === undefined) return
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
    await page.waitForTimeout(300)
    if (RENDERS) await page.screenshot({ path: `${rendersDir}/df227-run-${what}-${theme}.png` })
    if (SHOTS !== undefined)
      await page.screenshot({ path: `${SHOTS}/sm1-run-${what}-${theme}.png` })
  }
}

/** A pocket in a block, one flat end mill, a library machine, and the plan. */
async function pocketPlan(page: Page): Promise<void> {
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
  await call('project.create', { name: 'Simulation', unitSystem: 'mm' })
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
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('run: Simulate, the banner and frame, Restart and Stop simulation (DF227 SM1)', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const banner = page.locator('[data-sim-banner]')
  const frame = page.locator('[data-sim-frame]')

  // not connected: Simulate beside Connect, nothing of a simulation yet
  const simulate = navigator.getByRole('button', { name: 'Simulate' })
  await expect(simulate).toBeEnabled()
  await expect(navigator.getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
  await expect(banner).toHaveCount(0)
  await capture(page, 'disconnected')

  // one click: the simulation at the chosen time scale
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('radio', { name: 'Serial port' }).click()
  await simulate.click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('nothing is sent to a machine')
  await expect(frame).toHaveCount(1)
  // the 3D view starts below the banner
  const canvasTop = await page
    .getByRole('main', { name: 'Viewport' })
    .locator('canvas')
    .first()
    .evaluate(
      (c) =>
        (c as unknown as { getBoundingClientRect(): { top: number } }).getBoundingClientRect().top,
    )
  const bannerBox = await banner.boundingBox()
  expect(canvasTop).toBeGreaterThanOrEqual((bannerBox?.y ?? 0) + (bannerBox?.height ?? 0) - 1)
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await capture(page, 'simulation')

  // the pre-flight: "Start simulation" and the tag; the real machine's wording never shows
  await inspector.getByRole('button', { name: 'Start run' }).click()
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.getByText('Simulated', { exact: true })).toBeVisible()
  await expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeVisible()
  await expect(preflight.getByText(/on the machine/)).toHaveCount(0)
  await preflight.getByRole('button', { name: 'Cancel' }).click()

  // Restart: not homed again; Stop: banner and frame go
  await navigator.getByRole('button', { name: 'Restart simulation' }).click()
  await expect(machine.getByText('Needs homing')).toBeVisible({ timeout: 30_000 })
  await expect(banner).toBeVisible()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(banner).toHaveCount(0)
  await expect(frame).toHaveCount(0)
  await expect(simulate).toBeEnabled()
})
