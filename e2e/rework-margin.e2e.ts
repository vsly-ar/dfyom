// Rework margin (hardening DF246, user report TG 2026-12-07) in the built app: cloned pockets in
// aluminium, cut by a run (its mark, as Run sends it), then widened 9.82 → 9.9 mm (and shortened
// to 15.5, the user's second run) and replanned.
// 0.5.180 helixed down through the old pockets' air from the top; now each clone's clearing
// starts with a rapid to just above its rework margin (the old floor less 0.5 mm) and cuts only
// that margin, and the Plan dock's Clearing row reads Rework (its depth in the tooltip and the
// params, its (i) to the article). DF249: the second run's mark keeps the first run, so the
// user's next edit (16 × 9.9, 5.7 deep) lies within both runs' cut: only the margin and the new
// depth. Windows stay hidden (app.fixture.ts).
// Docs: docs/modes/cut-state.md#rework-margin-df246,
// docs/modes/cut-state.md#run-marks-remember-every-run-df249, docs/conventions/testing.md#end-to-end
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test, planDockTab } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const pocketShape = (width: string, length = '16') => ({
  kind: 'rectangle',
  center: ['12.5', '12.5'],
  length,
  width,
  cornerRadius: '3.5',
})

/** The library, an aluminium part with Pocket 1 (16 × 9.82, 5 deep) cloned twice, its plan. */
async function clonedPocketPlan(page: Page): Promise<{ partId: string; planId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '85',
      width: '25',
      thickness: '10',
      material: { name: '6063A', class: 'aluminum' },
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
          name: 'Aluminium',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '800',
          plungeRate: '200',
          stepdown: '1',
          stepover: '2',
        },
      ],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '60' },
      maxFeedRate: { x: '3000', y: '3000', z: '600' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Plate', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', { partId, shape: pocketShape('9.82'), depth: '5' })
  await call('design.clones.add', {
    partId,
    source: { operationIds: ['pocket1'] },
    rows: [{ kind: 'offset', count: 2, du: '25', dv: '0' }],
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  return { partId, planId }
}

test('a run-cut pocket widened: the clearing reworks only the margin above the old floor @design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const { partId, planId } = await clonedPocketPlan(page)
  const exportProgram = async (name: string): Promise<string> => {
    const target = join(dfyom.dataDir, name)
    await bridgeCall(page, 'plan.export', { planId, target })
    return readFileSync(target, 'utf8')
  }
  // the run's program: every clone helixes in from the top
  expect(await exportProgram('run.nc')).toMatch(/^G1 Z0 F/m)

  // the run marks the clones cut; the user widens the pockets
  await bridgeCall(page, 'design.part.update', {
    partId,
    alreadyCut: ['clones1'],
    cutByRun: planId,
  })
  await bridgeCall(page, 'project.apply', {})
  await bridgeCall(page, 'design.pocket.update', {
    partId,
    operationId: 'pocket1',
    shape: pocketShape('9.9', '15.5'),
  })
  await bridgeCall(page, 'project.apply', {})

  const recut = await exportProgram('recut.nc')
  // each clone: a rapid to 0.5 mm above the margin, its feed only from Z −4.5 down to the floor
  expect(recut.match(/^Z-4\nG1 Z-4\.5 F/gm)).toHaveLength(3)
  expect(recut).not.toMatch(/^G1 Z0 F/m)
  const feedZ = [...recut.matchAll(/^G[123]\b.*Z(-?[\d.]+)/gm)].map((m) => Number(m[1]))
  expect(Math.max(...feedZ)).toBeLessThanOrEqual(-4.5)
  expect(Math.min(...feedZ)).toBeCloseTo(-5, 6)

  // Plan: the Clearing row reads Rework, from 4.5 mm
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: planDockTab('Passes') }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  const clearing = passes.getByRole('button', { name: /^Clearing, .*Rework from 4\.5 mm/ })
  await expect(clearing).toBeVisible({ timeout: 30_000 })
  await expect(clearing).toContainText('Rework')
  await expect(passes.getByRole('button', { name: /^Walls/ })).not.toContainText('Rework')
  await expect(dock.getByText('Rework from 4.5 mm', { exact: true }).first()).toBeVisible()
  await expect(dock.getByRole('button', { name: 'About Rework' })).toBeVisible()

  // DF249: the widened clones are run and marked anew as Run sends it (`recut`); the mark keeps
  // the first run. The user's edit back to 16 long, 5.7 deep: 0.25 mm per end beyond the second
  // run, but the first cut 16 long – against both, nothing above the margin
  await bridgeCall(page, 'design.part.update', {
    partId,
    alreadyCut: ['clones1'],
    cutByRun: planId,
    recut: ['clones1'],
  })
  await bridgeCall(page, 'project.apply', {})
  await bridgeCall(page, 'design.pocket.update', {
    partId,
    operationId: 'pocket1',
    shape: pocketShape('9.9'),
    depth: '5.7',
  })
  await bridgeCall(page, 'project.apply', {})
  const both = await exportProgram('both-runs.nc')
  expect(both).not.toMatch(/^G1 Z0 F/m)
  expect(both.match(/^Z-4\nG1 Z-4\.5( F[\d.]+)?$/gm)).toHaveLength(3)
  const bothZ = [...both.matchAll(/^G[123]\b.*Z(-?[\d.]+)/gm)].map((m) => Number(m[1]))
  expect(Math.max(...bothZ)).toBeLessThanOrEqual(-4.5)
  expect(Math.min(...bothZ)).toBeCloseTo(-5.7, 6)

  // DF246 follow-up (0.5.189: "made the pockets a bit deeper and it started the usual slow helix
  // down through the air"): 0.25 mm longer per end than either run (more than the walls'
  // allowance), 5.7 deep. The levels above the margin cut only the ends' rings; each clone still
  // rapids down to the margin and clears from there to the new floor
  await bridgeCall(page, 'design.pocket.update', {
    partId,
    operationId: 'pocket1',
    shape: pocketShape('9.9', '16.5'),
    depth: '5.7',
  })
  await bridgeCall(page, 'project.apply', {})
  const deeper = await exportProgram('deeper.nc')
  expect(deeper).not.toMatch(/^G1 Z0 F/m)
  expect(deeper.match(/^Z-4\nG1 Z-4\.5( F[\d.]+)?$/gm)).toHaveLength(3)
  const deeperZ = [...deeper.matchAll(/^G[123]\b.*Z(-?[\d.]+)/gm)].map((m) => Number(m[1]))
  expect(Math.min(...deeperZ)).toBeCloseTo(-5.7, 6)
})
