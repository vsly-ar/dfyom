// Hardening DF172 OT2 in the built app: a one-tool plan run on the virtual machine. Z is zeroed on
// the stock; the pre-flight's "Trace outline…" opens the trace dialog (the outline drawn in the 3D
// view at the trace height and on the stock top, the start corner marked "Trace start"); Go walks
// the hull at the trace height and ends back at its start corner; "Back to Start run?" reopens the
// pre-flight and the run finishes. The dock's Probing tab offers "Trace outline…" too (DF228 RL2),
// and the navigator never scrolls sideways (it keeps no tab strip since RL2).
// Windows stay hidden (fixture). With DFYOM_RENDERS=1 light and dark renders of the trace dialog
// over the 3D view and of the navigator go to design/features/renders/df172-{outline,nav-tabs}-*.png.
// Doc: docs/modes/run-tool-setter-outline.md#implementation-notes-ot2
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, jogToStart, launchApp, test, zeroXyz } from './app.fixture'
import { chooseCut } from './run-start'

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
const rendersDir = resolve(__dirname, '../design/features/renders')

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => {
    const doc = (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document
    doc.documentElement.setAttribute('data-theme', t)
  }, theme)
  await page.waitForTimeout(300)
}

async function render(page: Page, name: string, clip?: Locator): Promise<void> {
  if (!RENDERS) return
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme)
    const path = `${rendersDir}/${name}-${theme}.png`
    if (clip === undefined) await page.screenshot({ path })
    else await elementShot(clip, { path })
  }
}

/** The navigator's scroll container never scrolls sideways (light and dark). */
async function noSidewaysScroll(page: Page): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme)
    const sizes = await page.evaluate(() => {
      const d = (
        globalThis as unknown as {
          document: {
            querySelector(s: string): { querySelectorAll(s: string): ArrayLike<unknown> } | null
          }
        }
      ).document
      const nav = d.querySelector('nav[aria-label="Navigator"]')
      const all = Array.from(
        (nav?.querySelectorAll('*') ?? []) as ArrayLike<{
          scrollWidth: number
          clientWidth: number
          scrollLeft: number
        }>,
      )
      // every scrollable box's sideways overflow (the jog step strip scrolls on purpose)
      return all
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => {
          const el = e as unknown as { className: string; scrollWidth: number; clientWidth: number }
          return `${el.className}`
        })
        .filter((c) => /panel/i.test(c) && !/srOnly/.test(c))
    })
    expect(sizes, theme).toEqual([])
  }
}

