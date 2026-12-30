// DF234 LZ3: a run that changes from the spindle to the laser and back, in the real app over the
// loopback serial port (DFYOM_LOOPBACK_SERIAL=1: a GRBL emulator behind a serial-like stream, no
// hardware). The head-change dialog waits for its tick both ways; $32/$30/$31 are the laser's
// between the two and the spindle's after; the laser starts by its own click (LZ4); Stop in a laser stretch restores them; laser mode found
// on the controller is switched off with Switch to spindle mode. Windows stay hidden (fixture).
// With DFYOM_SHOTS=<dir>: lz3-{preflight,to-laser,to-spindle,laser-mode}-{light,dark}.png there at
// 1280×800. Doc: docs/modes/run-laser.md#testing
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']
type Dfyom = { dfyom: PreloadApi }

const MACHINE = {
  name: 'Router',
  controller: 'grbl',
  travel: { x: '200', y: '200', z: '200' },
  maxFeedRate: { x: '500', y: '500', z: '500' },
  spindle: { control: 'gcode', minSpeed: '6000', maxSpeed: '24000' },
  programUnits: 'mm',
  toolChanger: 'none',
  homingCorner: 'backRight',
  pullOff: '1',
  softLimits: true,
  laser: { name: 'IR 2 W', power: '2 W', wavelength: '1064' },
}

/** Mill, mark, mill; the laser stretch long enough (about 10 s) to be stopped in. */
const PROGRAM = [
  'G21 G90 G94',
  'G0 X0 Y0 Z5',
  'M3 S12000',
  'G1 Z-1 F300',
  'G1 X10 F500',
  'G0 Z5',
  'M5',
  '(DFYOM HEAD CHANGE 1: laser IR 2 W)',
  'M4 S0',
  'G0 X0 Y5',
  'G1 X40 F240 S300',
  'G0 Y8',
  'M5 S0',
  '(DFYOM HEAD CHANGE 2: spindle)',
  'M3 S12000',
  'G0 X0 Y0',
  'G1 Z-1 F300',
  'G1 X10 F500',
  'G0 Z5',
  'M5',
  'M30',
]

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(([n, a]) => (globalThis as unknown as Dfyom).dfyom.call(n, a), [
    name,
    args,
  ] as const)
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

type Root = { document: { documentElement: { setAttribute(n: string, v: string): void } } }

