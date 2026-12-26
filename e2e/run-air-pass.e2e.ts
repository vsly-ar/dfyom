// The air pass in the real app (docs/modes/run-air-pass.md) on the virtual machine: a pocket plan
// never run has Cut chosen (DF1223); Air pass runs to its end with the spindle off and the tool over the
// stock, and reads "Air pass" while it runs (caught at 1×: `atProgress`); nothing of it is kept as
// a run. "Start the cut" opens the pre-flight again with Cut chosen, and the cut turns the spindle
// and goes into the stock. With DFYOM_SHOTS=<dir> the pre-flight, the running state and the end
// go to <dir>/air-pass-{preflight,running,end}-{light,dark}.png. Windows stay hidden (fixture).
// AP2: a gCode file without a project as an air pass: its stock top typed, the raised path over the
// dimmed original, "Keep this tool" at both tool changes, nothing cut; then an air pass from a line
// (air-pass-file-{preflight,running,wait,line}-{light,dark}.png).
// Doc: docs/modes/run-air-pass.md, docs/conventions/testing.md#end-to-end
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, GO_ON, homeAndWait, test } from './app.fixture'
import { atProgress, untilFired } from './run-pace'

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
    await page.screenshot({ path: `${SHOTS}/air-pass-${name}-${theme}.png` })
  }
}

/** What the machine did while a run job streamed, from every status pushed to the window. */
interface Trace {
  /** Lowest work Z. */
  minZ: number
  /** Lowest work Z away from the work zero in X or Y (a file's start stands on its zero). */
  minAway: number
  maxSpindle: number
  readonly states: string[]
}
type Traced = { dfyom: PreloadApi; airTrace?: { air: Trace; cut: Trace } }

async function trace(page: Page): Promise<void> {
  await page.evaluate(() => {
    const g = globalThis as unknown as Traced
    const none = (): Trace => ({ minZ: Infinity, minAway: Infinity, maxSpindle: 0, states: [] })
    const t = { air: none(), cut: none() }
    g.airTrace = t
    g.dfyom.run.onStatus((s: RunStatus) => {
      if (s.job?.phase !== 'streaming') return
      const of = s.job.airPass === undefined ? t.cut : t.air
      of.minZ = Math.min(of.minZ, s.wpos[2])
      if (Math.hypot(s.wpos[0], s.wpos[1]) > 0.01) of.minAway = Math.min(of.minAway, s.wpos[2])
      of.maxSpindle = Math.max(of.maxSpindle, s.spindle)
      if (!of.states.includes(s.state)) of.states.push(s.state)
    })
  })
}
const traced = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as Required<Traced>).airTrace)

