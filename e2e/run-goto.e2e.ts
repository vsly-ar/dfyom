// Go to coordinates in the real app (hardening DF128, slices GT1–GT2) on the virtual machine (the
// GRBL emulator, no hardware): `G` and the jog section's "Go to…" open the Go to dialog, a work
// coordinate in the Position table opens it on that axis, the jog keys do nothing while it is open,
// the planned path and target marker show in the 3D view beside it (no dark scrim), a target typed
// in the work frame from inside the stock is reached in the safe order (lift, across, down) and
// the dialog closes on arrival; the footer's Stop mid-move leaves "Stopped at …". Windows stay
// hidden (fixture). With DFYOM_RENDERS=1: df128-goto (light and dark) in design/features/renders/,
// or in DFYOM_RENDERS_DIR.
// Docs: docs/modes/run-goto.md, docs/conventions/ui.md#jog-position-and-probing-df88
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir =
  process.env['DFYOM_RENDERS_DIR'] ?? resolve(__dirname, '../design/features/renders')

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

/** With DFYOM_RENDERS=1: `name`-light.png and -dark.png (the theme set as Settings does). */
async function render(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

test('go to (DF128): open from the DRO, jog keys off, safe order to a work coordinate @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (RENDERS) await page.setViewportSize({ width: 1280, height: 860 })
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

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector', includeHidden: true })
  const machine = page.getByRole('group', { name: 'Machine', includeHidden: true })
  // includeHidden: the modal dialog hides the rest of the window from the accessibility tree
  const dro = inspector.getByRole('table', { name: 'Position', includeHidden: true })
  const cell = (name: string) => dro.getByRole('cell', { name, includeHidden: true })
  const at = async (name: string) => parseFloat((await cell(name).textContent()) ?? '')

  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await expect(navigator.getByRole('combobox', { name: 'Machine' })).toHaveText('Router')
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(cell('Machine position X')).toHaveText('-1.000')

  // a work zero at machine (−400, −300, −60), then the tool 10 mm into the "stock" 150 mm and 120 mm beside it
  expect((await call(page, 'run.machine.jog', { to: [-400, -300, -60], feed: 5000 })).ok).toBe(true)
  await expect.poll(() => at('Machine position Z')).toBeCloseTo(-60, 3)
  await expect(machine.getByText('Idle')).toBeVisible()
  for (const axis of ['X', 'Y', 'Z'])
    await dro.getByRole('button', { name: `Set ${axis} zero` }).click()
  await expect(cell('Work position Z')).toHaveText(/^-?0\.000/)
  expect((await call(page, 'run.machine.jog', { to: [-550, -420, -70], feed: 5000 })).ok).toBe(true)
  await expect.poll(() => at('Machine position Z')).toBeCloseTo(-70, 3)
  await expect(machine.getByText('Idle')).toBeVisible()

  const dialog = page.getByRole('dialog', { name: 'Go to' })
  // GT2: G (focus outside any field) opens it in the work frame with X focused; Escape closes
  await navigator.getByRole('button', { name: 'Home' }).focus()
  await page.keyboard.press('g')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('radio', { name: 'Work (G54)' })).toBeChecked()
  await expect(dialog.getByRole('textbox', { name: 'X', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  // … and so does the jog section's menu
  await navigator.getByRole('button', { name: 'Jog options' }).click()
  await page.getByRole('menuitem', { name: /Go to…/ }).click()
  await expect(dialog.getByRole('textbox', { name: 'X', exact: true })).toBeFocused()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(navigator.getByRole('button', { name: 'Jog options' })).toBeFocused()

  // open from the work X value: the work frame, X focused, the fields at the position
  await dro.getByRole('button', { name: /^Go to: X -150\.000 work$/ }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('radio', { name: 'Work (G54)' })).toBeChecked()
  const field = (axis: string) => dialog.getByRole('textbox', { name: axis, exact: true })
  await expect(field('X')).toBeFocused()
  await expect(field('Z')).toHaveValue('-10.000')

  // the jog keys do nothing while it is open, wherever the focus is
  await dialog.getByRole('button', { name: 'Cancel' }).focus()
  await page.keyboard.press('d')
  await page.keyboard.press('s')
  await page.keyboard.down('a')
  await page.waitForTimeout(700)
  await page.keyboard.up('a')
  await expect(machine.getByText('Idle')).toBeVisible()
  expect(await at('Machine position X')).toBeCloseTo(-550, 3)
  expect(await at('Machine position Y')).toBeCloseTo(-420, 3)

  // the work zero, 2 mm above it: unticked (DF214) no lift: up to the target Z, across
  await field('X').fill('0')
  await field('Y').fill('0')
  await field('Z').fill('2')
  const steps = dialog.getByRole('list', { name: 'Steps' }).getByRole('listitem')
  await expect(steps).toHaveCount(2)
  await expect(steps.nth(0)).toHaveText(/^1 · Up to Z 2\.000/)
  // "Lift to the top first": up to the machine top (−pull-off, never higher), across, down
  await dialog.getByRole('checkbox', { name: 'Lift to the top first' }).click()
  await expect(steps).toHaveCount(3)
  await expect(steps.nth(0)).toHaveText(/^1 · Up to Z 59\.000/)
  await expect(steps.nth(1)).toHaveText(/^2 · To X 0\.000 Y 0\.000/)
  await expect(steps.nth(2)).toHaveText(/^3 · Down to Z 2\.000/)
  // GT2: the path and the target marker in the 3D view, which the dialog leaves visible
  const target = page.locator('[data-goto-target]')
  await expect(target).toHaveText('Go to target')
  await render(page, 'df128-goto')
  const box = (await dialog.boundingBox())!
  const marker = (await target.boundingBox())!
  // the target's chip is not under the dialog
  const apart =
    marker.x + marker.width <= box.x ||
    marker.x >= box.x + box.width ||
    marker.y + marker.height <= box.y ||
    marker.y >= box.y + box.height
  expect(apart, JSON.stringify({ box, marker })).toBe(true)
  await field('Z').press('Enter')
  // X/Y only move once Z is up (at the top, work Z 59; above the safe height, work Z 5)
  let lowest = Infinity
  await expect
    .poll(async () => {
      const x = await at('Work position X')
      const z = await at('Work position Z')
      if (x > -150 + 0.01 && x < -0.01) lowest = Math.min(lowest, z)
      return dialog.count()
    })
    .toBe(0)
  if (lowest !== Infinity) expect(lowest).toBeGreaterThanOrEqual(5 - 0.01)
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(cell('Work position X')).toHaveText(/^-?0\.000/)
  await expect(cell('Work position Y')).toHaveText(/^-?0\.000/)
  await expect(cell('Work position Z')).toHaveText(/^2\.000/)
  await expect(cell('Machine position Z')).toHaveText('-58.000')
  await expect(target).toHaveCount(0)

  // WASD jogs again once it is closed
  await navigator.getByRole('radio', { name: '1 mm', exact: true }).click()
  await page.keyboard.press('d')
  await expect.poll(() => at('Work position X')).toBeCloseTo(1, 3)

  // the footer's Stop mid-move: the dialog stays with "Stopped at …" (a long move at a low feed)
  await navigator.getByRole('slider', { name: 'Jog feed' }).focus()
  await page.keyboard.press('Home')
  await navigator.getByRole('button', { name: 'Home' }).focus()
  await page.keyboard.press('g')
  await dialog.getByRole('textbox', { name: 'X', exact: true }).fill('-400')
  await dialog.getByRole('textbox', { name: 'X', exact: true }).press('Enter')
  await expect(dialog.getByText(/^Moving: step/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(dialog.getByText(/^Stopped at X /)).toBeVisible()
  await expect(machine.getByText('Idle')).toBeVisible()
  expect(await at('Work position X')).toBeGreaterThan(-400)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  await expect(machine).toHaveCount(0)
  expect(dfyom.rendererErrors).toEqual([])
})

// DF173 G3: before homing, Go to moves in the work frame once a work zero was set in this
// connection (docs/modes/run.md#work-zero-across-sessions-df167)
test('go to before homing (DF173 G3): the work frame only, after a work zero set now @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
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
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector', includeHidden: true })
  const machine = page.getByRole('group', { name: 'Machine', includeHidden: true })
  const dro = inspector.getByRole('table', { name: 'Position', includeHidden: true })
  const cell = (name: string) => dro.getByRole('cell', { name, includeHidden: true })
  const at = async (name: string) => parseFloat((await cell(name).textContent()) ?? '')

  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Needs homing')).toBeVisible()
  // the numbers show, muted, counted from power-up
  // DF238: "Not homed" once, in the Homing header (none in Position); the sentence is the
  // table's description
  await expect(
    navigator.locator('[data-run-homing]').getByText('Not homed', { exact: true }),
  ).toBeVisible()
  await expect(inspector.getByText('Not homed', { exact: true })).toHaveCount(0)
  await expect(inspector.getByRole('table', { name: 'Position' })).toHaveAccessibleDescription(
    'Not homed: positions count from power-up.',
  )
  await expect(cell('Machine position X')).toHaveText(/\d\.\d{3}$/)
  await navigator.getByRole('button', { name: 'Unlock', exact: true }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  // no work zero set yet: Go to waits; the machine column never opens it before homing
  const workX = dro.getByRole('button', { name: /^Go to: X .* work$/ })
  await expect(workX).toBeDisabled()
  await expect(dro.getByRole('button', { name: /machine$/ })).toHaveCount(0)

  const z0 = await at('Machine position Z')
  expect((await call(page, 'run.machine.jog', { by: [-20, -20, -10], feed: 5000 })).ok).toBe(true)
  await expect.poll(() => at('Machine position Z')).toBeCloseTo(z0 - 10, 3)
  await expect(machine.getByText('Idle')).toBeVisible()
  for (const axis of ['X', 'Y', 'Z'])
    await dro.getByRole('button', { name: `Set ${axis} zero` }).click()
  await expect(cell('Work position Z')).toHaveText(/^-?0\.000/)
  expect((await call(page, 'run.machine.jog', { by: [-30, -20, -10], feed: 5000 })).ok).toBe(true)
  await expect.poll(() => at('Work position Z')).toBeCloseTo(-10, 3)
  await expect(machine.getByText('Idle')).toBeVisible()

  await expect(workX).toBeEnabled()
  await workX.click()
  const dialog = page.getByRole('dialog', { name: 'Go to' })
  await expect(dialog.getByRole('radio', { name: 'Machine (G53)' })).toBeDisabled()
  // DF214: offered, but the top is unknown: ticked it lifts to the safe height
  await expect(dialog.getByRole('checkbox', { name: 'Lift to the top first' })).toHaveCount(1)
  await expect(dialog.getByText(/^Not homed: positions count from power-up\./)).toBeVisible()
  const field = (axis: string) => dialog.getByRole('textbox', { name: axis, exact: true })
  await field('X').fill('0')
  await field('Y').fill('0')
  await field('Z').fill('2')
  const steps = dialog.getByRole('list', { name: 'Steps' }).getByRole('listitem')
  // unticked: no lift beyond the target (up to it first, then across)
  await expect(steps.nth(0)).toHaveText(/^1 · Up to Z 2\.000/)
  await dialog.getByRole('checkbox', { name: 'Lift to the top first' }).click()
  await expect(steps.nth(0)).toHaveText(/^1 · Up to Z 5\.000/)
  await field('Z').press('Enter')
  await expect(dialog).toHaveCount(0, { timeout: 30_000 })
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(cell('Work position X')).toHaveText(/^-?0\.000/)
  await expect(cell('Work position Z')).toHaveText(/^2\.000/)

  // DF1476: the position typed where the spindle stands: the zero moves, the machine does not
  const stood = await at('Machine position X')
  await dro.getByRole('button', { name: 'Set work position…' }).click()
  const position = page.getByRole('dialog', { name: 'Set work position' })
  await position.getByRole('textbox', { name: 'X', exact: true }).fill('20 + 5')
  await position.getByRole('button', { name: 'Set', exact: true }).click()
  await expect(position).toHaveCount(0)
  await expect(cell('Work position X')).toHaveText(/^25\.000/)
  await expect(cell('Work position Z')).toHaveText(/^2\.000/)
  expect(await at('Machine position X')).toBeCloseTo(stood, 3)

  // homing: the position is known, the muted hint goes
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(cell('Machine position X')).toHaveText('-1.000', { timeout: 30_000 })
  await expect(navigator.getByText('Not homed', { exact: true })).toHaveCount(0)
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