async function capture(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const theme = (t: string) =>
    page.evaluate(
      (v) => (globalThis as unknown as Root).document.documentElement.setAttribute('data-theme', v),
      t,
    )
  for (const t of ['dark', 'light']) {
    await theme(t)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/lz3-${name}-${t}.png` })
  }
}

const SPINDLE = { '30': 24000, '31': 6000, '32': 0 }
const LASER = { '30': 1000, '31': 0, '32': 1 }

test('DF234 LZ3: a run switches to the laser and back with its checklist; Stop restores; laser mode is switched off @run', async () => {
  test.setTimeout(240_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  const file = join(dataDir, 'marks.nc')
  await writeFile(file, PROGRAM.join('\n'))
  process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_LOOPBACK_SERIAL']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    const { id: machineId } = await call<{ id: string }>(page, 'library.machine.add', {
      values: MACHINE,
    })
    await page.evaluate((p) => (globalThis as unknown as Dfyom).dfyom.run.openFile(p), file)
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    const inspector = page.getByRole('complementary', { name: 'Inspector' })
    if (!(await inspector.isVisible()))
      await page.getByRole('button', { name: 'Inspector' }).click()
    await expect(inspector.getByText('File marks.nc')).toBeVisible()

    const machine = page.getByRole('group', { name: 'Machine' })
    const controller = async () => {
      const r = await call<{ settings: Record<string, number> }>(page, 'run.settings.check')
      return Object.fromEntries(['30', '31', '32'].map((k) => [k, r.settings[k]]))
    }
    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText('Serial · usbmodem1101')).toBeVisible()
    // the machine is the emulator's defaults but for the spindle's range
    await call(page, 'run.settings.write', {
      changes: [
        { n: 30, value: SPINDLE[30] },
        { n: 31, value: SPINDLE[31] },
      ],
    })
    await call(page, 'run.machine.home')
    await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
    await call(page, 'run.machine.jog', { by: [-60, -20, -15], feed: 500 })
    const z = inspector
      .getByRole('table', { name: 'Position' })
      .getByRole('cell', { name: 'Machine position Z' })
    await expect(z).toHaveText('-16.000', { timeout: 60_000 })
    await expect(machine.getByText('Idle')).toBeVisible()
    await call(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })
    const before = await controller()
    expect(before).toEqual(SPINDLE)

    const start = async (shot?: string) => {
      await inspector.getByRole('button', { name: 'Start run' }).click()
      const preflight = page.getByRole('dialog', { name: 'Start run?' })
      await expect(preflight.getByText('Laser power off')).toBeVisible()
      // DF234 LZ4: the safety list, asked at every run
      const go = preflight.getByRole('button', { name: /^Start/ })
      const safety = preflight.getByRole('group', { name: 'Laser safety' })
      const ticks = safety.getByRole('checkbox')
      await expect(ticks).toHaveCount(2)
      await expect(go).toBeDisabled()
      if (shot !== undefined) await capture(page, shot)
      for (const t of await ticks.all()) await t.click()
      await expect(go).toBeEnabled()
      await go.click()
    }
    const toLaser = page.getByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    const toSpindle = page.getByRole('dialog', { name: 'Head change 2: spindle' })

    // to the laser: nothing is written before the tick and the button
    await start('preflight')
    await expect(toLaser).toBeVisible({ timeout: 60_000 })
    const laserOn = toLaser.getByRole('button', { name: 'Switch to laser' })
    const startLaser = toLaser.getByRole('button', { name: 'Start laser' })
    await expect(laserOn).toBeDisabled()
    expect(await controller()).toEqual(SPINDLE)
    await capture(page, 'to-laser')
    await toLaser.getByRole('checkbox', { name: 'Spindle power off' }).click()
    await laserOn.click()
    await startLaser.click()
    await expect(toLaser).toBeHidden()
    expect(await controller()).toEqual(LASER)

    // and back: the spindle's settings are there before the tick
    await expect(toSpindle.getByRole('checkbox', { name: 'Laser power off' })).toBeVisible({
      timeout: 60_000,
    })
    expect(await controller()).toEqual(SPINDLE)
    const goOn = toSpindle.getByRole('button', { name: 'Continue with spindle' })
    await expect(goOn).toBeDisabled()
    await capture(page, 'to-spindle')
    await toSpindle.getByRole('checkbox', { name: 'Laser power off' }).click()
    await goOn.click()
    await expect(page.getByText(/^Run complete: \d+ lines in/)).toBeVisible({ timeout: 60_000 })
    expect(await controller()).toEqual(SPINDLE)

    // Stop in the laser stretch: the spindle's settings are back
    await start()
    await toLaser.getByRole('checkbox', { name: 'Spindle power off' }).click({ timeout: 60_000 })
    await laserOn.click()
    await startLaser.click()
    await expect(toLaser).toBeHidden()
    expect(await controller()).toEqual(LASER)
    await machine.getByRole('button', { name: /^Stop/ }).click()
    await expect.poll(controller, { timeout: 60_000 }).toEqual(SPINDLE)
    const failure = page.getByRole('dialog').or(page.getByRole('alertdialog'))
    if (await failure.first().isVisible()) await page.keyboard.press('Escape')

    // laser mode found on the controller: named, and switched off when the user says so
    await expect(machine.getByText(/^(Idle|Alarm|Locked|Not homed)/).first()).toBeVisible()
    await call(page, 'run.settings.write', { changes: [{ n: 32, value: 1 }] })
    const notice = navigator.getByRole('alert').filter({ hasText: 'Laser mode on ($32=1)' })
    await expect(notice).toBeVisible()
    // DF782: the spindle's range left in the controller is not offered as the laser's (the query
    // behind "Library machine differs")
    const diff = await call<{ changes: { field: string }[] }>(
      page,
      'library.machine.settings.preview',
      { id: machineId, text: '$30=24000\n$31=6000\n$32=1' },
    )
    expect(diff.changes).toEqual([])
    await capture(page, 'laser-mode')
    await expect(navigator.getByText(/Laser m(ax|in) S/)).toHaveCount(0)
    await notice.getByRole('button', { name: 'Switch to spindle mode' }).click()
    const ask = page.getByRole('alertdialog', { name: 'Switch to spindle mode?' })
    await expect(ask).toContainText('$32=0')
    await ask.getByRole('button', { name: 'Switch to spindle mode' }).click()
    await expect(notice).toHaveCount(0)
    expect(await controller()).toEqual(SPINDLE)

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
