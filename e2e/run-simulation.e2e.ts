// Hardening DF227 SM1 in the built app (simulation mode's entry and presence): Run with a plan,
// not connected, shows Simulate beside Connect; one click opens the simulation (the virtual
// machine, no port): the toolbar chip "Simulation · 10×", the banner over the 3D view with the
// violet frame, the navigator's Restart and Stop simulation, the pre-flight's "Start simulation"
// with the "Simulated" tag. Stop simulation removes the banner and frame. With DFYOM_RENDERS=1
// light and dark renders go to design/features/renders/df227-run-{disconnected,simulation}-*.png;
// with DFYOM_SHOTS=<dir> to <dir>/sm1-run-{disconnected,simulation}-{light,dark}.png. Windows stay
// hidden (fixture). Selectors are roles and accessible names.
// SM4: the run part: the plan runs at 10× and cuts the simulated stock (the column map's revision
// and removed volume grow), the Simulation tab shows it; captures mid-run and after the run with
// DFYOM_SHOTS=<dir> (sm4-{mid,done}-{top,iso}-{w}x{h}-{light,dark}.png) and the frame time
// during the run (DFYOM_SIM_FRAMES=1 logs it). SM5: Probe Z over the cut pocket reads its floor.
// SM4b: the user's path in the UI: Simulate, Home, the pre-flight refuses (G54 off the stock) and
// offers "Zero at stock corner", which fixes it; the run cuts the stock; the quality preset is
// remembered across Restart simulation (and in the settings file); Fit frames the stock. With
// DFYOM_SHOTS=<dir>: sm4b-{plywood,aluminium}-{mid,done}-{top,iso}-{w}x{h}-{light,dark}.png.
// SM6: a pocket from each face (setups Bottom, Top): Bottom, the setup change turns the stock (its
// note and Zero at stock corner in the dialog), Top finishes the pocket through; with
// DFYOM_SHOTS=<dir>: sm6-setup-change-{light,dark}.png, sm6-done-{top,iso}-{w}x{h}-{light,dark}.png.
// SM7: after the plywood run, the Simulation tab's Colours: Deviation (Compare now: the stats, no
// over-cut), Tool (the legend names the plan's tool), back to Material; with DFYOM_SHOTS=<dir>:
// sm7-{deviation,tool}-{light,dark}.png (1280 × 800, iso).
// SM8: Practice errors on in the Simulation tab: a corner probe finds the stock off G54 (the first
// tool's top exact), "Lay stock at work zero" puts its corner on G54, the run cuts with no finding;
// the setting is remembered; with DFYOM_SHOTS=<dir>: sm8-{misplaced,practice}-{light,dark}.png.
// Doc: docs/modes/run-simulation.md#implementation-sm1, #implementation-sm4, #implementation-sm4b,
// #implementation-sm5, #implementation-sm6, #implementation-sm7, #implementation-sm8
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, GO_ON, homeAndWait, samePiece, test } from './app.fixture'
import { chooseCut, shot } from './run-start'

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

/** The stock's library Material (SM4b: its look in the 3D view). */
type StockMaterialArg = { name: string; class: 'softwood' | 'sheetGood' | 'aluminum' }

