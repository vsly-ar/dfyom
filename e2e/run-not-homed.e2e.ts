// Hardening DF238 (user report 0.5.165: "about 5 Not homed badges in Run"): on the virtual machine
// with a plan, before homing, Run says "Not homed" once, in the Homing section's header; the other
// homing-gated places are disabled with their reason as description, or a neutral hint. Checked
// right after connecting (GRBL's start-up lock) and after Unlock. Windows stay hidden (fixture).
// With DFYOM_SHOTS=<dir>: df238-unhomed-{light,dark}.png at 1280 × 800.
// Doc: docs/modes/run.md#run-mode-presentation-df46
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

async function plan(page: Page): Promise<void> {
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      fluteLength: '20',
      diameter: '6',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '900',
          plungeRate: '300',
          stepdown: '1',
          stepover: '2.4',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '800', y: '600', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      probePlateThickness: '10',
      toolSetter: { x: '-700', y: '-20' },
    },
  })
  await call(page, 'project.create', { name: 'Not homed once', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '40',
      width: '24',
      cornerRadius: '4',
    },
    depth: '3',
  })
  await call(page, 'project.apply', {})
  await call(page, 'plan.create', { partId, machineLibraryItemId: machine.id })
}

/** Every visible element whose text starts with "Not homed" (chips, labels, lines). */
async function notHomedTexts(page: Page): Promise<string[]> {
  return page
    .getByText(/^Not homed/)
    .filter({ visible: true })
    .allInnerTexts()
}

test('run: Not homed shows once, in the Homing section (DF238) @run', async ({ dfyom }) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await plan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText('Needs homing')).toBeVisible()

  const homing = navigator.locator('[data-run-homing]')
  await expect(homing.getByText('Not homed', { exact: true })).toBeVisible()
  await shoot(page, 'df238-unhomed')
  await expect.poll(() => notHomedTexts(page)).toEqual(['Not homed'])

  // after Unlock: idle, still not homed; still once
  await navigator.getByRole('button', { name: 'Unlock' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await expect(homing.getByText('Not homed', { exact: true })).toBeVisible()
  await expect.poll(() => notHomedTexts(page)).toEqual(['Not homed'])
  await shoot(page, 'df238-unlocked')

  // homed: none
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(homing.getByText('Homed', { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => notHomedTexts(page)).toEqual([])
})
