// A limit switch hit after a completed run (hardening DF134, dogfood: "Reset (immediate) doesn't do
// anything and I can't unlock the machine") on the virtual machine (hard limits on): a gCode file
// runs to the end, then the X limit switch is pressed (ALARM:1, critical: Home and Unlock wait for
// the reset). Reset (immediate) → "reset done, still locked"; the switch still pressed is named and
// Home waits for its release; released → Home (recommended) or Unlock, the work zero kept, the run
// record still done (no recovery). Windows stay hidden (fixture).
// Docs: docs/modes/run-machine.md#after-a-hard-limit-df134, docs/conventions/testing.md#end-to-end
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, test } from './app.fixture'
import { shot } from './run-start'

type Dfyom = { dfyom: PreloadApi }

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(([n, a]) => (globalThis as unknown as Dfyom).dfyom.call(n, a), [
    name,
    args,
  ] as const)
}

async function press(page: Page, input: 'x' | 'y' | 'z' | 'door', pressed: boolean) {
  const r = await page.evaluate(
    ([i, p]) => (globalThis as unknown as Dfyom).dfyom.run.simulateInput(i, p),
    [input, pressed] as const,
  )
  expect(r).toBeNull()
}

const FIXTURE = resolve(__dirname, '../src/core/run/__fixtures__/fusion-grbl.nc')

test('a hard limit after a completed run: reset, release the switch, home or unlock; G54 kept, no recovery (DF134) @run', async ({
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
  const opened = await page.evaluate(
    (path) => (globalThis as unknown as Dfyom).dfyom.run.openFile(path),
    FIXTURE,
  )
  expect(opened).toMatchObject({ window: 'this' })
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })

  // connect, home, place the work zero and run the file to the end
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Simulation · Max')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  expect((await call(page, 'run.machine.jog', { by: [-400, -300, -60], feed: 5000 })).ok).toBe(true)
  const cell = (name: string) =>
    inspector.getByRole('table', { name: 'Position' }).getByRole('cell', { name })
  await expect(cell('Machine position Z')).toHaveText('-61.000', { timeout: 30_000 })
  await expect(machine.getByText('Idle')).toBeVisible()
  expect((await call(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })).ok).toBe(true)
  const status = () =>
    page.evaluate(() => (globalThis as unknown as Dfyom).dfyom.call('run.status.get', {}))
  const zeroOf = async () =>
    ((await status()) as Extract<CallReply, { ok: true }>).value as { workZero: number[] }
  const workZero = (await zeroOf()).workZero
  await inspector.getByRole('button', { name: 'Start run' }).click()
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await preflight.getByRole('button', { name: 'Start simulation' }).click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 60_000 })
    if (await complete.isVisible()) break
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: GO_ON }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  await expect(machine.getByText('Idle')).toBeVisible()

  // cleaning the machine: the X limit switch is pressed and let go
  await press(page, 'x', true)
  await expect(machine.getByText('Alarm 1: hard limit')).toBeVisible()
  const home = navigator.getByRole('button', { name: 'Home' })
  const unlock = navigator.getByRole('button', { name: 'Unlock', exact: true })
  const resetUnlock = navigator.getByRole('button', { name: 'Reset and unlock' })
  await expect(home).toBeDisabled()
  // DF173 G2: before the reset, one "Reset and unlock" stands in for Unlock
  await expect(unlock).toBeHidden()
  await expect(resetUnlock).toBeEnabled()
  // DF228 RL4: the reason chip's sentence is the disabled control's description
  await expect(home).toHaveAccessibleDescription(
    /Reset the controller first: Reset and unlock, or Reset \(immediate\)\./,
  )
  // a pressed switch is ignored in the alarm; pressed again before the reset (still held)
  await press(page, 'x', false)
  await press(page, 'x', true)

  // Reset (immediate): the controller restarts locked, the held switch is named
  await inspector.getByRole('button', { name: 'Reset (immediate)' }).click()
  const panel = navigator.getByRole('region', { name: 'Alarm' })
  await expect(
    panel.getByRole('heading', { name: 'Alarm 1: reset done, still locked' }),
  ).toBeVisible()
  await expect(panel.getByText('Inputs active: X limit switch')).toBeVisible()
  // DF173 G5: the inspector's Inputs line lights X
  const inputs = page.getByRole('list', { name: 'Inputs' })
  await expect(inputs.getByRole('listitem').first()).toHaveAttribute('data-on', '')
  await expect(inputs.getByRole('listitem').nth(1)).not.toHaveAttribute('data-on', '')
  // DF228 RL4: the next steps are the headline's (i); the chip says "Limit switch"
  await expect(panel.getByTestId('alarm-info')).toHaveAccessibleDescription(
    /Next: The X limit switch is still pressed\. Release it/,
  )
  await expect(home).toHaveAccessibleDescription(/Release the X limit switch first\./)
  await expect(home).toBeDisabled()
  await expect(unlock).toBeEnabled()

  // released: Home (recommended) or Unlock, one line why
  await press(page, 'x', false)
  await expect(panel.getByTestId('alarm-info')).toHaveAccessibleDescription(
    /Next: Home the machine \(recommended\)/,
  )
  await expect(panel.getByText(/Inputs active/)).toBeHidden()
  await expect(home).toBeEnabled()
  await expect(unlock).toBeEnabled()
  await home.click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  await expect(panel).toBeHidden()
  await expect(navigator.getByText('Homed', { exact: true })).toBeVisible()
  // GRBL keeps G54 (EEPROM); the completed run is no interruption
  expect((await zeroOf()).workZero).toEqual(workZero)
  const record = await page.evaluate(() => (globalThis as unknown as Dfyom).dfyom.run.record())
  expect(record?.state ?? 'done').toBe('done')
  await expect(page.getByRole('dialog', { name: 'Run interrupted' })).toBeHidden()
  await expect(page.getByRole('region', { name: /recover/i })).toHaveCount(0)

  // DF173 G2: hit again, then one click: Reset and unlock; homed stays, the position unverified
  await press(page, 'x', true)
  await expect(machine.getByText('Alarm 1: hard limit')).toBeVisible()
  await press(page, 'x', false)
  await resetUnlock.click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  await expect(panel).toBeHidden()
  // DF228 RL4: the homing header's chip
  await expect(
    navigator.locator('[data-run-homing]').getByText('Unverified', { exact: true }),
  ).toBeVisible()
  expect((await zeroOf()).workZero).toEqual(workZero)

  // DF173 G4/G8: pressed at the homed end (within 10 mm of X+): Home works from there, a jog
  // further in is refused in words
  await press(page, 'x', true)
  await expect(machine.getByText('Alarm 1: hard limit')).toBeVisible()
  await resetUnlock.click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  await navigator.getByRole('button', { name: 'Jog X+' }).click()
  // DF228 RL10: the refusal banner's title, the sentence in its (i) and the alert's text
  await expect(
    navigator.getByRole('button', { name: 'About Limit switch' }),
  ).toHaveAccessibleDescription('The X limit switch is pressed at X+: jog X− to move off it.')
  await expect(home).toBeEnabled()
  await home.click()
  await expect(navigator.getByText('Homed', { exact: true })).toBeVisible({ timeout: 30_000 })
  expect(dfyom.rendererErrors).toEqual([])
})

