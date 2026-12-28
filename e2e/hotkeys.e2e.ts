// App hotkeys (hardening DF677) in the real app: the jog overlay over Design on the virtual
// machine (Ctrl/Cmd+J opens it with the focus, D jogs X+, Ctrl/Cmd+J closes it; Stop's key in
// Design), Ctrl/Cmd+G in Run and in Plan (DF1661), and Settings › Hotkeys (record a key, a refusal, Reset all). Windows stay hidden
// (fixture). With DFYOM_HK_SHOTS=<dir> each test writes one capture (light): hk-overlay.png,
// hk-settings.png.
// Docs: docs/conventions/ui.md#app-hotkeys-df677, #jog-overlay-df677, docs/plans/proposal-hotkeys.md
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_HK_SHOTS']
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('the jog overlay (DF677): Ctrl/Cmd+J over Design, D jogs X+, Ctrl/Cmd+J closes @run', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 800 })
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
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await expect(navigator.getByRole('combobox', { name: 'Machine' })).toHaveText('Router')
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()

  // DF1477, Run: the jog step's keys, and a key that only opens its dialog
  const notice = page.locator('[data-hotkey-notice]')
  const step = (name: string) => navigator.getByRole('radio', { name, exact: true })
  await page.keyboard.press('Alt+3')
  await expect(step('5 mm')).toBeChecked()
  await expect(notice).toContainText('5 mm')
  await shot(page, 'hk-step')
  await page.keyboard.press('Alt+2')
  await expect(step('1 mm')).toBeChecked()
  await page.keyboard.press('Alt+-')
  await expect(notice).toContainText('1900 mm/min')
  await page.keyboard.press('Alt+=')
  await expect(notice).toContainText('2000 mm/min')

  // DF1518: the custom step: no value yet opens the field; the held key types nothing
  const custom = navigator.getByRole('textbox', { name: 'Custom jog step (mm)' })
  await page.keyboard.down('Alt')
  await page.keyboard.down('9')
  await expect(custom).toBeFocused()
  await page.keyboard.down('9')
  await page.keyboard.up('Alt')
  await page.keyboard.down('9')
  await page.keyboard.up('9')
  await expect(custom).toHaveValue('')
  await page.keyboard.type('2.5')
  await page.keyboard.press('Enter')
  await expect(custom).not.toBeFocused()
  await expect(custom).toHaveValue('2.5')
  // held: the field opens with its text selected, so typing replaces it
  await page.keyboard.press('Alt+1')
  await page.keyboard.down('Alt')
  await page.keyboard.down('9')
  await expect(notice).toContainText('2.5 mm')
  await expect(custom).toBeFocused({ timeout: 5000 })
  await page.keyboard.down('9')
  await page.keyboard.up('9')
  await page.keyboard.up('Alt')
  await page.keyboard.type('3')
  await page.keyboard.press('Enter')
  await expect(custom).toHaveValue('3')
  await page.keyboard.press('Alt+2')

  // DF1518: the zeros. Alt+Shift+Z sets Z's, Ctrl/Cmd+Shift+Z goes to it; Alt+0 does nothing now
  const workZ = page.getByRole('cell', { name: 'Work position Z' })
  await page.keyboard.press('Alt+Shift+Z')
  await expect.poll(async () => parseFloat((await workZ.textContent()) ?? '')).toBeCloseTo(0, 3)
  await page.keyboard.press('Alt+0')
  await page.keyboard.press('Alt+h')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press(`${MOD}+Shift+Z`)
  const goTo = page.getByRole('dialog', { name: 'Go to' })
  await expect(goTo).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(goTo).toHaveCount(0)

  // DF1518: "Probe Z?" by either key; presses in a row probe nothing without a touch
  const probe = page.getByRole('alertdialog', { name: 'Probe Z?' })
  for (const key of ['Alt+p', `${MOD}+Shift+P`]) {
    await page.keyboard.press(key)
    await expect(probe).toBeVisible()
    await page.keyboard.press(`${MOD}+Shift+P`)
    await page.keyboard.press(`${MOD}+Shift+P`)
    await expect(probe).toBeVisible()
    await expect(probe.getByRole('button', { name: 'Probe', exact: true })).toBeDisabled()
    await expect(machine.getByText('Idle')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(probe).toHaveCount(0)
  }
  for (const [key, name] of [
    ['Alt+z', 'Set work position'],
    ['Alt+x', 'Set X/Y zero'],
  ] as const) {
    await page.keyboard.press(key)
    const dialog = page.getByRole('dialog', { name })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }

  // Design: its letters are its own until the overlay has the focus
  await page.getByRole('radio', { name: 'Design' }).click()
  await page.keyboard.press(`${MOD}+j`)
  const overlay = page.getByRole('dialog', { name: 'Jog' })
  await expect(overlay).toBeVisible()
  await expect(overlay).toBeFocused()
  const x = overlay.getByRole('cell', { name: 'Machine position X' })
  const before = parseFloat((await x.textContent()) ?? '')
  await overlay.getByRole('radio', { name: '1 mm', exact: true }).click()
  await overlay.focus()
  await page.keyboard.press('d')
  await expect
    .poll(async () => parseFloat((await x.textContent()) ?? ''))
    .toBeCloseTo(before + 1, 3)
  await expect(overlay.getByRole('button', { name: 'Go to work zero' })).toBeVisible()
  await expect(overlay.getByRole('button', { name: 'Probe Z' })).toBeVisible()
  await shot(page, 'hk-overlay')
  await page.keyboard.press(`${MOD}+j`)
  await expect(overlay).toHaveCount(0)
})

