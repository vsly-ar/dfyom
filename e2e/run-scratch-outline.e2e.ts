// Scratch outline SO4 in the built app: a one-pocket plan on the simulated machine (Simulate's
// `prepare`: the stock laid and G54 on its corner, as an operator who zeroed on it), Home, Run ›
// Probing › "Scratch outline…": the dialog takes the plan's stock and the tool in the spindle,
// checks the `outline` quick cut and previews it in the 3D view; Scratch cuts it and the simulated
// stock shows the groove (its removed volume: the 6 mm wide, 0.1 mm deep line around the stock);
// "Scratch again" after. Windows stay hidden (fixture). With DFYOM_SHOTS=<dir> captures of the
// dialog over the 3D view (preview) and after the scratch go to <dir>/so4-*.png.
// SO5: a pocket from each face (setups Bottom, Top): after Bottom the setup change prompt's
// "Check the zero" card waits for X, Y and Z zeroed, hands over to the scratch dialog (the Top
// setup's stock, the tool in the spindle), the scratch cuts, Back to setup change shows the
// "Scratched" note and Start runs setup 2; with DFYOM_SHOTS=<dir>: so5-*.png.
// SO6: Trace first runs the trace along the scratch loop above the stock (the spindle ends over
// the start corner at the trace height, nothing cut); with a stock map of the setup (a surface
// falling 0.3 mm along X, saved in app settings as Map stock surface does) the scratch follows it:
// on the flat simulated stock the line goes deeper where the map is low, so it removes more than
// the flat scratch; with DFYOM_SHOTS=<dir>: so6-*.png.
// Doc: docs/plans/proposal-scratch-outline.md#the-scratch-dialog, #setup-change-dialog,
// #so6-implementation-notes
// Hardening DF632 (UX audit 2026-12-12 H3): at 1280 × 800 the dialog fits the window in both entry
// points (Probing and the setup change's hand-over): no sideways scroll, its footer's buttons
// (Scratch, Scratch again, Back) inside the window, and the DRO's X, Y and Z rows not covered.
// DF633 (H4): the "Check the zero" card names the last setup's zero, and the simulation note's
// Zero at stock corner is enabled while G54 is still that zero.
// DF649 (L3): a pocket-only plan's Part / Both wait with the "No part outline" chip; after the
// scratch, Probing shows "Scratched hh:mm".
import type { Locator, Page } from '@playwright/test'
import type { PlanDTO } from '../src/core/plan/plan.dto'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, homeAndWait, samePiece, selectDockTab, test } from './app.fixture'
import { chooseCut } from './run-start'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const SHOTS = process.env['DFYOM_SHOTS']

/**
 * DF632: the dialog lies inside the window without a sideways scroll bar, `buttons` wholly inside
 * the window and the dialog, and the DRO's rows (the inspector's Position table) not under it.
 */
async function fitsWindow(page: Page, buttons: readonly Locator[]): Promise<void> {
  const view = page.viewportSize()!
  const dialog = page.getByRole('dialog', { name: 'Scratch outline' })
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(view.width)
  expect(box.y + box.height).toBeLessThanOrEqual(view.height)
  // DF392: the body between the title and the footer is the part that scrolls
  for (const el of [dialog, dialog.locator('[data-dialog-scroll]')])
    expect(await el.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  for (const button of buttons) {
    await expect(button).toBeVisible()
    const b = (await button.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(box.x)
    expect(b.y).toBeGreaterThanOrEqual(box.y)
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width)
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height)
  }
  // the Z row of the DRO (Run inspector) stays above the dialog
  const z = page.getByRole('complementary', { name: 'Inspector' }).getByText('Z', { exact: true })
  if ((await z.count()) > 0 && (await z.first().isVisible())) {
    const r = (await z.first().boundingBox())!
    expect(r.y + r.height).toBeLessThanOrEqual(box.y)
  }
}

