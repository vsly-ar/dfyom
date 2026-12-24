// Hardening DF143 on the virtual machine (hard limits on): Probe Z (since DF244 not gated on the
// session probe check, no probe input group on the Probing tab), and for an advanced user a limit switch hit
// while jogging → "Unlock and back off" → jogging works again, the position unverified: Start run
// waits until homed. DF168: Probe Z's dialog (also for an advanced user) waits for a touch.
// ("Finalize and start" runs on the loopback serial port: run-serial.e2e.ts.)
// Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df244-probing-tab-{light,dark}.png at 1280×800.
// Docs: docs/modes/run-probing.md#probe-check-df143, docs/modes/run-machine.md#unlock-and-back-off-df143,
// docs/conventions/testing.md#end-to-end
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

type Dfyom = { dfyom: PreloadApi }

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(([n, a]) => (globalThis as unknown as Dfyom).dfyom.call(n, a), [
    name,
    args,
  ] as const)
}

async function press(page: Page, input: 'x' | 'y' | 'z', pressed: boolean) {
  const r = await page.evaluate(
    ([i, p]) => (globalThis as unknown as Dfyom).dfyom.run.simulateInput(i, p),
    [input, pressed] as const,
  )
  expect(r).toBeNull()
}

const SHOTS = process.env['DFYOM_SHOTS']

/** DF244: the window at 1280×800 in light and dark, with DFYOM_SHOTS. */
async function capture(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.setViewportSize({ width: 1280, height: 800 })
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

const FIXTURE = resolve(__dirname, '../src/core/run/__fixtures__/fusion-grbl.nc')

test('Probe Z without the probe check (DF244), then a limit hit while jogging: Unlock and back off, Start waits for homing (DF143) @run', async ({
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
      probePlateThickness: '10',
    },
  })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  // the "Advanced user" setting (Settings → Run)
  const set = await page.evaluate(() =>
    (globalThis as unknown as Dfyom).dfyom.settings.update({ advancedUser: true }),
  )
  expect(set.ok, JSON.stringify(set)).toBe(true)
  const opened = await page.evaluate(
    (path) => (globalThis as unknown as Dfyom).dfyom.run.openFile(path),
    FIXTURE,
  )
  expect(opened).toMatchObject({ window: 'this' })
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  // DF228 RL2: the tool panels are tabs of the dock under the 3D view
  const dock = page.getByRole('region', { name: 'Dock' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  const cell = (name: string) =>
    inspector.getByRole('table', { name: 'Position' }).getByRole('cell', { name })
  const machineX = async () => parseFloat((await cell('Machine position X').textContent()) ?? '')

  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText(/^Simulation/)).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  // the simulated homing runs in real time and alone takes close to a minute
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 120_000 })

  // hardening DF244: Probe Z does not wait for the session probe check, and the Probing tab has
  // no probe input group; "Probe Z?" is the check (the opened file revealed the gCode tab, RL1)
  await dock.getByRole('tab', { name: 'Probing' }).click()
  const probeZ = dock.getByRole('button', { name: 'Probe Z' })
  await expect(probeZ).toBeEnabled()
  await expect(dock.getByRole('group', { name: 'Probe input' })).toHaveCount(0)
  await capture(page, 'df244-probing-tab')
  // the capture's 1280 px window folds the dock's panes at the 16 px root (RL6, DF393): the
  // folded group shows gCode, the tab last selected there
  await dock.getByRole('tab', { name: 'Probing' }).click()
  // DF168: an advanced user gets "Probe Z?" too; Probe waits for a touch since it opened
  await probeZ.click()
  const confirm = page.getByRole('alertdialog', { name: 'Probe Z?' })
  await expect(confirm.getByRole('button', { name: 'Probe', exact: true })).toBeDisabled()
  await confirm
    .getByRole('group', { name: 'Probe touch' })
    .getByRole('button', { name: 'Touch probe' })
    .click()
  await expect(confirm.getByText('Touch seen: the probe works.')).toBeVisible()
  await expect(confirm.getByRole('button', { name: 'Probe', exact: true })).toBeEnabled()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()

  // a long X− jog at the virtual machine's real pace; the X limit switch closes on the way
  expect((await call(page, 'run.machine.jog', { by: [-300, 0, 0], feed: 3000 })).ok).toBe(true)
  await expect(machine.getByText('Jogging')).toBeVisible()
  await expect.poll(machineX).toBeLessThan(-20)
  await press(page, 'x', true)
  await expect(machine.getByText('Alarm 1: hard limit')).toBeVisible()
  const panel = navigator.getByRole('region', { name: 'Alarm' })
  // DF228 RL4: what the back-off does is the button's description and its (i)
  await expect(
    panel.getByRole('button', { name: 'Unlock and back off' }),
  ).toHaveAccessibleDescription(/jogs X\+ 3\.000 mm off the switch, slowly/)
  // the cells read "—" while not homed; GRBL reports nothing in the critical alarm, so this is the
  // last report before the switch stopped the jog (the axis went on a little X− after it)
  const statusX = async () => {
    const now = await call(page, 'run.status.get')
    return ((now as Extract<CallReply, { ok: true }>).value as { mpos: number[] }).mpos[0]!
  }
  const x = await statusX()
  await panel.getByRole('button', { name: 'Unlock and back off' }).click()
  await expect(panel).toBeHidden({ timeout: 30_000 })
  await expect(machine.getByText('Idle')).toBeVisible()
  // DF228 RL4: the homing header's "Unverified" chip, the sentence behind the (i)
  await expect(
    navigator.locator('[data-run-homing]').getByText('Unverified', { exact: true }),
  ).toBeVisible()

  // jogging works again once the quiet time is over (refused meanwhile); a jog is refused while
  // the back-off runs, whose last status is Idle where it ended, so the position read before an
  // accepted jog is where the back-off left the axis (the panel hides and Idle shows at `$X`,
  // before its jog moves: CI run 50715874789 read the DRO 2.5 mm short of the end)
  let backedOff = NaN
  await expect
    .poll(
      async () => {
        backedOff = await statusX()
        return (await call(page, 'run.machine.jog', { by: [-1, 0, 0], feed: 1000 })).ok
      },
      { timeout: 10_000, intervals: [500] },
    )
    .toBe(true)
  // X+ from where it stopped: the little way until the switch let go (which raises ALARM:1 again),
  // then the 3 mm; at most twice the distance (docs/modes/run-machine.md#unlock-and-back-off-df143)
  expect(backedOff).toBeGreaterThan(x - 10)
  expect(backedOff).toBeLessThanOrEqual(x + 2 * 3 + 0.001)
  await expect.poll(machineX).toBeCloseTo(backedOff - 1, 2)
  await expect(machine.getByText('Idle')).toBeVisible()

  // Start run waits for homing, and says why; the host refuses too
  const start = inspector.getByRole('button', { name: 'Start run' })
  await expect(start).toBeDisabled()
  await expect(start).toHaveAccessibleDescription(/the position is unverified/)
  // home again: verified, Start runs
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(navigator.getByText('Homed', { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(start).toBeEnabled()
})