// docs/modes/run-goto.md#keyboard
test('Ctrl/Cmd+G (DF1661): Go to in Run, Generate toolpaths in Plan @run', async ({ dfyom }) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const add = async (name: string, args: object): Promise<Record<string, string>> => {
    const r = await call(page, name, args)
    expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
    return (r as unknown as { value: Record<string, string> }).value
  }
  const stock = await add('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await add('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '600',
          plungeRate: '150',
          stepdown: '0.5',
          stepover: '2.4',
        },
      ],
    },
  })
  const machine = await add('library.machine.add', {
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
  await add('project.create', { name: 'Keys', unitSystem: 'mm' })
  const { partId } = await add('design.part.add', { name: 'Keys', stockLibraryItemId: stock['id'] })
  await add('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '30',
      width: '20',
      cornerRadius: '4',
    },
    depth: '1',
  })
  await add('project.apply', {})
  await add('plan.create', { partId, machineLibraryItemId: machine['id'] })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const goTo = page.getByRole('dialog', { name: 'Go to' })
  const upToDate = navigator.getByText('All toolpaths up to date')

  // Run: nothing before the position is known; then the dialog, once, and nothing moves
  await page.keyboard.press(`${MOD}+3`)
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await page.keyboard.press(`${MOD}+g`)
  await expect(goTo).toHaveCount(0)
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(page.getByRole('group', { name: 'Machine' }).getByText('Idle')).toBeVisible()
  const x = page.getByRole('cell', { name: 'Machine position X', includeHidden: true })
  await expect(x).toHaveText('-1.000')
  await page.keyboard.press(`${MOD}+g`)
  await expect(goTo).toBeVisible()
  const field = goTo.getByRole('textbox', { name: 'X', exact: true })
  await expect(field).toBeFocused()
  await field.fill('-20')
  await page.keyboard.press(`${MOD}+g`)
  await expect(goTo).toHaveCount(1)
  await expect(field).toHaveValue('-20')
  await expect(x).toHaveText('-1.000')
  await goTo.getByRole('button', { name: 'Cancel' }).click()
  await expect(goTo).toHaveCount(0)

  // Plan: the toolpaths, as before
  await page.keyboard.press(`${MOD}+2`)
  await expect(navigator.getByRole('button', { name: 'Generate toolpaths' })).toBeEnabled()
  await expect(upToDate).toHaveCount(0)
  await page.keyboard.press(`${MOD}+g`)
  await expect(upToDate).toBeVisible({ timeout: 30_000 })
  await expect(goTo).toHaveCount(0)
})

test('Settings › Hotkeys (DF677): record a key, a refused key, Reset all @shell', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (SHOTS !== undefined) await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Hotkeys' }).click()
  const group = dialog.getByRole('region', { name: 'Hotkeys' })
  await group.getByRole('button', { name: 'Record a key for Home' }).click()
  await page.keyboard.press(`${MOD}+k`)
  await expect(group.locator('[data-hotkey-row="action-home"]')).toContainText(
    process.platform === 'darwin' ? '⌘K' : 'Ctrl+K',
  )
  await group.getByRole('button', { name: 'Reset all' }).click()
  await expect(group.locator('[data-hotkey-row="action-home"]')).toContainText(
    process.platform === 'darwin' ? '⇧⌘H' : 'Ctrl+Shift+H',
  )
  // a changed key and a refusal, for the capture (taken last: a hidden window paints no more after it)
  await group.getByRole('button', { name: 'Record a key for Home' }).click()
  await page.keyboard.press(`${MOD}+k`)
  await group.getByRole('button', { name: 'Record a key for Go to work zero' }).click()
  await page.keyboard.press('Alt+Shift+k')
  await expect(group.locator('[data-hotkey-row="action-goToZero"]')).toContainText(
    'Moves an axis: needs Ctrl/Cmd',
  )
  await shot(page, 'hk-settings')
})
