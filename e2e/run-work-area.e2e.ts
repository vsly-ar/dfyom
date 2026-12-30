// Work area in the real app (v0.5 RV7) on the virtual machine (the GRBL emulator, no hardware):
// after homing, far marks stored with the library machine (as a calibration saves them; hand
// marking was removed in hardening DF268) show in the Work area dialog's Details with the `$130=`
// line (Copy, Apply…). A Go to beyond the marks (less the 2 mm margin) is refused with the reason
// and Go stays disabled; a jog past them is refused. Then the calibration itself (DF221, DF237,
// DF267) and Apply… (DF266). Windows stay hidden (fixture).
// With DFYOM_WORK_AREA_SHOTS=<dir> (or DFYOM_RV78_SHOTS): light screenshots there.
// Docs: docs/modes/run.md#work-area-rv7
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_WORK_AREA_SHOTS'] ?? process.env['DFYOM_RV78_SHOTS']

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

test('work area (v0.5 RV7): stored far marks, a Go to beyond them is refused @run @library', async ({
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

  // the far corner, short of the travel: X −780, Y −590 (as if a cable chain stopped it there),
  // stored as a calibration's Save would
  expect((await call(page, 'run.machine.jog', { to: [-780, -590, -1], feed: 5000 })).ok).toBe(true)
  await expect.poll(() => at('Machine position X')).toBeCloseTo(-780, 3)
  await expect(machine.getByText('Idle')).toBeVisible()
  // the revision now (the connection captured the controller's $$ on the machine, DF231)
  const id = (added as { value: { id: string } }).value.id
  const items = (await call(page, 'library.machine.list', {})) as unknown as {
    value: { items: { id: string; revision: number }[] }
  }
  const revision = items.value.items.find((x) => x.id === id)!.revision
  const set = await call(page, 'run.workArea.set', {
    machineId: id,
    revision,
    marks: { x: { min: -780 }, y: { min: -590 } },
  })
  expect(set.ok, JSON.stringify(set)).toBe(true)

  // DF215: in the navigator's Calibration tab
  await dock.getByRole('tab', { name: 'Calibration' }).click()
  await dock.getByRole('button', { name: 'Work area…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Work area' })
  await expect(dialog).toBeVisible()
  // DF268: no hand marking
  await expect(dialog.getByRole('button', { name: /^Mark / })).toHaveCount(0)
  // 780 mm from the X switch against $130 = 800: the line to copy, Apply… (DF266)
  await expect(dialog.getByRole('button', { name: 'Copy $130=780.000' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Copy $131=590.000' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Apply…' })).toBeEnabled()
  // the per-axis table under Details
  await dialog.getByRole('button', { name: 'Details', exact: true }).click()
  await expect(dialog.locator('[data-mark="x-min"]')).toHaveText('-780.000 mm')
  await expect(dialog.locator('[data-mark="y-min"]')).toHaveText('-590.000 mm')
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
test('work area calibration (DF221, DF237, DF266-DF268): ends connected, settings back, Apply… @run @library', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 900 })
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
  // DF268: Z asks for its preconditions first
  await dialog.getByRole('checkbox', { name: 'Z' }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Tool removed' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Calibrate…' })).toBeDisabled()
  await shot(page, 'df268-work-area-z')
  await dialog.getByRole('checkbox', { name: 'Z' }).click()
  await dialog.getByRole('button', { name: 'Calibrate…' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Calibrate the work area?' })
  await expect(
    confirm.getByText(/out to the far stop switch, slowly onto it, and back at rapid speed/),
  ).toBeVisible()
  await confirm.getByRole('button', { name: 'Calibrate' }).click()
  await expect(dialog.getByText('This is not possible', { exact: false })).toHaveCount(0)
  const result = dialog.getByRole('list', { name: 'Calibration result' })
  await expect(result).toBeVisible({ timeout: 180_000 })
  await expect(result.getByRole('listitem')).toHaveCount(2)
  await dialog.getByRole('button', { name: 'Details', exact: true }).click()
  await expect(dialog.getByRole('table', { name: 'Work area per axis' })).toBeVisible()
  await shot(page, 'df268-work-area')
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
  // DF266: Apply… writes the $13n lines to the virtual controller and the library machine
  await dialog.getByRole('button', { name: 'Save to the machine in the library' }).click()
  await expect(dialog.getByRole('button', { name: 'Saved' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Apply…' }).click()
  const apply = page.getByRole('alertdialog', { name: 'Apply the travel?' })
  await expect(apply.getByRole('checkbox', { name: 'Controller' })).toBeChecked()
  await expect(apply.getByRole('checkbox', { name: 'Library machine' })).toBeChecked()
  await shot(page, 'df266-apply')
  await apply.getByRole('button', { name: 'Apply' }).click()
  await expect(dialog.locator('[data-apply-summary]')).toContainText('Library machine updated')
  await expect(dialog.locator('[data-apply-summary]')).toContainText('Controller: 2 written')
  const check = (await call(page, 'run.settings.check', {})) as unknown as {
    value: { settings?: Record<string, number> }
  }
  const listed = JSON.stringify(await call(page, 'library.machine.list', {}))
  for (const n of ['130', '131']) {
    const v = check.value.settings?.[n]
    expect(v, n).toBeDefined()
    expect(listed).toContain(String(v))
  }
  await dialog.getByRole('button', { name: 'Close' }).first().click()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(machine).toHaveCount(0)
  expect(dfyom.rendererErrors).toEqual([])
})