test('run: trace the outline from the pre-flight, then run (DF172 OT2) @run', async () => {
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const { app, rendererErrors } = await launchApp(dataDir)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
    const stock = await call<{ id: string }>('library.stock.add', {
      values: {
        name: 'Board',
        shape: 'block',
        length: '120',
        width: '80',
        thickness: '12',
        material: { name: 'Birch ply', class: 'softwood' },
      },
    })
    await call('library.tool.add', {
      values: {
        name: 'Flat 6',
        type: 'flatEndMill',
        diameter: '6',
        overallLength: '50',
        fluteLength: '20',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [
          {
            name: 'Ply',
            materialClass: 'softwood',
            spindleSpeed: '18000',
            feedRate: '1500',
            plungeRate: '500',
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
        probePlateThickness: '10',
      },
    })
    await call('project.create', { name: 'Outline', unitSystem: 'mm' })
    const { partId } = await call<{ partId: string }>('design.part.add', {
      name: 'Tray',
      stockLibraryItemId: stock.id,
    })
    await call('design.pocket.add', {
      partId,
      shape: {
        kind: 'rectangle',
        center: ['60', '40'],
        length: '70',
        width: '40',
        cornerRadius: '6',
      },
      depth: '2',
    })
    await call('project.apply', {})
    const { planId } = await call<{ planId: string }>('plan.create', {
      partId,
      machineLibraryItemId: machine.id,
    })

    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    // DF228 RL2: the tool panels are tabs of the dock under the 3D view
    const dock = page.getByRole('region', { name: 'Dock' })
    await page.keyboard.press('ControlOrMeta+3')
    await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    const machineGroup = page.getByRole('group', { name: 'Machine' })

    // the navigator never scrolls sideways; DF228 RL2: it keeps no tab strip (nor "More tabs"),
    // the tool tabs are the dock's
    await expect(navigator.getByRole('tablist')).toHaveCount(0)
    await expect(navigator.getByRole('button', { name: 'More tabs' })).toHaveCount(0)
    await expect(dock.getByRole('tab', { name: 'Probing' })).toBeVisible()
    await noSidewaysScroll(page)
    await render(page, 'df172-nav-tabs', navigator)

    await navigator.getByRole('radio', { name: 'Simulation' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: '10×' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    // DF228 RL2: the first simulation with a stock selects the dock's Simulation tab
    await expect(dock.getByRole('tab', { name: 'Simulation' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await dock.getByRole('tab', { name: 'Probing' }).click()
    await expect(machineGroup.getByText('Simulation · 10×')).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(machineGroup.getByText('Idle')).toBeVisible()

    // over the stock, zeroed on its top
    await jogToStart(page)
    await zeroXyz(page)

    // the Probing tab's entry is enabled now (a plan setup, a work zero)
    const probing = dock.getByRole('tabpanel', { name: 'Probing' })
    await expect(probing.getByRole('button', { name: 'Trace job outline…' })).toBeEnabled()
    await noSidewaysScroll(page)

    // the program's outline, as the pre-flight gets it
    const checked = await call<{ outline: { hull: [number, number][] } }>('run.job.check', {
      planId,
    })
    expect(checked.outline.hull.length).toBeGreaterThanOrEqual(3)

    // DF704: in a window 868 px high Start run? scrolled sideways ("Trace job outline…" was wider
    // than its column beside "Work zero (G54, machine coordinates)")
    const width = await page.evaluate(
      () => (globalThis as unknown as { innerWidth: number }).innerWidth,
    )
    await page.setViewportSize({ width, height: 868 })
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await chooseCut(page)
    const preflight = page.getByRole('dialog', { name: 'Start run?' })
    const traceButton = preflight.getByRole('button', { name: 'Trace job outline…' })
    await expect(traceButton).toBeEnabled()
    const body = preflight.locator('[data-dialog-scroll]')
    expect(await body.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
    const [b, d] = [(await traceButton.boundingBox())!, (await body.boundingBox())!]
    expect(b.x + b.width).toBeLessThanOrEqual(d.x + d.width)
    await traceButton.click()
    const trace = page.getByRole('dialog', { name: 'Trace job outline' })
    await expect(trace).toBeVisible()
    await expect(preflight).toBeHidden()
    await expect(page.getByText('Trace start', { exact: true })).toBeAttached()
    await page.waitForTimeout(500)
    await render(page, 'df172-outline')

    await trace.getByRole('button', { name: 'Go' }).click()
    await expect(trace.getByText('Back at the start: the trace is done.')).toBeVisible({
      timeout: 120_000,
    })
    // back at a hull corner (tool centre, work XY) at the trace height above the stock top
    const height = Number(
      await trace.getByRole('textbox', { name: 'Height above the stock top' }).inputValue(),
    )
    const at = await call<{ wpos: number[] }>('run.status.get')
    const corner = checked.outline.hull.find(
      ([x, y]) => Math.abs(x - at.wpos[0]!) < 0.01 && Math.abs(y - at.wpos[1]!) < 0.01,
    )
    expect(corner, JSON.stringify(at.wpos)).toBeDefined()
    expect(at.wpos[2]).toBeCloseTo(height, 2)

    await trace.getByRole('button', { name: 'Back to Start run?' }).click()
    await expect(preflight).toBeVisible()
    await preflight.getByRole('button', { name: 'Start simulation' }).click()
    await expect(page.getByText(/^Run complete: \d+ lines in/)).toBeVisible({ timeout: 180_000 })
    await navigator.getByRole('button', { name: 'Stop simulation' }).click()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
