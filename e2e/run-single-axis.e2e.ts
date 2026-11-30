// Single-axis homing in the real app (hardening DF173 G6) on the virtual machine (the GRBL
// emulator, no hardware) built as the developer's controller with the test seam
// DFYOM_TEST_VIRTUAL_BUILD=VMZHL,35,254: it boots unlocked (L), the navigator offers Home X, Y, Z
// (H), each homes one axis ($HX …) and the machine counts as homed once all three are.
// Windows stay hidden (fixture).
// Docs: docs/modes/run-machine.md#homing-one-axis-df173-g6, docs/architecture/grbl.md#build-options-df174
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, launchApp, test } from './app.fixture'

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

test('single-axis homing (DF173 G6): Home X, Y, Z one at a time, homed once all three are', async () => {
  test.setTimeout(120_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  process.env['DFYOM_TEST_VIRTUAL_BUILD'] = 'VMZHL,35,254'
  const { app, rendererErrors } = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_TEST_VIRTUAL_BUILD']
  })
  try {
    const page = await app.firstWindow()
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
    const machine = page.getByRole('group', { name: 'Machine', includeHidden: true })
    await navigator.getByRole('button', { name: 'Go to Run' }).click()
    await navigator.getByRole('radio', { name: 'Virtual machine' }).click()
    await navigator.getByRole('combobox', { name: 'Time scale' }).click()
    await page.getByRole('option', { name: 'Max' }).click()
    await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
    // L: unlocked at power-up, still not homed
    await expect(machine.getByText('Idle')).toBeVisible()
    await expect(navigator.getByText('Not homed', { exact: true })).toBeVisible()

    const axes = navigator.getByRole('group', { name: 'Home one axis' })
    await axes.getByRole('button', { name: 'Home Z' }).click()
    await expect(axes.getByText('Homed: Z')).toBeVisible({ timeout: 30_000 })
    await axes.getByRole('button', { name: 'Home X' }).click()
    await expect(axes.getByText('Homed: X, Z')).toBeVisible({ timeout: 30_000 })
    await expect(navigator.getByText('Not homed', { exact: true })).toBeVisible()
    await axes.getByRole('button', { name: 'Home Y' }).click()
    await expect(navigator.getByText('Homed', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(axes.getByText(/^Homed: /)).toHaveCount(0)
    expect(rendererErrors).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
