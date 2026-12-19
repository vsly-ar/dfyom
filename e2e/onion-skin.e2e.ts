// Onion skin in the real app (docs/modes/onion-skin.md): three parts on a sheet, the one drawn
// here held by a skin from its inspector; the plan's skin pass last in the Passes tab; then a run
// on the virtual machine that stops before the skin pass with every profile done and no skin cut,
// the tool never below the skin's top until then, and frees the parts after Continue, the smallest
// first. In Design a profile marked cut still has its skin until the user says so.
// With DFYOM_SHOTS=<dir>: <dir>/onion-skin-{hold,plan,pause,done,cut}-{light,dark}.png. Windows
// stay hidden (fixture).
// Doc: docs/modes/onion-skin.md#testing, docs/conventions/testing.md#end-to-end
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, homeAndWait, openDockTab, openInspectorGroup, test } from './app.fixture'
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

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/onion-skin-${name}-${theme}.png` })
  }
}

/** The lowest work Z of every status pushed to the window since the last reading. */
type Traced = { dfyom: PreloadApi; lowest?: number }
async function trace(page: Page): Promise<void> {
  await page.evaluate(() => {
    const g = globalThis as unknown as Traced
    g.lowest = Infinity
    g.dfyom.run.onStatus((s: RunStatus) => {
      if (s.job !== undefined) g.lowest = Math.min(g.lowest!, s.wpos[2])
    })
  })
}
const lowest = (page: Page) =>
  page.evaluate(() => {
    const g = globalThis as unknown as Traced
    const z = g.lowest!
    g.lowest = Infinity
    return z
  })

const rect = (x: number, length: number) => ({
  kind: 'rectangle',
  center: [String(x), '40'],
  length: String(length),
  width: '30',
  cornerRadius: '0',
})

/** A 6 mm sheet with three through profiles, the first one still on tabs. */
async function sheet(page: Page): Promise<{ partId: string; machineId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Sheet',
      shape: 'block',
      length: '200',
      width: '80',
      thickness: '6',
      material: { name: '6061-T6', class: 'aluminum' },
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
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '300',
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
  await call('project.create', { name: 'Sheet of parts', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Sheet',
    stockLibraryItemId: stock.id,
  })
  // the largest first: the skin pass takes them the other way round
  await call('design.profile.add', { partId, shape: rect(45, 60), slotWidth: '6' })
  for (const [x, length] of [
    [115, 45],
    [170, 30],
  ] as const)
    await call('design.profile.add', { partId, shape: rect(x, length), slotWidth: '6', skin: {} })
  return { partId, machineId: machine.id }
}

test('onion skin: parts stay in the sheet until the skin pass after its pause @design @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await sheet(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })

  // ── Design: the first profile held by a skin, from its inspector ────────────────────────────
  await page.keyboard.press('ControlOrMeta+1')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: /^Profile 1/ }).click()
  const hold = await openInspectorGroup(inspector, 'Hold')
  await hold.getByRole('radio', { name: 'Onion skin' }).click()
  await expect(hold.getByRole('combobox', { name: 'Skin thickness' })).toHaveValue(/^0\.3/)
  await expect(hold.getByRole('switch', { name: 'Skin pass' })).toBeChecked()
  await expect(hold.getByRole('switch', { name: 'Pause before' })).toBeChecked()
  await expect(hold.getByRole('combobox', { name: 'Tab count' })).toHaveCount(0)
  await hold.scrollIntoViewIfNeeded()
  await shots(page, 'hold')
  await bridgeCall(page, 'project.apply')

  // ── Plan: the skin pass is the last one, shared by the three profiles ───────────────────────
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await navigator
    .getByRole('button', { name: /^Profile 1/ })
    .first()
    .click()
  const dock = await openDockTab(page, 'Passes')
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await expect(passes.getByRole('listitem').last()).toContainText('Skin pass')
  await passes.getByRole('button', { name: /^Skin pass/ }).click()
  const tool = dock.getByRole('combobox', { name: 'Skin pass tool' })
  await expect(tool).toContainText('Profile’s tool')
  // a tool of its own brings its own feeds; back to the profile's
  await tool.click()
  await page.getByRole('option', { name: 'Flat 6' }).click()
  await expect(tool).toContainText('Flat 6')
  await openDockTab(page, 'Feeds')
  await expect(dock.getByRole('region', { name: 'Skin pass feeds' })).toBeVisible()
  await openDockTab(page, 'Passes')
  await tool.click()
  await page.getByRole('option', { name: 'Profile’s tool' }).click()
  await expect(tool).toContainText('Profile’s tool')
  await shots(page, 'plan')
  await bridgeCall(page, 'plan.export', { planId, target: join(dfyom.dataDir, 'sheet.nc') })
  const program = readFileSync(join(dfyom.dataDir, 'sheet.nc'), 'utf8').split('\n')
  const pause = program.findIndex((l) => l.startsWith('M0') && l.includes('Skin pass'))
  expect(pause).toBeGreaterThan(0)
  const depth = (lines: readonly string[]) =>
    Math.min(...lines.flatMap((l) => [...l.matchAll(/^G[0-3] .*?Z(-?[\d.]+)/g)].map((m) => +m[1]!)))
  expect(depth(program.slice(0, pause))).toBeCloseTo(-5.7, 3)
  expect(depth(program.slice(pause))).toBeLessThanOrEqual(-6)

  // ── Run: up to the pause ────────────────────────────────────────────────────────────────────
  // by the switch: mode keys are not taken while a list field has the focus
  await page.getByRole('radio', { name: 'Run', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Run', exact: true })).toBeChecked()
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
  await trace(page)
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const start = page
    .getByRole('dialog', { name: 'Start run?' })
    .getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()
  const waits = page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const skinPause = waits.filter({ hasText: /Skin pass next/ })
  const complete = inspector.getByText(/^Run complete/)
  for (;;) {
    await expect(waits.or(complete)).toBeVisible({ timeout: 180_000 })
    expect(await complete.isVisible(), 'the run stops before the skin pass').toBe(false)
    // the dialog names the line's operation once the run's progress catches up (it can open
    // with the previous label): a moment before a pause is taken for another one
    const skin = await skinPause.waitFor({ timeout: 2_000 }).then(
      () => true,
      () => false,
    )
    if (skin) break
    const title = (await waits.getByRole('heading').first().textContent()) ?? ''
    await waits.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  const at = await status()
  expect(at.spindle).toBe(0)
  const rows = (s: RunStatus) => s.operationRecord!.operations.map((o) => [o.label, o.status])
  expect(
    rows(at)
      .slice(0, 3)
      .map((r) => r[1]),
  ).toEqual(['done', 'done', 'done'])
  // smallest first
  expect(
    rows(at)
      .slice(3)
      .map((r) => r[0]),
  ).toEqual(['Profile 3 · skin', 'Profile 2 · skin', 'Profile 1 · skin'])
  for (const [label, state] of rows(at).slice(3)) expect(state, label).not.toBe('done')
  const before = await lowest(page)
  expect(before).toBeLessThan(-5)
  expect(before).toBeGreaterThanOrEqual(-5.7 - 1e-3)
  await shots(page, 'pause')

  // ── Continue: the skins go ──────────────────────────────────────────────────────────────────
  await waits.getByRole('button', { name: 'Continue' }).click()
  await expect(complete).toBeVisible({ timeout: 180_000 })
  expect(await lowest(page)).toBeLessThanOrEqual(-6 + 1e-3)
  const after = await status()
  expect(after.lastRun).toMatchObject({ planId, outcome: 'done' })
  expect(rows(after).map((r) => r[1])).toEqual(Array(6).fill('done'))
  await shots(page, 'done')

  // ── Design: marked cut by hand, the skin stands until the user says it is cut ───────────────
  await page.getByRole('radio', { name: 'Design', exact: true }).click()
  // Profile 1 is still selected from before
  const row = navigator.getByRole('button', { name: /^Profile 2/ })
  await expect(row).toHaveCount(1)
  await row.click()
  await inspector.getByRole('switch', { name: 'Already cut' }).click()
  const skin = inspector.getByRole('switch', { name: 'Skin cut' })
  await expect(skin).not.toBeChecked()
  await skin.scrollIntoViewIfNeeded()
  await shots(page, 'cut')
  await skin.click()
  await expect(skin).toBeChecked()
  expect(dfyom.rendererErrors).toEqual([])
})
