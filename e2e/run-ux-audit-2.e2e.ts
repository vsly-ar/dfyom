// Run mode fixes from UX audit 2 (`.continuous/research/2026-12-08-ux-2.md`) in the built app, on
// the virtual machine. Windows stay hidden (fixture).
// DF340 (#1): the main toolbar stays one row in every machine state at 1280, 1440 and 1920 px:
// Stop keeps its box and the toolbar its height across Needs homing, Idle, Run (Feed hold), Hold
// (Resume, Spindle off), Door open and Alarm. DF360, DF361 (QoL audit 2026-12-08 Part A): also at
// 1024 and 1100 px, with a design change pending (Apply 1) and a long serial port name in the
// connection chip (`/dev/cu.wchusbserial14220`, put in the chip's text: the fixture cannot open a
// serial port); the File and Edit buttons the start column cuts off are in "More tools".
// DF341 (#3): a jog into the stock with the spindle off: the banner's findings chip shows the
// count and opens the Findings list; Start run? shows the latest crash with Reset stock.
// DF342 (#4): "Simulate a lost connection" mid-run: after the reconnect the stock keeps its cuts.
// DF343 (#11): Start run?'s plan checks show one card per cause.
// DF344: connected, not homed: "Needs homing" once (the badge), "Not homed" once (Homing).
// DF345: the Spindle tab presses the planned 12000 rpm before the run and while it runs.
// With DFYOM_SHOTS=<dir> the states are captured in light and dark (<dir>/df34x-*-{light,dark}.png).
// Docs: docs/conventions/ui.md#run-mode-safety-ui, docs/modes/run-simulation.md#findings-on-screen-df341,
// docs/modes/run-simulation.md#a-lost-connection-keeps-the-stock-df342, docs/modes/run.md
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, INTERRUPTED, selectDockTab, softwareRenderer, test } from './app.fixture'
import { chooseCut } from './run-start'

/** Waits until the window has drawn some frames. */
async function frames(page: Page): Promise<void> {
  await page.evaluate(async () => {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    const g = globalThis as unknown as { requestAnimationFrame(f: () => void): number }
    for (let n = 0; n < 6; n++) await new Promise<void>((r) => g.requestAnimationFrame(() => r()))
  })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function press(page: Page, input: 'x' | 'door', pressed: boolean): Promise<void> {
  const r = await page.evaluate(
    ([i, p]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.run.simulateInput(i, p),
    [input, pressed] as const,
  )
  expect(r).toBeNull()
}

const SHOTS = process.env['DFYOM_SHOTS']

/** The app's theme setting (runs in the renderer; no DOM lib here, hence `globalThis`). */
async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate(
    (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
    theme,
  )
}

async function capture(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
  await setTheme(page, 'light')
}

/**
 * Two pockets in birch ply for two flat end mills (12000 rpm presets) on a 12000 rpm 3020, as the
 * audit's walk; the plan id.
 */
async function walkPlan(page: Page): Promise<string> {
  return (await walkPart(page)).planId
}

/** `walkPlan` with the part's id too. */
async function walkPart(page: Page): Promise<{ planId: string; partId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Ply',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '12',
      material: { name: 'Birch ply', class: 'sheetGood' },
    },
  })
  for (const [name, dia] of [
    ['Flat 6', '6'],
    ['Flat 3', '3'],
  ] as const)
    await call('library.tool.add', {
      values: {
        name,
        type: 'flatEndMill',
        diameter: dia,
        fluteLength: '20',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [
          {
            name: 'Ply',
            materialClass: 'sheetGood',
            spindleSpeed: '12000',
            feedRate: '900',
            plungeRate: '300',
            stepdown: '2',
            stepover: String(Number(dia) * 0.4),
          },
        ],
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '60' },
      maxFeedRate: { x: '2000', y: '2000', z: '600' },
      spindle: { control: 'gcode', maxSpeed: '12000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
    },
  })
  await call('project.create', { name: 'Run audit', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '40'],
      length: '30',
      width: '20',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['90', '40'],
      length: '10',
      width: '6',
      cornerRadius: '1.6',
    },
    depth: '2',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { planId, partId }
}

