// The spindle stop during a feed hold in the real app (hardening DF243): a one-tool pocket runs on
// the virtual machine; Feed hold, then "Spindle off" next to Resume stops the spindle (GRBL's
// spindle stop override), the toggle is pressed and the Spindle tab says "Off · held"; Resume
// turns the spindle on again before the cut goes on. With DFYOM_SHOTS=<dir> the pause UI is
// captured at 1280 × 800 in light and dark (<dir>/df243-hold-spindle-{light,dark}.png); with
// DFYOM_RENDERS=1 the same go to design/features/renders/. Windows stay hidden (fixture).
// Doc: docs/modes/run.md#spindle-stop-during-a-feed-hold-df243
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, homeAndWait, selectDockTab, test } from './app.fixture'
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

const SHOTS = process.env['DFYOM_SHOTS']
const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir = resolve(__dirname, '../design/features/renders')

/** The theme on the document root (runs in the renderer; no DOM lib here, hence `globalThis`). */
async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => {
    const doc = (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document
    doc.documentElement.setAttribute('data-theme', t)
  }, theme)
}

/** A block with one aluminium pocket for one end mill, on a gCode-spindle machine; the plan id. */
async function pocketPlan(page: Page): Promise<string> {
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
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '600',
          plungeRate: '150',
          stepdown: '0.5',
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
  await call('project.create', { name: 'Hold spindle', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Pocket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '60',
      width: '36',
      cornerRadius: '5',
    },
    depth: '2',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('run: Spindle off in a feed hold, Resume turns it on again (DF243) @run', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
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

  // the virtual machine with G54 on the stock's corner (as an operator who zeroed exactly)
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible()

  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  // past the start's waits, cutting with the spindle on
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
  const spindleOff = machine.getByRole('button', { name: 'Spindle off' })
  await expect(spindleOff).toHaveCount(0)

  // DF850: the rest of the test at 1×, so the program outlasts the Feed hold click. At 10× its
  // ~40 s ran out while the click still waited for the button to be stable (a hidden window's
  // frames come at about 1 Hz, slower on a loaded runner): the job ended, the button went with
  // it ("element was detached from the DOM", 30 s). DF667: at 1× the rest also outlasts the
  // checks after Resume (at 10× it ran out before the Spindle tab read the rpm on CI, run
  // 48982269561: "Ready", "Spindle: Off")
  await bridgeCall(page, 'run.timeScale.set', { scale: 1 })
  await expect(machine.getByText('Simulation · 1×')).toBeVisible()
  expect((await status()).job?.phase).toBe('streaming')

  // Feed hold: Resume and Spindle off; the spindle still turns
  // alpha UXR9: with a dialog open the first click holds, and the dialog stays
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const openSettings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await expect(settings).toBeVisible()
  }
  // one press of the mouse at the control's middle: whatever lies there takes it
  const pressOnce = async (name: string) => {
    const box = await page.locator('[data-safety]', { hasText: name }).boundingBox()
    if (box === null) throw new Error(`${name} is not shown`)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await openSettings()
  await shot(page, 'feed-hold-over-dialog')
  await pressOnce('Feed hold')
  await expect.poll(async () => (await status()).job?.phase).toBe('held')
  await expect(settings).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(machine.getByRole('button', { name: 'Resume' })).toBeEnabled({ timeout: 15_000 })
  await expect(spindleOff).toHaveAttribute('aria-pressed', 'false')
  expect((await status()).spindle).toBeGreaterThan(0)

  // Spindle off: stopped by the hold, the toggle pressed, the Spindle tab says so
  await spindleOff.click()
  await expect(spindleOff).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await status()).spindle).toBe(0)
  expect((await status()).holdSpindle).toBe('stopped')
  expect((await status()).state).toBe('Hold:0')
  // in "More tabs" here: the strip keeps the run's line count whole (DF717)
  // the tabs that are away in a run come back after a second of holding (DF1674)
  await expect.poll(() => dock.getByRole('tab').count()).toBeGreaterThan(2)
  await selectDockTab(page, 'Spindle')
  await expect(dock.getByRole('status', { name: 'Spindle: Off · held' })).toBeVisible()

  if (SHOTS !== undefined || RENDERS) {
    await spindleOff.hover()
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme)
      await page.waitForTimeout(500)
      if (SHOTS !== undefined)
        await page.screenshot({ path: `${SHOTS}/df243-hold-spindle-${theme}.png` })
      if (RENDERS) await page.screenshot({ path: `${rendersDir}/df243-hold-spindle-${theme}.png` })
    }
    await setTheme(page, 'light')
    await page.mouse.move(0, 0)
  }

  // Resume: the spindle turns again, then the cut goes on (at 1× since the Feed hold, DF667)
  await machine.getByRole('button', { name: 'Resume' }).click()
  await expect
    .poll(
      async () => {
        const s = await status()
        return s.state === 'Run' && s.spindle > 0 && s.holdSpindle === undefined
      },
      { timeout: 30_000 },
    )
    .toBe(true)
  await expect(spindleOff).toHaveCount(0)
  // the Spindle tab is away while gCode streams (DF1674): Position says it
  await expect(dock.getByRole('tab', { name: 'Spindle' })).toHaveCount(0)
  await expect(
    page.getByRole('complementary', { name: 'Inspector' }).getByText(/^[1-9]\d* rpm$/),
  ).toBeVisible()

  // Escape holds with a dialog open (it closes it too), and Stop stops at the first click
  await openSettings()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await status()).job?.phase).toBe('held')
  await expect(settings).toBeHidden()
  await expect(machine.getByRole('button', { name: 'Resume' })).toBeEnabled({ timeout: 15_000 })
  await machine.getByRole('button', { name: 'Resume' }).click()
  await expect.poll(async () => (await status()).job?.phase).toBe('streaming')
  await openSettings()
  await pressOnce('Stop')
  await expect.poll(async () => (await status()).job?.phase).not.toBe('streaming')
  await expect(settings).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
})
