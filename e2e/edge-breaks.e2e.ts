// Edge breaks EB2 in the built app (windows hidden by the fixture): the library and a lid with two
// rectangle pockets and an outside outline come through the bridge; then, through the UI only,
// Add › Chamfer adds an empty edge break, the inspector's Add operation dropdown adds the three
// edges, the navigator nests them by edge name, and Plan shows one plan operation "Chamfer 1 · 3
// edges" whose toolpath generates. With DFYOM_EB2_SHOTS=<dir> it writes the inspector and the plan
// row (eb2-inspector.png, eb2-plan-row.png). Selectors are roles and accessible names.
// Docs: docs/plans/proposal-edge-finishes.md#implementation-eb2,
// docs/conventions/ui.md#edge-break-inspector-eb2
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_EB2_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const tool = (name: string, diameter: string, fluteLength: string, overallLength: string) => ({
  name,
  type: 'flatEndMill',
  diameter,
  fluteLength,
  overallLength,
  fluteCount: '2',
  toolMaterial: 'carbide',
  presets: [],
})

/** Library items, a 120 × 80 × 12 lid with Pocket 1, Pocket 2 and Profile 1 (the outline). */
async function lid(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('library.tool.add', { values: tool('Flat 6', '6', '25', '60') })
  await call('library.tool.add', {
    values: { ...tool('Chamfer 6', '6', '8', '50'), type: 'chamferMill', angle: '90' },
  })
  await call('library.machine.add', {
    values: {
      name: 'Shapeoko',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '30000' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Lid', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Lid',
    stockLibraryItemId: stock.id,
  })
  for (const x of ['35', '85'])
    await call('design.pocket.add', {
      partId,
      depth: '4',
      shape: { kind: 'rectangle', center: [x, '40'], length: '30', width: '40' },
    })
  await call('design.profile.add', {
    partId,
    side: 'outside',
    shape: { kind: 'rectangle', center: ['60', '40'], length: '110', width: '70' },
  })
}

test('edge breaks: Add › Chamfer, three edges from the dropdown, one Plan operation @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page)

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── Add › Chamfer: an empty edge break, selected ───────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(0)

  // ── its edges from the Add operation dropdown ─────────────────────────────────────────────
  for (const [i, edge] of ['Pocket 1 · rim', 'Pocket 2 · rim', 'Profile 1 · outline'].entries()) {
    await inspector.getByRole('combobox', { name: 'Add operation' }).click()
    await page.getByRole('option', { name: edge }).click()
    await expect(edges.getByRole('listitem')).toHaveCount(i + 1)
    await expect(edges.getByRole('button', { name: `Remove ${edge}` })).toBeVisible()
  }
  await expect(inspector.getByRole('combobox', { name: 'Add operation' })).toBeDisabled()
  await expect(navigator.getByRole('button', { name: /^Chamfer 1, 3 edges/ })).toBeVisible()
  await expect(
    navigator.getByRole('button', { name: /^Pocket 2 · rim, edited through Chamfer 1/ }),
  ).toBeVisible()
  if (SHOTS !== undefined) {
    // no tooltip of the dropdown's (i) over the list (it opens with the control's focus)
    await page.evaluate(() =>
      (
        globalThis as unknown as { document: { activeElement: { blur?: () => void } | null } }
      ).document.activeElement?.blur?.(),
    )
    await page.mouse.move(600, 700)
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await page.screenshot({ path: `${SHOTS}/eb2-inspector.png` })
    await edges.scrollIntoViewIfNeeded()
    await inspector.screenshot({ path: `${SHOTS}/eb2-inspector-edges.png` })
  }

  // ── Plan: one plan operation for the three edges, its toolpath generated ──────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  const row = navigator.getByRole('button', { name: /Chamfer 1 · 3 edges/ })
  await expect(row).toHaveCount(1)
  await expect(row).toBeVisible()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 60_000 })
  if (SHOTS !== undefined) {
    await row.click()
    await page.screenshot({ path: `${SHOTS}/eb2-plan-row.png` })
  }

  const { plans } = await bridgeCall<{ plans: { id: string }[] }>(page, 'plan.list')
  const ops = (
    await bridgeCall<{
      plan: { setups: { operations: { id: string; designOperationIds: string[] }[] }[] }
    }>(page, 'plan.get', { planId: plans[0]!.id })
  ).plan.setups.flatMap((s) => s.operations)
  const chamfers = ops.filter((o) => o.designOperationIds.some((id) => id.startsWith('edgeBreak1')))
  expect(chamfers.map((o) => o.designOperationIds)).toEqual([
    ['edgeBreak1_edge1', 'edgeBreak1_edge2', 'edgeBreak1_edge3'],
  ])
  expect(dfyom.rendererErrors).toEqual([])
})
