// Measuring the bed's holes in the real app (hardening DF198 BH7) on the virtual machine: a 3020
// (300 × 200 travel, homing to the back right) with the bed-hole-pattern doc's worked example
// (BQ1 open: a fixture, not the user's bed). Run › Machine settings › Bed holes › Measure: refused
// unhomed (a chip); homed, the spindle jogged over the real first hole (0.03 / 0.02 mm off the
// typed one) fills Grid 1's first hole; over A10 (the first column's last hole) Check fits the Y
// pitch, square; over O1 (the first row's last, pitch 20.006, the row 0.25 mm skewed) it fits the
// X pitch and warns; Use and Save write the library machine. Windows stay hidden (fixture).
// With DFYOM_BH7_SHOTS=<dir>: bh7-{measuring,pitch-fit,skew}-{1280,1920}-{light,dark}.png, the dock
// maximised and scrolled to Bed holes.
// Doc: docs/modes/bed-hole-pattern.md#implementation-notes-bh7
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_BH7_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** MPos of a point in the placement frame (the travel spans [−t, 0]). */
const over = (x: number, y: number): number[] => [+(x - 300).toFixed(3), +(y - 200).toFixed(3), -40]

/** Jogs (G53) to `to` and waits there, Idle. */
async function jogTo(page: Page, machine: Locator, to: number[]): Promise<void> {
  await call(page, 'run.machine.jog', { to, feed: 5000 })
  await expect
    .poll(async () => (await call<{ mpos: number[] }>(page, 'run.status.get')).mpos)
    .toEqual(to)
  await expect(machine.getByText('Idle')).toBeVisible()
}

/**
 * Scrolls the Machine settings tab so the Bed holes group is at its top, putting every ancestor
 * back (as run-settings.e2e.ts's scrollTab: Playwright would scroll the viewport element too).
 */
async function scrollToBed(panel: Locator): Promise<void> {
  await panel.locator('[data-run-tab]').evaluate((el) => {
    type Box = {
      scrollTop: number
      parentElement: Box | null
      querySelector(s: string): Box | null
      getBoundingClientRect(): { top: number }
    }
    const tab = el as unknown as Box
    const bed = tab.querySelector('[data-bed-group]')
    if (bed !== null)
      tab.scrollTop += bed.getBoundingClientRect().top - tab.getBoundingClientRect().top - 48
    for (let e = tab.parentElement; e !== null; e = e.parentElement) e.scrollTop = 0
  })
}

/** With DFYOM_BH7_SHOTS: `bh7-<state>-<width>-<theme>.png` at 1280 and 1920, the dock maximised. */
async function shots(page: Page, dock: Locator, panel: Locator, state: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const [width, height] of [
    [1280, 800],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height })
    await dock.getByRole('tab', { name: 'Machine settings' }).click()
    const maximise = dock.getByRole('button', { name: 'Maximise dock' })
    await maximise.click()
    await page.waitForTimeout(400)
    await scrollToBed(panel)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        ;(
          globalThis as unknown as {
            document: { documentElement: { setAttribute(n: string, v: string): void } }
          }
        ).document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${SHOTS}/bh7-${state}-${width}-${theme}.png` })
    }
    await maximise.click()
    await expect(maximise).toHaveAttribute('aria-pressed', 'false')
  }
  await page.setViewportSize({ width: 1920, height: 1080 })
  await dock.getByRole('tab', { name: 'Machine settings' }).click()
}

test('bed holes measured in Run (DF198 BH7): first hole, pitch fit, skew; refused unhomed @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1920, height: 1080 })
  const machineItem = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      bed: {
        grids: [{ at: ['16.8', '10'], pitch: ['20', '20'], count: [15, 10] }],
        holeDiameter: '6.5',
        thread: 'M6',
        bolt: { headDiameter: '10', headHeight: '8' },
      },
    },
  })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('region', { name: 'Dock' })
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine).toBeVisible()

  await dock.getByRole('tab', { name: 'Machine settings' }).click()
  const panel = dock.getByRole('tabpanel', { name: 'Machine settings' })
  const bed = panel.getByRole('region', { name: 'Bed holes' })
  const measure = bed.getByRole('group', { name: 'Measure' })
  const use = measure.getByRole('button', { name: 'Use current position as the first hole' })
  const check = measure.getByRole('button', { name: 'Check a far hole' })
  // refused unhomed: a neutral hint (DF238), the sentence in its (i)
  await expect(use).toBeDisabled()
  await expect(check).toBeDisabled()
  await expect(measure.getByText('Home first')).toBeVisible()

  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(navigator.getByText('Homed', { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(machine.getByText('Idle')).toBeVisible()

  // the real first hole, 0.03 / 0.02 mm off the typed one
  await jogTo(page, machine, over(16.83, 10.02))
  await expect(use).toBeEnabled()
  await use.click()
  await expect(bed.getByRole('combobox', { name: 'First hole X' })).toHaveValue('16.83')
  await expect(bed.getByRole('combobox', { name: 'First hole Y' })).toHaveValue('10.02')
  await shots(page, dock, panel, 'measuring')

  // A10, the first column's last hole: the Y pitch that fits, square
  await jogTo(page, machine, over(16.83 + 0.05, 10.02 + 9 * 19.994))
  await check.click()
  await expect(bed.getByText('A10 · 9 pitches')).toBeVisible()
  await expect(bed.getByText('Y 19.994 mm')).toBeVisible()
  await expect(bed.getByText('Square', { exact: true })).toBeVisible()
  await shots(page, dock, panel, 'pitch-fit')
  await bed.getByRole('button', { name: 'Use pitch Y 19.994 mm' }).click()
  await expect(bed.getByRole('combobox', { name: 'Pitch Y' })).toHaveValue('19.994')

  // O1, the first row's last hole: pitch 20.006, the row rising 0.25 mm
  await jogTo(page, machine, over(16.83 + 14 * 20.006, 10.27))
  await check.click()
  await expect(bed.getByText('O1 · 14 pitches')).toBeVisible()
  await expect(bed.getByText('X 20.006 mm')).toBeVisible()
  await expect(bed.getByText('Skewed 0.25 mm')).toBeVisible()
  await shots(page, dock, panel, 'skew')
  await bed.getByRole('button', { name: 'Use pitch X 20.006 mm' }).click()
  await expect(bed.getByRole('combobox', { name: 'Pitch X' })).toHaveValue('20.006')

  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(panel.getByText('Unsaved')).toHaveCount(0)
  type Q = { source: string }
  const got = await call<{ bed: { grids: { at: Q[]; pitch: Q[] }[] } }>(
    page,
    'library.machine.get',
    { id: machineItem.id },
  )
  const g = got.bed.grids[0]!
  const mm = (q: Q | undefined) => Number.parseFloat(q?.source ?? '')
  expect(g.at.map(mm)).toEqual([16.83, 10.02])
  expect(Math.abs(mm(g.pitch[0]) - 20.006)).toBeLessThan(0.01)
  expect(Math.abs(mm(g.pitch[1]) - 19.994)).toBeLessThan(0.01)

  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
