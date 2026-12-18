// The user's "Facing 302x100" case (hardening DF255–DF258) in the built app, hidden like every
// window: a 302.3 × 102 mm plate faced with a Ø6.33 flat on a 300 × 200 mm machine, its overshoot
// 999 mm. Plan shows the travel error on the Overshoot field (a main field now), the export is
// refused; the field's fix clips X, then Y, to the work area: the export goes through and the
// plate's X strip past the work area is named on Clip to work area. The pass's toolpath numbers
// show under its params, and the Feeds tab's stepover takes "40%". With DFYOM_DF256_SHOTS=<dir> it
// writes the review captures (1280 × 800, light and dark).
// Docs: docs/modes/stock-placement.md#toolpaths-against-the-travel-df255,
// docs/modes/plan-v0.1.md#overshoot-clipped-to-the-work-area-df256,
// docs/plans/proposal-plan-workbench.md#pass-stats-df257,
// docs/architecture/quantities.md#percent-of-the-tool-diameter-df258,
// docs/architecture/grbl.md#one-travel-envelope-df259
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, openInspectorGroup } from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_DF256_SHOTS']

async function rawCall(page: Page, name: string, args: object = {}): Promise<CallReply> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  return page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
}

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await rawCall(page, name, args)
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures, the dock at its tallest and `subject` scrolled into it. */
async function shoot(page: Page, name: string, subject?: Locator, dock = true): Promise<void> {
  if (SHOTS === undefined) return
  const resize = page.getByRole('separator', { name: 'Resize the dock' })
  if (dock) {
    await resize.focus()
    await resize.press('End')
    await page.waitForTimeout(300)
  }
  await subject?.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.mouse.move(1, 1)
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
  if (dock) await resize.dispatchEvent('dblclick')
}

