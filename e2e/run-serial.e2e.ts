// A serial connection in the real app (hardening M1) over the loopback port the machine host
// offers with DFYOM_LOOPBACK_SERIAL=1 (a GRBL emulator behind a serial-like stream, no hardware):
// Connect to → Serial port, the port and baud selects, connect, the "Serial · usbmodem1101" chip (the port's short name, DF360), the
// settings check warning (the emulator's defaults differ from the library machine), and the
// confirmation before the first Home; then (M2, M3) the alarm panel, hold to jog and the real-machine
// pre-flight; DF231: the $$ kept on the library machine, shown offline in the Library window.
// DF1205: a kept `G92` shown and cleared.
// Windows stay hidden (fixture). With DFYOM_RENDERS=1 it also
// writes the light and dark review renders to design/features/renders/.
// Docs: docs/modes/run-machine.md, docs/modes/run.md#safety
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { closeApp, expect, launchApp, test } from './app.fixture'
import { chooseCut, shot } from './run-start'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir = resolve(__dirname, '../design/features/renders')
const PORT = '/dev/cu.usbmodem1101'
/** DF360: the toolbar chip names the port's short name. */
const CHIP = 'Serial · usbmodem1101'

async function render(page: Page, name: string): Promise<void> {
  if (!RENDERS) return
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

const MACHINE = {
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
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** The library machine with the loopback controller's `$$`. */
const FIXED = {
  ...MACHINE,
  travel: { x: '200', y: '200', z: '200' },
  maxFeedRate: { x: '500', y: '500', z: '500' },
}

test('serial port (M1): pick the port, connect, settings warning, Home asks first @run', async () => {
  test.setTimeout(150_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  // only this launch: the machine host offers the loopback port instead of the OS's ports
  process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_LOOPBACK_SERIAL']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const machineItem = await bridgeCall<{ id: string }>(page, 'library.machine.add', {
      values: MACHINE,
    })
    const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    })
    await bridgeCall(page, 'project.create', { name: 'Serial', unitSystem: 'mm' })
    const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
      name: 'Part',
      stockLibraryItemId: stock.id,
    })
    await expect(page.getByRole('dialog', { name: 'Stock' })).toBeHidden()
    await page.getByRole('radio', { name: 'Run' }).click()
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    const machine = page.getByRole('group', { name: 'Machine' })

    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await expect(navigator.getByRole('combobox', { name: 'Serial port' })).toHaveText(
      `${PORT} · Arduino (www.arduino.cc)`,
    )
    await expect(navigator.getByRole('combobox', { name: 'Baud' })).toHaveText('115200')
    await expect(navigator.getByRole('combobox', { name: 'Time scale' })).toBeHidden()
    await render(page, 'm1-serial-picker')

    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText(CHIP)).toBeVisible()
    const warning = navigator.getByRole('alert')
    await expect(warning).toContainText("The controller's settings differ from the library machine")
    await expect(warning).toContainText('$110 maxFeedRate.x')
    await expect(warning).toContainText('and 3 more')
    await expect(warning.getByRole('button', { name: 'Review' })).toBeVisible()
    await render(page, 'm1-settings-warning')

    // DF178: a plan chosen on the open connection; the controller is checked against its copy
    await bridgeCall(page, 'plan.create', { partId, machineLibraryItemId: machineItem.id })
    const plan = navigator.getByRole('combobox', { name: 'Plan' })
    await expect(plan).toBeEnabled()
    await plan.click()
    await page.getByRole('option', { name: /Plan 1/ }).click()
    await expect(plan).toContainText('Plan 1')
    await expect(warning).toContainText("The controller's settings differ from the plan’s machine")
    await expect(warning).toContainText('$110 maxFeedRate.x')

    // DF611: the library machine fixed to the emulator's $$, then the draft plan follows it on
    // Apply: the warning goes without reconnecting (it stayed until a reconnect before)
    const { revision } = await bridgeCall<{ revision: number }>(page, 'library.machine.get', {
      id: machineItem.id,
    })
    await bridgeCall(page, 'library.machine.update', {
      id: machineItem.id,
      revision,
      values: FIXED,
    })
    await bridgeCall(page, 'project.apply', {})
    await expect(warning).toBeHidden()

    // a real machine not yet homed: Home asks first; cancelling sends nothing
    await navigator.getByRole('button', { name: 'Home' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Home the machine?' })
    await expect(confirm).toBeVisible()
    await render(page, 'm1-home-confirm')
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(confirm).toBeHidden()

    // DF1229: a laser added to the connected machine in the library: the open connection has it
    await navigator.getByRole('button', { name: 'Home' }).click()
    await confirm.getByRole('button', { name: 'Home' }).click()
    await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
    const file = join(dataDir, 'laser.nc')
    const lines = ['G21 G90', '(DFYOM HEAD CHANGE 1: laser IR)', 'G0 X0 Y0 Z-1', 'M4 S300']
    await writeFile(file, [...lines, 'G1 X-1 F400', 'M5 S0', 'M30', ''].join('\n'))
    const check = () =>
      page.evaluate(
        (f) =>
          (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call('run.job.check', { file: f }),
        file,
      )
    expect(await check()).toMatchObject({ ok: false, error: { code: 'run.noLaser' } })
    const now = await bridgeCall<{ revision: number }>(page, 'library.machine.get', {
      id: machineItem.id,
    })
    await bridgeCall(page, 'library.machine.update', {
      id: machineItem.id,
      revision: now.revision,
      values: { ...FIXED, laser: { name: 'IR', power: '2 W', wavelength: '1064' } },
    })
    expect(await check()).toMatchObject({ ok: true, value: { laser: { name: 'IR' } } })

    // DF1674: folded while connected
    await navigator.getByRole('button', { name: 'Connection', exact: true }).click()
    await navigator.getByRole('button', { name: 'Disconnect' }).click()
    await expect(navigator.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('real machine (M2, M3): alarm panel, home, hold to jog, the real-machine pre-flight @run', async () => {
  test.setTimeout(120_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
  // DF1205: a controller that kept a `G92`
  process.env['DFYOM_LOOPBACK_G92'] = '0,0,-3.2'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_LOOPBACK_SERIAL']
    delete process.env['DFYOM_LOOPBACK_G92']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const machineItem = await bridgeCall<{ id: string }>(page, 'library.machine.add', {
      values: MACHINE,
    })
    const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    })
    await bridgeCall(page, 'project.create', { name: 'Serial plan', unitSystem: 'mm' })
    const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
      name: 'Part',
      stockLibraryItemId: stock.id,
    })
    await expect(page.getByRole('dialog', { name: 'Stock' })).toBeHidden()
    await bridgeCall(page, 'plan.create', { partId, machineLibraryItemId: machineItem.id })
    await page.getByRole('radio', { name: 'Run' }).click()
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    const machine = page.getByRole('group', { name: 'Machine' })
    const cell = (name: string) =>
      inspector.getByRole('table', { name: 'Position' }).getByRole('cell', { name })

    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await expect(navigator.getByRole('combobox', { name: 'Serial port' })).toHaveText(
      `${PORT} · Arduino (www.arduino.cc)`,
    )
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText(CHIP)).toBeVisible()

    // M3: GRBL starts locked ($22=1): the badge says so and the Homing header "Not homed",
    // beside Home, the next step (DF46); DF344: no second panel at the navigator's end
    const badge = machine.getByText('Needs homing')
    await expect(badge).toBeVisible()
    await expect(navigator.getByText('Not homed', { exact: true })).toBeVisible()
    await expect(navigator.getByRole('region', { name: 'Needs homing' })).toHaveCount(0)
    await render(page, 'm3-alarm-panel')
    await navigator.getByRole('button', { name: 'Home' }).scrollIntoViewIfNeeded()

    await navigator.getByRole('button', { name: 'Home' }).click()
    await page
      .getByRole('alertdialog', { name: 'Home the machine?' })
      .getByRole('button', { name: 'Home' })
      .click()
    await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
    await expect(badge).toBeHidden()
    await expect(cell('Machine position X')).toHaveText('-1.000')

    // DF1205: the kept offset blocks zeroing until it is cleared; Clear moves nothing
    const offset = navigator.locator('[data-work-offset]')
    await expect(offset).toContainText('Leftover offset')
    await expect(offset).toContainText('G92: Z −3.200 mm')
    const zeroX = inspector.getByRole('button', { name: 'Set X zero' })
    await expect(zeroX).toBeDisabled()
    await render(page, 'work-offset')
    await offset.getByRole('button', { name: 'Clear' }).click()
    await expect(offset).toBeHidden()
    await expect(zeroX).toBeEnabled()
    await expect(cell('Machine position X')).toHaveText('-1.000')

    // M3, DF88: hold to jog X− (no jog mode: a press held past the delay), release: the axis
    // moved and stopped
    const jogX = navigator.getByRole('button', { name: 'Jog X−' })
    await jogX.hover()
    await page.mouse.down()
    await expect(machine.getByText('Jogging')).toBeVisible()
    await render(page, 'm3-continuous-jog')
    // hold on state, not time: until the reported X has passed −2 mm
    const machineX = async () => parseFloat((await cell('Machine position X').textContent()) ?? '')
    await expect.poll(machineX).toBeLessThan(-2)
    await page.mouse.up()
    await expect(machine.getByText('Idle')).toBeVisible()
    // Idle is reported only once motion has stopped: the jog cancel ended it short of the
    // travel edge (−$130)
    const x = await machineX()
    expect(x).toBeLessThan(-2)
    expect(x).toBeGreaterThan(-150)

    // M2: the real-machine pre-flight names the plan status and has Cut chosen (DF1223); a draft does not run
    // as it is: DF143 offers "Finalize and start" instead of Start on the machine
    await inspector.getByRole('button', { name: 'Start run' }).click()
    const preflight = page.getByRole('dialog', { name: 'Start run?' })
    await expect(preflight.getByText(`Serial port ${PORT} at 115200 baud`)).toBeVisible()
    await chooseCut(page)
    await expect(preflight.getByText('Draft')).toBeVisible()
    await expect(preflight.getByRole('button', { name: 'Start on the machine' })).toHaveCount(0)
    // alpha UXR8: this loopback controller's settings differ from the plan's machine: that stands
    // first and beside the button, and the plan is not finalized for a start that cannot come (the
    // start itself after finalizing: RunMode.serial.test.tsx)
    await expect(
      preflight
        .getByRole('alert')
        .getByText('The controller’s settings differ from the plan’s machine (see Connection).'),
    ).toBeInViewport()
    await expect(preflight.getByText('Settings differ', { exact: true })).toBeVisible()
    await expect(preflight.getByText('Not checked', { exact: true })).toBeVisible()
    await expect(preflight.getByRole('button', { name: 'Finalize and start' })).toBeDisabled()
    await render(page, 'm2-preflight')
    await shot(page, 'uxr8-settings')
    await preflight.getByRole('button', { name: 'Cancel' }).click()

    // DF1674: folded while connected
    await navigator.getByRole('button', { name: 'Connection', exact: true }).click()
    await navigator.getByRole('button', { name: 'Disconnect' }).click()
    await expect(navigator.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('touch plate and overrides (M4, M6): a probe from the top of Z that touches (DF170), a probe that misses, unlock @run', async () => {
  test.setTimeout(120_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
  // 10× controller clock: the 59 mm seek at 150 mm/min takes about 2.5 s instead of 24 s
  process.env['DFYOM_LOOPBACK_TIMESCALE'] = '10'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_LOOPBACK_SERIAL']
    delete process.env['DFYOM_LOOPBACK_TIMESCALE']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const machineItem = await bridgeCall<{ id: string }>(page, 'library.machine.add', {
      values: { ...MACHINE, probePlateThickness: '10' },
    })
    const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    })
    await bridgeCall(page, 'project.create', { name: 'Probe', unitSystem: 'mm' })
    const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
      name: 'Part',
      stockLibraryItemId: stock.id,
    })
    await expect(page.getByRole('dialog', { name: 'Stock' })).toBeHidden()
    await bridgeCall(page, 'plan.create', { partId, machineLibraryItemId: machineItem.id })
    await page.getByRole('radio', { name: 'Run' }).click()
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    // DF228 RL2: the tool panels are tabs of the dock under the 3D view
    const dock = page.getByRole('region', { name: 'Dock' })
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    const machine = page.getByRole('group', { name: 'Machine' })
    const cell = (name: string) =>
      inspector.getByRole('table', { name: 'Position' }).getByRole('cell', { name })

    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText(CHIP)).toBeVisible()
    await navigator.getByRole('button', { name: 'Home' }).click()
    await page
      .getByRole('alertdialog', { name: 'Home the machine?' })
      .getByRole('button', { name: 'Home' })
      .click()
    await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })

    // M6: feed +10 % and rapids 50 % in the navigator (DF1674), as GRBL reports them (Ov)
    const overrides = navigator.getByRole('region', { name: 'Overrides' })
    await overrides.getByRole('button', { name: /^Overrides/ }).click()
    const feed = overrides.getByRole('group', { name: 'Feed' })
    await feed.getByRole('button', { name: 'Increase feed override by 10 %' }).click()
    await expect(feed.getByText('110 %')).toBeVisible()
    // DF85: the slider, 1 % per arrow key, read back from the controller
    const feedSlider = feed.getByRole('slider', { name: 'Feed override' })
    await feedSlider.focus()
    await feedSlider.press('ArrowRight')
    await feedSlider.press('ArrowRight')
    await expect(feedSlider).toHaveAttribute('aria-valuenow', '112')
    await expect(feed.getByText('112 %')).toBeVisible()
    // DF228 RL4: how long it lasts is the group's (i)
    await expect(overrides.getByRole('button', { name: 'About Overrides' })).toBeVisible()
    await overrides.getByRole('radio', { name: '50 %' }).click()
    await expect(overrides.getByRole('radio', { name: '50 %' })).toBeChecked()
    await overrides.scrollIntoViewIfNeeded()
    await render(page, 'm6-overrides')
    await feed.getByRole('button', { name: 'Reset feed override to 100 %' }).click()
    await overrides.getByRole('radio', { name: '100 %' }).click()
    await expect(feed.getByText('100 %', { exact: true }).first()).toBeVisible()

    // hardening DF244: Probe Z does not wait for the session probe check (no probe input group on
    // the Probing tab); "Probe Z?" below asks for the touch
    const probeZ = dock.getByRole('button', { name: 'Probe Z' })
    await expect(probeZ).toBeEnabled()
    await expect(dock.getByRole('group', { name: 'Probe input' })).toHaveCount(0)

    // M4 with DF170: the plate is 59 mm below the tool (the top of Z, where a tool change waits):
    // the seek goes down to it, backs off and probes again slowly
    await expect(dock.getByText(/Touch plate 10\.000 mm/)).toBeVisible()
    await probeZ.click()
    const confirm = page.getByRole('alertdialog', { name: 'Probe Z?' })
    await expect(confirm.getByText(/Plate thickness: 10\.000 mm/)).toBeVisible()
    await expect(confirm.getByText(/backs off and touches it again slowly/)).toBeVisible()
    // DF168: Probe waits for a touch since the dialog opened: onto the plate and back (the dialog
    // is modal, so through the bridge as the jog buttons would)
    const touchInDialog = async (from: number) => {
      await expect(confirm.getByRole('button', { name: 'Probe', exact: true })).toBeDisabled()
      await bridgeCall(page, 'run.machine.jog', { by: [0, 0, -61 - from], feed: 1000 })
      await expect(
        confirm.getByText('Touching: now let go and put the plate under the bit.'),
      ).toBeVisible({ timeout: 15_000 })
      await bridgeCall(page, 'run.machine.jog', { by: [0, 0, 61 + from], feed: 1000 })
      await expect(confirm.getByText('Touch seen: the probe works.')).toBeVisible({
        timeout: 15_000,
      })
      // the Position table is behind the modal dialog: the status says where Z is, and Idle: the
      // last report of a jog can carry its end position while it still reads Jog, and a Probe
      // clicked then did not move on CI (run 48561922098; DF437)
      await expect
        .poll(async () => {
          const s = await bridgeCall<{ state: string; mpos: number[] }>(page, 'run.status.get')
          return s.state === 'Idle' && Math.abs(s.mpos[2]! - from) < 0.001
        })
        .toBe(true)
    }
    await touchInDialog(-1)
    await render(page, 'm4-probe-confirm')
    await confirm.getByRole('button', { name: 'Probe', exact: true }).click()
    // contact at MPos Z −60: Z0 is 10 mm (the plate) below, retracted 2 mm above the contact
    await expect(cell('Machine position Z')).toHaveText('-58.000', { timeout: 60_000 })
    await expect(cell('Work position Z')).toHaveText(/^12\.000/)
    await expect(inspector.getByText(/G54 .* · -70\.000 mm/)).toBeVisible()

    // a probe that misses stops at its bound (ALARM:5): here a bed known 5 mm above the plate's
    // top (the floor, RV11), so the seek ends 1 mm above it, at MPos Z −54, as without a plate
    await bridgeCall(page, 'run.machine.floor', { floor: { plane: -55 } })
    await navigator.getByRole('radio', { name: '10 mm' }).click()
    for (let z = -48; z <= -28; z += 10) {
      await navigator.getByRole('button', { name: 'Jog Z+' }).click()
      await expect(cell('Machine position Z')).toHaveText(`${z}.000`)
    }
    await dock.getByRole('button', { name: 'Probe Z' }).click()
    await touchInDialog(-28)
    await confirm.getByRole('button', { name: 'Probe', exact: true }).click()
    const alarm = navigator.getByRole('region', { name: 'Alarm' })
    await expect(alarm.getByRole('heading', { name: 'Alarm 5: probe fail' })).toBeVisible({
      timeout: 30_000,
    })
    // DF228 RL4: the next steps are the headline's (i)
    await expect(alarm.getByTestId('alarm-info')).toHaveAccessibleDescription(
      /Unlock and probe again\./,
    )
    await alarm.scrollIntoViewIfNeeded()
    await render(page, 'm4-probe-alarm')
    // still homed: a probe miss does not lose the position
    await expect(navigator.getByText('Homed', { exact: true })).toBeVisible()

    // DF173 G9: Unlock is not confirmed
    await navigator.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(alarm).toBeHidden()
    await expect(machine.getByText('Idle')).toBeVisible()
    await expect(cell('Machine position Z')).toHaveText('-54.000')
    await bridgeCall(page, 'run.machine.floor', {})

    // DF1674: folded while connected
    await navigator.getByRole('button', { name: 'Connection', exact: true }).click()
    await navigator.getByRole('button', { name: 'Disconnect' }).click()
    await expect(navigator.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled()
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

// Hardening DF231: a serial connect keeps the controller's $$ on the library machine; the Library
// window's Controller tab shows it after disconnecting (offline). With DFYOM_RENDERS=1 it renders
// df231-controller-{empty,settings}-{light,dark}.png at 1280 × 800.
test('DF231: the $$ read on a serial connect is kept and shown in the Library offline @run @library', async () => {
  test.setTimeout(90_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_LOOPBACK_SERIAL']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const machine = await bridgeCall<{ id: string }>(page, 'library.machine.add', {
      values: MACHINE,
    })
    const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
      values: {
        name: 'Block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: '6061-T6', class: 'aluminum' },
      },
    })
    await bridgeCall(page, 'project.create', { name: 'Serial', unitSystem: 'mm' })
    await bridgeCall(page, 'design.part.add', { name: 'Part', stockLibraryItemId: stock.id })
    await expect(page.getByRole('dialog', { name: 'Stock' })).toBeHidden()

    // the Library window first: nothing captured yet
    const opened = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    const lib = await opened
    await lib.waitForLoadState('domcontentloaded')
    if (RENDERS) await lib.setViewportSize({ width: 1280, height: 800 })
    await lib.getByRole('tab', { name: 'Machines' }).click()
    await lib
      .getByRole('grid', { name: 'Machines' })
      .getByRole('row', { name: /Router/ })
      .click()
    const editor = lib.getByRole('region', { name: 'Item editor' })
    await editor.getByRole('tab', { name: 'Controller' }).click()
    await expect(editor.getByText('Not captured')).toBeVisible()
    await render(lib, 'df231-controller-empty')

    // connect over the loopback port: the library machine keeps the $$
    await page.getByRole('radio', { name: 'Run' }).click()
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Machine' }).getByText(CHIP)).toBeVisible()
    // DF1674: folded while connected
    await navigator.getByRole('button', { name: 'Connection', exact: true }).click()
    await navigator.getByRole('button', { name: 'Disconnect' }).click()
    await expect(navigator.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled()
    const stored = await bridgeCall<{ controllerSettings?: { source: string; port: string } }>(
      page,
      'library.machine.get',
      { id: machine.id },
    )
    expect(stored.controllerSettings).toMatchObject({ source: 'connect', port: PORT })

    // offline: the Library shows the kept $$, the rows that differ from the machine marked
    const table = editor.getByRole('table', { name: 'Controller settings' })
    await expect(table).toBeVisible()
    await expect(editor.getByText(new RegExp(`^Read .* · ${PORT}$`))).toBeVisible()
    await expect(editor.getByText(/^Grbl 1\.1/)).toBeVisible()
    const differs = table.getByRole('row', { name: /\$110/ })
    await expect(differs).toHaveAttribute('data-differs', '')
    await expect(differs.getByRole('button', { name: 'Copy $110=5000' })).toBeVisible()
    // the capture shows the marked rows ($110…, the emulator's defaults)
    await table.getByRole('row', { name: /\$100/ }).scrollIntoViewIfNeeded()
    await render(lib, 'df231-controller-settings')
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('DF363: the port and baud a library machine was last connected on are chosen again after a relaunch @run', async () => {
  test.setTimeout(90_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const launch = async () => {
    process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
    return launchApp(dataDir).finally(() => {
      delete process.env['DFYOM_LOOPBACK_SERIAL']
    })
  }
  /** Run without a project (DF80): manual control of the library machine. */
  const openRun = async (app: ElectronApplication) => {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByRole('radio', { name: 'Run' }).click()
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await expect(navigator.getByRole('combobox', { name: 'Serial port' })).toHaveText(
      `${PORT} · Arduino (www.arduino.cc)`,
    )
    return { page, navigator }
  }
  try {
    const first = await launch()
    try {
      const page = await first.app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await bridgeCall(page, 'library.machine.add', { values: MACHINE })
      const { navigator } = await openRun(first.app)
      await expect(navigator.getByRole('combobox', { name: 'Baud' })).toHaveText('115200')
      await navigator.getByRole('combobox', { name: 'Baud' }).click()
      await page.getByRole('option', { name: '57600' }).click()
      await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
      await expect(page.getByRole('group', { name: 'Machine' }).getByText(CHIP)).toBeVisible()
      // DF1674: folded while connected
      await navigator.getByRole('button', { name: 'Connection', exact: true }).click()
      await navigator.getByRole('button', { name: 'Disconnect' }).click()
      await expect(navigator.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled()
      expect(first.rendererErrors).toEqual([])
    } finally {
      await closeApp(first.app)
    }
    const second = await launch()
    try {
      const { navigator } = await openRun(second.app)
      await expect(navigator.getByRole('combobox', { name: 'Baud' })).toHaveText('57600')
      expect(second.rendererErrors).toEqual([])
    } finally {
      await closeApp(second.app)
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