/** A pocket in a block, one flat end mill, a library machine, and the plan. */
async function pocketPlan(
  page: Page,
  material: StockMaterialArg = { name: 'Birch plywood', class: 'softwood' },
  /** SM6: the part's operations instead of the pocket. */
  design?: (call: <T>(name: string, args?: object) => Promise<T>, partId: string) => Promise<void>,
): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material,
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
        {
          name: 'Plywood',
          materialClass: 'sheetGood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '400',
          stepdown: '2',
          stepover: '2.4',
        },
        {
          name: 'Aluminium',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '800',
          plungeRate: '200',
          stepdown: '1',
          stepover: '1.8',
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
  if (design !== undefined) await design(call, partId)
  else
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

test('run: Simulate, the banner and frame, Restart and Stop simulation (DF227 SM1) @run', async ({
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

  // the pre-flight: "Start simulation" and the tag; the real machine's button never shows
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.getByText('Simulated', { exact: true })).toBeVisible()
  await expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeVisible()
  await expect(preflight.getByRole('button', { name: 'Start on the machine' })).toHaveCount(0)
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

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  await page.evaluate((t) => {
    const doc = (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document
    doc.documentElement.setAttribute('data-theme', t)
  }, theme)
}

/**
 * Captures of the stock: top and iso views, both themes, at 1280×800 and 1920×1080, named
 * `<name>-<when>-<view>-<w>x<h>-<theme>.png`. SM4b: Fit frames the simulated stock, not the travel.
 */
async function captureStock(page: Page, name: string, when: 'mid' | 'done'): Promise<void> {
  if (SHOTS === undefined) return
  const viewport = page.getByRole('region', { name: '3D viewport' })
  for (const size of [
    { width: 1280, height: 800 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size)
    for (const view of ['top', 'iso'] as const) {
      await viewport.focus()
      await page.keyboard.press(view === 'top' ? '1' : '4')
      await page.waitForTimeout(700)
      await page.keyboard.press('f')
      await page.waitForTimeout(700)
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme)
        await page.waitForTimeout(400)
        await page.screenshot({
          path: `${SHOTS}/${name}-${when}-${view}-${size.width}x${size.height}-${theme}.png`,
        })
      }
    }
  }
  await setTheme(page, 'light')
  await page.setViewportSize({ width: 1280, height: 800 })
}

/** SM7: the colour mode's capture, iso and fitted, at 1280 × 800, both themes. */
async function captureColours(page: Page, mode: 'deviation' | 'tool'): Promise<void> {
  if (SHOTS === undefined) return
  await page.setViewportSize({ width: 1280, height: 800 })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.focus()
  await page.keyboard.press('4')
  await page.waitForTimeout(700)
  await page.keyboard.press('f')
  await page.waitForTimeout(700)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme)
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/sm7-${mode}-${theme}.png` })
  }
  await setTheme(page, 'light')
}

/** Frame intervals in the window for `ms` (rAF; the viewport renders on demand, every tile push). */
async function frameTimes(page: Page, ms: number) {
  return page.evaluate(async (dur) => {
    const g = globalThis as unknown as {
      requestAnimationFrame(cb: (t: number) => void): number
      performance: { now(): number }
      PerformanceObserver: new (cb: (l: { getEntries(): { duration: number }[] }) => void) => {
        observe(o: object): void
        disconnect(): void
      }
    }
    const gaps: number[] = []
    let longTasks = 0
    let longMs = 0
    const obs = new g.PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        longTasks += 1
        longMs += e.duration
      }
    })
    obs.observe({ entryTypes: ['longtask'] })
    await new Promise<void>((done) => {
      const t0 = g.performance.now()
      let last = t0
      const step = (t: number) => {
        gaps.push(t - last)
        last = t
        if (t - t0 < dur) g.requestAnimationFrame(step)
        else done()
      }
      g.requestAnimationFrame(step)
    })
    obs.disconnect()
    gaps.shift()
    gaps.sort((a, b) => a - b)
    const q = (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))] ?? 0
    return {
      frames: gaps.length,
      p50: q(0.5),
      p95: q(0.95),
      p99: q(0.99),
      max: gaps.at(-1) ?? 0,
      longTasks,
      longMs,
    }
  }, ms)
}

test('run: the simulated stock is cut by the run and drawn (DF227 SM4) @run', async ({ dfyom }) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  // DF228 RL2: the tool panels are tabs of the dock under the 3D view
  const dock = page.getByRole('region', { name: 'Dock' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

  // the simulation as Simulate opens it, with G54 on the laid stock's corner (`prepare`, as an
  // operator who zeroed exactly; the zeroing UI is SM1/SM2's and run-probing's)
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible()
  const raw = (await status()).simulation!
  expect(raw.removedVolume).toBe(0)

  // the Simulation tab: raw stock, Balanced
  const tab = dock.getByRole('tab', { name: 'Simulation' })
  await tab.click()
  const stock = dock.getByRole('region', { name: 'Stock' })
  await expect(stock.locator('[data-sim-removed]')).toHaveText('0.0 cm³')
  await expect(dock.getByRole('combobox', { name: 'Quality' })).toHaveText(/Balanced/)

  // at 1× until the mid-run reading: at 10× a slow runner read it after the pocket was done
  // (CI run 49254351771: 6 s between two reads)
  await bridgeCall(page, 'run.timeScale.set', { scale: 1 })
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const continueWait = async (): Promise<void> => {
    if (!(await waits().isVisible())) return
    await waits().getByRole('button', { name: GO_ON }).click()
  }
  // cutting: the stock loses material
  await expect
    .poll(
      async () => {
        await continueWait()
        return (await status()).simulation?.removedVolume ?? 0
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThan(500)
  const mid = (await status()).simulation!
  expect(mid.revision).toBeGreaterThan(raw.revision)
  await bridgeCall(page, 'run.timeScale.set', { scale: 10 })
  const frames = await frameTimes(page, 3000)
  if (process.env['DFYOM_SIM_FRAMES'] === '1') console.log('SM4 frames (10×, 1280×800):', frames)
  // held while the mid-run captures are taken (the run would end during them)
  if (SHOTS !== undefined) {
    await page.getByRole('button', { name: 'Feed hold', exact: true }).click()
    await expect(machine.getByRole('button', { name: 'Resume', exact: true })).toBeVisible()
    await captureStock(page, 'sm4', 'mid')
    await machine.getByRole('button', { name: 'Resume', exact: true }).click()
  }

  // the run ends: the pocket is cut (50 × 30 × 6 mm less its corners)
  await expect
    .poll(
      async () => {
        await continueWait()
        const s = await status()
        return s.job === undefined || s.job.phase === 'done' ? s.state : 'running'
      },
      { timeout: 300_000 },
    )
    .toBe('Idle')
  const done = (await status()).simulation!
  expect(done.revision).toBeGreaterThan(mid.revision)
  expect(done.removedVolume).toBeGreaterThan(50 * 30 * 6 * 0.9)
  expect(done.removedVolume).toBeLessThan(50 * 30 * 6 * 1.1)
  await expect(stock.locator('[data-sim-removed]')).toHaveText(/^[89]\.\d cm³$/)
  await captureStock(page, 'sm4', 'done')

  // SM5: Probe Z over the pocket (work X 50 Y 30, the default zero on the front-left corner)
  // reads its floor, 6 mm below the top: the plate lies on the stock as cut
  const before = (await status()).workZero
  const over = [before[0] + 50, before[1] + 30, before[2] + 10]
  await bridgeCall(page, 'run.machine.jog', { to: over, feed: 3000 })
  await expect
    .poll(async () => {
      const s = await status()
      return s.state === 'Idle' && Math.hypot(...s.mpos.map((v, i) => v - over[i]!)) < 1e-3
    })
    .toBe(true)
  const { jobId } = await bridgeCall<{ jobId: string }>(page, 'run.machine.probeZ', {
    plateThickness: 5,
    feed: 500,
  })
  const probed = await bridgeCall<{ state: string; outcome?: { ok: boolean } }>(page, 'job.wait', {
    jobId,
    timeoutSeconds: 60,
  })
  expect(probed).toMatchObject({ state: 'finished', outcome: { ok: true } })
  expect((await status()).workZero[2]).toBeCloseTo(before[2] - 6, 2)

  // Reset stock: raw again
  await stock.getByRole('button', { name: 'Reset stock' }).click()
  await expect.poll(async () => (await status()).simulation?.removedVolume).toBe(0)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(tab).toHaveCount(0)
})

for (const look of [
  { name: 'plywood', material: { name: 'Birch plywood 18', class: 'sheetGood' } },
  { name: 'aluminium', material: { name: '6061', class: 'aluminum' } },
] as const) {
  test(`run: Simulate, Home, Zero at stock corner, run; ${look.name} (DF227 SM4b) @run`, async ({
    dfyom,
  }) => {
    test.setTimeout(480_000)
    const page = await dfyom.app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    await pocketPlan(page, look.material)
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    // DF228 RL2: the tool panels are tabs of the dock under the 3D view
    const dock = page.getByRole('region', { name: 'Dock' })
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machine = page.getByRole('group', { name: 'Machine' })
    const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

    // the user's own path: Simulate at 10×, Home
    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Simulate' }).click()
    await expect(machine.getByText('Simulation · 10×')).toBeVisible()
    // alpha UXR7: homing is next: Home in view, not under the pinned Jog section
    const home = navigator.getByRole('button', { name: 'Home', exact: true })
    const jog = navigator.getByRole('region', { name: 'Jog' })
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(size)
      await expect(jog).not.toHaveAttribute('data-pinned')
      await expect(home).toBeInViewport({ ratio: 1 })
      await shot(page, `uxr7-home-${look.name}-${size.width}`)
    }
    // a click where Home is reaches it (Playwright refuses a covered button only by scrolling)
    const at = (await home.boundingBox())!
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await expect(machine.getByText('Idle')).toBeVisible()
    // homed: the pad jogs, so it is pinned again
    await expect(jog).toHaveAttribute('data-pinned')

    // Start run: refused (G54 is not on the stock), the refusal offers Zero at stock corner
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await chooseCut(page)
    const preflight = page.getByRole('dialog', { name: 'Start run?' })
    const start = preflight.getByRole('button', { name: 'Start simulation' })
    const offer = preflight.getByRole('group', { name: 'Zero at stock corner' })
    await expect(offer).toBeVisible({ timeout: 30_000 })
    await expect(start).toBeDisabled()
    // alpha UXR8: the reason is on the first screen and beside Start: no zero, not its distances
    const reason = preflight.locator('[data-preflight-reason]')
    await expect(preflight.getByRole('alert')).toBeInViewport()
    await expect(preflight.getByRole('alert')).toContainText('No work zero is set')
    await expect(reason).toHaveText('No work zero')
    await shot(page, `uxr8-no-zero-${look.name}`)
    // a zero at the travel's end: set, but the program does not fit there
    await bridgeCall(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })
    await expect(reason).toHaveText('Outside the travel', { timeout: 30_000 })
    await expect(preflight.getByText('Program outside the travel')).toBeInViewport()
    await shot(page, `uxr8-travel-${look.name}`)
    await offer.getByRole('button', { name: 'Zero at stock corner' }).click()
    // the check runs again at the new G54: inside the travel, the offer gone
    await expect(start).toBeEnabled({ timeout: 30_000 })
    await expect(offer).toHaveCount(0)
    // alpha SF9: no clamps in the plan, as a plain fact
    await expect(preflight.locator('[data-preflight-clamps]')).toContainText(
      'None declared · travels at 10.000 mm',
    )
    await preflight.locator('[data-preflight-clamps]').scrollIntoViewIfNeeded()
    await shot(page, `sf9-clamps-${look.name}`)
    await start.click()

    const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
    const continueWait = async (): Promise<void> => {
      if (!(await waits().isVisible())) return
      await waits().getByRole('button', { name: GO_ON }).click()
    }
    await expect
      .poll(
        async () => {
          await continueWait()
          return (await status()).simulation?.removedVolume ?? 0
        },
        { timeout: 120_000 },
      )
      .toBeGreaterThan(500)
    // no finding: the zero lies where the plan expects the stock
    expect((await status()).simulation?.findings).toEqual([])
    const frames = await frameTimes(page, 3000)
    if (process.env['DFYOM_SIM_FRAMES'] === '1')
      console.log(`SM4b frames (${look.name}, 10×, 1280×800):`, frames)
    if (SHOTS !== undefined) {
      await page.getByRole('button', { name: 'Feed hold', exact: true }).click()
      await expect(machine.getByRole('button', { name: 'Resume', exact: true })).toBeVisible()
      await captureStock(page, `sm4b-${look.name}`, 'mid')
      await machine.getByRole('button', { name: 'Resume', exact: true }).click()
    }
    // the rest at 100×: the frames above were measured at the user's 10× (DF437, a shard's 30 min)
    await bridgeCall(page, 'run.timeScale.set', { scale: 100 })
    await expect
      .poll(
        async () => {
          await continueWait()
          const s = await status()
          return s.job === undefined || s.job.phase === 'done' ? s.state : 'running'
        },
        { timeout: 300_000 },
      )
      .toBe('Idle')
    const done = (await status()).simulation!
    expect(done.removedVolume).toBeGreaterThan(50 * 30 * 6 * 0.9)
    expect(done.findings).toEqual([])
    await captureStock(page, `sm4b-${look.name}`, 'done')

    if (look.name !== 'plywood') return
    await dock.getByRole('tab', { name: 'Simulation' }).click()
    // SM7: Deviation colours and the stats on demand; Tool colours with the plan's tool; Material
    const colours = dock.getByRole('region', { name: 'Colours' })
    await colours.getByRole('radio', { name: 'Deviation' }).click()
    await expect(colours).toHaveAttribute('data-sim-colours', 'deviation')
    await expect(colours.getByRole('list', { name: 'Legend' })).toContainText('Over-cut')
    await colours.getByRole('button', { name: 'Compare now' }).click()
    const stats = colours.locator('dl[aria-label="Deviation"]')
    await expect(stats).toContainText('Worst over-cut', { timeout: 60_000 })
    await expect(colours.getByText('Outdated')).toHaveCount(0)
    const statText = (await stats.textContent()) ?? ''
    const overcut = Number(/Worst over-cut([\d.]+) mm/.exec(statText)?.[1] ?? NaN)
    // the simulated pocket is the designed one: no over-cut beyond a cell's rounding
    expect(overcut).toBeLessThan(0.3)
    await captureColours(page, 'deviation')
    await colours.getByRole('radio', { name: 'Tool' }).click()
    await expect(colours).toHaveAttribute('data-sim-colours', 'tool')
    await expect(colours.getByRole('list', { name: 'Legend' }).getByRole('listitem')).toHaveCount(1)
    await captureColours(page, 'tool')
    await colours.getByRole('radio', { name: 'Material' }).click()
    await expect(colours).toHaveAttribute('data-sim-colours', 'material')
    // the quality is remembered: Fast survives Restart simulation and is in the settings file
    const quality = dock.getByRole('combobox', { name: 'Quality' })
    await quality.click()
    await page.getByRole('option', { name: /Fast/ }).click()
    await page
      .getByRole('alertdialog', { name: 'Change the simulation quality?' })
      .getByRole('button', { name: 'Change quality' })
      .click()
    await expect(quality).toHaveText(/Fast/)
    await navigator.getByRole('button', { name: 'Restart simulation' }).click()
    await expect(machine.getByText('Needs homing')).toBeVisible({ timeout: 30_000 })
    await expect(dock.getByRole('combobox', { name: 'Quality' })).toHaveText(/Fast/)
    await expect
      .poll(async () => {
        const text = await readFile(join(dfyom.dataDir, 'settings.json'), 'utf8').catch(() => '{}')
        return (JSON.parse(text) as { simQuality?: string }).simQuality
      })
      .toBe('fast')
  })
}

/** SM6: a 30 × 16 mm pocket 11 mm deep from each face of the 20 mm block: setups Bottom, Top. */
function throughPlan(page: Page): Promise<string> {
  const pocket = { kind: 'rectangle', center: ['50', '30'], length: '30', width: '16' }
  return pocketPlan(page, undefined, async (call, partId) => {
    await call('design.pocket.add', { partId, shape: pocket, depth: '11' })
    await call('design.pocket.add', { partId, on: 'stock.bottom', shape: pocket, depth: '11' })
  })
}

test('run: the setup change turns the simulated stock; setup 2 finishes the pocket through (DF227 SM6) @run', async ({
  dfyom,
}) => {
  test.setTimeout(480_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await throughPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

  // Simulate at 100×, Home
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '100×' }).click()
  await navigator.getByRole('button', { name: 'Simulate' }).click()
  await expect(machine.getByText('Simulation · 100×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()

  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  /** Job ids already run to their end: a later run waits for its own job (below). */
  const ended = new Set<string>()
  const runToEnd = async (): Promise<void> => {
    let mine: string | undefined
    await expect
      .poll(
        async () => {
          if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
          const s = await status()
          // Until the new job starts, the status still shows the last one done and Idle: under
          // load setup 2 was read as ended before it began (TT6, 2 workers beside ten `yes`).
          if (s.job !== undefined && !ended.has(s.job.jobId)) mine = s.job.jobId
          // a job that ran its whole course between two polls is seen only as the last run (DF437)
          else if (s.job === undefined && s.lastRun !== undefined && !ended.has(s.lastRun.jobId))
            mine = s.lastRun.jobId
          if (mine === undefined) return 'not started'
          const over = s.job === undefined || s.job.jobId !== mine || s.job.phase === 'done'
          if (!over) return 'running'
          if (s.state === 'Idle') ended.add(mine)
          return s.state
        },
        { timeout: 300_000 },
      )
      .toBe('Idle')
  }

  // setup 1, the bottom: zero at the stock corner from the pre-flight's refusal, run it
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const offer = preflight.getByRole('group', { name: 'Zero at stock corner' })
  await expect(offer).toBeVisible({ timeout: 30_000 })
  await offer.getByRole('button', { name: 'Zero at stock corner' }).click()
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()
  await runToEnd()
  const bottom = (await status()).simulation!
  // the bottom pocket alone: 30 × 16 × 11 mm, less its corners
  expect(bottom.removedVolume).toBeGreaterThan(30 * 16 * 11 * 0.9)
  expect(bottom.removedVolume).toBeLessThan(30 * 16 * 11 * 1.05)

  // the setup change: the operator turned the stock top up; zero on it in the dialog
  const change = page.getByRole('dialog', { name: 'Setup change: setup 2, Top' })
  await expect(change).toBeVisible({ timeout: 30_000 })
  const note = change.getByRole('region', { name: 'Simulation' })
  await expect(note).toContainText('turned and laid as this setup says')
  // turned in place, unrotated: the top's front-left corner lies where the bottom's did, on the
  // same Z, so the bottom's G54 is already on it; DF633: still the last setup's zero, so no
  // "zeroed" chip and the button stays enabled (zeroing again counts for this setup)
  const zeroed = note.getByText('Zero on the stock corner')
  await expect(zeroed).toHaveCount(0)
  await expect(note.getByRole('button', { name: 'Zero at stock corner' })).toBeEnabled()
  const g54 = (await status()).workZero
  // a zero set elsewhere: Zero at stock corner in the dialog puts it back
  await bridgeCall(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })
  await expect(zeroed).toHaveCount(0)
  await note.getByRole('button', { name: 'Zero at stock corner' }).click()
  await expect(zeroed).toBeVisible()
  const back = (await status()).workZero
  for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(g54[i]!, 3)
  if (SHOTS !== undefined)
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${SHOTS}/sm6-setup-change-${theme}.png` })
    }
  await setTheme(page, 'light')
  await samePiece(change)
  await change.getByRole('button', { name: /^Start (cutting )?setup 2\b/ }).click()
  await expect(change).toBeHidden()
  await runToEnd()

  // the top pocket met the bottom one: through, 30 × 16 × 20 mm in all, and no finding
  const done = (await status()).simulation!
  expect(done.removedVolume - bottom.removedVolume).toBeGreaterThan(30 * 16 * 9 * 0.9)
  expect(done.removedVolume).toBeLessThan(30 * 16 * 20 * 1.05)
  expect(done.findings).toEqual([])
  await captureStock(page, 'sm6', 'done')
})

