// Stock and part PF6 in the built app, hidden like every window: two parts on one 100 × 60 × 20
// walnut block (Bracket 40 × 40 at (5, 10), Lid 40 × 40 at (55, 10)), each with a pocket on its
// top, Bracket's open into the waste towards Lid. The Plan the part card offers Cut: All parts on
// this stock; the plan cuts both (operations named with their part), its program names both parts
// and runs to the end on the virtual machine. Plan's 3D view outlines both parts' frames, named
// (DF919). Settled, Lid's pocket is moved for this plan only in Lid's own frame (DF916: the plan
// copy's Position X reads 20, not the stock's 75). The run marks both parts cut (DF930: the test
// seam DFYOM_TEST_VIRTUAL_CUT_MARKS=1 counts the virtual machine as real; Mark cut, one step, each
// part by run), Lid's pocket as the plan moved it (DF937). Then Lid's marks are
// cleared and Lid planned alone from New plan for › Lid: the plan keeps Bracket's frame out, its 3D
// view draws Bracket's dashed. With DFYOM_PF6_SHOTS=<dir> it writes the review captures
// (pf6-*.png).
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf6, #run-marks-df930
import { readFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { PartDTO } from '../src/core/design/part.dto'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import {
  closeApp,
  elementShot,
  expect,
  GO_ON,
  homeAndWait,
  launchApp,
  openInspectorGroup,
  test,
} from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_PF6_SHOTS']
const shot = async (target: Locator, name: string): Promise<void> => {
  if (SHOTS !== undefined) await elementShot(target, { path: resolve(SHOTS, `${name}.png`) })
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

interface PlanView {
  plan: {
    name: string
    design: {
      part: { operations: { id: string; name: string }[] }
      parts?: { id: string }[]
      others?: { id: string; name: string }[]
    }
    setups: { id: string; name: string }[]
  }
  operationParts?: Record<string, string[]>
}

/** An operation with a shape, as far as these checks read it. */
interface Centred {
  shape: { center: { source: string; exact: { num: string; den: string } }[] }
}

/** The library, a project and the two parts on one block, Design showing Bracket. */
async function sheet(page: Page): Promise<{ bracket: string; lid: string }> {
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
  await call('library.machine.add', {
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
  await call('project.create', { name: 'Sheet', unitSystem: 'mm' })
  const { partId: bracket } = await call<{ partId: string }>('design.part.add', {
    name: 'Bracket',
    stockLibraryItemId: stock.id,
    frame: { size: ['40', '40'], at: ['5', '10'] },
  })
  const { partId: lid } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    onStockOf: bracket,
    frame: { size: ['40', '40'], at: ['55', '10'] },
  })
  for (const [partId, x] of [
    [bracket, '35'],
    [lid, '20'],
  ] as const)
    await call('design.pocket.add', {
      partId,
      shape: { kind: 'rectangle', center: [x, '20'], length: '10', width: '12', cornerRadius: '4' },
      depth: '2',
    })
  await call('project.apply', {})
  return { bracket, lid }
}

test('PF6: two parts on one stock planned together, run and marked; then one planned alone @plan @run', async () => {
  test.setTimeout(300_000)
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'dfyom-e2e-')))
  // only this launch: the virtual machine's runs count as real for the marks (the test seam)
  process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS'] = '1'
  const dfyom = await launchApp(dataDir).finally(() => {
    delete process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS']
  })
  try {
    await together(dfyom.app, dfyom.rendererErrors)
  } finally {
    await closeApp(dfyom.app)
    await rm(dataDir, { recursive: true, force: true })
  }
})