const WIDTHS = [1024, 1100, 1280, 1440, 1920] as const
/**
 * On a software renderer (Linux CI) the tight widths and the default only: each width waits for
 * the toolbar to settle over frames that come a few a second there, and 6 states × 5 widths ran
 * past the test's budget (DF437). The layout is the same at any frame rate; a GPU run (macOS)
 * checks all five.
 */
const SOFTWARE_WIDTHS = [1024, 1100, 1440] as const

/** QoL audit Part A: the longest chip seen, a CH340's macOS path in full. */
const LONG_CHIP = 'Serial · /dev/cu.wchusbserial14220'

/** DF360: the connection chip's text as a real CH340 port would make it at its longest. */
async function longChip(page: Page): Promise<void> {
  await page.evaluate((text) => {
    const doc = (
      globalThis as unknown as {
        document: { querySelector(s: string): { textContent: string | null } | null }
      }
    ).document
    const chip = doc.querySelector(
      '[role="group"][aria-label="Machine"] [class*="virtualChip"] span',
    )
    if (chip !== null) chip.textContent = text
  }, LONG_CHIP)
}

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly toolbar: number
}

test('run: the main toolbar stays one row and Stop never moves in any machine state (DF340) @run', async ({
  dfyom,
}) => {
  // 360 s: on a slow Linux runner each read of the held run took about 2 s (CI run 48568902619)
  test.setTimeout(360_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 860 })
  const { planId, partId } = await walkPart(page)
  // DF360: a design change left pending (auto-apply off): the Apply control widens the end column
  await page.evaluate(() =>
    (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ autoApplyDelay: 0 }),
  )
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    shape: { kind: 'circle', center: ['100', '65'], diameter: '6' },
    depth: '1',
  })
  await expect(page.getByRole('button', { name: /^Apply 1 change/ })).toBeVisible()
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const stop = machine.getByRole('button', { name: 'Stop', exact: true })
  const more = page.getByRole('button', { name: 'More tools' })
  const header = page.locator('header[aria-label="Main toolbar"]')
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')
  const widths: readonly number[] = (await softwareRenderer(page)) ? SOFTWARE_WIDTHS : WIDTHS

  // the dock maximised (each window size class keeps its own layout): the 3D view under it is
  // paused. A run moves the tool ten times a second; where a frame takes over 100 ms (a software
  // renderer on a slow runner) the window draws without a pause, and the reads below took 3 min
  // instead of 1 (DF687)
  if (SHOTS === undefined) {
    const maximise = page.getByRole('button', { name: 'Maximise dock' })
    for (const width of [...widths, 1440]) {
      await page.setViewportSize({ width, height: 860 })
      // the size class's own layout comes some frames after the resize: a press before it is lost
      // or undoes the maximise, so read it settled, press, and read it settled again
      await expect(async () => {
        await frames(page)
        if ((await maximise.getAttribute('aria-pressed')) !== 'true') await maximise.click()
        await frames(page)
        expect(await maximise.getAttribute('aria-pressed')).toBe('true')
      }).toPass({ timeout: 15_000 })
    }
  }

  const boxes = new Map<string, Box[]>()
  const measure = async (state: string): Promise<void> => {
    const at: Box[] = []
    await longChip(page)
    for (const width of widths) {
      await page.setViewportSize({ width, height: 860 })
      // the toolbar settles over a few frames (its columns measured): read until two reads agree
      // (DF437: at the software renderer's few frames a second a fixed wait read it mid-way)
      let last = ''
      await expect
        .poll(async () => {
          // two frames apart: a layout the last frame started has been drawn
          await page.evaluate(() => {
            const g = globalThis as unknown as { requestAnimationFrame(f: () => void): number }
            return new Promise<void>((r) =>
              g.requestAnimationFrame(() => g.requestAnimationFrame(() => r())),
            )
          })
          const now = JSON.stringify([await stop.boundingBox(), await header.boundingBox()])
          const same = now === last
          last = now
          return same
        })
        .toBe(true)
      const b = (await stop.boundingBox())!
      const h = (await header.boundingBox())!
      // nothing scrolls sideways: the end column fits (DF360)
      const scroll = await header.evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(scroll, `${state} at ${width} px: the toolbar's overflow`).toBeLessThanOrEqual(0)
      // from the window's right edge: Stop is right-aligned in the end column
      at.push({ x: width - b.x, y: b.y, width: b.width, height: b.height, toolbar: h.height })
    }
    boxes.set(state, at)
    await page.setViewportSize({ width: 1440, height: 860 })
  }

  // connected, not homed
  await bridgeCall(page, 'run.connection.open', { target: 'virtual', planId, timeScale: 1 })
  await expect(machine.getByText('Needs homing')).toBeVisible()
  await measure('needsHoming')
  await capture(page, 'df340-needs-homing-1440')

  // homed, the work zero on the stock's corner
  await bridgeCall(page, 'run.connection.close')
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 1,
    prepare: true,
  })
  await expect(machine.getByText('Idle')).toBeVisible()
  await measure('idle')

  // running: Feed hold beside Stop. At a 10 % feed the first pocket takes minutes: at 100 % its
  // tool change came after about a minute, and its modal then hid Stop from the reads (DF687)
  await bridgeCall(page, 'run.override.set', { feed: 10 })
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible()) await waits().getByRole('button', { name: GO_ON }).click()
        const s = await status()
        return s.state === 'Run' && s.spindle > 0 && (s.job?.line ?? 0) > 20
      },
      { timeout: 60_000 },
    )
    .toBe(true)
  await expect(machine.getByRole('button', { name: 'Feed hold', exact: true })).toBeVisible()
  // Start run applied the pending change: another one, so Apply stays in the toolbar (DF360)
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    shape: { kind: 'circle', center: ['20', '65'], diameter: '6' },
    depth: '1',
  })
  await expect(page.getByRole('button', { name: /^Apply 1 change/ })).toBeVisible()
  await measure('run')

  // held: Resume and Spindle off beside Stop (the audit's two-row toolbar)
  await machine.getByRole('button', { name: 'Feed hold', exact: true }).click()
  await expect(machine.getByRole('button', { name: 'Resume' })).toBeEnabled({ timeout: 15_000 })
  await expect(machine.getByRole('button', { name: 'Spindle off' })).toBeVisible()
  await measure('hold')
  // DF361: at 1024 px the start column cuts File and Edit off; "More tools" lists them
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(more).toBeVisible()
  await capture(page, 'df360-hold-1024')
  await more.click()
  const menu = page.getByRole('menu', { name: 'More tools' })
  for (const name of [/^Open project/, /^Save/, /^Undo/, /^Redo/])
    await expect(menu.getByRole('menuitem', { name })).toBeVisible()
  await capture(page, 'df361-more-tools-1024')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await page.setViewportSize({ width: 1920, height: 900 })
  await expect(more).toBeHidden()
  await page.setViewportSize({ width: 1280, height: 800 })
  await capture(page, 'df340-hold-1280')
  await page.setViewportSize({ width: 1440, height: 860 })
  await capture(page, 'df340-hold-1440')

  // the safety door opened in the hold: "Door open", Resume disabled
  await press(page, 'door', true)
  await expect(machine.getByText('Door open')).toBeVisible()
  await measure('door')
  await press(page, 'door', false)
  await expect(machine.getByText('Held (door closed)')).toBeVisible()

  await stop.click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })

  // a hard limit: the longest badge, "Alarm 1: hard limit"
  await press(page, 'x', true)
  await expect(machine.getByText('Alarm 1: hard limit')).toBeVisible()
  await measure('alarm')
  await capture(page, 'df340-alarm-1440')
  await press(page, 'x', false)

  const base = boxes.get('idle')!
  for (const [state, at] of boxes)
    at.forEach((b, i) => {
      const want = base[i]!
      const where = `${state} at ${widths[i]} px`
      expect(Math.abs(b.x - want.x), `${where}: Stop's x`).toBeLessThan(0.5)
      expect(Math.abs(b.y - want.y), `${where}: Stop's y`).toBeLessThan(0.5)
      expect(Math.abs(b.width - want.width), `${where}: Stop's width`).toBeLessThan(0.5)
      expect(Math.abs(b.height - want.height), `${where}: Stop's height`).toBeLessThan(0.5)
      expect(Math.abs(b.toolbar - want.toolbar), `${where}: the toolbar's height`).toBeLessThan(0.5)
    })
})

