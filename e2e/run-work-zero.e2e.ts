// Hardening DF167 on the virtual machine: the work zero across sessions. A work zero set in one
// connection is still in the controller after Disconnect and Connect (GRBL keeps G54 in its
// EEPROM; the virtual machine does too); before homing the navigator shows it "valid after
// homing", homing keeps it, and "Go to work zero" brings the spindle back over it (the safe height
// first). Windows stay hidden (fixture).
// Docs: docs/modes/run.md#work-zero-across-sessions-df167, docs/modes/run-goto.md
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

type Status = { mpos: number[]; workZero: number[]; state: string; homed: boolean }
async function status(page: Page): Promise<Status> {
  const r = await call(page, 'run.status.get')
  return (r as Extract<CallReply, { ok: true }>).value as Status
}

const FIXTURE = resolve(__dirname, '../src/core/run/__fixtures__/fusion-grbl.nc')

test('the work zero survives a reconnect, shows before homing, and Go to work zero returns to it (DF167) @run', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const added = await call(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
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
  const machine = page.getByRole('group', { name: 'Machine' })
  const connect = async () => {
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(machine.getByText(/^Simulation/)).toBeVisible()
  }
  const home = async () => {
    await navigator.getByRole('button', { name: 'Home' }).click()
    await expect(navigator.getByText('Homed', { exact: true })).toBeVisible({ timeout: 60_000 })
    await expect(machine.getByText('Idle')).toBeVisible()
  }

  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await connect()
  await home()
  // the stock's zero corner: jog there and set the work zero
  expect((await call(page, 'run.machine.jog', { by: [-120, -80, -40], feed: 5000 })).ok).toBe(true)
  await expect.poll(async () => (await status(page)).mpos).toEqual([-121, -81, -41])
  await expect(machine.getByText('Idle')).toBeVisible()
  const set = await call(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })
  expect(set.ok, JSON.stringify(set)).toBe(true)
  // the session ends with the spindle somewhere else
  expect((await call(page, 'run.machine.jog', { by: [-50, -30, 20], feed: 5000 })).ok).toBe(true)
  await expect.poll(async () => (await status(page)).mpos).toEqual([-171, -111, -21])
  await expect(machine.getByText('Idle')).toBeVisible()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()

  // next session: the controller still has it; DFYOM shows it before homing and never writes it
  await connect()
  // DF228 RL4: the homing header's chip (the reason chip says it too) and the stored zero's row
  await expect(navigator.getByText('Not homed', { exact: true }).first()).toBeVisible()
  const stored = navigator.locator('[data-stored-work-zero]')
  await expect(stored).toContainText('Stored zero')
  await expect(stored).toContainText('X -121.000 Y -81.000 Z -41.000 mm')
  await expect(stored).toContainText('After homing')
  await home()
  expect((await status(page)).workZero).toEqual([-121, -81, -41])
  // Go to work zero: up to the safe height, then over X 0 Y 0; never down to the zero
  await navigator.getByRole('button', { name: 'Go to work zero', exact: true }).click()
  await expect
    .poll(async () => (await status(page)).mpos.slice(0, 2), { timeout: 30_000 })
    .toEqual([-121, -81])
  await expect(page.getByRole('dialog', { name: 'Go to' })).toBeHidden()
  const at = await status(page)
  expect(at.mpos[2]).toBeGreaterThan(-41)
  expect(at.workZero).toEqual([-121, -81, -41])
})