async function together(
  app: Awaited<ReturnType<typeof launchApp>>['app'],
  rendererErrors: readonly string[],
): Promise<void> {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 900 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { bracket, lid } = await sheet(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })

  // ── Plan the part: Cut, all parts on this stock ─────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const card = page.getByRole('dialog', { name: 'Plan the part' })
  await expect(card.getByRole('combobox', { name: 'Cut' })).toHaveText(/All parts on this stock/)
  await shot(card, 'pf6-plan-start')
  const create = card.getByRole('button', { name: 'Create plan' })
  await expect(create).toBeEnabled()
  await create.click()
  await expect(card).toBeHidden()
  const picker = navigator.getByRole('combobox', { name: 'Plan', exact: true })
  await expect(picker).toHaveText(/Plan 1 · (Bracket, Lid|Lid, Bracket)/)
  const { plans } = await call<{ plans: { id: string }[] }>('plan.list')
  const planId = plans[0]!.id
  const got = await call<PlanView>('plan.get', { planId })
  expect(got.plan.design.parts?.map((p) => p.id).sort()).toEqual([bracket, lid].sort())
  expect(new Set(Object.values(got.operationParts ?? {}).flat())).toEqual(new Set([bracket, lid]))
  // one plan cuts both, each operation named with its part
  const names = got.plan.design.part.operations.map((o) => o.name)
  expect(names).toEqual(expect.arrayContaining(['Pocket 1 · Bracket', 'Pocket 1 · Lid']))
  await expect(navigator.getByText('Pocket 1 · Lid').first()).toBeVisible()
  await page.mouse.move(1, 1)
  await shot(navigator, 'pf6-plan-together')
  const viewport = page.getByRole('region', { name: '3D viewport' })

  // ── DF916: a plan-only edit of Lid's pocket, in Lid's frame (stock X 75 is frame X 20) ──────
  await call('plan.status.set', { planId, status: 'settledDesign' })
  const lidPocket = got.plan.design.part.operations.find((o) => o.name === 'Pocket 1 · Lid')!.id
  await navigator.getByText('Pocket 1 · Lid').first().click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const planCopy = await openInspectorGroup(inspector, 'Part (plan copy)')
  const posX = planCopy.getByLabel('Position X', { exact: true }).and(planCopy.locator('input'))
  await expect(posX).toHaveValue(/^20(\.0+)?$/)
  await posX.fill('22')
  await posX.press('Enter')
  await posX.blur()
  await expect(planCopy.getByText('Edited in plan')).toBeVisible()
  await shot(inspector, 'df916-plan-copy')
  const edited = await call<
    PlanView & { partOperations: Record<string, { part: string; operation: Centred }> }
  >('plan.get', { planId })
  expect(edited.partOperations[lidPocket]).toMatchObject({
    part: lid,
    operation: { id: 'pocket1' },
  })
  expect(edited.partOperations[lidPocket]!.operation.shape.center[0]!.source).toBe('22')
  const merged = edited.plan.design.part.operations.find(
    (o) => o.id === lidPocket,
  ) as unknown as Centred
  expect(merged.shape.center[0]!.exact).toEqual({ num: '77', den: '1' })
  await call('plan.toolpath.generate', { planId })
  // DF919: both parts' frames outlined in Plan's 3D view, named; none left out
  await expect(viewport.locator('[data-planned-part]')).toHaveText(['Bracket', 'Lid'])
  await expect(viewport.locator('[data-neighbour]')).toHaveCount(0)
  await page.waitForTimeout(1500)
  await shot(viewport, 'pf6-plan-together-3d')

  // the program names both parts
  const target = test.info().outputPath('together.nc')
  await call('plan.export', { planId, setupId: got.plan.setups[0]!.id, target, confirm: true })
  const text = readFileSync(target, 'utf8')
  expect(text).toMatch(/Bracket/)
  expect(text).toMatch(/Lid/)

  // ── Run on the virtual machine, to the end ──────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Run' }).click()
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  await call('run.connection.open', { target: 'virtual', planId, timeScale: 'max', prepare: true })
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const go = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(go).toBeEnabled({ timeout: 30_000 })
  await go.click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const complete = page.getByText(/^Run complete: \d+ lines in/)
  for (;;) {
    await expect(waits().or(complete)).toBeVisible({ timeout: 180_000 })
    if (await complete.isVisible()) break
    const title = (await waits().getByRole('heading').first().textContent()) ?? ''
    await waits().getByRole('button', { name: GO_ON }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeHidden()
  }
  const status = await call<RunStatus>('run.status.get')
  expect(status.lastRun?.planId).toBe(planId)
  expect(status.lastRun?.outcome).toBe('done')
  await shot(viewport, 'pf6-run-done')

  // ── DF930: the run marks both parts cut, each by run, in one step ──────────────────────────
  const part = async (partId: string) =>
    (await call<{ part: PartDTO }>('design.part.get', { partId })).part
  const offer = inspector.getByRole('group', { name: 'Already cut' })
  await expect(offer).toContainText(/^Cut: 2 operations/)
  await expect(offer.getByRole('checkbox', { name: 'Pocket 1 · Bracket' })).toBeChecked()
  await expect(offer.getByRole('checkbox', { name: 'Pocket 1 · Lid' })).toBeChecked()
  await offer.getByRole('button', { name: 'Mark cut' }).click()
  await expect(inspector.getByRole('status', { name: 'Already cut' })).toContainText(
    'Marked 2 operations as already cut in Design.',
  )
  for (const id of [bracket, lid]) {
    await expect.poll(async () => (await part(id)).alreadyCut).toEqual(['pocket1'])
    expect((await part(id)).alreadyCutMarks?.['pocket1']).toMatchObject({
      by: 'run',
      fingerprint: expect.any(String),
    })
  }
  // DF937: Lid's as-cut pocket is the plan's, edited, in Lid's frame
  const asCut = (await part(lid)).alreadyCutMarks?.['pocket1']?.asCut ?? []
  const cutPocket = asCut.find((o) => o.id === 'pocket1') as unknown as Centred
  expect(cutPocket.shape.center[0]!.source).toBe('22')
  await call('run.connection.close', {})

  // ── Lid's marks cleared; Lid planned alone keeps Bracket's frame out ────────────────────────
  await call('design.part.update', { partId: lid, alreadyCut: [] })
  await page.getByRole('radio', { name: 'Plan' }).click()
  await navigator.getByRole('button', { name: 'Plan actions' }).click()
  const menu = page.getByRole('menu', { name: 'Plan actions' })
  const group = menu.getByRole('group', { name: 'New plan for' })
  await expect(group.getByRole('menuitem')).toHaveText(['Bracket + Lid', 'Bracket', 'Lid'])
  await shot(menu, 'pf6-new-plan-for')
  await group.getByRole('menuitem', { name: 'Lid', exact: true }).click()
  await expect(picker).toHaveText(/Plan 2 · Lid$/)
  const { plans: after } = await call<{ plans: { id: string }[] }>('plan.list')
  const alone = after.find((p) => p.id !== planId)!.id
  const lidPlan = await call<PlanView>('plan.get', { planId: alone })
  expect(lidPlan.plan.design.parts).toBeUndefined()
  expect(lidPlan.plan.design.others).toEqual([expect.objectContaining({ id: bracket })])
  // DF919: Bracket's frame drawn dashed, named, as Design draws a neighbour
  await expect(viewport.locator('[data-neighbour]')).toHaveText(['Bracket'])
  await expect(viewport.locator('[data-planned-part]')).toHaveCount(0)
  const aloneNc = test.info().outputPath('lid-alone.nc')
  await call('plan.export', {
    planId: alone,
    setupId: lidPlan.plan.setups[0]!.id,
    target: aloneNc,
    confirm: true,
  })
  // Lid's program only: nothing of Bracket
  const aloneText = readFileSync(aloneNc, 'utf8')
  expect(aloneText).toMatch(/M30/)
  expect(aloneText).not.toMatch(/Bracket/)
  await page.mouse.move(1, 1)
  await shot(navigator, 'pf6-plan-alone')
  expect(rendererErrors).toEqual([])
}
