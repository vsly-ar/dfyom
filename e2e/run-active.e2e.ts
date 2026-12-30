// Hardening DF1674 in the built app: the Run screen in the active run, on the virtual machine with
// a gCode file of two tools. While gCode streams Homing and Jog are folded and locked, Overrides is
// open, Position has no zeroing and the dock only what the run needs. A short hold moves nothing; a
// long one, the tool change, the end of a stop and an alarm bring the rest back. An alarm lies over
// the sidebar while the pointer is there: Homing and Jog stay where they are until it leaves. The
// saved folds and dock layouts are the same before and after. Stop and Reset (immediate) are there
// all through. DFYOM_RUN_SHOTS=<folder> writes active-*.png. Windows stay hidden (fixture).
// Doc: docs/modes/run-layout.md#the-active-run-df1674
import { writeFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import type { AppSettings } from '../src/shared/settings'
import { expect, jogAndWait, test } from './app.fixture'
import { shot } from './run-start'

type Dfyom = { dfyom: PreloadApi }

async function call<T = unknown>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(([n, a]) => (globalThis as unknown as Dfyom).dfyom.call(n, a), [
    name,
    args,
  ] as const)
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Some 100 s a tool at 10×, 100 mm to and fro above the work zero. */
const strokes = (): string[] =>
  Array.from({ length: 100 }, (_, i) => `G1 X${i % 2 === 0 ? 100 : 0} F600`)
const PROGRAM = [
  '(DFYOM TOOL CHANGE 1: Flat 6)',
  'M0',
  'G90 G94 G17 G21',
  'G54',
  'M3 S10000',
  'G0 Z5',
  'G0 X0 Y0',
  ...strokes(),
  'M5',
  '(DFYOM TOOL CHANGE 2: Flat 3)',
  'M0',
  'M3 S10000',
  'G0 Z5',
  ...strokes(),
  'M5',
  'M30',
]

interface Status {
  readonly state: string
  readonly job?: { readonly jobId: string; readonly phase: string }
}

test('run: the active run shows what the cut needs; holds, tool change, stop and alarm bring the rest back (DF1674) @run', async ({
  dfyom,
}, info) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1600, height: 1000 })
  await call(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '600', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
    },
  })
  const file = info.outputPath('two-tools.nc')
  await writeFile(file, `${PROGRAM.join('\n')}\n`)
  const opened = await page.evaluate(
    (path) => (globalThis as unknown as Dfyom).dfyom.run.openFile(path),
    file,
  )
  expect(opened).toMatchObject({ window: 'this' })
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const dock = page.getByRole('region', { name: 'Dock' })
  const section = (name: string) => navigator.getByRole('region', { name, exact: true })
  const toggle = (name: string): Locator => section(name).locator('h3 button')
  const status = () => call<Status>(page, 'run.status.get')
  const press = async (input: 'x', pressed: boolean) =>
    expect(
      await page.evaluate(
        ([i, p]) => (globalThis as unknown as Dfyom).dfyom.run.simulateInput(i, p),
        [input, pressed] as const,
      ),
    ).toBeNull()

  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await jogAndWait(page, { by: [-400, -300, -60], feed: 5000 })
  await call(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })

  const layout = async () => {
    // an empty patch answers the settings as they are
    const r = await page.evaluate(() => (globalThis as unknown as Dfyom).dfyom.settings.update({}))
    const s = (r as Extract<CallReply, { ok: true }>).value as AppSettings
    return { groups: s.inspectorGroups, dock: s.dockLayouts }
  }
  const folds = async () => {
    const open: Record<string, string | null> = {}
    for (const n of ['Homing', 'Jog', 'Overrides'])
      open[n] = await toggle(n).getAttribute('aria-expanded')
    return open
  }
  // what the user has arranged
  await expect(toggle('Homing')).toHaveAttribute('aria-expanded', 'true')
  const before = { layout: await layout(), folds: await folds() }
  const names = await dock.getByRole('tab').allTextContents()
  expect(names.length).toBeGreaterThan(3)
  // each by its name; a held spindle still turns ("Spindle, on")
  const tabs = names.map((n) => new RegExp(`^${n}(, on)?$`))

  const safe = async () => {
    await expect(machine.getByRole('button', { name: 'Stop' })).toBeEnabled()
    await expect(navigator.getByRole('button', { name: 'Reset (immediate)' })).toBeEnabled()
  }
  const active = async () => {
    for (const n of ['Homing', 'Jog']) {
      await expect(toggle(n)).toBeDisabled()
      await expect(toggle(n)).toHaveAttribute('aria-expanded', 'false')
    }
    await expect(toggle('Overrides')).toHaveAttribute('aria-expanded', 'true')
    await expect(dock.getByRole('tab')).toHaveText([/^gCode/])
    await expect(inspector.getByRole('button', { name: 'Set Z zero' })).toHaveCount(0)
    await expect(inspector.getByRole('group', { name: 'Quick slots' })).toHaveCount(0)
    await safe()
  }
  const asBefore = async () => {
    await expect(dock.getByRole('tab')).toHaveText(tabs)
    await expect(inspector.getByRole('button', { name: 'Set Z zero' })).toBeVisible()
    await expect.poll(folds).toEqual(before.folds)
    expect(await layout()).toEqual(before.layout)
    // nothing left to stop
    await expect(machine.getByRole('button', { name: 'Stop' })).toBeVisible()
    await expect(navigator.getByRole('button', { name: 'Reset (immediate)' })).toBeEnabled()
  }
  const change = (n: number) => page.getByRole('dialog', { name: `Tool change ${n}` })
  const goOn = async (n: number) => {
    await expect(change(n)).toBeVisible({ timeout: 60_000 })
    await change(n).getByRole('button', { name: 'Z is already right' }).click()
    await expect(change(n)).toBeHidden()
  }
  const start = async () => {
    await inspector.getByRole('button', { name: 'Start run' }).click()
    await page
      .getByRole('dialog', { name: 'Start run?' })
      .getByRole('button', { name: 'Start simulation' })
      .click()
    await goOn(1)
  }

  await test.step('the active run', async () => {
    await start()
    await active()
    await shot(page, 'active-run')
  })

  await test.step('a short hold moves nothing', async () => {
    const jobId = (await status()).job!.jobId
    // the times at which Jog was not locked, seen in the window at every change
    await page.evaluate(() => {
      const g = globalThis as unknown as {
        dfyomUnlocked: number
        document: { querySelector(q: string): { disabled: boolean } | null; body: object }
        MutationObserver: new (f: () => void) => { observe(n: object, o: object): void }
      }
      g.dfyomUnlocked = 0
      new g.MutationObserver(() => {
        if (g.document.querySelector('[data-run-jog] h3 button')?.disabled !== true)
          g.dfyomUnlocked += 1
      }).observe(g.document.body, { childList: true, subtree: true, attributes: true })
    })
    const unlocked = () =>
      page.evaluate(() => (globalThis as unknown as { dfyomUnlocked: number }).dfyomUnlocked)
    // on a slow computer the hold itself may take longer than the layout waits: once more then
    await expect(async () => {
      const [was, at] = [await unlocked(), Date.now()]
      await call(page, 'job.pause', { jobId })
      await expect.poll(async () => (await status()).job?.phase, { intervals: [20] }).toBe('held')
      await call(page, 'job.resume', { jobId })
      await expect
        .poll(async () => (await status()).job?.phase, { intervals: [20] })
        .toBe('streaming')
      expect(Date.now() - at).toBeLessThan(900)
      await page.waitForTimeout(1500)
      expect(await unlocked()).toBe(was)
    }).toPass({ timeout: 40_000 })
    await active()
  })

  await test.step('a long hold brings the tabs and zeroing back, Homing and Jog stay folded', async () => {
    await machine.getByRole('button', { name: 'Feed hold' }).click()
    await expect(machine.getByRole('button', { name: 'Resume' })).toBeEnabled()
    await expect(toggle('Jog')).toBeEnabled()
    await expect(toggle('Jog')).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle('Homing')).toHaveAttribute('aria-expanded', 'false')
    await expect(dock.getByRole('tab')).toHaveText(tabs)
    await safe()
    await shot(page, 'active-hold')
    // opened for a look: not the user's arrangement
    await toggle('Homing').click()
    await expect(toggle('Homing')).toHaveAttribute('aria-expanded', 'true')
    await machine.getByRole('button', { name: 'Resume' }).click()
    await active()
    expect(await layout()).toEqual(before.layout)
  })

  await test.step('the tool change opens Jog', async () => {
    await call(page, 'run.timeScale.set', { scale: 'max' })
    await expect(change(2)).toBeVisible({ timeout: 60_000 })
    await call(page, 'run.timeScale.set', { scale: 10 })
    // under the window: by its markup, not its role
    const jog = page.locator('[data-run-jog] h3 button')
    await expect(jog).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('[data-run-homing] h3 button')).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    // Reset takes the click over the window's backdrop
    const reset = page.locator('[data-run-connection-bar] [aria-label="Reset (immediate)"]')
    await reset.click({ trial: true })
    await machine.locator('[data-safety]', { hasText: 'Stop' }).click({ trial: true })
    await shot(page, 'active-tool-change')
    await goOn(2)
    await active()
  })

  await test.step('after a stop everything is as the user left it', async () => {
    await machine.getByRole('button', { name: 'Stop' }).click()
    await expect.poll(async () => (await status()).job, { timeout: 30_000 }).toBeUndefined()
    await asBefore()
    await shot(page, 'active-stopped')
  })

  const alarm = navigator.getByRole('region', { name: 'Alarm' })
  const roomForAlarm = async () => {
    const panel = (await navigator.locator('[data-run-panel]').boundingBox())!
    const box = (await alarm.boundingBox())!
    expect(panel.y).toBeGreaterThanOrEqual(box.y + box.height - 1)
  }
  const recover = async () => {
    await press('x', false)
    await navigator.getByRole('button', { name: 'Reset (immediate)' }).click()
    await navigator.getByRole('button', { name: 'Home', exact: true }).click()
    await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  }

  await test.step('an alarm in the run: its window covers the sidebar, Reset stays in reach', async () => {
    await start()
    await active()
    const resetAt = await navigator.getByRole('button', { name: 'Reset (immediate)' }).boundingBox()
    await toggle('Homing').scrollIntoViewIfNeeded()
    const at = (await toggle('Homing').boundingBox())!
    const spot = { x: at.x + at.width / 2, y: at.y + at.height / 2 }
    await page.mouse.move(spot.x, spot.y)
    await press('x', true)
    const sheet = page.getByRole('dialog', { name: /^Machine alarm 1/ })
    await expect(sheet).toBeVisible()
    await expect(machine.getByText('Alarm 1: hard limit')).toBeVisible()
    // a click where the pointer is meets nothing of the sidebar
    const covered = await page.evaluate(({ x, y }) => {
      const g = globalThis as unknown as {
        document: { elementFromPoint(x: number, y: number): { closest(q: string): unknown } | null }
      }
      return g.document.elementFromPoint(x, y)?.closest('[data-run-panel]') == null
    }, spot)
    expect(covered).toBe(true)
    const reset = page.locator('[data-run-connection-bar] [aria-label="Reset (immediate)"]')
    expect(await reset.boundingBox()).toEqual(resetAt)
    await reset.click({ trial: true })
    await sheet.getByRole('button', { name: 'Close' }).click()
    await page.mouse.move(800, 300)
    await expect(toggle('Homing')).toHaveAttribute('aria-expanded', 'true')
    await expect(alarm).toBeVisible()
    await roomForAlarm()
    // the next step is in view
    await expect(navigator.getByRole('button', { name: 'Home', exact: true })).toBeInViewport()
    await shot(page, 'active-alarm')
    await recover()
  })

  await test.step('an alarm outside a run moves nothing under the pointer', async () => {
    const top = async (name: string) => (await toggle(name).boundingBox())!.y
    // low in the sidebar, clear of the panel to come
    await toggle('Jog').scrollIntoViewIfNeeded()
    await toggle('Jog').hover()
    const at = { homing: await top('Homing'), jog: await top('Jog') }
    await press('x', true)
    await expect(alarm).toBeVisible()
    await page.waitForTimeout(1500)
    expect({ homing: await top('Homing'), jog: await top('Jog') }).toEqual(at)
    await expect(navigator.getByRole('button', { name: 'Reset (immediate)' })).toBeEnabled()
    await shot(page, 'active-alarm-over')
    await page.mouse.move(800, 300)
    await expect
      .poll(async () =>
        roomForAlarm().then(
          () => true,
          () => false,
        ),
      )
      .toBe(true)
    await recover()
  })

  await test.step('the saved layout is unchanged', async () => {
    await expect(dock.getByRole('tab')).toHaveText(tabs)
    await expect.poll(folds).toEqual(before.folds)
    expect(await layout()).toEqual(before.layout)
  })
  expect(dfyom.rendererErrors).toEqual([])
})
