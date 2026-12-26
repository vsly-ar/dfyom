// DF1411 in the built app, hidden like every window: four Lines designed with one V-bit and cut with
// another are one card, in Plan and in the export's dialog; a spot under a hole is none. With
// DFYOM_VBIT_SHOTS=<dir> it writes light and dark captures.
// Doc: docs/modes/plan-v0.2.md#a-v-bit-of-another-angle-df1404
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_VBIT_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const scheme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      const { document } = globalThis as unknown as {
        document: { documentElement: { setAttribute(n: string, v: string): void } }
      }
      document.documentElement.setAttribute('data-theme', t)
    }, scheme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/${name}-${scheme}.png` })
  }
}

test('V-bits of another angle are one card in Plan and in the export @plan', async ({ dfyom }) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await dfyom.app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = (() =>
      Promise.resolve({
        canceled: false,
        filePath: `${folder}/plate.nc`,
      })) as typeof dialog.showSaveDialog
  }, dfyom.dataDir)

  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '100',
      width: '40',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const vBit = (angle: string) =>
    call<{ id: string }>(page, 'library.tool.add', {
      values: {
        name: `V-bit ${angle}°`,
        type: 'chamferMill',
        diameter: '6',
        angle,
        fluteLength: '10',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [
          {
            name: 'Alu',
            materialClass: 'aluminum',
            spindleSpeed: '10000',
            feedRate: '800',
            plungeRate: '200',
            stepdown: '1',
          },
        ],
      },
    })
  const [designed, used] = [await vBit('60'), await vBit('90')]
  await call(page, 'library.tool.add', {
    values: {
      name: 'Drill 6',
      type: 'drill',
      diameter: '6',
      pointAngle: '118',
      fluteLength: '30',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'hss',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '3000',
          feedRate: '100',
          plungeRate: '100',
        },
      ],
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
  const line = async (x: number) => {
    const { operationId } = await call<{ operationId: string }>(page, 'design.line.add', {
      partId,
      paths: [{ segment: { start: [`${x}`, '20'], end: [`${x + 0.2}`, '20'] } }],
      depth: '1',
    })
    await call(page, 'design.operation.tool.set', {
      partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: designed.id },
    })
    return operationId
  }
  const lines: string[] = []
  for (const x of [15, 30, 45, 60, 80]) lines.push(await line(x))
  // the last one is the spot of this hole
  await call(page, 'design.drilling.add', { partId, center: ['80.1', '20'], diameter: '6' })
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { plan } = await call<{
    plan: { setups: { operations: { id: string; designOperationIds: string[] }[] }[] }
  }>(page, 'plan.get', { planId })
  for (const op of plan.setups.flatMap((s) => s.operations))
    if (op.designOperationIds.some((id) => lines.includes(id)))
      await call(page, 'plan.tool.assign', {
        planId,
        planOperationId: op.id,
        toolLibraryItemId: used.id,
      })
  await page.getByRole('radio', { name: 'Plan' }).click()
  const { jobId } = await call<{ jobId: string }>(page, 'plan.toolpath.generate', { planId })
  await call(page, 'job.wait', { jobId })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await expect(page.getByText('V-bit angle differs from the design')).toHaveCount(1)
  await shoot(page, 'plan')
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  // the wider grooves are cut into the part too (docs/architecture/stock-model.md#continue-anyway)
  await page
    .getByRole('dialog', { name: 'The gCode could not be exported' })
    .getByRole('button', { name: 'Continue anyway' })
    .click({ timeout: 60_000 })
  const done = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(done).toBeVisible({ timeout: 60_000 })
  await page.waitForTimeout(700)
  await expect(done.getByText('V-bit angle differs from the design')).toHaveCount(1)
  await expect(
    done
      .getByRole('listitem')
      .filter({ hasText: 'V-bit angle differs from the design' })
      .getByRole('button', { name: '4 operations' }),
  ).toBeVisible()
  await shoot(page, 'export')
})
