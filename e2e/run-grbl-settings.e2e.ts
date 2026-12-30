// Hardening DF233: GRBL settings written from Run › Machine settings in the real app, over the
// loopback serial port (DFYOM_LOOPBACK_SERIAL=1: a GRBL emulator behind a serial-like stream, no
// hardware): edit $110, the pending list, the confirmation (old → new), the write and its read-back,
// the backup kept on the library machine, the prompt to update the library machine, then Restore…
// of that backup. Windows stay hidden (fixture). With DFYOM_SHOTS=<dir>: df233-{pending,confirm}-
// {light,dark}.png and hl2-run-controller-tip-{light,dark}.png (a row's (i) open, DF229 HL2) there
// at 1280×800. Doc: docs/modes/run-grbl-settings.md
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']
const PORT = '/dev/cu.usbmodem1101'
/** DF360: the toolbar chip names the port's short name. */
const CHIP = 'Serial · usbmodem1101'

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

async function capture(page: Page, name: string, prefix = 'df233'): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${prefix}-${name}-${theme}.png` })
  }
  await page.evaluate(() => {
    ;(
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document.documentElement.setAttribute('data-theme', 'light')
  })
}

type Machine = {
  maxFeedRate: { x: { source: string } }
  controllerSettings?: { source: string; settings: Record<string, number> }
  controllerSettingsBackups?: { reason: string; port?: string; settings: Record<string, number> }[]
}

test('DF233: edit $110, write and read back over serial, the backup, Restore… @run @library', async () => {
  test.setTimeout(180_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_LOOPBACK_SERIAL']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    const { id } = await bridgeCall<{ id: string }>(page, 'library.machine.add', {
      values: MACHINE,
    })
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await navigator.getByRole('button', { name: 'Go to Run' }).click()
    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Machine' }).getByText(CHIP)).toBeVisible()

    const dock = page.getByRole('region', { name: 'Dock' })
    await dock.getByRole('tab', { name: 'Machine settings' }).click()
    const panel = dock.getByRole('tabpanel', { name: 'Machine settings' })
    const table = panel.getByRole('table', { name: 'Controller settings' })
    const x = table.getByRole('textbox', { name: '$110 X max rate' })
    await expect(x).toBeVisible()
    const before = await x.inputValue()
    const original = Number(before)

    // an edit: the row pending, the list, Write with its count
    await x.fill('4321')
    await expect(panel.getByText('1 pending')).toBeVisible()
    await expect(panel.getByRole('list', { name: 'Pending changes' })).toContainText(
      `$110 X max rate ${before} → 4321 mm/min`,
    )
    await expect(table.getByRole('row', { name: /\$110/ })).toHaveAttribute('data-pending', '')
    // DF229 HL2: each setting's name with an (i), no description sentence on screen
    const info110 = table.getByRole('button', { name: 'About $110 X max rate' })
    await expect(info110).toBeVisible()
    await expect(table.locator('[data-setting-description]')).toHaveCount(0)
    if (SHOTS !== undefined) {
      // the dock maximised, the tab from the controller settings' title (the bar, the pending list)
      const maximise = dock.getByRole('button', { name: 'Maximise dock' })
      await maximise.click()
      // a second change in view at the top of the table (removed again from the list after)
      await table.getByRole('textbox', { name: '$11 Junction deviation' }).fill('0.02')
      await expect(panel.getByText('2 pending')).toBeVisible()
      await panel.locator('[data-settings-write]').evaluate((bar) => {
        type Box = {
          scrollTop: number
          parentElement: Box | null
          closest(s: string): Box | null
          getBoundingClientRect(): { top: number }
        }
        const b = bar as unknown as Box
        const tab = b.closest('[data-run-tab]')
        if (tab === null) return
        tab.scrollTop += b.getBoundingClientRect().top - tab.getBoundingClientRect().top - 40
        for (let e = tab.parentElement; e !== null; e = e.parentElement) e.scrollTop = 0
      })
      await capture(page, 'pending')
      // HL2: the row's (i) open over the pending (info) and differing (warning) rows
      await info110.hover()
      await expect(page.getByRole('tooltip')).toContainText('GRBL')
      await capture(page, 'run-controller-tip', 'hl2')
      await page.mouse.move(0, 0)
      await panel.getByRole('button', { name: 'Remove the change of $11', exact: true }).click()
      await expect(panel.getByText('1 pending')).toBeVisible()
      await maximise.click()
    }

    // the confirmation: old → new and the backup; Write
    await panel.getByRole('button', { name: 'Write 1 setting' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Write 1 setting to the controller?' })
    await expect(confirm).toContainText(`$110 X max rate ${before} → 4321 mm/min`)
    await expect(confirm).toContainText('backup on Router')
    await capture(page, 'confirm')
    await confirm.getByRole('button', { name: 'Write 1 setting' }).click()
    await expect(panel.getByText('1 written')).toBeVisible()
    await expect(table.locator('[data-setting-result="written"]')).toHaveCount(1)
    // read back: the controller has it; the library machine kept the earlier $$ as a backup
    await expect(x).toHaveValue('4321')
    const check = await bridgeCall<{ settings: Record<string, number> }>(
      page,
      'run.settings.check',
      {},
    )
    expect(check.settings['110']).toBe(4321)
    const m1 = await bridgeCall<Machine>(page, 'library.machine.get', { id })
    expect(m1.controllerSettingsBackups?.map((b) => [b.reason, b.port, b.settings['110']])).toEqual(
      [['edit', PORT, original]],
    )
    expect(m1.controllerSettings?.source).toBe('write')
    expect(m1.controllerSettings?.settings['110']).toBe(4321)

    // the library machine's max feed rate differs now: Update copies it (a prompt, not automatic)
    const differs = panel.locator('[data-library-differs]')
    await expect(differs).toContainText('Max rate X ($110): 5000 mm/min → 4321 mm/min')
    await differs.getByRole('button', { name: 'Update library machine' }).click()
    await expect(differs).toHaveCount(0)
    const m2 = await bridgeCall<Machine>(page, 'library.machine.get', { id })
    expect(m2.maxFeedRate.x.source).toBe('4321')

    // Restore…: the backup's $110 becomes pending; written the same way
    await panel.getByRole('button', { name: 'Restore…' }).click()
    const restore = page.getByRole('dialog', { name: 'Restore settings' })
    await expect(restore.getByRole('radio')).toHaveCount(1)
    await expect(restore).toContainText('before an edit · 1 differ')
    await restore.getByRole('button', { name: 'Use this backup' }).click()
    await expect(restore).toBeHidden()
    await expect(x).toHaveValue(String(original))
    await panel.getByRole('button', { name: 'Write 1 setting' }).click()
    const again = page.getByRole('alertdialog', { name: 'Write 1 setting to the controller?' })
    await expect(again).toContainText(`4321 → ${before}`)
    await again.getByRole('button', { name: 'Write 1 setting' }).click()
    await expect(panel.getByText('1 written')).toBeVisible()
    const back = await bridgeCall<{ settings: Record<string, number> }>(
      page,
      'run.settings.check',
      {},
    )
    expect(back.settings['110']).toBe(original)
    const m3 = await bridgeCall<Machine>(page, 'library.machine.get', { id })
    expect(m3.controllerSettingsBackups?.map((b) => [b.reason, b.settings['110']])).toEqual([
      ['restore', 4321],
      ['edit', original],
    ])

    // DF1481: the connection's notice writes the library's value the same way: the tab, the
    // confirmation, the read-back; then nothing differs
    await dock.getByRole('tab', { name: 'Probing' }).click()
    const connection = navigator.locator('[data-library-differs]')
    await expect(connection).toContainText(`Max rate X ($110): 4321 mm/min → ${before} mm/min`)
    const toController = connection.getByRole('button', { name: 'Write to controller…' })
    // in Alarm until homed
    await expect(toController).toBeDisabled()
    await capture(page, 'library-differs', 'df1481')
    await navigator.getByRole('button', { name: 'Home', exact: true }).click()
    await page
      .getByRole('alertdialog', { name: 'Home the machine?' })
      .getByRole('button', { name: 'Home' })
      .click()
    await expect(toController).toBeEnabled({ timeout: 60_000 })
    await toController.click()
    const library = page.getByRole('alertdialog', { name: 'Write 6 settings to the controller?' })
    await expect(library).toContainText(`$110 X max rate ${before} → 4321 mm/min`)
    await expect(library).toContainText('backup on Router')
    await capture(page, 'confirm', 'df1481')
    await library.getByRole('button', { name: 'Write 6 settings' }).click()
    await expect(panel.getByText('6 written')).toBeVisible()
    await expect(connection).toHaveCount(0)
    await expect(x).toHaveValue('4321')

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

test('DF234: laser mode on the controller is named and refused, until $32=0 is written @run', async () => {
  test.setTimeout(180_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_LOOPBACK_SERIAL'] = '1'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_LOOPBACK_SERIAL']
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1280, height: 800 })
    const { id } = await bridgeCall<{ id: string }>(page, 'library.machine.add', {
      values: MACHINE,
    })
    const navigator = page.getByRole('navigation', { name: 'Navigator' })
    await navigator.getByRole('button', { name: 'Go to Run' }).click()
    await navigator.getByRole('radio', { name: 'Serial port' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByRole('group', { name: 'Machine' }).getByText(CHIP)).toBeVisible()
    const laser = navigator.getByRole('alert').filter({ hasText: 'Laser mode on ($32=1)' })
    await expect(laser).toHaveCount(0)

    const dock = page.getByRole('region', { name: 'Dock' })
    await dock.getByRole('tab', { name: 'Machine settings' }).click()
    const panel = dock.getByRole('tabpanel', { name: 'Machine settings' })
    const field = panel.getByRole('textbox', { name: /^\$32 / })
    const write = async (value: string) => {
      await field.fill(value)
      await panel.getByRole('button', { name: 'Write 1 setting' }).click()
      await page
        .getByRole('alertdialog', { name: 'Write 1 setting to the controller?' })
        .getByRole('button', { name: 'Write 1 setting' })
        .click()
      await expect(field).toHaveValue(value)
      await expect(panel.locator('[data-setting-result="written"]')).toHaveCount(1)
    }
    type Check = { settingsCheck: { mode: string; matches: boolean } }
    const check = async () =>
      (await bridgeCall<Check>(page, 'run.settings.check', { machineId: id })).settingsCheck
    await write('1')
    await expect(laser).toBeVisible()
    expect(await check()).toMatchObject({ mode: 'laser', matches: false })
    await expect(panel.getByRole('row', { name: /^\$32 / })).toHaveAttribute('data-differs', '')
    await capture(page, 'settings-check', 'df234')
    await write('0')
    await expect(laser).toHaveCount(0)
    expect(await check()).toMatchObject({ mode: 'spindle' })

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
