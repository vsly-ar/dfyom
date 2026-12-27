// DF1532 in the built app, hidden like every window: a round bar is offered once Experimental is
// on; a part framed in it is drawn round in Design, Plan and the simulation, warns where it lies
// outside the bar, and leaves no gCode. With DFYOM_BAR_SHOTS=<dir> it writes review captures.
// Doc: docs/architecture/library.md#shape-df1532
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openPartSetup, test } from './app.fixture'

const SHOTS = process.env['DFYOM_BAR_SHOTS']

async function reply(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

test('a round bar: Experimental, drawn and simulated round, no gCode @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1600, height: 900 })
  const shot = async (name: string): Promise<void> => {
    if (SHOTS === undefined) return
    await page.mouse.move(1, 1)
    await page.waitForTimeout(800)
    await page.screenshot({ path: resolve(SHOTS, `${name}.png`) })
  }
  const call = async <T>(name: string, args: object = {}): Promise<T> => {
    const r = await reply(page, name, args)
    expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
    return (r as Extract<CallReply, { ok: true }>).value as T
  }
  const values = {
    name: 'Bar 50',
    shape: 'roundBar',
    length: '100',
    diameter: '50',
    material: { name: '6061-T6', class: 'aluminum' },
  }

  // ── off: no bar is made; the switch in Settings › General turns it on ───────────────────────
  expect(await reply(page, 'library.stock.add', { values })).toMatchObject({ ok: false })
  await page.keyboard.press('ControlOrMeta+,')
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const experimental = settings.getByRole('switch', { name: 'Experimental' })
  await experimental.scrollIntoViewIfNeeded()
  await expect(experimental).not.toBeChecked()
  await experimental.click()
  await expect(experimental).toBeChecked()
  await shot('settings')
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()

  // ── Design: a part 90 × 36 framed in the bar, faced too little to be square ─────────────────
  const stock = await call<{ id: string }>('library.stock.add', { values })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '25',
      overallLength: '60',
      fluteCount: '1',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Aluminium',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '900',
          plungeRate: '200',
          stepdown: '1',
          stepover: '2.4',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '150' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Shaft block', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Shaft block',
    stockLibraryItemId: stock.id,
    frame: { size: ['90', '36'] },
  })
  await shot('design-raw')
  await call('design.facing.add', { partId, depth: '5' })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'circle', center: ['45', '18'], diameter: '16' },
    depth: '8',
  })
  await call('project.apply', {})
  const { warnings } = await call<{ warnings: { code: string }[] }>('design.warning.list', {
    partId,
  })
  expect(warnings.map((w) => w.code)).toContain('dfm.outsideBar')
  await shot('design')
  const dialog = await openPartSetup(page, 'Stock')
  await expect(dialog.getByRole('combobox', { name: 'Shape' })).toHaveText('Round bar')
  await shot('stock-dialog')
  await page.keyboard.press('Escape')

  if (SHOTS !== undefined) {
    const opened = dfyom.app.waitForEvent('window')
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    const lib = await opened
    await lib.setViewportSize({ width: 1280, height: 800 })
    await lib.getByRole('tab', { name: 'Stock' }).click()
    await lib.getByRole('row', { name: /Bar 50/ }).click()
    await lib.waitForTimeout(500)
    await lib.screenshot({ path: resolve(SHOTS, 'library.png') })
    await lib.close()
  }

  // ── Plan: made, simulated from a round blank, not exported ──────────────────────────────────
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await shot('plan')
  const out = await mkdtemp(join(tmpdir(), 'dfyom-bar-'))
  try {
    const refused = await reply(page, 'plan.export', { planId, target: join(out, 'bar.nc') })
    expect(refused).toMatchObject({ ok: false, error: { code: 'plan.check' } })
    expect(JSON.stringify(refused)).toContain('stockShape')
    expect(await readdir(out)).toEqual([])
  } finally {
    await rm(out, { recursive: true, force: true })
  }
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .locator(':scope > li > button')
    .filter({ hasText: /^Pocket 1/ })
    .click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  await shot('sim-start')
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await page.getByRole('button', { name: 'Fit' }).click()
  await shot('sim-end')

  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  await shot('run')
  expect(dfyom.rendererErrors).toEqual([])
})
