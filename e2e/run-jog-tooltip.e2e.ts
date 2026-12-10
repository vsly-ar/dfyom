// A control's tooltip never takes a click (hardening DF230, user report 2026-12-06: "tooltip for
// +Y shows above the -Y button so it will be clicked instead of the -Y"): on the virtual machine,
// hover Jog Y+ until its tooltip shows, move down to Jog Y− and click it: the Y− step is sent. The
// tooltip takes no pointer events and is gone once the pointer leaves Y+. Windows stay hidden.
// Doc: docs/conventions/ui.md#radix-wrapping-pattern
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

async function call(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

test('DF230: Y+ tooltip does not take the click meant for Y− @run', async ({ dfyom }) => {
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

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const cell = (name: string) =>
    inspector.getByRole('table', { name: 'Position' }).getByRole('cell', { name })

  await navigator.getByRole('button', { name: 'Go to Run' }).click()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await navigator.getByRole('radio', { name: '1 mm', exact: true }).click()
  await expect(cell('Machine position Y')).toHaveText('-1.000')

  const plus = navigator.getByRole('button', { name: 'Jog Y+' })
  const minus = navigator.getByRole('button', { name: 'Jog Y−' })
  await plus.hover()
  const tip = page.locator('[data-control][data-state][data-side]', { hasText: 'Jog Y+' })
  await expect(tip).toBeVisible()
  await expect(tip).toHaveCSS('pointer-events', 'none')
  // it opens away from the pad, not over Y−
  await expect(tip).toHaveAttribute('data-side', 'top')

  // move down through the gap onto Y− and click it
  const box = await minus.boundingBox()
  if (box === null) throw new Error('no Jog Y− box')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
  // Y+'s tooltip is gone (Y−'s own may open, below Y−)
  await expect(tip).toHaveCount(0)
  await page.mouse.down()
  await page.mouse.up()
  await expect(cell('Machine position Y')).toHaveText('-2.000')
  await expect(machine.getByText('Idle')).toBeVisible()
})