test('run: findings on screen, the stock kept across a lost connection, one card per cause, homing said once, the planned speed (DF341–DF345) @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const planId = await walkPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const dock = page.getByRole('region', { name: 'Dock' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')
  const idle = async () => expect.poll(async () => (await status()).state).toBe('Idle')

  // DF344: connected, not homed: the badge and the Homing header, nothing more
  await bridgeCall(page, 'run.connection.open', { target: 'virtual', planId, timeScale: 'max' })
  await expect(machine.getByText('Needs homing')).toBeVisible()
  await expect(
    page.getByText('Needs homing', { exact: true }).filter({ visible: true }),
  ).toHaveCount(1)
  await expect(navigator.getByText('Not homed', { exact: true })).toHaveCount(1)
  await expect(page.getByText('Home first', { exact: true }).filter({ visible: true })).toHaveCount(
    0,
  )
  await expect(navigator.getByRole('region', { name: 'Needs homing' })).toHaveCount(0)
  // DF345: the expected tool's planned 12000 rpm pressed, not the range's middle (6000)
  await dock.getByRole('tab', { name: /^Spindle/ }).click()
  const presets = dock.getByRole('group', { name: 'Speed presets' })
  await expect(presets.getByRole('button', { name: '12000 rpm' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(presets.getByRole('button', { name: '6000 rpm' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await capture(page, 'df344-needs-homing')

  // homed with the work zero on the stock's corner; a jog into the stock with the spindle off
  await bridgeCall(page, 'run.connection.close')
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 'max',
    prepare: true,
  })
  await expect(machine.getByText('Idle')).toBeVisible()
  const chip = page.locator('[data-sim-findings-chip]')
  await expect(chip).toHaveCount(0)
  const w = (await status()).wpos
  await bridgeCall(page, 'run.machine.jog', { by: [60 - w[0], 20 - w[1], 5 - w[2]], feed: 2000 })
  await idle()
  await bridgeCall(page, 'run.machine.jog', { by: [0, 0, -9], feed: 300 })
  await idle()
  await bridgeCall(page, 'run.machine.jog', { by: [0, 0, 9], feed: 300 })
  await idle()

  // DF341: the banner's chip: the count; a click shows the Findings list
  await expect(chip).toBeVisible()
  const count = (await status()).simulation!.findings.length
  expect(count).toBeGreaterThan(0)
  await expect(chip).toHaveText(String(count))
  await expect(chip).toHaveAccessibleName(
    count === 1 ? '1 simulation finding' : `${count} simulation findings`,
  )
  await dock.getByRole('tab', { name: 'Probing' }).click()
  await chip.click()
  await expect(dock.getByRole('tab', { name: 'Simulation' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const list = dock.locator('[data-sim-findings]')
  await expect(list).toBeFocused()
  await expect(list.getByRole('button', { name: /^Spindle off in material, Jog/ })).toBeVisible()
  await capture(page, 'df341-findings-chip')

  // DF341: Start run? names the latest crash with Reset stock; DF343: one card per cause
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const crash = preflight.getByRole('group', { name: 'Simulated crash' })
  await expect(crash).toBeVisible()
  await expect(crash.getByText(/^Spindle off in material · Jog · /)).toBeVisible()
  const checks = preflight.locator('[data-plan-checks-list]')
  await expect(checks).toBeVisible()
  for (const title of ['Tool rubs', 'Spindle power not set'])
    expect(await checks.getByText(title, { exact: true }).count()).toBeLessThanOrEqual(1)
  await capture(page, 'df341-start-run')
  await crash.getByRole('button', { name: 'Reset stock' }).click()
  await expect(crash).toBeHidden()
  await expect(chip).toHaveCount(0)

  // the run at 100× to its tool change: the wait lasts until it is continued, the first pocket's
  // cuts are in the stock. Then the second pocket at real time and a 10 % feed (minutes), so the
  // run is still cutting however late the checks come: at 10× its two passes were over in 6 s and
  // 2 s, between two looks at a stalled window (DF687, DF437)
  await page.keyboard.press('Escape')
  await expect(preflight).toBeHidden()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '100×' }).click()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await preflight.getByRole('button', { name: 'Start simulation' }).click()
  const wait = page.getByRole('dialog', { name: /^Tool change \d+$/ })
  await expect(wait).toBeVisible({ timeout: 90_000 })
  await bridgeCall(page, 'run.timeScale.set', { scale: 1 })
  await bridgeCall(page, 'run.override.set', { feed: 10 })
  await wait.getByRole('button', { name: GO_ON }).click()
  await expect(wait).toBeHidden()
  // DF345: the commanded 12000 rpm pressed in the run, in a feed hold: the Spindle tab is away
  // while gCode streams (DF1674)
  await expect
    .poll(async () => {
      const s = await status()
      return s.state === 'Run' && s.spindle > 0 && (s.simulation?.removedVolume ?? 0) > 200
    })
    .toBe(true)
  await machine.getByRole('button', { name: 'Feed hold' }).click()
  await expect(machine.getByRole('button', { name: 'Resume' })).toBeEnabled({ timeout: 15_000 })
  // the other tabs come back after a moment of holding
  await expect.poll(() => dock.getByRole('tab').count()).toBeGreaterThan(2)
  // mid-run the strip keeps the gCode line count whole (DF717), so with the 24 rem inspector
  // (DF893 PRQ4) the Spindle tab may sit in "More tabs" (CI 50267978460)
  await selectDockTab(page, /^Spindle/)
  await expect(presets.getByRole('button', { name: '12000 rpm' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await machine.getByRole('button', { name: 'Resume' }).click()
  await expect.poll(async () => (await status()).state).toBe('Run')

  // DF342: the cable pulled mid-run; after the reconnect the stock keeps its cuts
  const lostAt = (await status()).simulation!.removedVolume
  // folded during a run (DF1674)
  await navigator.getByRole('button', { name: 'Connection', exact: true }).click()
  await navigator.getByRole('button', { name: 'Simulate a lost connection' }).click()
  const sheet = page.getByRole('dialog', { name: INTERRUPTED })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('button', { name: 'Later' }).click()
  await expect(navigator.getByText('Reconnected · needs homing')).toBeVisible({ timeout: 40_000 })
  const kept = (await status()).simulation
  expect(kept).toBeDefined()
  expect(kept!.removedVolume).toBeGreaterThanOrEqual(lostAt)
  await dock.getByRole('tab', { name: 'Simulation' }).click()
  await expect(dock.locator('[data-sim-removed]')).not.toHaveText(/^0\.0 /)
  await capture(page, 'df342-reconnected')
  expect(dfyom.rendererErrors).toEqual([])
})
