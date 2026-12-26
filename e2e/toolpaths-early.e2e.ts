// DF1352 in the built app, hidden like every window: a synthetic block with two adaptive pockets,
// whose notes compare other cuts ("Cuts compared", "Roughing suggestions") for longer than the
// toolpaths take. The toolpaths, their time and Export are there while those trials still run, the
// status bar names what goes on, and a note that comes at the end moves no field.
// Doc: docs/architecture/workers.md#the-trials-after-the-toolpaths-df1352
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

/** The adaptive pockets' or the roughing's note. */
const NOTE = /^(Adaptive: .+, offset .+|Rough first)/

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A 6061 block with two adaptive pockets, a Ø6 (theirs) and a Ø10 (the roughing suggestion's). */
async function twoPockets(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '180',
      width: '110',
      thickness: '15',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  for (const [name, diameter] of [
    ['Flat 6', '6'],
    ['Flat 10', '10'],
  ])
    await call('library.tool.add', {
      values: {
        name,
        type: 'flatEndMill',
        diameter,
        fluteLength: '25',
        overallLength: '60',
        // two flutes: one that clogs in aluminium is never suggested for roughing (TP4)
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [],
      },
    })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '2000', y: '2000', z: '600' },
      spindle: { control: 'gcode', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Early', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  for (const [x, length] of [
    ['50', '76'],
    ['134', '70'],
  ])
    await call('design.pocket.add', {
      partId,
      on: 'stock.top',
      shape: { kind: 'rectangle', center: [x, '55'], length, width: '90', cornerRadius: '4' },
      depth: '8',
    })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { operations } = await call<{ operations: { id: string }[] }>('plan.operation.list', {
    planId,
  })
  for (const o of operations)
    await call('plan.operation.update', {
      planId,
      planOperationId: o.id,
      passes: [{ type: 'clear', params: { clearing: 'adaptive' } }],
    })
}

interface JobInfo {
  readonly name: string
  readonly state: string
  readonly ready?: { readonly trials: string }
}

/** The last generation: `comparing` while only the trials of the notes run. */
async function generation(page: Page): Promise<string> {
  const { jobs } = await bridgeCall<{ jobs: JobInfo[] }>(page, 'job.list')
  const j = jobs.filter((x) => x.name === 'plan.toolpath.generate').at(-1)
  if (j === undefined) return 'none'
  return j.state === 'running' && j.ready?.trials === 'running' ? 'comparing' : j.state
}

test('the toolpaths are shown while the cuts of the notes are still compared @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await twoPockets(page)
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const status = page.getByRole('contentinfo')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const generate = navigator.getByRole('button', { name: 'Generate toolpaths' })
  await generate.click()

  // ── the toolpaths, the plan's time and the export are there, the trials go on ─────────────
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  expect(await generation(page)).toBe('comparing')
  await expect(page.locator('[data-toolpath-segments]')).toHaveAttribute(
    'data-toolpath-segments',
    /^[1-9]/,
  )
  await expect(navigator.locator('[data-plan-total]')).toBeVisible()
  await expect(navigator.getByRole('button', { name: /^Export/ })).toBeEnabled()
  await expect(generate).toBeEnabled()
  // quiet: one line in the status bar
  await expect(status.getByRole('button', { name: /Compare cuts for notes/ })).toBeVisible()
  await expect(status.getByText('Generating toolpaths…')).toBeHidden()

  // ── the note arrives at the end; the fields under the Checks stay where they are ──────────
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const field = inspector.getByRole('region', { name: 'Tool', exact: true })
  await expect(field).toBeVisible()
  await page.mouse.move(640, 400)
  const before = (await field.boundingBox())!.y
  expect(await generation(page)).toBe('comparing')
  const note = inspector.getByText(NOTE).first()
  await expect(note).toBeHidden()
  await expect.poll(() => generation(page), { timeout: 120_000 }).toBe('finished')
  await expect(note).toBeVisible()
  expect((await field.boundingBox())!.y).toBeCloseTo(before, 0)
  await expect(status.getByRole('button', { name: /Compare cuts for notes/ })).toBeHidden()

  expect(dfyom.rendererErrors).toEqual([])
})
