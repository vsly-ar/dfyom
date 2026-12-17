// Help tips in Plan (DF229 HL5, docs/plans/proposal-help-tips.md#4-slices): a pass field's (i) in
// the Plan dock has a compact help tip whose More › opens the Help window on its article, and the
// Feeds tab's spindle speed and chip load read-out have theirs. Windows stay hidden (fixture).
// With DFYOM_HL5_SHOTS=<dir>: hl5-pass-field-tip and hl5-feeds-chip-load-tip, light and dark,
// 1280 × 800.
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

const SHOTS = process.env['DFYOM_HL5_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Shoots the window in light and dark with whatever is open (captures only). */
async function shoot(page: Page, name: string, reopen: () => Promise<void>): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await reopen()
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

/** A block with a pocket, a flat end mill with an aluminium preset, a machine and the plan. */
async function pocketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '60',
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
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Help', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Bracket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '4',
  })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

test('HL5: a pass field (i) More › opens its article; the Feeds tab has its tips @plan @shell', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()
  const dock = page.getByRole('region', { name: 'Dock' })
  // the open tooltip (a closed one may linger in a hidden dock tab)
  const tip = page.locator('[role=tooltip][data-state$="open"]')

  // the Feeds tab: the spindle speed's tip names its typical values; the chip load has its own
  await dock.getByRole('tab', { name: planDockTab('Feeds') }).click()
  const rpm = dock.getByLabel('Spindle speed', { exact: true }).first()
  const rpmField = rpm.locator('xpath=ancestor::*[@data-help-article][1]')
  await expect(rpmField).toHaveAttribute('data-help-article', 'feeds-and-speeds#spindle-speed')
  const chip = dock.getByRole('button', { name: 'About chip load' }).first()
  await expect(chip).toHaveAccessibleDescription(/Feed per tooth/)
  const openChip = async () => {
    await page.mouse.move(640, 790)
    await chip.hover()
    await expect(tip).toBeVisible()
  }
  await openChip()
  await expect(tip).toContainText('Typical')
  await shoot(page, 'hl5-feeds-chip-load-tip', openChip)
  await page.mouse.move(640, 790)

  // the Walls pass's Finishing allowance: a compact tip; More › opens Help on its article
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await passes.getByRole('button', { name: /^Walls/ }).click()
  const walls = dock.getByRole('region', { name: 'Walls' })
  const allowance = walls.getByLabel('Finishing allowance', { exact: true })
  const field = allowance.locator('xpath=ancestor::*[@data-help-article][1]')
  await expect(field).toHaveAttribute('data-help-article', 'pass-strategy#finishing-allowance')
  const openTip = async () => {
    await page.mouse.move(640, 790)
    await field.getByTestId('field-info').first().hover()
    await expect(tip).toBeVisible()
  }
  await openTip()
  await expect(tip).toContainText('Typical')
  await shoot(page, 'hl5-pass-field-tip', openTip)
  const opened = dfyom.app.waitForEvent('window')
  await tip.getByRole('button', { name: 'More in Help' }).click()
  const help = await opened
  await help.waitForLoadState('domcontentloaded')
  await expect(help.getByRole('heading', { level: 1 })).toHaveText('Pass strategy')
})
