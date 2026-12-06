// Work area in the real app (v0.5 RV7) on the virtual machine (the GRBL emulator, no hardware):
// after homing, the Work area dialog shows X max and Y max as the homing switches' ends (DF171, no
// mark) and marks X min and Y min after jogs there; the marks are saved with the library machine and the `$130=` line to copy is
// shown (Q219: never written). A Go to beyond the marks (less the 2 mm margin) is refused with
// the reason and Go stays disabled; a jog past them is refused. Windows stay hidden (fixture).
// With DFYOM_RV78_SHOTS=<dir>: light screenshots there.
// Docs: docs/modes/run.md#work-area-rv7
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_RV78_SHOTS']

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.evaluate(() => {
    ;(
      globalThis as unknown as {
        document: { documentElement: { dataset: Record<string, string> } }
      }
    ).document.documentElement.dataset['theme'] = 'light'
  })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('work area (v0.5 RV7): mark the ends after homing, a Go to beyond them is refused', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 900 })
  const added = await call(page, 'library.machine.add', {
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
  expect(added.ok, JSON.stringify(added)).toBe(true)

  const navigator = page.getByRole('navigation', { name: 'Navigator', includeHidden: true })
  // DF228 RL2: the tool panels are tabs of the dock under the 3D view
  const dock = page.getByRole('region', { name: 'Dock' })
  const inspector = page.getByRole('complementary', { name: 'Inspector', includeHidden: true })
  const machine = page.getByRole('group', { name: 'Machine', includeHidden: true })
  const dro = inspector.getByRole('table', { name: 'Position', includeHidden: true })
  const cell = (name: string) => dro.getByRole('cell', { name, includeHidden: true })
  const at = async (name: string) => parseFloat((await cell(name).textContent()) ?? '')

  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await expect(navigator.getByRole('combobox', { name: 'Machine' })).toHaveText('Router')
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(cell('Machine position X')).toHaveText('-1.000')

  // DF215: in the navigator's Calibration tab
  await dock.getByRole('tab', { name: 'Calibration' }).click()
  await dock.getByRole('button', { name: 'Work area…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Work area' })
  await expect(dialog).toBeVisible()
  // the homed corner's ends are the switches' (DF171): bounded by the travel, nothing to mark
  await expect(dialog.locator('[data-mark="x-max"]')).toHaveText('Homing switch')
  await expect(dialog.locator('[data-mark="y-max"]')).toHaveText('Homing switch')
  await expect(dialog.getByRole('button', { name: 'Mark X max' })).toHaveCount(0)
  // the far corner, short of the travel: X −780, Y −590 (as if a cable chain stopped it there)
  expect((await call(page, 'run.machine.jog', { to: [-780, -590, -1], feed: 5000 })).ok).toBe(true)
  await expect.poll(() => at('Machine position X')).toBeCloseTo(-780, 3)
  await expect(machine.getByText('Idle')).toBeVisible()
  await dialog.getByRole('button', { name: 'Mark X min' }).click()
  await expect(dialog.locator('[data-mark="x-min"]')).toHaveText('-780.000 mm')
  await dialog.getByRole('button', { name: 'Mark Y min' }).click()
  await expect(dialog.locator('[data-mark="y-min"]')).toHaveText('-590.000 mm')
  // 780 mm from the X switch against $130 = 800: the line to copy
  await expect(dialog.getByRole('button', { name: 'Copy $130=780.000' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Copy $131=590.000' })).toBeVisible()
  await shot(page, 'rv7-work-area')
  await dialog.getByRole('button', { name: 'Close' }).first().click()
  await expect(dialog).toHaveCount(0)

  // saved with the library machine
  const listed = await call(page, 'library.machine.list', {})
  expect(JSON.stringify(listed)).toContain('"workArea"')

  // Go to machine X −790 (inside the travel, past the mark from the machine at −780): refused
  await navigator.getByRole('button', { name: 'Home' }).focus()
  await page.keyboard.press('g')
  const goTo = page.getByRole('dialog', { name: 'Go to' })
  await expect(goTo).toBeVisible()
  await goTo.getByRole('radio', { name: 'Machine (G53)' }).click()
  await goTo.getByRole('textbox', { name: 'X', exact: true }).fill('-790')
  await expect(goTo.getByText(/X would leave the work area/).first()).toBeVisible()
  await expect(goTo.getByRole('button', { name: 'Go', exact: true })).toBeDisabled()
  await shot(page, 'rv7-goto-refused')
  // inside it: allowed
  await goTo.getByRole('textbox', { name: 'X', exact: true }).fill('-10')
  await expect(goTo.getByText(/X would leave the work area/)).toHaveCount(0)
  await expect(goTo.getByRole('button', { name: 'Go', exact: true })).toBeEnabled()
  // DF171: machine 0 (the switch's end, past the homed −1) is inside too
  await goTo.getByRole('textbox', { name: 'X', exact: true }).fill('0')
  await expect(goTo.getByText(/would leave/)).toHaveCount(0)
  await expect(goTo.getByRole('button', { name: 'Go', exact: true })).toBeEnabled()
  await goTo.getByRole('button', { name: 'Cancel' }).click()
  await expect(goTo).toHaveCount(0)

  // a jog past the area is refused by the host too (the margin in)
  const jog = await call(page, 'run.machine.jog', { by: [-5, 0, 0], feed: 1000 })
  expect(jog.ok).toBe(false)
  expect(JSON.stringify(jog)).toContain('work area')
  expect(await at('Machine position X')).toBeCloseTo(-780, 3)

  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(machine).toHaveCount(0)
  expect(dfyom.rendererErrors).toEqual([])
})

// Hardening DF237 (user 2026-12-06: "workarea calibration ended up with connection lost"): the
// calibration through the real app on the virtual machine ends with its result, still connected,
// limits back on and nothing left to write back. Docs: docs/modes/run.md#work-area-calibration-df221
test('work area calibration (DF221, DF237): ends connected, settings back, nothing pending', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const added = await call(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      // the default 1 mm (DF237 follow-up: the back-off covers the fast seek's stopping distance
      // at the stock $120=10, more than 3 × a 1 mm pull-off)
      pullOff: '1',
      softLimits: true,
    },
  })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  const navigator = page.getByRole('navigation', { name: 'Navigator', includeHidden: true })
  const dock = page.getByRole('region', { name: 'Dock' })
  const machine = page.getByRole('group', { name: 'Machine', includeHidden: true })
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  const inspector = page.getByRole('complementary', { name: 'Inspector', includeHidden: true })
  const dro = inspector.getByRole('table', { name: 'Position', includeHidden: true })
  await expect(
    dro.getByRole('cell', { name: 'Machine position X', includeHidden: true }),
  ).toHaveText('-1.000')

  await dock.getByRole('tab', { name: 'Calibration' }).click()
  await dock.getByRole('button', { name: 'Work area…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Work area' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('checkbox', { name: 'Y' }).click()
  await dialog.getByRole('button', { name: 'Calibrate…' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Calibrate the work area?' })
  await confirm.getByRole('button', { name: 'Calibrate' }).click()
  await expect(dialog.getByText('This is not possible', { exact: false })).toHaveCount(0)
  await expect(dialog.getByRole('table', { name: 'Calibration result' })).toBeVisible({
    timeout: 180_000,
  })
  // still connected, no pending restore offered, soft limits on as before
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(dialog.locator('[data-pending-restore]')).toHaveCount(0)
  const status = (await call(page, 'run.status.get', {})) as unknown as {
    value: {
      connection: { state: string }
      pendingRestore?: unknown
      envelope?: { softLimits?: boolean }
    }
  }
  expect(status.value.connection.state).toBe('open')
  expect(status.value.pendingRestore).toBeUndefined()
  expect(status.value.envelope?.softLimits).toBe(true)
  await dialog.getByRole('button', { name: 'Close' }).first().click()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(machine).toHaveCount(0)
  expect(dfyom.rendererErrors).toEqual([])
})