async function shot(page: Page, name: string, slice = 'so4'): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${slice}-${name}-${theme}.png` })
  }
  await page.evaluate(() => {
    const doc = (
      globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
    ).document
    doc.documentElement.setAttribute('data-theme', 'light')
  })
}

/**
 * A pocket in a 100 × 60 × 20 block, one flat end mill, a library machine, and the plan; `bottom`
 * (SO5): a second pocket from the bottom face (setups Bottom, Top).
 */
async function pocketPlan(page: Page, bottom = false): Promise<string> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Birch plywood', class: 'softwood' },
    },
  })
  await call('library.tool.add', {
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
          name: 'Wood',
          materialClass: 'softwood',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '400',
          stepdown: '2',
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
  await call('project.create', { name: 'Scratch', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '50',
      width: '30',
      cornerRadius: '4',
    },
    depth: '6',
  })
  if (bottom)
    await call('design.pocket.add', {
      partId,
      on: 'stock.bottom',
      shape: { kind: 'rectangle', center: ['50', '30'], length: '30', width: '16' },
      depth: '4',
    })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('run: scratch the stock outline on the simulated machine (SO4) @run', async ({ dfyom }) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('region', { name: 'Dock' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

  // the simulation, G54 on the laid stock's corner (the zero); Home
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible()
  expect((await status()).workZero.some((v) => v !== 0)).toBe(true)
  expect((await status()).simulation?.removedVolume).toBe(0)

  // Run › Probing › Scratch outline…
  await selectDockTab(page, 'Probing')
  await dock.getByRole('button', { name: 'Scratch outline…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Scratch outline' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: 'Tool' })).toHaveText(/Flat 6 · in the spindle/)
  // checked and previewed: the summary (groove 6 mm, the stock 100 × 60) and Scratch enabled
  await expect(dialog.getByText(/^Stock 100 × 60 mm · gap 1 mm$/)).toBeVisible({
    timeout: 30_000,
  })
  await expect(dialog.locator('[data-summary] [data-travel]')).toHaveAttribute(
    'data-travel',
    'true',
  )
  const scratch = dialog.getByRole('button', { name: 'Scratch', exact: true })
  await expect(scratch).toBeEnabled()
  // DF649: a pocket only: Part and Both wait with a chip saying why, inside the dialog
  await expect(dialog.getByRole('radio', { name: 'Part' })).toBeDisabled()
  await fitsWindow(page, [
    scratch,
    dialog.getByRole('button', { name: 'Trace first' }),
    dialog.getByText('No part outline', { exact: true }),
  ])
  await shot(page, 'dialog-preview')
  if (SHOTS !== undefined) await elementShot(dialog, { path: `${SHOTS}/so4-dialog.png` })

  // Scratch: the simulated stock loses the groove
  await scratch.click()
  await expect(dialog.getByRole('button', { name: 'Scratch again' })).toBeVisible({
    timeout: 120_000,
  })
  await expect(dialog.getByText('Done', { exact: true })).toBeVisible()
  const s = await status()
  expect(s.state).toBe('Idle')
  // 6 mm wide, 0.1 mm deep around a 92 × 52 loop (≈ 288 mm): ≈ 173 mm³
  const removed = s.simulation?.removedVolume ?? 0
  expect(removed).toBeGreaterThan(120)
  expect(removed).toBeLessThan(260)
  await fitsWindow(page, [
    dialog.getByRole('button', { name: 'Scratch again' }),
    dialog.getByRole('button', { name: 'Close' }),
  ])
  await shot(page, 'after-scratch')

  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
  // DF649: Probing keeps the scratch beside its button while the zero is unchanged
  await expect(dock.getByText(/^Scratched \d\d:\d\d$/)).toBeVisible()
  await shot(page, 'probing-scratched')
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
})

test('run: the setup change hands over to Scratch outline and back (SO5) @run', async ({
  dfyom,
}) => {
  test.setTimeout(480_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await pocketPlan(page, true)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

  // the simulation at 100×, G54 on the laid stock's corner; Home
  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 100,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 100×')).toBeVisible()
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible()

  // setup 1 (the bottom) runs to its end
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const offer = preflight.getByRole('group', { name: 'Zero at stock corner' })
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(offer.or(start)).toBeVisible({ timeout: 30_000 })
  if (await offer.isVisible())
    await offer.getByRole('button', { name: 'Zero at stock corner' }).click()
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()
  const change = page.getByRole('dialog', { name: 'Setup change: setup 2, Top' })
  await expect(change).toBeVisible({ timeout: 300_000 })

  // the flip: the card waits for X, Y and Z zeroed in the prompt
  const card = change.locator('[data-scratch-card]')
  const scratchButton = card.getByRole('button', { name: 'Scratch outline…' })
  await expect(scratchButton).toBeDisabled()
  await expect(card.getByText('Last setup’s zero')).toBeVisible()
  // turned in place, G54 is still on the corner: the operator zeroes again (here: a zero set off
  // the stock first, then the simulation note's Zero at stock corner puts it back on the corner)
  const note = change.getByRole('region', { name: 'Simulation' })
  // DF633: G54 on the corner is still the last setup's: no chip, the button enabled
  await expect(note.getByText('Zero on the stock corner')).toHaveCount(0)
  await expect(note.getByRole('button', { name: 'Zero at stock corner' })).toBeEnabled()
  await shot(page, 'setup-change-unset', 'so5')
  await bridgeCall(page, 'run.workZero.set', { axes: ['x', 'y', 'z'] })
  await note.getByRole('button', { name: 'Zero at stock corner' }).click()
  await expect(note.getByText('Zero on the stock corner')).toBeVisible()
  await expect(scratchButton).toBeEnabled()
  await shot(page, 'setup-change', 'so5')
  if (SHOTS !== undefined) await elementShot(change, { path: `${SHOTS}/so5-setup-change-card.png` })

  // the hand-over: the scratch dialog on the Top setup's stock, the tool in the spindle
  await scratchButton.click()
  await expect(change).toBeHidden()
  const dialog = page.getByRole('dialog', { name: 'Scratch outline' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: 'Tool' })).toHaveText(/Flat 6 · in the spindle/)
  await expect(dialog.getByText(/^Stock 100 × 60 mm · gap 1 mm$/)).toBeVisible({
    timeout: 30_000,
  })
  await expect(machine.getByText('Setup change')).toBeVisible()
  const scratch = dialog.getByRole('button', { name: 'Scratch', exact: true })
  await expect(scratch).toBeEnabled({ timeout: 30_000 })
  const backButton = dialog.getByRole('button', { name: 'Back to setup change' })
  await fitsWindow(page, [scratch, backButton, dialog.getByRole('button', { name: 'Trace first' })])
  await shot(page, 'handover', 'so5')
  const before = (await status()).simulation?.removedVolume ?? 0
  await scratch.click()
  await expect(dialog.getByRole('button', { name: 'Scratch again' })).toBeVisible({
    timeout: 120_000,
  })
  const removed = ((await status()).simulation?.removedVolume ?? 0) - before
  expect(removed).toBeGreaterThan(120)
  expect(removed).toBeLessThan(260)
  // the setup change is still pending
  await expect(machine.getByText('Setup change')).toBeVisible()
  await fitsWindow(page, [dialog.getByRole('button', { name: 'Scratch again' }), backButton])
  await shot(page, 'handover-done', 'so5')

  // Back: the prompt again with the note; Start runs setup 2
  await backButton.click()
  await expect(dialog).toHaveCount(0)
  await expect(change).toBeVisible()
  await expect(change.locator('[data-scratched]')).toHaveText(/Scratched \d\d:\d\d/)
  await shot(page, 'back', 'so5')
  const lastJob = (await status()).lastRun?.jobId
  await samePiece(change)
  await change.getByRole('button', { name: /^Start (cutting )?setup 2\b/ }).click()
  await expect(change).toBeHidden()
  // DF667: at 100× setup 2 can run out between two polls on CI (315 lines in ≈ 1.1 s, CI run
  // 48969551505): a finished job counts by its record
  await expect
    .poll(
      async () => {
        const s = await status()
        const ended = s.lastRun !== undefined && s.lastRun.jobId !== lastJob ? s.lastRun : undefined
        return s.job?.plan?.setupId ?? ended?.setupId
      },
      { timeout: 30_000 },
    )
    .toBeDefined()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
})

test('run: Trace first and the surface map (SO6) @run', async ({ dfyom }) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const planId = await pocketPlan(page)
  const setupId = (await bridgeCall<{ plan: PlanDTO }>(page, 'plan.get', { planId })).plan
    .setups[0]!.id
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const dock = page.getByRole('region', { name: 'Dock' })
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => bridgeCall<RunStatus>(page, 'run.status.get')

  await bridgeCall(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await expect(machine.getByText('Simulation · 10×')).toBeVisible()
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible()

  await selectDockTab(page, 'Probing')
  await dock.getByRole('button', { name: 'Scratch outline…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Scratch outline' })
  await expect(dialog.getByText(/^Stock 100 × 60 mm · gap 1 mm$/)).toBeVisible({
    timeout: 30_000,
  })
  // no stock map yet
  await expect(dialog.locator('[data-surface]')).toHaveAttribute('data-surface', 'none')

  // Trace first: around the scratch loop above the stock, spindle off, nothing cut
  const trace = dialog.getByRole('button', { name: 'Trace first' })
  await expect(trace).toBeEnabled()
  await trace.click()
  await expect(dialog.getByText('Traced', { exact: true })).toBeVisible({ timeout: 120_000 })
  const traced = await status()
  expect(traced.simulation?.removedVolume).toBe(0)
  expect(traced.spindle).toBe(0)
  // back over the start corner (the one nearest the spindle: the groove's centre 4 mm inside two
  // of the stock's edges), above the top
  const corner = (v: number, far: number) => Math.min(Math.abs(v - 4), Math.abs(v - far))
  expect(corner(traced.wpos[0], 96)).toBeLessThan(0.01)
  expect(corner(traced.wpos[1], 56)).toBeLessThan(0.01)
  expect(traced.wpos[2]).toBeGreaterThanOrEqual(2 - 1e-3)
  await shot(page, 'traced', 'so6')

  // a stock map of this setup at the live G54: the top falls 0.3 mm along X
  const g54 = traced.workZero
  const z = Array.from({ length: 20 }, (_, i) => -0.3 * (((i % 5) * 22.5 + 5) / 100))
  await page.evaluate(
    (patch) =>
      (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update(
        patch as Parameters<PreloadApi['settings']['update']>[0],
      ),
    {
      surfaceMaps: {
        [`${planId}/${setupId}`]: {
          date: new Date().toISOString(),
          probe: 'touchPlate',
          margin: 5,
          setupId,
          origin: [5, 5],
          spacing: [22.5, 50 / 3],
          cols: 5,
          rows: 4,
          z,
          workZero: [g54[0], g54[1]],
        },
      },
    },
  )
  const follow = dialog.getByRole('checkbox', { name: 'Follow the surface map' })
  await expect(follow).toBeChecked()
  await expect(dialog.locator('[data-surface]')).toHaveAttribute('data-surface', 'followed', {
    timeout: 30_000,
  })
  await expect(dialog.getByText(/^Map ± 0\.2\d\d mm$/)).toBeVisible()
  const scratch = dialog.getByRole('button', { name: 'Scratch', exact: true })
  await expect(scratch).toBeEnabled({ timeout: 30_000 })
  await shot(page, 'mapped', 'so6')
  if (SHOTS !== undefined) await elementShot(dialog, { path: `${SHOTS}/so6-dialog.png` })

  // the scratch follows the map: deeper where the map is low (the flat line removes ≈ 173 mm³)
  await scratch.click()
  await expect(dialog.getByRole('button', { name: 'Scratch again' })).toBeVisible({
    timeout: 120_000,
  })
  const removed = (await status()).simulation?.removedVolume ?? 0
  expect(removed).toBeGreaterThan(300)
  expect(removed).toBeLessThan(600)
  await shot(page, 'after-mapped-scratch', 'so6')

  await dialog.getByRole('button', { name: 'Close' }).click()
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
})
