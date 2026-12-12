// Hardening DF670: touch off Z on a surface with cut holes, in the real app. A plate drilled all
// over with Ø6 holes on a 9 mm grid, then a Line with the 6 mm end mill, is built and planned
// through the bridge. With a Z plate (no probe settings) the Line's run touches off on the top face
// with the plate across the holes (the automatic rule, an info). On a machine whose probe is the
// bit itself nothing is bridged: "Z from" reads "No flat surface" with the error's fix "Pick
// surface"; the dialog picks the top face and a spot on a hole ("Over a cut"), and "Touch off
// here" leaves a warning instead of the error. Windows stay hidden (fixture). Selectors are roles
// and accessible names.
// Doc: docs/modes/z-reference.md#bridged-touch-off-df670
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openInspectorGroup, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

interface ZRun {
  planOperationId: string
  zRef: { surface: string; bridged: boolean; manual: boolean } | null
}
interface Finding {
  code: string
  rule: string
  severity: string
  planOperationId?: string
}

/** The drilled plate and its plan; `probe`: the machine's probe settings. */
async function drilledPlan(page: Page, probe?: object): Promise<{ planId: string; line: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '99',
      width: '54',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const flat6 = await call<{ id: string }>('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [],
    },
  })
  const drill = await call<{ id: string }>('library.tool.add', {
    values: {
      name: 'Drill 6',
      type: 'drill',
      diameter: '6',
      fluteLength: '30',
      overallLength: '66',
      fluteCount: '2',
      pointAngle: '118',
      presets: [],
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
      ...(probe === undefined ? {} : { probe }),
    },
  })
  await call('project.create', { name: 'Drilled plate', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Drilled plate',
    stockLibraryItemId: stock.id,
  })
  await call('design.drilling.add', { partId, center: ['4.5', '4.5'], diameter: '6' })
  await call('design.clones.add', {
    partId,
    source: { operationIds: ['drill1'] },
    rows: [{ kind: 'grid', cols: 11, rows: 6, du: '9', dv: '9' }],
  })
  await call('design.line.add', {
    partId,
    paths: [{ segment: { start: ['10', '27'], end: ['80', '27'] } }],
    depth: '0.5',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const list = () =>
    call<{ operations: { id: string; designOperationIds: string[] }[] }>('plan.operation.list', {
      planId,
    })
  const of = async (d: string) =>
    (await list()).operations.find((o) => o.designOperationIds.includes(d))!.id
  const drillOp = await of('drill1')
  const line = await of('line1')
  await call('plan.tool.assign', { planId, planOperationId: drillOp, toolLibraryItemId: drill.id })
  await call('plan.tool.assign', { planId, planOperationId: line, toolLibraryItemId: flat6.id })
  const count = (await list()).operations.length
  await call('plan.operation.move', { planId, planOperationId: line, toIndex: count - 1 })
  return { planId, line }
}

const zState = async (page: Page, planId: string, line: string) => {
  const w = await bridgeCall<{ zRefs: ZRun[]; warnings: Finding[] }>(page, 'plan.warning.list', {
    planId,
  })
  return {
    run: w.zRefs.find((r) => r.planOperationId === line)!,
    findings: w.warnings
      .filter((f) => f.code === 'plan.zRef' && f.planOperationId === line)
      .map((f) => `${f.rule}:${f.severity}`),
  }
}

test('Z touch-off over M5/M6 holes: bridged by the plate (DF670) @plan', async ({ dfyom }) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const { planId, line } = await drilledPlan(page)
  const z = await zState(page, planId, line)
  expect(z.run.zRef).toMatchObject({ surface: 'stock.top', bridged: true, manual: false })
  expect(z.findings).toEqual(['bridged:info'])

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Line 1/ })
    .click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const group = await openInspectorGroup(inspector, 'Tool setup')
  await expect(group.getByRole('button', { name: /^Z from for .*: Top face · 0 mm/ })).toBeVisible()
  await expect(group.getByRole('button', { name: 'About Touch plate across holes' })).toBeVisible()
  expect(dfyom.rendererErrors).toEqual([])
})

test('Z touch-off with no surface: pick one and confirm (DF670) @plan', async ({ dfyom }) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const { planId, line } = await drilledPlan(page, { kind: 'tool' })
  expect((await zState(page, planId, line)).findings).toEqual(['none:error'])

  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .getByRole('button', { name: /^Line 1/ })
    .click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const group = await openInspectorGroup(inspector, 'Tool setup')
  await expect(group.getByText('No flat surface')).toBeVisible()
  await group.getByRole('button', { name: 'Pick surface' }).click()

  const dialog = page.getByRole('dialog', { name: 'Touch-off surface' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: 'Surface' })).toContainText('Top face')
  await expect(dialog.getByRole('button', { name: 'About Over a cut' })).toHaveCount(0)
  const x = dialog.getByLabel('Touch-off X', { exact: true }).and(dialog.locator('input'))
  const y = dialog.getByLabel('Touch-off Y', { exact: true }).and(dialog.locator('input'))
  await x.fill('49.5')
  await x.press('Enter')
  await y.fill('31.5')
  await y.press('Enter')
  await expect(dialog.getByRole('button', { name: 'About Over a cut' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Touch off here' }).click()
  await expect(dialog).toBeHidden()

  await expect(
    group.getByRole('button', { name: /^Z from for .*: Top face · 0 mm\./ }),
  ).toBeVisible()
  await expect(group.getByRole('button', { name: 'About Touch-off chosen by you' })).toBeVisible()
  const z = await zState(page, planId, line)
  expect(z.run.zRef).toMatchObject({ surface: 'stock.top', manual: true })
  expect(z.findings).toEqual(['manual:warning'])
  expect(dfyom.rendererErrors).toEqual([])
})