/** The user's plate (or a longer one), tool and machine; a facing over the whole top. */
async function facingPlan(page: Page, length = '302.3'): Promise<{ planId: string }> {
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length,
      width: '102',
      thickness: '10.1',
      material: { name: 'Pine', class: 'softwood' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6.33',
      type: 'flatEndMill',
      diameter: '6.33',
      fluteLength: '22',
      overallLength: '60',
      fluteCount: '3',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020 Nova',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '500' },
      rigidity: 'hobby',
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'project.create', { name: 'Facing 302x100', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.5' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { planId }
}

/** Plan mode with Facing 1 selected; the dock's Passes tab. */
async function selectFacing(page: Page): Promise<Locator> {
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Facing 1/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Facing 1' })).toBeVisible()
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  return dock
}

test('DF255–DF258: 999 mm overshoot refused, clipped to the work area, stats, 40% stepover @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await facingPlan(page)
  const dock = await selectFacing(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const generate = async () => {
    await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
    await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  }

  // DF256: Overshoot is a main field (no More row); Clip to work area beside it
  const facing = dock.getByRole('region', { name: 'Facing' })
  const overshoot = facing.getByLabel('Overshoot', { exact: true }).and(facing.locator('input'))
  await expect(overshoot).toBeVisible()
  await expect(facing.getByRole('button', { name: /^More/ })).toHaveCount(0)
  const clip = facing.getByRole('radiogroup', { name: 'Clip to work area' })
  await expect(clip.getByRole('radio', { name: 'Off' })).toBeChecked()
  await overshoot.fill('999')
  await overshoot.press('Enter')
  await overshoot.blur()
  await expect(overshoot).toHaveValue(/^999/)

  // DF255: generated, the toolpath past the travel is an error on the Overshoot field
  await generate()
  const travelX = facing.getByText('Past the X travel')
  await expect(travelX).toBeVisible()
  await expect(facing.getByText('Past the Y travel')).toBeVisible()
  const list = await call<{ warnings: { severity: string; rule: string; field?: string }[] }>(
    page,
    'plan.warning.list',
    { planId },
  )
  expect(
    list.warnings
      .filter((w) => w.rule === 'travel' && w.field === 'strategy.overshoot')
      .map((w) => w.severity),
  ).toEqual(['error', 'error'])
  // the export refuses it
  const refused = await rawCall(page, 'plan.export', {
    planId,
    target: join(dfyom.dataDir, 'refused.nc'),
    confirm: true,
  })
  expect(refused.ok).toBe(false)
  expect((refused as Extract<CallReply, { ok: false }>).error.code).toBe('plan.check')
  await shoot(
    page,
    'df255-overshoot-error',
    facing.getByRole('button', { name: 'Clip X to work area' }),
  )

  // the field's fix clips X, then Y
  await facing.getByRole('button', { name: 'Clip X to work area' }).click()
  await expect(clip.getByRole('radio', { name: 'X', exact: true })).toBeChecked()
  // the toolpath's findings wait for the next Generate (as every toolpath check)
  await generate()
  await expect(facing.getByText('Past the X travel')).toHaveCount(0)
  await expect(facing.getByText('Past the Y travel')).toBeVisible()
  await facing.getByRole('button', { name: 'Clip Y to work area' }).click()
  await expect(clip.getByRole('radio', { name: 'X Y' })).toBeChecked()

  // generated again: no travel error; X 302.3 mm on 300: the strip out of reach is named (b),
  // Y 102 mm on 200: only the overshoot clipped (a)
  await generate()
  await expect(facing.getByText('Past the X travel')).toHaveCount(0)
  // (a) Y: 102 mm on 200: only the overshoot is clipped. X: 302.3 mm on 300 (DF259): the work
  // zero (the plate's left edge) stays where the tool reaches, so the right strip past the
  // tool's reach is named
  await expect(facing.getByText('Stock past the Y work area')).toHaveCount(0)
  await expect(facing.getByText('Stock past the X work area')).toBeVisible()
  await call(page, 'plan.export', {
    planId,
    target: join(dfyom.dataDir, 'clipped.nc'),
    confirm: true,
  })

  // DF257: the pass's toolpath numbers under its params, X within the travel less the margins
  // DF893 PR3: in the closed Stats accordion
  const stats = (await openInspectorGroup(dock, 'Stats')).getByRole('table', {
    name: 'toolpath numbers',
  })
  await expect(stats).toBeVisible()
  await expect(stats.getByRole('rowheader', { name: 'Levels' })).toBeVisible()
  const range = await stats.locator('tr[data-stat="X"] td').first().innerText()
  const [lo, hi] = range
    .replace(/ mm$/, '')
    .split(' … ')
    .map((v) => Number(v.replace('−', '-')))
  expect(hi! - lo!).toBeLessThanOrEqual(299 + 1e-6)
  await shoot(page, 'df256-clip-and-stats', stats)

  // DF258: the stepover takes 40 % of the tool diameter
  const feeds = dock
  const stepover = feeds.getByLabel('Stepover', { exact: true }).and(feeds.locator('input'))
  await stepover.fill('40%')
  await expect(feeds.getByText('= 2.532 mm (40 % of Ø 6.33 mm)')).toBeVisible()
  await shoot(page, 'df258-stepover-percent', stepover)
  await stepover.press('Enter')
  await expect(stepover).toHaveValue('2.532 mm')
  await stepover.blur()
  expect(dfyom.rendererErrors).toEqual([])
})

test('DF256 (b): a plate wider than the work area, clipped on X: the strip out of reach is named @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await facingPlan(page, '320')
  const dock = await selectFacing(page)
  const facing = dock.getByRole('region', { name: 'Facing' })
  const clip = facing.getByRole('radiogroup', { name: 'Clip to work area' })
  await clip.getByRole('radio', { name: 'X', exact: true }).click()
  await expect(clip.getByRole('radio', { name: 'X', exact: true })).toBeChecked()
  // named before any Generate (from the stock and the work area, not the toolpath)
  await expect(facing.getByText('Stock past the X work area')).toBeVisible()
  const list = await call<{ warnings: { rule: string; params: Record<string, unknown> }[] }>(
    page,
    'plan.warning.list',
    { planId },
  )
  const w = list.warnings.find((x) => x.rule === 'workAreaClip')!
  expect(w.params['axis']).toBe('x')
  // DF259: the work zero (the plate's left edge) where the tool reaches: the strip at the right
  expect(w.params['lo']).toBe(0)
  expect(w.params['hi']).toBeGreaterThan(0)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await call(page, 'plan.export', { planId, target: join(dfyom.dataDir, 'b.nc'), confirm: true })
  await shoot(page, 'df256-stock-past-work-area', facing.getByText('Stock past the X work area'))
  expect(dfyom.rendererErrors).toEqual([])
})

interface StatusView {
  state: string
  mpos: number[]
  workZero: number[]
}

interface Finding {
  rule: string
  params: Record<string, number | string>
}

// Hardening DF259 (the user's report on 0.5.200): the plate clipped to the work area on X and Y
// could not start at any work zero the tool reaches (the clip assumed the zero 1.15 mm past the
// travel's left end). Now the clip keeps the zero reachable and the run's check agrees: with the
// zero at the left end (within 0.5 mm) the run starts; off by 0.8 mm the refusal is an error
// naming X, the overrun and the zero's move.
test('DF259: a facing clipped to the work area starts with the zero at the left end; off, the refusal says by how much @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { planId } = await facingPlan(page)
  const dock = await selectFacing(page)
  const facing = dock.getByRole('region', { name: 'Facing' })
  const clip = facing.getByRole('radiogroup', { name: 'Clip to work area' })
  await clip.getByRole('radio', { name: 'X Y' }).click()
  await expect(clip.getByRole('radio', { name: 'X Y' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  // the pass's X: from the plate's left edge, 299 mm (the travel less 0.5 mm at each end)
  // DF893 PR3: in the closed Stats accordion
  const stats = (await openInspectorGroup(dock, 'Stats')).getByRole('table', {
    name: 'toolpath numbers',
  })
  const xRange = (await stats.locator('tr[data-stat="X"] td').first().innerText())
    .replace(/ mm$/, '')
    .split(' … ')
    .map((v) => Number(v.replace('−', '-')))
  expect(xRange[0]).toBeGreaterThanOrEqual(0)
  expect(xRange[1]).toBeCloseTo(299, 3)

  // Run: the virtual machine (300 × 200 × 80), homed
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(machine.getByText(/^Simulation/)).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
  const status = () => call<StatusView>(page, 'run.status.get')
  /** The work zero at these machine coordinates (G10 L20 at the current position). */
  const zeroAt = async (zero: readonly [number, number, number]) => {
    const { mpos } = await status()
    await call(page, 'run.workZero.set', {
      axes: ['x', 'y', 'z'],
      values: [mpos[0]! - zero[0], mpos[1]! - zero[1], mpos[2]! - zero[2]],
    })
    await expect
      .poll(async () => (await status()).workZero.map((v) => Math.round(v * 1000) / 1000))
      .toEqual([...zero])
  }
  const softLimits = async () =>
    (await call<{ findings: Finding[] }>(page, 'run.job.check', { planId })).findings.filter(
      (f) => f.rule === 'softLimit',
    )
  // Y: the 102 mm plate centred on the 199 mm the clip allows, its zero 49 mm from the front end
  const y = -200 + 49
  // the zero the clip assumes, and 0.5 mm either side: inside the travel
  for (const x of [-299.5, -300, -299]) {
    await zeroAt([x, y, -40])
    expect(await softLimits()).toEqual([])
  }
  await zeroAt([-299.5, y, -40])
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.getByText('Inside the travel at this work zero.')).toBeVisible({
    timeout: 60_000,
  })
  await expect(preflight.getByRole('button', { name: 'Start simulation' })).toBeEnabled()
  await expect(preflight.locator('[data-preflight-refusal]')).toHaveCount(0)

  // 1.8 mm short of the left end (a jog that stopped early): the program ends 0.8 mm past X 0
  await zeroAt([-298.2, y, -40])
  const refusal = preflight.getByRole('alert').and(preflight.locator('[data-preflight-refusal]'))
  await expect(refusal).toBeVisible({ timeout: 60_000 })
  await expect(refusal).toHaveAttribute('data-tone', 'danger')
  await expect(refusal.getByText('Program outside the travel')).toBeVisible()
  await expect(refusal.getByRole('listitem')).toHaveText([
    'X: 0.800 mm past the right end · move zero 0.800 mm left',
  ])
  await expect(preflight.getByText(/^X needs [\d.]+ of 300\.000 mm$/)).toBeVisible()
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeDisabled()
  // the danger tone: the notice's border is the theme's error colour (--danger)
  const colors = await refusal.evaluate((el) => {
    // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
    interface Node {
      style: { color: string }
      append: (n: Node) => void
      remove: () => void
    }
    const g = globalThis as unknown as {
      getComputedStyle: (n: unknown) => { borderTopColor: string; color: string }
      document: { createElement: (t: string) => Node }
    }
    const probe = g.document.createElement('span')
    probe.style.color = 'var(--danger)'
    ;(el as unknown as Node).append(probe)
    const danger = g.getComputedStyle(probe).color
    probe.remove()
    return { border: g.getComputedStyle(el).borderTopColor, danger }
  })
  expect(colors.border).toBe(colors.danger)
  // a modal dialog: the dock stays as it is
  await shoot(page, 'df259-run-refusal', refusal, false)

  // moved as it says: the run starts
  await zeroAt([-299, y, -40])
  await expect(refusal).toHaveCount(0, { timeout: 60_000 })
  await expect(start).toBeEnabled()
  expect(dfyom.rendererErrors).toEqual([])
})