async function pocketPlan(page: Page): Promise<string> {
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
  await call('project.create', { name: 'Air pass', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Pocket',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '60',
      width: '36',
      cornerRadius: '5',
    },
    depth: '2',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return planId
}

test('run: an air pass to its end, Start the cut, then the cut (AP1) @run', async ({ dfyom }) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const planId = await pocketPlan(page)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run', exact: true })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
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

  // ── Never run: Cut is chosen all the same; the air pass, 2 mm over the stock by default ──────────────
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const kind = (name: string) =>
    preflight.getByRole('radiogroup', { name: 'Run', exact: true }).getByRole('radio', { name })
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await expect(kind('Cut')).toBeChecked()
  await kind('Air pass').click()
  await expect(preflight.getByText('Lowest point 2.000 mm over the stock')).toBeVisible({
    timeout: 30_000,
  })
  await expect(preflight.getByRole('button', { name: 'Start simulation' })).toHaveCount(0)
  const startAir = preflight.getByRole('button', { name: 'Start air pass' })
  await expect(startAir).toBeEnabled()
  await shots(page, 'preflight')

  // ── It runs: "Air pass" beside the state and in the card, the spindle off ───────────────────
  const slowed = await atProgress(dfyom.app, page, 'Pocket 1 · Clearing', 0.3, [
    { name: 'run.timeScale.set', args: { scale: 1 } },
  ])
  await startAir.click()
  await untilFired(page, slowed)
  await expect(machine.getByText('Air pass', { exact: true })).toBeVisible()
  await expect(inspector.getByText(/^Air pass · Z \+[\d.]+ mm$/)).toBeVisible()
  expect((await status()).spindle).toBe(0)
  // the operation's card does not say it cuts
  const card = page.getByRole('region', { name: 'Current operation' })
  await expect(card.locator('[data-op-phase]')).toHaveText('Air pass')
  await shots(page, 'running')
  await bridgeCall(page, 'run.timeScale.set', { scale: 10 })

  // ── Its end: no run is kept, the cut is next ────────────────────────────────────────────────
  const startCut = inspector.getByRole('button', { name: 'Start the cut' })
  await expect(startCut).toBeVisible({ timeout: 120_000 })
  await expect(inspector.getByText(/^Air pass complete/)).toBeVisible()
  await expect(inspector.getByText(/^Run complete/)).toHaveCount(0)
  await expect(inspector.getByRole('button', { name: /^Resume/ })).toHaveCount(0)
  const after = await status()
  expect(after.lastRun).toBeUndefined()
  expect(after.operationRecord).toBeUndefined()
  const { air } = await traced(page)
  expect(air.states).toContain('Run')
  expect(air.maxSpindle).toBe(0)
  expect(air.minZ).toBeGreaterThanOrEqual(2 - 1e-3)
  await startCut.scrollIntoViewIfNeeded()
  await shots(page, 'end')

  // ── Start the cut: everything checked again, then spindle on and into the stock ─────────────
  await startCut.click()
  await expect(kind('Cut')).toBeChecked()
  await expect(preflight.getByRole('button', { name: 'Start air pass' })).toHaveCount(0)
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()
  const waits = page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const complete = inspector.getByText(/^Run complete/)
  await expect
    .poll(
      async () => {
        if (await waits.isVisible())
          await waits
            .getByRole('button', { name: GO_ON })
            .click()
            .catch(() => undefined)
        return complete.isVisible()
      },
      { timeout: 180_000 },
    )
    .toBe(true)
  await expect(machine.getByText('Air pass', { exact: true })).toHaveCount(0)
  const { cut } = await traced(page)
  expect(cut.maxSpindle).toBeGreaterThan(0)
  expect(cut.minZ).toBeLessThan(-1.9)
  expect((await status()).lastRun).toMatchObject({ planId, outcome: 'done' })
})