// alpha UXR6, docs/modes/run-machine.md#after-a-hard-limit-df134
test('a hard limit in a run: the dialog says the controller stopped, Reset and unlock is in it (UXR6) @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const added = await call(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '600', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  await page.evaluate((path) => (globalThis as unknown as Dfyom).dfyom.run.openFile(path), FIXTURE)
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  expect((await call(page, 'run.machine.jog', { by: [-400, -300, -60], feed: 5000 })).ok).toBe(true)
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
  expect((await call(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })).ok).toBe(true)
  expect((await call(page, 'run.timeScale.set', { scale: 1 })).ok).toBe(true)
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
    .click()
  const wait = page.getByRole('dialog', { name: 'Tool change 1' })
  await wait.getByRole('button', { name: GO_ON }).click()
  await expect(machine.getByRole('button', { name: 'Feed hold' })).toBeVisible()
  await press(page, 'x', true)
  const failed = page.getByRole('dialog', { name: 'Machine alarm 1' })
  await expect(failed.getByText(/^The controller takes no command until/)).toBeVisible()
  await expect(failed.getByText(/DFYOM held/)).toHaveCount(0)
  await shot(page, 'hard-limit')
  await press(page, 'x', false)
  // closed: the badge leads to the same button
  await failed.getByRole('button', { name: 'Close' }).click()
  await machine.getByRole('button', { name: /^Alarm 1: hard limit: show the way out$/ }).click()
  const out = navigator.getByRole('button', { name: 'Reset and unlock' })
  await expect(out).toBeFocused()
  await expect(out).toBeInViewport({ ratio: 1 })
  await shot(page, 'hard-limit-badge')
  await out.click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 30_000 })
  expect(dfyom.rendererErrors).toEqual([])
})
