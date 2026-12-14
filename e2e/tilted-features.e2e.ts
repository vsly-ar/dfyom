// Features on a plane (hardening DF406–DF407) in the built app, hidden like every window: on a
// faced 12° plane a bolt hole added from the plane's inspector (Add bolt hole here) and a through
// inside profile; Plan's tilted setup generates them; Run simulates the plan through its setup
// change, the stock laid on the fixture and cut there (the removal of the hole and the profile's
// slot on top of the facing), no finding.
// Doc: docs/architecture/stock-model.md#features-on-a-plane-df405df408
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, samePiece, test } from './app.fixture'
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

/** A walnut block 100 × 60 × 20, a flat end mill, a machine; a project with the part. */
async function library(page: Page): Promise<{ partId: string; machineId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' },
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
          name: 'Walnut',
          materialClass: 'hardwood',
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
  await call('project.create', { name: 'Tilted features', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Block',
    stockLibraryItemId: stock.id,
  })
  return { partId, machineId: machine.id }
}

test('DF406–DF407: a hole and a through profile on a plane, planned and cut in Run’s simulation @design @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await library(page)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── Design: a 12° plane, faced; a bolt hole from its inspector, a through profile on it ─────
  await call('design.plane.set', { partId, angle: '12°' })
  // a top pocket first, so Run reaches the tilted setup through its setup change (as STQ10's)
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['15', '10'],
      length: '14',
      width: '10',
      cornerRadius: '3',
    },
    depth: '2',
  })
  await call('design.facing.add', { partId, on: 'plane1', depth: '0' })
  await navigator.locator('[data-plane-row] button').first().click()
  const planeInspector = inspector.locator('[data-plane-inspector]')
  await expect(planeInspector).toBeVisible()
  await planeInspector.getByRole('button', { name: 'Add bolt hole here' }).click()
  // the hole's inspector opens; Ø10 (helical boring by the 6 mm end mill) at (30, 30) on it
  await expect(inspector.getByText('Bolt hole 1').first()).toBeVisible()
  await call('design.hole.update', {
    partId,
    featureId: 'hole1',
    center: ['30', '30'],
    diameter: '10',
  })
  await call('design.profile.add', {
    partId,
    on: 'plane1',
    shape: { kind: 'circle', center: ['70', '30'], diameter: '20' },
    side: 'inside',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  type PlanView = { plan: { setups: { id: string; plane?: string }[] } }
  const setups = (await call<PlanView>('plan.get', { planId })).plan.setups
  const tilted = setups.find((s) => s.plane === 'plane1')!
  await call('plan.setup.update', {
    planId,
    setupId: tilted.id,
    fixture: 'sineVise',
    fixtureHeight: '30',
  })
  await page.keyboard.press('ControlOrMeta+2')
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })

  // ── Run: simulate at 100×, through the setup change onto the fixture ─────────────────────
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '100×' }).click()
  await navigator.getByRole('button', { name: 'Simulate' }).click()
  await expect(machine.getByText('Simulation · 100×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const offer = preflight.getByRole('group', { name: 'Zero at stock corner' })
  await expect(offer).toBeVisible({ timeout: 30_000 })
  await offer.getByRole('button', { name: 'Zero at stock corner' }).click()
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  type Status = {
    state: string
    job?: { phase: string }
    simulation?: { removedVolume: number; tilted?: true; findings: unknown[] }
  }
  const status = () => call<Status>('run.status.get')
  const continueWaits = async () => {
    if (await waits().isVisible()) await waits().getByRole('button', { name: 'Continue' }).click()
  }
  // the top pocket, then the setup change: the stock laid on the fixture, zeroed at its corner
  const change = page.getByRole('dialog', { name: /^Setup change: setup 2\b/ })
  await expect
    .poll(async () => (await continueWaits(), change.isVisible()), { timeout: 240_000 })
    .toBe(true)
  const note = change.getByRole('region', { name: 'Simulation' })
  await expect(note.locator('[data-sim-laid="tilted"]')).toBeVisible()
  await expect.poll(async () => (await status()).simulation?.tilted).toBe(true)
  await note.getByRole('button', { name: 'Zero at stock corner' }).click()
  await expect(note.getByText('Zero on the stock corner')).toBeVisible()
  await samePiece(change)
  await change.getByRole('button', { name: /^Start (cutting )?setup 2\b/ }).click()
  await expect(change).toBeHidden()
  await expect
    .poll(
      async () => {
        await continueWaits()
        const s = await status()
        return s.job === undefined || s.job.phase === 'done' ? s.state : 'running'
      },
      { timeout: 240_000 },
    )
    .toBe('Idle')
  const done = (await status()).simulation!
  expect(done.tilted).toBe(true)
  // the bevel (12° over 60 mm: ½ · 60 · 60 tan 12° · 100 ≈ 38 cm³) plus the Ø10 hole and the
  // profile's slot through the ≈ 14 mm under the plane: more than the bevel alone
  expect(done.removedVolume).toBeGreaterThan(38_000)
  expect(done.findings).toEqual([])
  expect(dfyom.rendererErrors).toEqual([])
})

test('DF410: a plan whose only setup is tilted runs: Start run lays the stock on the fixture and zeroes it @design @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await library(page)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  // every operation stands on the plane: the tilted setup is the plan's first and only one
  await call('design.plane.set', { partId, angle: '12°' })
  await call('design.facing.add', { partId, on: 'plane1', depth: '0' })
  await call('design.profile.add', {
    partId,
    on: 'plane1',
    shape: { kind: 'circle', center: ['70', '30'], diameter: '20' },
    side: 'inside',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  type PlanView = { plan: { setups: { id: string; plane?: string; operations: unknown[] }[] } }
  const setups = (await call<PlanView>('plan.get', { planId })).plan.setups.filter(
    (s) => s.operations.length > 0,
  )
  expect(setups.map((s) => s.plane)).toEqual(['plane1'])
  await call('plan.setup.update', {
    planId,
    setupId: setups[0]!.id,
    fixture: 'sineVise',
    fixtureHeight: '30',
  })
  await page.keyboard.press('ControlOrMeta+2')
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })

  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '100×' }).click()
  await navigator.getByRole('button', { name: 'Simulate' }).click()
  await expect(machine.getByText('Simulation · 100×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  type Status = {
    state: string
    job?: { phase: string }
    simulation?: { removedVolume: number; tilted?: true; findings: unknown[] }
  }
  const status = () => call<Status>('run.status.get')
  // the check laid the raw stock on the fixture; its corner is offered as the work zero
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const offer = preflight.getByRole('group', { name: 'Zero at stock corner' })
  await expect(offer).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await status()).simulation?.tilted).toBe(true)
  await offer.getByRole('button', { name: 'Zero at stock corner' }).click()
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible())
          await waits().getByRole('button', { name: 'Continue' }).click()
        const s = await status()
        return s.job === undefined || s.job.phase === 'done' ? s.state : 'running'
      },
      { timeout: 240_000 },
    )
    .toBe('Idle')
  const done = (await status()).simulation!
  expect(done.tilted).toBe(true)
  // the bevel (≈ 38 cm³) plus the profile's slot
  expect(done.removedVolume).toBeGreaterThan(38_000)
  expect(done.findings).toEqual([])
  expect(dfyom.rendererErrors).toEqual([])
})