test('run: setup 1 stopped, setup 2 chosen in the navigator: Start asks about the other setup’s zero (DF1484) @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await throughPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Simulate' }).click()
  await navigator.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })

  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  const asked = preflight.locator('[data-other-zero]')
  await preflight.getByRole('button', { name: 'Zero at stock corner' }).click()
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await expect(asked).toHaveCount(0)
  await start.click()
  await expect
    .poll(async () => (await bridgeCall<RunStatus>(page, 'run.status.get')).job?.jobId)
    .toBeDefined()
  await machine.getByRole('button', { name: 'Stop' }).click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })

  await navigator.getByRole('combobox', { name: 'Setup' }).click()
  await page.getByRole('option', { name: '2. Top' }).click()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await expect(asked).toContainText('Zero of another setup: X, Y', { timeout: 30_000 })
  await expect(start).toBeDisabled()
  await asked.scrollIntoViewIfNeeded()
  await shot(page, 'df1484-other-zero')
  await asked.getByRole('button', { name: 'Setup change steps…' }).click()
  const change = page.getByRole('dialog', { name: 'Setup change: setup 2, Top' })
  await expect(change.locator('[data-last-zero]')).toBeVisible()
  await expect(preflight).toHaveCount(0)
})

test('run: practice errors misplace the simulated stock; probing finds it, Lay stock at work zero fixes it (DF227 SM8) @run', async ({
  dfyom,
}) => {
  test.setTimeout(420_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('region', { name: 'Dock' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

  // G54 on the nominal laid corner (`prepare`), errors off: exact
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 100,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 100×')).toBeVisible()
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible()
  await dock.getByRole('tab', { name: 'Simulation' }).click()
  const practice = dock.getByRole('region', { name: 'Practice' })
  const errors = practice.getByRole('switch', { name: 'Practice errors' })
  await expect(errors).not.toBeChecked()

  /** A corner routine with the bit from 7 mm inside G54's corner, 8 mm above: the corner (MPos). */
  const probeCorner = async (): Promise<[number, number, number]> => {
    const zero = (await status()).workZero
    const over = [zero[0] + 7, zero[1] + 7, zero[2] + 8]
    await bridgeCall(page, 'run.machine.jog', { to: over, feed: 3000 })
    await expect
      .poll(async () => {
        const s = await status()
        return s.state === 'Idle' && Math.hypot(...s.mpos.map((v, i) => v - over[i]!)) < 1e-3
      })
      .toBe(true)
    const { jobId } = await bridgeCall<{ jobId: string }>(page, 'run.machine.probe', {
      routine: { cycle: 'corner', corner: [-1, -1] },
      probe: { kind: 'tool', tipDiameter: 6 },
    })
    type Probed = { value: number }
    const r = await bridgeCall<{
      state: string
      outcome?: { ok: boolean; value?: { top: Probed; x: Probed; y: Probed } }
    }>(page, 'job.wait', { jobId, timeoutSeconds: 60 })
    expect(r).toMatchObject({ state: 'finished', outcome: { ok: true } })
    const v = r.outcome!.value!
    return [v.x.value, v.y.value, v.top.value]
  }

  // errors on: the stock lies 1–3 mm off per axis (twisted ≤ 0.5°); remembered for the next one
  await errors.click()
  await expect(errors).toBeChecked()
  const g54 = (await status()).workZero
  const found = await probeCorner()
  const off = [found[0] - g54[0], found[1] - g54[1]]
  expect(Math.max(...off.map(Math.abs))).toBeGreaterThan(0.5)
  // the first tool is the length reference: the top is where G54 Z says
  expect(found[2]).toBeCloseTo(g54[2], 2)
  if (SHOTS !== undefined) {
    const viewport = page.getByRole('region', { name: '3D viewport' })
    await viewport.focus()
    await page.keyboard.press('1')
    await page.waitForTimeout(700)
    await page.keyboard.press('f')
    await page.waitForTimeout(700)
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${SHOTS}/sm8-misplaced-${theme}.png` })
      await practice.scrollIntoViewIfNeeded()
      await elementShot(practice, { path: `${SHOTS}/sm8-practice-${theme}.png` })
    }
    await setTheme(page, 'light')
  }
  await expect
    .poll(async () => {
      const text = await readFile(join(dfyom.dataDir, 'settings.json'), 'utf8').catch(() => '{}')
      return (JSON.parse(text) as { simPractice?: boolean }).simPractice
    })
    .toBe(true)

  // Lay stock at work zero: square, its corner on G54 X/Y; the probe finds it there
  await practice.getByRole('button', { name: 'Lay stock at work zero' }).click()
  await expect
    .poll(async () => {
      const at = await probeCorner()
      return [Math.abs(at[0] - g54[0]) < 0.02, Math.abs(at[1] - g54[1]) < 0.02]
    })
    .toEqual([true, true])

  // the run cuts the pocket in the stock where it lies, with no finding
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  await expect
    .poll(
      async () => {
        const s = await status()
        return s.job === undefined || s.job.phase === 'done' ? s.state : 'running'
      },
      { timeout: 300_000 },
    )
    .toBe('Idle')
  const done = (await status()).simulation!
  expect(done.removedVolume).toBeGreaterThan(50 * 30 * 6 * 0.9)
  expect(done.removedVolume).toBeLessThan(50 * 30 * 6 * 1.1)
  expect(done.findings).toEqual([])
})
