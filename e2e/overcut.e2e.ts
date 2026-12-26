// The overcut check in the built app, hidden like every window: a groove cut with a wider V-bit than
// the design's stops the export and Start run?, each with Continue anyway. With
// DFYOM_OVERCUT_SHOTS=<dir> it writes light and dark captures.
// Doc: docs/architecture/stock-model.md#overcut-check
import { existsSync } from 'node:fs'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_OVERCUT_SHOTS']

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

test('an overcut stops the export and the start of a run until Continue anyway @plan @run', async ({
  dfyom,
}) => {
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
  // a 60° groove in the design, and the 90° V-bit that cuts it wider
  const [narrow, wide] = await Promise.all(
    ['60', '90'].map(async (angle) =>
      call<{ id: string }>(page, 'library.tool.add', {
        values: {
          name: `V-bit ${angle}`,
          type: 'chamferMill',
          diameter: '6',
          angle: `${angle}°`,
          fluteLength: '5',
          overallLength: '50',
          fluteCount: '2',
          toolMaterial: 'carbide',
          presets: [
            {
              name: 'Alu',
              materialClass: 'aluminum',
              spindleSpeed: '10000',
              feedRate: '400',
              plungeRate: '100',
              stepdown: '1',
            },
          ],
        },
      }),
    ),
  )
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
  const { operationId } = await call<{ operationId: string }>(page, 'design.line.add', {
    partId,
    paths: [{ segment: { start: ['20', '20'], end: ['80', '20'] } }],
    depth: '2',
  })
  await call(page, 'design.operation.tool.set', {
    partId,
    operationId,
    tool: { kind: 'specific', toolLibraryItemId: narrow!.id },
  })
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { plan } = await call<{
    plan: { setups: { operations: { id: string }[] }[] }
  }>(page, 'plan.get', { planId })
  await call(page, 'plan.tool.assign', {
    planId,
    planOperationId: plan.setups[0]!.operations[0]!.id,
    toolLibraryItemId: wide!.id,
  })
  await page.getByRole('radio', { name: 'Plan' }).click()
  const { jobId } = await call<{ jobId: string }>(page, 'plan.toolpath.generate', { planId })
  await call(page, 'job.wait', { jobId })

  // ── the export ──────────────────────────────────────────────────────────────────────────────
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await shoot(page, 'plan')
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  const refused = page.getByRole('dialog', { name: 'The gCode could not be exported' })
  await expect(refused.getByRole('alert')).toContainText('into the part', { timeout: 60_000 })
  expect(existsSync(`${dfyom.dataDir}/plate.nc`)).toBe(false)
  await shoot(page, 'export')
  await refused.getByRole('button', { name: 'Continue anyway' }).click()
  const done = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(done).toContainText('Cuts into the part', { timeout: 60_000 })
  expect(existsSync(`${dfyom.dataDir}/plate.nc`)).toBe(true)
  await done.getByRole('button', { name: 'Close' }).click()

  // ── the run ─────────────────────────────────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Run' }).click()
  await call(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 'max',
    prepare: true,
  })
  // the start itself refuses it, whoever asks
  const asked = await call<{ jobId: string }>(page, 'run.job.start', { planId })
  const stopped = await call<{ outcome?: { ok: boolean; error?: { code: string } } }>(
    page,
    'job.wait',
    { jobId: asked.jobId },
  )
  expect(stopped.outcome).toMatchObject({ ok: false, error: { code: 'plan.overcut' } })
  await page.keyboard.press('Escape')
  await page
    .getByRole('complementary', { name: 'Inspector' })
    .getByRole('button', { name: 'Start run' })
    .click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const overcut = preflight.getByRole('region', { name: 'Cuts into the part' })
  await expect(overcut).toContainText('into the part', { timeout: 60_000 })
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeDisabled()
  await shoot(page, 'run')
  await overcut.getByRole('checkbox', { name: 'Continue anyway' }).click()
  await expect(start).toBeEnabled()
  await start.click()
  await expect(preflight).toBeHidden()
  await expect
    .poll(
      async () =>
        (
          await call<{ jobs: { jobId: string; name: string; outcome?: { ok: boolean } }[] }>(
            page,
            'job.list',
          )
        ).jobs.some(
          (j) => j.name === 'run.job.start' && j.jobId !== asked.jobId && j.outcome?.ok !== false,
        ),
      { timeout: 30_000 },
    )
    .toBe(true)
})
