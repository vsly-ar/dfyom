// The air pass in the real app (docs/modes/run-air-pass.md) on the virtual machine: a pocket plan
// never run has Air pass chosen; it runs to its end with the spindle off and the tool over the
// stock, and reads "Air pass" while it runs (caught at 1×: `atProgress`); nothing of it is kept as
// a run. "Start the cut" opens the pre-flight again with Cut chosen, and the cut turns the spindle
// and goes into the stock. With DFYOM_SHOTS=<dir> the pre-flight, the running state and the end
// go to <dir>/air-pass-{preflight,running,end}-{light,dark}.png. Windows stay hidden (fixture).
// Doc: docs/modes/run-air-pass.md, docs/conventions/testing.md#end-to-end
import type { Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'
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
  maxSpindle: number
  readonly states: string[]
}
type Traced = { dfyom: PreloadApi; airTrace?: { air: Trace; cut: Trace } }

async function trace(page: Page): Promise<void> {
  await page.evaluate(() => {
    const g = globalThis as unknown as Traced
    const none = (): Trace => ({ minZ: Infinity, maxSpindle: 0, states: [] })
    const t = { air: none(), cut: none() }
    g.airTrace = t
    g.dfyom.run.onStatus((s: RunStatus) => {
      if (s.job?.phase !== 'streaming') return
      const of = s.job.airPass === undefined ? t.cut : t.air
      of.minZ = Math.min(of.minZ, s.wpos[2])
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
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await trace(page)

  // ── Never run: the air pass is chosen, 2 mm over the stock at the default lift ──────────────
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const kind = (name: string) =>
    preflight.getByRole('radiogroup', { name: 'Run', exact: true }).getByRole('radio', { name })
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await expect(kind('Air pass')).toBeChecked()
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
            .getByRole('button', { name: 'Continue' })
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
