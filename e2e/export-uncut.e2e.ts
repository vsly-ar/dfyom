// DF1399 in the built app, hidden like every window: a pocket with two regions the tool fits and
// one it does not; the export goes on, and its dialog says first what stays uncut. With
// DFYOM_UNCUT_SHOTS=<dir> it writes light and dark captures.
// Doc: docs/modes/safe-links.md#regions-without-a-cut-df1399
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_UNCUT_SHOTS']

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

test('the export dialog says which regions of a pocket stay uncut @plan', async ({ dfyom }) => {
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
  const tool = await call<{ id: string }>(page, 'library.tool.add', {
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
          spindleSpeed: '10000',
          feedRate: '800',
          plungeRate: '200',
          stepdown: '1',
          stepover: '2',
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
  const circle = (x: string, diameter: string) => ({ kind: 'circle', center: [x, '20'], diameter })
  const { shapeId } = await call<{ shapeId: string }>(page, 'design.shape.add', {
    partId,
    items: [circle('20', '12'), circle('50', '4'), circle('80', '12')],
  })
  const { operationId } = await call<{ operationId: string }>(page, 'design.pocket.add', {
    partId,
    shape: { kind: 'named', shapeId, center: ['50', '20'] },
    depth: '2',
  })
  await call(page, 'design.operation.tool.set', {
    partId,
    operationId,
    tool: { kind: 'specific', toolLibraryItemId: tool.id },
  })
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  await page.getByRole('radio', { name: 'Plan' }).click()
  const { jobId } = await call<{ jobId: string }>(page, 'plan.toolpath.generate', { planId })
  await call(page, 'job.wait', { jobId })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await shoot(page, 'plan')
  await navigator.getByRole('button', { name: /^Export .*gCode…$/ }).click()
  const done = page.getByRole('dialog', { name: 'gCode exported' })
  await expect(done).toBeVisible({ timeout: 60_000 })
  // the dialog itself has the focus: no control's tooltip opens over what stays uncut
  await page.waitForTimeout(700)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await shoot(page, 'export')
  const uncut = done.getByRole('list', { name: 'Stays uncut' })
  await expect(uncut.getByRole('listitem')).toHaveCount(1)
  await expect(uncut).toContainText('Pocket 1')
})
