// DF1294 in the built app, hidden like every window: a drilling made a spot in the inspector, sized
// by its depth, its V-bit chosen, repeated over a grid, and cut in one operation before the holes.
// With DFYOM_SPOT_SHOTS=<dir> it writes captures.
// Doc: docs/modes/design.md#spot-df1294
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, makeClones, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SPOT_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('a V-bit spots hole centres before the drill @plan', async ({ dfyom }) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const shoot = async (name: string) => {
    if (SHOTS === undefined) return
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/${name}.png` })
  }

  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '6',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const preset = (more: object) => [
    {
      name: 'Alu',
      materialClass: 'aluminum',
      spindleSpeed: '10000',
      feedRate: '300',
      plungeRate: '100',
      ...more,
    },
  ]
  const common = { overallLength: '60', fluteCount: '2', toolMaterial: 'carbide' }
  await call(page, 'library.tool.add', {
    values: {
      ...common,
      name: 'V-bit 90°',
      type: 'chamferMill',
      diameter: '6',
      angle: '90',
      tipDiameter: '0.2',
      fluteLength: '10',
      presets: preset({ stepdown: '1' }),
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      ...common,
      name: 'Drill 3',
      type: 'drill',
      diameter: '3',
      pointAngle: '118',
      fluteLength: '30',
      presets: preset({}),
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '400', y: '400', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '12000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call(page, 'project.create', { name: 'Plate', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  // the holes first, so that the plan has to put the spots before them
  await call(page, 'design.drilling.add', { partId, center: ['20', '15'], diameter: '3' })
  await call(page, 'design.clones.add', {
    partId,
    source: { operationIds: ['drill1'] },
    rows: [{ kind: 'grid', cols: 3, rows: 2, du: '30', dv: '30' }],
  })
  const { operationId } = await call<{ operationId: string }>(page, 'design.drilling.add', {
    partId,
    center: ['20', '15'],
    diameter: '3',
  })

  // ── the inspector: Bottom Spot, the depth, the V-bit ─────────────────────────────────────
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+1')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const drilling = async () =>
    (
      await call<{
        part: {
          operations: { id: string; name: string; bottom?: string; diameter?: { source: string } }[]
        }
      }>(page, 'design.part.get', { partId })
    ).part.operations.find((o) => o.id === operationId)!
  const { name } = await drilling()
  const row = navigator.getByRole('button', { name: new RegExp(`^${name}(?!.*clones)`) }).first()
  await row.click()
  await expect(inspector.getByRole('heading', { name })).toBeVisible()
  await inspector.getByRole('combobox', { name: 'Bottom' }).click()
  await page.getByRole('option', { name: 'Spot', exact: true }).click()
  await expect.poll(async () => (await drilling()).bottom).toBe('spot')
  await inspector.getByRole('combobox', { name: 'Tool', exact: true }).click()
  await page.getByRole('option', { name: /V-bit 90°/ }).click()
  // the 0.2 mm tip counts: 0.2 + 2 × 1
  await setField(inspector, 'Depth', '1')
  await expect.poll(async () => (await drilling()).diameter?.source).toBe('2.2 mm')
  await expect(inspector.getByRole('combobox', { name: 'Diameter', exact: true })).toHaveValue(
    /2\.2/,
  )
  await expect(inspector.getByRole('combobox', { name: 'V-bit angle' })).toHaveValue(/90/)
  await shoot('inspector')

  // ── many centres at once ─────────────────────────────────────────────────────────────────
  await row.click({ button: 'right' })
  await makeClones(page, 'Grid')
  await setField(inspector, 'Columns', '3')
  await setField(inspector, 'Rows', '2')
  await setField(inspector, 'Column spacing (X)', '30')
  await setField(inspector, 'Row spacing (Y)', '30')
  await inspector.getByRole('button', { name: 'Make clones' }).click()
  await expect(navigator.getByRole('button', { name: /clones, ×6/ })).toHaveCount(2)

  // a spot on every hole's centre, and nothing to say about either
  const { part } = await call<{
    part: { operations: { bottom?: string; center: { exact: unknown }[] }[] }
  }>(page, 'design.part.get', { partId })
  const centres = (spot: boolean) =>
    part.operations
      .filter((o) => (o.bottom === 'spot') === spot)
      .map((o) => JSON.stringify(o.center.map((c) => c.exact)))
      .sort()
  expect(centres(true)).toHaveLength(6)
  expect(centres(true)).toEqual(centres(false))
  expect(await call(page, 'design.warning.list', { partId })).toMatchObject({ warnings: [] })

  // ── the plan: one operation of six spots, then the holes ─────────────────────────────────
  await call(page, 'project.apply')
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { plan } = await call<{
    plan: { setups: { operations: { designOperationIds: string[] }[] }[] }
  }>(page, 'plan.get', { planId })
  const operations = plan.setups.flatMap((s) => s.operations)
  expect(operations.map((o) => o.designOperationIds.length)).toEqual([6, 6])
  expect(operations[0]!.designOperationIds).toContain(operationId)
  await page.keyboard.press('ControlOrMeta+2')
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  const { warnings } = await call<{ warnings: { severity: string; message: string }[] }>(
    page,
    'plan.warning.list',
    { planId },
  )
  expect(warnings.filter((w) => w.severity === 'error').map((w) => w.message)).toEqual([])
  await shoot('plan')
  expect(dfyom.rendererErrors).toEqual([])
})
