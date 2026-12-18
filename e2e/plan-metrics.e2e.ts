// Stock model SM-11 in the built app, hidden like every window: two pockets on a walnut block,
// Plan's toolpaths generated, the plan's Metrics group in the summary (air, removed, leftover,
// turns, arcs, retracts, stay-down) once the stock is measured, an operation's metrics under its
// Passes tab's toolpath numbers, and plan_get's `metrics` agreeing. With DFYOM_SM11_SHOTS=<dir>
// it writes the review captures (1280 × 800, light and dark).
// Doc: docs/architecture/stock-model.md#optimisation-metrics-sm-11
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, openInspectorGroup } from './app.fixture'

const SHOTS = process.env['DFYOM_SM11_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures of the window as it is (the pointer parked in a corner). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const theme = (t: string | null) =>
    page.evaluate((v) => {
      const el = (
        globalThis as unknown as {
          document: {
            documentElement: {
              setAttribute(n: string, v: string): void
              removeAttribute(n: string): void
            }
          }
        }
      ).document.documentElement
      if (v === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', v)
    }, t)
  await page.mouse.move(1, 1)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/sm11-${name}-${t}.png` })
  }
  await theme(null)
}

/** A walnut block, a flat end mill, a machine; a project with the part. */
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
  await call('project.create', { name: 'Metrics', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Block',
    stockLibraryItemId: stock.id,
  })
  return { partId, machineId: machine.id }
}

interface Metrics {
  truth: string
  operations: { planOperationId: string; removed: number | null }[]
  plan: { removed: number | null; air: { share: number } | null }
}

test("SM-11: the plan's and an operation's metrics, the same in plan_get @plan", async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await library(page)
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: {
      kind: 'rectangle',
      center: ['35', '30'],
      length: '40',
      width: '30',
      cornerRadius: '4',
    },
    depth: '5',
  })
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: { kind: 'circle', center: ['78', '30'], diameter: '20' },
    depth: '3',
  })
  await bridgeCall(page, 'project.apply', {})
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })

  // ── the plan's metrics: nothing selected, the summary's group once measured ─────────────────
  const group = inspector.locator('[data-plan-metrics]')
  await expect(group).toHaveAttribute('data-plan-metrics', 'ready', { timeout: 90_000 })
  for (const row of ['air', 'removed', 'turns', 'arcs', 'retracts', 'stayDown'])
    await expect(group.locator(`tr[data-metric="${row}"]`)).toHaveCount(1)
  await expect(group.locator('tr[data-metric="removed"] td')).toHaveText(/cm³|mm³/)
  await shoot(page, 'plan-metrics')

  // ── plan_get's metrics: the operations and the plan's sums ──────────────────────────────────
  const { metrics } = await bridgeCall<{ metrics?: Metrics }>(page, 'plan.get', { planId })
  expect(metrics?.truth).toBe('ready')
  const ops = metrics!.operations
  expect(ops.length).toBeGreaterThanOrEqual(2)
  for (const o of ops) expect(o.removed!).toBeGreaterThan(0)
  const sum = ops.reduce((s, o) => s + o.removed!, 0)
  expect(Math.abs(metrics!.plan.removed! - sum)).toBeLessThan(5)
  // the rectangle pocket: about 40 × 30 × 5 less its corners (≈ 5 930 mm³)
  expect(ops.some((o) => o.removed! > 5000 && o.removed! < 6500)).toBe(true)

  // ── an operation's metrics under its Passes tab's numbers ───────────────────────────────────
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  const dock = page.getByRole('complementary', { name: 'Inspector' })
  // DF893 PR3: in the closed Stats accordion
  const op = (await openInspectorGroup(dock, 'Stats')).locator('[data-operation-metrics]')
  await expect(op).toHaveAttribute('data-operation-metrics', 'ready', { timeout: 30_000 })
  for (const row of ['air', 'removed', 'load', 'turns', 'arcs'])
    await expect(op.locator(`tr[data-metric="${row}"]`)).toHaveCount(1)
  await expect(op.locator('tr[data-metric="load"] td').first()).toContainText('CV')
  await op.scrollIntoViewIfNeeded()
  await shoot(page, 'operation-metrics')
  expect(dfyom.rendererErrors).toEqual([])
})