test('run: a gCode file as an air pass, keeping the tool, then from a line (AP2) @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 1000 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  await call('library.machine.add', {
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
  const file = resolve(__dirname, '../src/core/run/__fixtures__/fusion-grbl.nc')
  await page.evaluate(
    (path) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.run.openFile(path),
    file,
  )
  await expect(page.getByRole('radio', { name: 'Run', exact: true })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText(/^Simulation/)).toBeVisible()
  await call('run.timeScale.set', { scale: 10 })
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await call('run.machine.jog', { by: [-400, -300, -60], feed: 5000 })
  const status = () => call<RunStatus>('run.status.get')
  await expect.poll(async () => (await status()).mpos[2], { timeout: 30_000 }).toBeCloseTo(-61, 2)
  await expect(machine.getByText('Idle')).toBeVisible()
  await call('run.workZero.set', { axes: ['x', 'y', 'z'] })
  await trace(page)

  // ── Cut is chosen; Air pass takes the stock top, the view shows both paths ───────────────────
  const view = page.locator('[data-toolpath-segments]')
  await expect(view).toHaveAttribute('data-toolpath-segments', /^[1-9]/)
  const planned = Number(await view.getAttribute('data-toolpath-segments'))
  await inspector.getByRole('button', { name: 'Start run' }).click()
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const kind = (name: string) =>
    preflight.getByRole('radiogroup', { name: 'Run', exact: true }).getByRole('radio', { name })
  await expect(kind('Cut')).toBeChecked()
  await kind('Air pass').click()
  await preflight.getByRole('textbox', { name: 'Stock top' }).fill('1.5')
  await preflight.getByRole('textbox', { name: 'Stock top' }).press('Enter')
  const startAir = preflight.getByRole('button', { name: 'Start air pass', exact: true })
  await expect(preflight.getByText('Lowest point 2.000 mm over the stock')).toBeVisible()
  await expect(startAir).toBeEnabled()
  await expect(view).toHaveAttribute('data-toolpath-segments', String(2 * planned))
  await expect(view).toHaveAttribute('data-toolpath-done', String(planned))
  await shots(page, 'file-preflight')

  // ── Both tool changes keep the tool ─────────────────────────────────────────────────────────
  await startAir.click()
  const complete = inspector.getByText(/^Air pass complete/)
  for (const n of [1, 2]) {
    const wait = page.getByRole('dialog', { name: `Tool change ${n} · Air pass` })
    await expect(wait).toBeVisible({ timeout: 60_000 })
    const keep = wait.getByRole('button', { name: 'Keep this tool' })
    if (n === 1) {
      // the tool still touches the zero surface and the file goes across first: refused
      await keep.click()
      await expect(wait.getByRole('alert')).toContainText('Raise the tool to Z 3.500 mm or more')
      await shots(page, 'file-wait')
      await call('run.machine.jog', { by: [0, 0, 20], feed: 1000 })
      await expect
        .poll(async () => (await status()).wpos[2], { timeout: 30_000 })
        .toBeCloseTo(20, 2)
      // at 1×, so the run does not reach the next tool change, whose dialog hides the panel, before
      // the panel is read (at 10× it did on CI, run 49235298449)
      await call('run.timeScale.set', { scale: 1 })
    }
    await keep.click()
    await expect(wait).toBeHidden()
    if (n === 1) {
      await expect(
        page.getByRole('tabpanel', { name: 'gCode' }).locator('mark').first(),
      ).toHaveText(/^Z/)
      await shots(page, 'file-running')
      await call('run.timeScale.set', { scale: 10 })
    }
  }
  await expect(complete).toBeVisible({ timeout: 120_000 })
  const { air } = await traced(page)
  expect(air.maxSpindle).toBe(0)
  expect(air.minAway).toBeGreaterThanOrEqual(3.5 - 1e-3)
  expect((await status()).lastRun).toBeUndefined()

  // ── From a line: the lead-in and the rest stay up too ───────────────────────────────────────
  await inspector.getByRole('button', { name: 'Start the cut' }).click()
  await expect(kind('Cut')).toBeChecked()
  await kind('Air pass').click()
  await expect(preflight.getByRole('textbox', { name: 'Stock top' })).toHaveValue('1.500')
  const startAt = preflight.getByRole('combobox', { name: 'Start at' })
  await startAt.click()
  await page.getByRole('option').nth(2).click()
  const fromLine = preflight.getByRole('button', { name: /^Start air pass at line \d+$/ })
  await expect(fromLine).toBeEnabled({ timeout: 30_000 })
  await shots(page, 'file-line')
  await fromLine.click()
  for (;;) {
    const wait = page.getByRole('dialog', { name: /^Tool change \d+ · Air pass$/ })
    await expect(wait.or(complete)).toBeVisible({ timeout: 60_000 })
    if (await complete.isVisible()) break
    const keep = wait.getByRole('button', { name: 'Keep this tool' })
    await keep.click()
    await expect(wait).toBeHidden()
  }
  const second = await traced(page)
  expect(second.air.maxSpindle).toBe(0)
  expect(second.air.minAway).toBeGreaterThanOrEqual(3.5 - 1e-3)
  expect(second.cut.states).toEqual([])
  expect((await status()).lastRun).toBeUndefined()
  expect(dfyom.rendererErrors).toEqual([])
})
