// Edge breaks EB2 in the built app (windows hidden by the fixture): the library and a lid with two
// rectangle pockets and an outside outline come through the bridge; then, through the UI only,
// Add › Chamfer adds an empty edge break, the inspector's Add edge dropdown adds the three
// edges, the navigator nests them by edge name, and Plan shows one plan operation "Chamfer 1 · 3
// edges" whose toolpath generates. With DFYOM_EB2_SHOTS=<dir> it writes the inspector and the plan
// row (eb2-inspector.png, eb2-plan-row.png). EB3: Add › Chamfer starts Pick edges; hovering a loop
// in the 3D view shows its chip, clicks pick three edges, a second click takes one out; DF669: from
// below, the outline's bottom loop is picked too (a target on the stock bottom); Esc ends it; the
// clicks aim at the canvas's `data-pick-anchors` (each loop's point nearest the camera), read
// once the camera rests (`restingAnchor`, DF926: a view key's turn outlasts "View: Bottom."); shots
// eb3-hover-chip.png, eb3-picked-loops.png, eb3-bottom-face.png.
// EB3b: on a blank without an outline, a click picks the stock top's front side, then the right
// (one target, `sides` [0, 1]), the Edges row names them, the stock bottom's sides stay free;
// shots eb3b-hover-side.png, eb3b-picked-sides.png, eb3b-dimmed-bottom.png (DFYOM_EB3B_SHOTS).
// EB5: a counterbored hole cloned four times; one click on a copy's counterbore picks every copy
// (one target, the Edges row "× 4"), one more copy follows (× 5), Plan shows "Chamfer 1 · 5 edges"
// with its toolpath; shots eb5-hover-copy.png, eb5-picked-copies.png, eb5-inspector-edges.png,
// eb5-plan-row.png (DFYOM_EB5_SHOTS).
// EB4: the Edges selection filter (key E): a click selects Pocket 1's rim, Shift-click adds
// Pocket 2's and (from below) the outline's bottom loop ("Several faces": Chamfer disabled),
// Shift-click takes it out again, Chamfer makes one edge break of the two rims and selects it;
// E again, the outline, Add to ▸ Chamfer 1; shots eb4-hover.png, eb4-selected.png,
// eb4-inspector.png, eb4-several-faces.png, eb4-add-to.png (DFYOM_EB4_SELECT_SHOTS).
// EB7: a corner rounding end mill R 2 typed into the Library; the outline's row menu › Fillet,
// renamed "Top rounds", Radius 2 (the round section, no Width); Plan cuts it with that tool and its
// toolpath generates; shots eb7-library-form.png, eb7-inspector.png, eb7-3d-round.png,
// eb7-plan-row.png (DFYOM_EB7_FILLET_SHOTS).
// EB3d: on the lid, Alt over the outline narrows the hover to one side ("Profile 1 · outline ·
// side 1"), Alt-click picks it (one target, `sides` [0]), the Edges row names it, without Alt the
// hover is the whole outline again; Plan generates its toolpath; shots eb3d-hover-whole.png,
// eb3d-hover-side.png, eb3d-picked-side.png, eb3d-inspector.png, eb3d-plan.png
// (DFYOM_EB3D_SIDES_SHOTS).
// UX audit 2026-12-12 (DF641–DF648): no "edge1" on screen (EB2), Esc on Add to keeps the
// selection (EB4), the copied edge nests once (EB5); a fillet with no rounding tool warns at
// Radius and its fix opens New tool as a corner rounding end mill R 1 (shots
// uxfix-eb-fillet-no-tool.png, uxfix-eb-new-tool.png, DFYOM_UXFIX_EB_SHOTS).
// EB3c: on the blank, clicks pick the four vertical stock corners ("Stock · front-left corner",
// one target, `corners` [0–3]), the Edges row reads "Stock · 4 corners"; a 1 mm top bevel all
// round joins (another edge break); Plan shows "Chamfer 1 · 4 corners" before the bevel, generates
// both and the simulation plays to the end; shots eb3c-3d-corners.png, eb3c-plan.png,
// eb3c-simulation.png (DFYOM_EB3C_SHOTS).
// RE5 (DF1122): the part's real edges: on a lid with a pocket from below, a through pocket into it
// and a pocket on a slope, clicks pick the through pocket's exit edge at the lower floor and the
// rim on the slope at its height; Alt picks one side; a blind pocket's far edge is picked too (DF1271); the
// Edges rows say the lengths, no finding shows, and Plan generates both chamfers; shots
// re5-*.png (DFYOM_RE5_SHOTS).
// DF1272: on a face with a pocket that a later one takes away, Chamfer all edges adds the edges the
// part has: no finding, Plan generates; Add edge does not list the lost one; shots df1272-*.png,
// dark and light (DFYOM_DF1272_SHOTS).
// DF1274, DF1275: from below, a click on a mirrored copy's far edge picks both; where only a drill's
// point breaks through, the edge is dimmed with the reason; shots df1275-*.png, dark and light
// (DFYOM_DF1275_SHOTS).
// UXD-07: the outline below the chamfer in the list: Add edge and the 3D view offer it, a click moves
// the chamfer below it, Undo takes both back; shots uxd07-*.png, dark and light (DFYOM_UXD07_SHOTS).
// DF665: after Add › Chamfer (focus in the new Name) one Esc ends Pick edges; an edited name
// reverts first; with the Add edge list open the first Esc closes the list only.
// Selectors are roles and accessible names.
// Docs: docs/plans/proposal-edge-finishes.md#implementation-eb2,
// docs/plans/proposal-edge-finishes.md#implementation-eb3, docs/conventions/ui.md#edge-break-inspector-eb2,
// docs/conventions/ui.md#pick-edges-eb3, docs/plans/proposal-edge-finishes.md#implementation-eb3b,
// docs/plans/proposal-edge-finishes.md#implementation-eb7,
// docs/plans/proposal-edge-finishes.md#implementation-eb5, docs/conventions/ui.md#select-edges-eb4,
// docs/plans/proposal-edge-finishes.md#implementation-eb3d,
// docs/plans/proposal-edge-finishes.md#implementation-eb3c
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, test } from './app.fixture'
import { restingAnchor, type PickAnchor } from './pick-anchors'

const SHOTS = process.env['DFYOM_EB2_SHOTS']
const EB3B_SHOTS = process.env['DFYOM_EB3B_SHOTS']
const EB5_SHOTS = process.env['DFYOM_EB5_SHOTS']
const EB4_SHOTS = process.env['DFYOM_EB4_SELECT_SHOTS']
const EB7_SHOTS = process.env['DFYOM_EB7_FILLET_SHOTS']
const EB3D_SHOTS = process.env['DFYOM_EB3D_SIDES_SHOTS']
const UXFIX_SHOTS = process.env['DFYOM_UXFIX_EB_SHOTS']
const EB3C_SHOTS = process.env['DFYOM_EB3C_SHOTS']
const RE5_SHOTS = process.env['DFYOM_RE5_SHOTS']
const DF1275_SHOTS = process.env['DFYOM_DF1275_SHOTS']
const UXD07_SHOTS = process.env['DFYOM_UXD07_SHOTS']
const DF1272_SHOTS = process.env['DFYOM_DF1272_SHOTS']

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

/**
 * Library items, a 120 × 80 × 12 lid with Pocket 1, Pocket 2 and Profile 1 (the outline; none
 * with `outline: false`, a pre-sized blank; no pockets with `pockets: false`).
 */
async function lid(page: Page, outline = true, pockets = true): Promise<void> {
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
  for (const x of pockets ? ['35', '85'] : [])
    await call('design.pocket.add', {
      partId,
      depth: '4',
      shape: { kind: 'rectangle', center: [x, '40'], length: '30', width: '40' },
    })
  if (outline)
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

  // ── its edges from the Add edge dropdown ───────────────────────────────────────────────
  for (const [i, edge] of ['Pocket 1 · rim', 'Pocket 2 · rim', 'Profile 1 · outline'].entries()) {
    await inspector.getByRole('combobox', { name: 'Add edge' }).click()
    await page.getByRole('option', { name: edge }).click()
    await expect(edges.getByRole('listitem')).toHaveCount(i + 1)
    await expect(edges.getByRole('button', { name: `Remove ${edge}` })).toBeVisible()
  }
  await expect(inspector.getByRole('combobox', { name: 'Add edge' })).toBeDisabled()
  await expect(navigator.getByRole('button', { name: /^Chamfer 1, 3 edges/ })).toBeVisible()
  await expect(
    navigator.getByRole('button', { name: /^Pocket 2 · rim, edited through Chamfer 1/ }),
  ).toBeVisible()
  // DF641: no internal edge id ("edge1") anywhere on screen
  expect(await page.locator('body').innerText()).not.toMatch(/\bedge\d/)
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
    await elementShot(inspector, { path: `${SHOTS}/eb2-inspector-edges.png` })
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
  expect(await page.locator('body').innerText()).not.toMatch(/\bedge\d/)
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

test('edge breaks EB3: Pick edges by clicking loops in the 3D view @design', async ({ dfyom }) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page)

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()

  /** The loop named `label`'s anchor in page px, once it is in the given state. */
  const anchor = async (label: string, state: string) => {
    const found = await restingAnchor(canvas, (a) => a.label === label && a.state === state)
    const box = (await canvas.boundingBox())!
    return { x: box.x + found.x, y: box.y + found.y }
  }
  const chip = viewport.getByTestId('pick-edge-chip')
  const status = viewport.getByRole('status').filter({ hasText: /^Pick edges/ })

  // ── Add › Chamfer: an empty edge break, picking at once ───────────────────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  await expect(inspector.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(status).toHaveText('Pick edges for Chamfer 1 · Alt for one side · Esc to finish')

  // ── hover: the chip names the loop; a click picks it ──────────────────────────────────────
  const p1 = await anchor('Pocket 1 · rim', 'free')
  await page.mouse.move(p1.x, p1.y)
  await expect(chip).toHaveText('Pocket 1 · rim')
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/eb3-hover-chip.png` })
  await page.mouse.click(p1.x, p1.y)
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(1)
  // DF669: every face stays pickable; the banner names none
  await expect(status).toHaveText('Pick edges for Chamfer 1 · Alt for one side · Esc to finish')
  for (const label of ['Pocket 2 · rim', 'Profile 1 · outline']) {
    const p = await anchor(label, 'free')
    await page.mouse.move(p.x, p.y)
    await expect(chip).toHaveText(label)
    await page.mouse.click(p.x, p.y)
    await anchor(label, 'picked')
  }
  await expect(edges.getByRole('listitem')).toHaveCount(3)
  await expect(navigator.getByRole('button', { name: /^Chamfer 1, 3 edges/ })).toBeVisible()
  if (SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.screenshot({ path: `${SHOTS}/eb3-picked-loops.png` })
  }
  // a second click takes a loop out
  const p2 = await anchor('Pocket 2 · rim', 'picked')
  await page.mouse.click(p2.x, p2.y)
  await expect(edges.getByRole('listitem')).toHaveCount(2)

  // ── DF669: from below, the outline's bottom edge joins it (cut from the bottom face) ──────
  await viewport.focus()
  await page.keyboard.press('Shift+Digit1')
  await expect(viewport).toHaveAccessibleDescription(/View: Bottom\./)
  const bottom = await anchor('Profile 1 · outline · bottom', 'free')
  await page.mouse.move(bottom.x, bottom.y)
  await expect(chip).toHaveText('Profile 1 · outline · bottom')
  await page.mouse.click(bottom.x, bottom.y)
  await anchor('Profile 1 · outline · bottom', 'picked')
  await expect(edges.getByRole('listitem')).toHaveCount(3)
  await expect(edges.getByText('Profile 1 · outline · bottom')).toBeVisible()
  if (SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.screenshot({ path: `${SHOTS}/eb3-bottom-face.png` })
  }
  await viewport.focus()
  await page.keyboard.press('Digit4')
  await expect(viewport).toHaveAccessibleDescription(/View: Top front right corner\./)

  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  const { part } = await bridgeCall<{ part: { features?: object[] } }>(page, 'design.part.get', {
    partId,
  })
  expect(part.features).toEqual([
    expect.objectContaining({
      kind: 'edgeBreak',
      on: 'stock.top',
      targets: [
        { n: 1, edgeOf: 'pocket1' },
        { n: 3, edgeOf: 'profile1' },
        { n: 4, edgeOf: 'profile1', on: 'stock.bottom' },
      ],
    }),
  ])

  // ── Esc ends picking ──────────────────────────────────────────────────────────────────────
  await page.keyboard.press('Escape')
  await expect(inspector.getByRole('button', { name: 'Pick edges', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect(canvas).not.toHaveAttribute('data-pick-anchors')
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks RE5: an exit edge and an edge on a slope, picked where they are, planned @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page, false, false)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const partId = (await call<{ parts: { id: string }[] }>('design.part.list')).parts[0]!.id
  const shape = (x: string, y: string, length: string, width: string) => ({
    kind: 'rectangle',
    center: [x, y],
    length,
    width,
  })
  const pocket = (args: object) => call('design.pocket.add', { partId, ...args })
  // from below a wide pocket, 5 deep; from the top a through one and a blind one into it
  await pocket({ on: 'stock.bottom', depth: '5', shape: shape('32', '40', '50', '60') })
  await pocket({ depth: '12', through: true, shape: shape('20', '40', '16', '30') })
  await pocket({ depth: '9', shape: shape('45', '40', '14', '30') })
  // the right side falls away at 10°, with a pocket on it
  await call('design.plane.set', { partId, hinge: 'uMax', angle: '10°' })
  await pocket({ slope: 'plane1', depth: '0', shape: shape('100', '40', '41', '81') })
  await pocket({ depth: '9', shape: shape('100', '40', '16', '30') })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()
  const chip = viewport.getByTestId('pick-edge-chip')
  const anchor = async (label: RegExp, state: string) => {
    const found = await restingAnchor(
      canvas,
      (a) => label.test(a.label) && a.state === state,
      20_000,
    )
    const box = (await canvas.boundingBox())!
    return { x: box.x + found.x, y: box.y + found.y }
  }
  const shot = async (name: string) => {
    if (RE5_SHOTS === undefined) return
    await page.waitForTimeout(400) // the chip fades in
    await page.screenshot({ path: `${RE5_SHOTS}/re5-${name}.png` })
  }

  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()

  // ── the rim on the slope: the whole rim, then with Alt one side ───────────────────────────
  const slope = await anchor(/^Pocket 5 · rim$/, 'free')
  await page.mouse.move(slope.x, slope.y)
  await expect(chip).toHaveText('Pocket 5 · rim')
  await shot('slope-hover')
  await page.mouse.click(slope.x, slope.y)
  await anchor(/^Pocket 5 · rim$/, 'picked')

  // ── from below: the exit edge at the lower pocket's floor; the blind pocket's far edge there too (DF1271) ──
  await viewport.focus()
  await page.keyboard.press('Shift+Digit1')
  await expect(viewport).toHaveAccessibleDescription(/View: Bottom\./)
  const far = await anchor(/^Pocket 3 · rim · bottom$/, 'free')
  await page.mouse.move(far.x, far.y)
  await expect(chip).toHaveText('Pocket 3 · rim · bottom')
  await shot('far-edge-hover')
  await page.mouse.click(far.x, far.y)
  await anchor(/^Pocket 3 · rim · bottom$/, 'picked')
  const exit = await anchor(/^Pocket 2 · rim · bottom$/, 'free')
  await page.mouse.move(exit.x, exit.y)
  await expect(chip).toHaveText('Pocket 2 · rim · bottom')
  await shot('exit-hover')
  await page.mouse.click(exit.x, exit.y)
  await anchor(/^Pocket 2 · rim · bottom$/, 'picked')
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(3)
  await expect(edges.getByText(/^\d+ mm$/)).toHaveCount(3)
  await shot('exit-picked')

  await viewport.focus()
  await page.keyboard.press('Digit4')
  await expect(viewport).toHaveAccessibleDescription(/View: Top front right corner\./)
  const side = await anchor(/^Pocket 3 · rim · side 1$/, 'free')
  await page.keyboard.down('Alt')
  await page.mouse.move(side.x + 1, side.y)
  await expect(chip).toHaveText('Pocket 3 · rim · side 1')
  await page.mouse.click(side.x + 1, side.y)
  await page.keyboard.up('Alt')
  await expect(edges.getByRole('listitem')).toHaveCount(4)
  await expect(edges.getByText(/^\d+ mm$/)).toHaveCount(4)
  await page.mouse.move(640, 790)
  await shot('picked')
  await page.keyboard.press('Escape')
  await expect(canvas).not.toHaveAttribute('data-pick-anchors')

  // ── what was picked is cut: no finding in Design, every toolpath in Plan ──────────────────
  const { warnings } = await call<{ warnings: { code: string; operation: string }[] }>(
    'design.warning.list',
    { partId },
  )
  expect(warnings.filter((w) => w.operation.startsWith('edgeBreak1'))).toEqual([])
  await page.getByRole('radio', { name: 'Plan' }).click()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  await expect(navigator.getByRole('button', { name: /Chamfer 1/ }).first()).toBeVisible()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await shot('plan')
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks DF1274, DF1275: a mirrored copy’s far edge; a drill point through a floor @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page, false, false)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const partId = (await call<{ parts: { id: string }[] }>('design.part.list')).parts[0]!.id
  const rect = (center: string[], length: string, width: string) => ({
    kind: 'rectangle',
    center,
    length,
    width,
  })
  // from below a wide pocket, 5 deep; into it a blind pocket with its mirror image and, only
  // with its point, a drilling
  await call('design.pocket.add', {
    partId,
    on: 'stock.bottom',
    depth: '5',
    shape: rect(['60', '40'], '100', '60'),
  })
  await call('design.pocket.add', { partId, depth: '9', shape: rect(['30', '40'], '20', '30') })
  await call('design.clones.add', {
    partId,
    source: { operationIds: ['pocket2'] },
    rows: [{ kind: 'mirror', flip: 'u', at: '60' }],
  })
  await call('design.drilling.add', {
    partId,
    center: ['60', '40'],
    diameter: '16',
    bottom: 'drillPoint',
    depth: '5',
  })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()
  const chip = viewport.getByTestId('pick-edge-chip')
  const hover = async (label: RegExp, state: string) => {
    const found = await restingAnchor(
      canvas,
      (a) => label.test(a.label) && a.state === state,
      20_000,
    )
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + found.x, box.y + found.y)
    return { x: box.x + found.x, y: box.y + found.y }
  }
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  await viewport.focus()
  await page.keyboard.press('Shift+Digit1')
  await expect(viewport).toHaveAccessibleDescription(/View: Bottom\./)

  const copy = /^Pocket 2 · 2 · rim · bottom/
  const at = await hover(copy, 'free')
  await expect(chip).toHaveText('Pocket 2 · 2 · rim · bottom · all 2')
  await page.mouse.click(at.x, at.y)
  await hover(copy, 'picked')
  await hover(/^Pocket 2 · rim · bottom/, 'picked')
  await hover(/^Drilling 1 · Pocket 1/, 'dimmed')
  await expect(chip).toHaveText('Drilling 1 · Pocket 1 · no wall for a V-bit')
  if (DF1275_SHOTS !== undefined)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        const { document } = globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(400) // the colours settle
      await page.screenshot({ path: `${DF1275_SHOTS}/df1275-${theme}.png` })
    }
  const { warnings } = await call<{ warnings: { operation: string }[] }>('design.warning.list', {
    partId,
  })
  expect(warnings.filter((w) => w.operation.startsWith('edgeBreak1'))).toEqual([])
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks DF1272: Chamfer all edges and Add edge take only edges the part has @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await lid(page, false, false)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { parts } = await call<{ parts: { id: string }[] }>('design.part.list')
  const partId = parts[0]!.id
  const rect = (length: string, width: string, center = ['100', '20']) => ({
    kind: 'rectangle',
    center,
    length,
    width,
  })
  await call('design.pocket.add', { partId, depth: '3', shape: rect('10', '10') })
  await call('design.pocket.add', { partId, depth: '5', shape: rect('24', '24') })
  await call('design.pocket.add', { partId, depth: '4', shape: rect('30', '40', ['25', '45']) })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const shot = async (name: string) => {
    if (DF1272_SHOTS === undefined) return
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        const { document } = globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${DF1272_SHOTS}/df1272-${name}-${theme}.png` })
    }
  }

  // ── Add edge: Pocket 1 is gone in Pocket 2 ────────────────────────────────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await page.keyboard.press('Escape')
  const add = inspector.getByRole('combobox', { name: 'Add edge' })
  await expect(add).toBeEnabled({ timeout: 20_000 })
  await add.click()
  const list = page.getByRole('listbox')
  await expect(list.getByRole('option', { name: 'Pocket 2 · rim' })).toBeVisible()
  await expect(list.getByRole('option', { name: /^Pocket 1/ })).toHaveCount(0)
  await shot('add-edge')
  await page.keyboard.press('Escape')
  await call('history.undo')

  // ── Chamfer all edges of the stock top ────────────────────────────────────────────────────
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  const box = (await viewport.boundingBox())!
  // the camera settles before the click lands on the top, between the pockets
  await expect(async () => {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(viewport).toHaveAccessibleDescription(/Selected face: Stock top/, {
      timeout: 1000,
    })
  }).toPass({ timeout: 20_000 })
  const all = inspector.getByRole('button', { name: 'Chamfer all edges', exact: true })
  await expect(all).toBeEnabled({ timeout: 20_000 })
  await all.click()
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(3)
  await expect(edges.getByText(/^\d+ mm$/)).toHaveCount(3, { timeout: 20_000 })
  await expect(edges.getByText(/^Pocket 1/)).toHaveCount(0)
  await shot('all-edges')
  const { warnings } = await call<{ warnings: { operation: string }[] }>('design.warning.list', {
    partId,
  })
  expect(warnings.filter((w) => w.operation.startsWith('edgeBreak'))).toEqual([])

  await page.getByRole('radio', { name: 'Plan' }).click()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks UXD-07: the outline below the chamfer is picked, and the chamfer moves below it @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await lid(page, false)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const { parts } = await call<{ parts: { id: string }[] }>('design.part.list')
  const partId = parts[0]!.id
  await call('design.edgeBreak.add', {
    partId,
    name: 'Chamfer 1',
    targets: [{ edgeOf: 'pocket1' }],
  })
  await call('design.profile.add', {
    partId,
    shape: { kind: 'rectangle', center: ['60', '40'], length: '100', width: '60' },
    side: 'outside',
    tabs: { count: '0' },
  })
  const order = async () => {
    const r = await call<{ operations: { id: string }[] }>('design.operation.list', { partId })
    return r.operations.map((o) => o.id).filter((id) => /^(profile|edgeBreak)/.test(id))
  }
  expect(await order()).toEqual(['edgeBreak1_edge1', 'profile1'])

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const shot = async (name: string) => {
    if (UXD07_SHOTS === undefined) return
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        const { document } = globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${UXD07_SHOTS}/uxd07-${name}-${theme}.png` })
    }
  }
  const NAME = 'Profile 1 · outline · moves Chamfer 1 below'
  await navigator
    .getByRole('button', { name: /^Chamfer 1/ })
    .first()
    .click()
  const add = inspector.getByRole('combobox', { name: 'Add edge' })
  await expect(add).toBeEnabled({ timeout: 20_000 })
  await add.click()
  await expect(page.getByRole('listbox').getByRole('option', { name: NAME })).toBeVisible({
    timeout: 20_000,
  })
  await shot('add-edge')
  await page.keyboard.press('Escape')

  await inspector.getByRole('button', { name: 'Pick edges', exact: true }).click()
  const viewport = page.getByRole('region', { name: '3D viewport' })
  const canvas = viewport.locator('canvas').first()
  const box = (await canvas.boundingBox())!
  const a = await restingAnchor(canvas, (x) => x.label === NAME && x.narrow !== true, 20_000)
  const at = { x: box.x + a.x, y: box.y + a.y }
  await page.mouse.move(at.x, at.y)
  await expect(viewport.getByTestId('pick-edge-chip')).toHaveText(NAME)
  await shot('hover')
  await page.mouse.click(at.x, at.y)
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(2)
  expect(await order()).toEqual(['profile1', 'edgeBreak1_edge1', 'edgeBreak1_edge2'])
  await expect(edges.getByText(/^\d+ mm$/)).toHaveCount(2, { timeout: 20_000 })
  await shot('picked')
  await call('history.undo')
  expect(await order()).toEqual(['edgeBreak1_edge1', 'profile1'])
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks EB3b: pick sides of the stock outline in the 3D view @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page, false)

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(navigator.getByRole('button', { name: /^Pocket 2/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()
  const anchor = async (label: string, state: string) => {
    const found = await restingAnchor(canvas, (a) => a.label === label && a.state === state)
    const box = (await canvas.boundingBox())!
    return { x: box.x + found.x, y: box.y + found.y }
  }
  const chip = viewport.getByTestId('pick-edge-chip')

  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()

  const front = await anchor('Stock top · front', 'free')
  await page.mouse.move(front.x, front.y)
  await expect(chip).toHaveText('Stock top · front')
  if (EB3B_SHOTS !== undefined) await page.screenshot({ path: `${EB3B_SHOTS}/eb3b-hover-side.png` })
  await page.mouse.click(front.x, front.y)
  await anchor('Stock top · front', 'picked')
  const right = await anchor('Stock top · right', 'free')
  await page.mouse.move(right.x, right.y)
  await expect(chip).toHaveText('Stock top · right')
  await page.mouse.click(right.x, right.y)
  await anchor('Stock top · right', 'picked')
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(1)
  await expect(edges.getByText('Stock top · front, right')).toBeVisible()
  if (EB3B_SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.screenshot({ path: `${EB3B_SHOTS}/eb3b-picked-sides.png` })
    // from below: the stock bottom's sides, free (DF669)
    await viewport.focus()
    await page.keyboard.press('Shift+Digit1')
    await expect(viewport).toHaveAccessibleDescription(/View: Bottom\./)
    await page.waitForTimeout(1000) // the camera settles
    await page.screenshot({ path: `${EB3B_SHOTS}/eb3b-dimmed-bottom.png` })
    await page.keyboard.press('Digit4')
  }

  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  const { part } = await bridgeCall<{ part: { features?: object[] } }>(page, 'design.part.get', {
    partId,
  })
  expect(part.features).toEqual([
    expect.objectContaining({
      kind: 'edgeBreak',
      on: 'stock.top',
      targets: [{ n: 1, edgeOf: 'stock.top', sides: [0, 1] }],
    }),
  ])
  await page.keyboard.press('Escape')
  await expect(canvas).not.toHaveAttribute('data-pick-anchors')
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks EB3d: Alt picks one side of the outline; Plan cuts it @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page)

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()
  const anchor = async (label: string, state: string) => {
    const found = await restingAnchor(canvas, (a) => a.label === label && a.state === state)
    const box = (await canvas.boundingBox())!
    return { x: box.x + found.x, y: box.y + found.y }
  }
  const chip = viewport.getByTestId('pick-edge-chip')

  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()

  // ── the hover is the whole outline; with Alt its one side ─────────────────────────────────
  const side = await anchor('Profile 1 · outline · side 1', 'free')
  await page.mouse.move(side.x, side.y)
  await expect(chip).toHaveText('Profile 1 · outline')
  if (EB3D_SHOTS !== undefined)
    await page.screenshot({ path: `${EB3D_SHOTS}/eb3d-hover-whole.png` })
  await page.keyboard.down('Alt')
  await page.mouse.move(side.x + 1, side.y)
  await expect(chip).toHaveText('Profile 1 · outline · side 1')
  if (EB3D_SHOTS !== undefined) await page.screenshot({ path: `${EB3D_SHOTS}/eb3d-hover-side.png` })
  await page.mouse.click(side.x + 1, side.y)
  await page.keyboard.up('Alt')
  await anchor('Profile 1 · outline · side 1', 'picked')
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(1)
  await expect(edges.getByText('Profile 1 · outline · side 1')).toBeVisible()
  // Alt up: the whole outline again under the pointer
  await page.mouse.move(side.x, side.y)
  await expect(chip).toHaveText('Profile 1 · outline')
  if (EB3D_SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.screenshot({ path: `${EB3D_SHOTS}/eb3d-picked-side.png` })
    await elementShot(inspector, { path: `${EB3D_SHOTS}/eb3d-inspector.png` })
  }

  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  const { part } = await bridgeCall<{ part: { features?: object[] } }>(page, 'design.part.get', {
    partId,
  })
  expect(part.features).toEqual([
    expect.objectContaining({
      kind: 'edgeBreak',
      on: 'stock.top',
      // rounded corners: 8 sides, 4 lines and 4 arcs
      targets: [{ n: 1, edgeOf: 'profile1', loops: [0], sides: [0], sideCount: 8 }],
    }),
  ])
  await page.keyboard.press('Escape')
  await expect(canvas).not.toHaveAttribute('data-pick-anchors')

  // ── Plan: its toolpath generates ──────────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  const row = navigator.getByRole('button', { name: /Chamfer 1/ })
  await expect(row).toHaveCount(1)
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  if (EB3D_SHOTS !== undefined) {
    await row.click()
    await page.screenshot({ path: `${EB3D_SHOTS}/eb3d-plan.png` })
  }
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks EB5: a cloned counterbored hole chamfered once, every copy bevelled @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page, false)
  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  await bridgeCall(page, 'design.hole.add', {
    partId,
    center: ['20', '68'],
    fastener: 'M4',
    type: 'counterbore',
  })
  await bridgeCall(page, 'design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 3, du: '25', dv: '0' }],
  })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(navigator.getByRole('button', { name: /clones, ×4/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()
  const anchors = async () => {
    const raw = await canvas.getAttribute('data-pick-anchors')
    return raw === null ? [] : (JSON.parse(raw) as PickAnchor[])
  }
  /** The anchor of the loop whose label matches, once it is in `state`. */
  const anchor = async (label: RegExp, state: string) => {
    const found = await restingAnchor(canvas, (a) => label.test(a.label) && a.state === state)
    const box = (await canvas.boundingBox())!
    return { x: box.x + found.x, y: box.y + found.y }
  }
  const counterbores = async (state: string) =>
    (await anchors()).filter((a) => /counterbore/.test(a.label) && a.state === state).length
  const chip = viewport.getByTestId('pick-edge-chip')

  // ── Add › Chamfer, then one click on the third copy's counterbore rim ────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  const copy = await anchor(/counterbore · 3/, 'free')
  await page.mouse.move(copy.x, copy.y)
  // EB5 review: the chip says one click picks every copy
  await expect(chip).toHaveText(/counterbore · 3 .* · all 4$/)
  if (EB5_SHOTS !== undefined) await page.screenshot({ path: `${EB5_SHOTS}/eb5-hover-copy.png` })
  await page.mouse.click(copy.x, copy.y)
  // EBQ6: the source's edge, so all four counterbores are picked
  await expect.poll(() => counterbores('picked')).toBe(4)
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(1)
  await expect(edges.getByText(/counterbore · Ø 8 mm × 4$/)).toBeVisible()
  await expect(navigator.getByRole('button', { name: /^Chamfer 1, 4 edges/ })).toBeVisible()
  // DF647: the navigator nests the copied edge once, named as the Edges row
  await expect(
    navigator.getByRole('button', { name: /counterbore · Ø 8 mm × 4, edited through Chamfer 1/ }),
  ).toHaveCount(1)
  if (EB5_SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.screenshot({ path: `${EB5_SHOTS}/eb5-picked-copies.png` })
  }
  await page.keyboard.press('Escape')
  await expect(canvas).not.toHaveAttribute('data-pick-anchors')
  const { part } = await bridgeCall<{ part: { features?: { kind: string }[] } }>(
    page,
    'design.part.get',
    { partId },
  )
  expect(part.features?.find((f) => f.kind === 'edgeBreak')).toEqual(
    expect.objectContaining({ targets: [{ n: 1, edgeOf: 'hole1_counterbore' }] }),
  )

  // ── one more copy: its bevel comes with it ────────────────────────────────────────────────
  await bridgeCall(page, 'design.clones.update', {
    partId,
    featureId: 'clones1',
    rows: [{ kind: 'offset', count: 4, du: '25', dv: '0' }],
  })
  await expect(edges.getByText(/counterbore · Ø 8 mm × 5$/)).toBeVisible()
  // EB5 review: the Edges summary counts the copies, as the navigator does
  await expect(inspector.getByText('5 edges', { exact: true })).toBeVisible()
  if (EB5_SHOTS !== undefined) {
    await edges.scrollIntoViewIfNeeded()
    await elementShot(inspector, { path: `${EB5_SHOTS}/eb5-inspector-edges.png` })
  }

  // ── Plan: one plan operation over the five counterbores, its toolpath generated ──────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  const row = navigator.getByRole('button', { name: /Chamfer 1 · 5 edges/ })
  await expect(row).toHaveCount(1)
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  // (the lid's library has no drill: the holes' drilling waits for one; the bevels do not)
  await expect(row).toHaveAccessibleName(/Chamfer 6 Toolpath ready/, { timeout: 60_000 })
  if (EB5_SHOTS !== undefined) {
    await row.click()
    await page.screenshot({ path: `${EB5_SHOTS}/eb5-plan-row.png` })
  }
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks EB4: select edges first, then Chamfer and Add to @design', async ({ dfyom }) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page)

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()
  const anchor = async (label: string, state: string) => {
    const found = await restingAnchor(canvas, (a) => a.label === label && a.state === state)
    const box = (await canvas.boundingBox())!
    return { x: box.x + found.x, y: box.y + found.y }
  }
  const shiftClick = async (p: { x: number; y: number }) => {
    await page.keyboard.down('Shift')
    await page.mouse.click(p.x, p.y)
    await page.keyboard.up('Shift')
  }
  const chip = viewport.getByTestId('pick-edge-chip')
  const filter = viewport.getByRole('button', { name: 'Select edges' })
  const header = inspector.getByRole('heading', { level: 2 }).first()
  const banner = viewport.getByRole('status').filter({ hasText: /Shift-click adds/ })
  const chamfer = inspector.getByRole('button', { name: 'Chamfer', exact: true })

  // ── E: the Edges filter on, nothing selected ──────────────────────────────────────────────
  await expect(filter).toHaveAttribute('aria-pressed', 'false')
  await viewport.focus()
  await page.keyboard.press('e')
  await expect(filter).toHaveAttribute('aria-pressed', 'true')
  await expect(header).toHaveText('No edges selected')
  await expect(banner).toHaveText(
    'Select edges · Shift-click adds · Alt for one side · Esc to finish',
  )
  await expect(chamfer).toBeDisabled()

  // ── a click selects, Shift-click adds ─────────────────────────────────────────────────────
  const p1 = await anchor('Pocket 1 · rim', 'free')
  await page.mouse.move(p1.x, p1.y)
  await expect(chip).toHaveText('Pocket 1 · rim')
  if (EB4_SHOTS !== undefined) await page.screenshot({ path: `${EB4_SHOTS}/eb4-hover.png` })
  await page.mouse.click(p1.x, p1.y)
  await expect(header).toHaveText('1 edge selected')
  await shiftClick(await anchor('Pocket 2 · rim', 'free'))
  await expect(header).toHaveText('2 edges selected')
  await anchor('Pocket 1 · rim', 'picked')
  await expect(banner).toHaveText(
    '2 edges selected · Shift-click adds · Alt for one side · Esc clears',
  )
  if (EB4_SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.screenshot({ path: `${EB4_SHOTS}/eb4-selected.png` })
    await elementShot(inspector, { path: `${EB4_SHOTS}/eb4-inspector.png` })
  }

  // ── from below, the outline's bottom loop: two faces, Chamfer waits ──────────────────────
  await viewport.focus()
  await page.keyboard.press('Shift+Digit1')
  await expect(viewport).toHaveAccessibleDescription(/View: Bottom\./)
  await page.waitForTimeout(1000) // the camera settles
  await shiftClick(await anchor('Profile 1 · outline · bottom', 'free'))
  await expect(header).toHaveText('3 edges selected')
  await expect(inspector.getByText('Several faces')).toBeVisible()
  await expect(chamfer).toBeDisabled()
  if (EB4_SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.screenshot({ path: `${EB4_SHOTS}/eb4-several-faces.png` })
  }
  await shiftClick(await anchor('Profile 1 · outline · bottom', 'picked'))
  await expect(header).toHaveText('2 edges selected')
  await viewport.focus()
  await page.keyboard.press('Digit4')
  await expect(viewport).toHaveAccessibleDescription(/View: Top front right corner\./)

  // ── Chamfer: one edge break of the two rims, selected; the filter ends ───────────────────
  await chamfer.click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  await expect(filter).toHaveAttribute('aria-pressed', 'false')
  await expect(canvas).not.toHaveAttribute('data-pick-anchors')
  await expect(navigator.getByRole('button', { name: /^Chamfer 1, 2 edges/ })).toBeVisible()

  // ── E again: the outline, Add to ▸ Chamfer 1 ─────────────────────────────────────────────
  await viewport.focus()
  await page.keyboard.press('e')
  await expect(header).toHaveText('No edges selected')
  const outline = await anchor('Profile 1 · outline', 'free')
  await page.mouse.click(outline.x, outline.y)
  await expect(header).toHaveText('1 edge selected')
  await inspector.getByRole('button', { name: 'Add to', exact: true }).click()
  const menu = page.getByRole('menu', { name: 'Add to' })
  await expect(menu.getByRole('menuitem', { name: 'Chamfer 1' })).toBeVisible()
  // DF643: Esc closes the menu only; the edge stays selected
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(header).toHaveText('1 edge selected')
  await inspector.getByRole('button', { name: 'Add to', exact: true }).click()
  await expect(menu.getByRole('menuitem', { name: 'Chamfer 1' })).toBeVisible()
  if (EB4_SHOTS !== undefined) {
    await page.waitForTimeout(400) // the menu's fade-in
    await page.screenshot({ path: `${EB4_SHOTS}/eb4-add-to.png` })
  }
  await menu.getByRole('menuitem', { name: 'Chamfer 1' }).click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  await expect(navigator.getByRole('button', { name: /^Chamfer 1, 3 edges/ })).toBeVisible()

  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  const { part } = await bridgeCall<{ part: { features?: object[] } }>(page, 'design.part.get', {
    partId,
  })
  expect(part.features).toEqual([
    expect.objectContaining({
      kind: 'edgeBreak',
      on: 'stock.top',
      targets: [
        { n: 1, edgeOf: 'pocket1' },
        { n: 2, edgeOf: 'pocket2' },
        { n: 3, edgeOf: 'profile1' },
      ],
    }),
  ])
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks EB7: "Top rounds" R 2 on the outline with a library corner rounding end mill @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page)

  // ── the Library: a new corner rounding end mill R 2, pilot Ø 6 ────────────────────────────
  const opened = dfyom.app.waitForEvent('window')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const lib = await opened
  await lib.waitForLoadState('domcontentloaded')
  await lib.setViewportSize({ width: 1100, height: 760 })
  await lib.getByRole('button', { name: 'New tool' }).click()
  const editor = lib.getByRole('region', { name: 'Item editor' })
  await editor.getByRole('combobox', { name: 'Type' }).click()
  await lib.getByRole('option', { name: 'Corner rounding end mill' }).click()
  const field = (label: string) =>
    editor.getByLabel(label, { exact: true }).and(editor.locator('input'))
  for (const [label, value] of [
    ['Diameter', '16'],
    ['Radius', '2'],
    ['Pilot diameter', '6'],
    ['Flute length', '10'],
  ] as const) {
    await field(label).fill(value)
    await field(label).press('Enter')
  }
  await editor.getByRole('textbox', { name: 'Name' }).fill('Round-over R2')
  await field('Radius').focus()
  await expect(editor.getByRole('img', { name: 'Tool drawing: RE highlighted' })).toBeVisible()
  await editor.getByRole('button', { name: 'Save' }).click()
  const grid = lib.getByRole('grid', { name: 'Tools' })
  await expect(grid.getByRole('row', { name: /Round-over R2/ })).toBeVisible()
  await expect(grid.getByRole('row', { name: /Unsaved/ })).toHaveCount(0)
  if (EB7_SHOTS !== undefined) {
    // no adjust panel or tooltip over the form
    await lib.evaluate(() =>
      (
        globalThis as unknown as { document: { activeElement: { blur?: () => void } | null } }
      ).document.activeElement?.blur?.(),
    )
    await lib.mouse.move(300, 600)
    await expect(lib.getByRole('tooltip')).toHaveCount(0)
    await lib.screenshot({ path: `${EB7_SHOTS}/eb7-library-form.png` })
  }
  await lib.close()

  // ── Design: the outline's row menu › Fillet, named "Top rounds", R 2 ─────────────────────
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: /^Profile 1/ }).click({ button: 'right' })
  await page
    .getByRole('menu', { name: 'Actions for Profile 1' })
    .getByRole('menuitem', { name: 'Fillet' })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Fillet 1' })).toBeVisible()
  await expect(
    inspector.getByRole('radiogroup', { name: 'Form' }).getByRole('radio', { name: 'Fillet' }),
  ).toBeChecked()
  const name = inspector.getByRole('textbox', { name: 'Name' })
  await name.fill('Top rounds')
  await name.press('Enter')
  await expect(inspector.getByRole('heading', { name: 'Top rounds' })).toBeVisible()
  const radius = inspector.getByLabel('Radius', { exact: true }).and(inspector.locator('input'))
  await radius.fill('2')
  await radius.press('Enter')
  await expect(inspector.getByRole('img', { name: /^Section: fillet R 2 mm/ })).toBeVisible()
  await expect(inspector.getByLabel('Width', { exact: true })).toHaveCount(0)
  await expect(navigator.getByRole('button', { name: /^Top rounds/ })).toBeVisible()
  if (EB7_SHOTS !== undefined) {
    await page.mouse.move(600, 790)
    await page.screenshot({ path: `${EB7_SHOTS}/eb7-inspector.png` })
    await elementShot(inspector, { path: `${EB7_SHOTS}/eb7-inspector-panel.png` })
    // the round in the 3D view, close up on a corner of the outline
    // (the toward-the-cursor zoom: the outline's front right corner, Top rounds still selected)
    const viewport = page.getByRole('region', { name: '3D viewport' })
    await page.mouse.move(668, 568)
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -200)
    await page.waitForTimeout(600)
    await elementShot(viewport, { path: `${EB7_SHOTS}/eb7-3d-round.png` })
  }

  // ── Plan: the "Fillet" pass of Top rounds with the corner rounding end mill, generated ─────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  const row = navigator.getByRole('button', { name: /Top rounds/ })
  await expect(row).toHaveCount(1)
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await row.click()
  if (EB7_SHOTS !== undefined) await page.screenshot({ path: `${EB7_SHOTS}/eb7-plan-row.png` })

  const { plans } = await bridgeCall<{ plans: { id: string }[] }>(page, 'plan.list')
  const { plan } = await bridgeCall<{
    plan: {
      snapshots: { id: string; values?: { name?: string; type?: string } }[]
      setups: { operations: { id: string; tool?: string; designOperationIds: string[] }[] }[]
    }
  }>(page, 'plan.get', { planId: plans[0]!.id })
  const op = plan.setups
    .flatMap((s) => s.operations)
    .find((o) => o.designOperationIds.includes('edgeBreak1_edge1'))!
  expect(plan.snapshots.find((x) => x.id === op.tool)?.values).toMatchObject({
    name: 'Round-over R2',
    type: 'cornerRoundingMill',
  })
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks DF642: a fillet with no rounding tool warns and offers the tool @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator.getByRole('button', { name: /^Profile 1/ }).click({ button: 'right' })
  await page
    .getByRole('menu', { name: 'Actions for Profile 1' })
    .getByRole('menuitem', { name: 'Fillet' })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Fillet 1' })).toBeVisible()
  await expect(inspector.getByText('No rounding tool')).toHaveCount(1)
  expect(await page.locator('body').innerText()).not.toMatch(/\bedge\d/)
  const fix = inspector.getByRole('button', { name: /^New corner rounding end mill R.*…$/ })
  await expect(fix).toBeVisible()
  if (UXFIX_SHOTS !== undefined) {
    await page.mouse.move(600, 790)
    await elementShot(inspector, { path: `${UXFIX_SHOTS}/uxfix-eb-fillet-no-tool.png` })
  }
  await fix.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox', { name: 'Type' })).toHaveText(
    /Corner rounding end mill/,
  )
  if (UXFIX_SHOTS !== undefined) {
    await page.waitForTimeout(400) // the dialog's fade-in
    await page.screenshot({ path: `${UXFIX_SHOTS}/uxfix-eb-new-tool.png` })
  }
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks EB3c: pick the vertical stock corners; Plan cuts them before a top bevel @design', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page, false)

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(navigator.getByRole('button', { name: /^Pocket 2/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const canvas = viewport.locator('canvas').first()
  const anchor = async (label: string, state: string) => {
    const found = await restingAnchor(canvas, (a) => a.label === label && a.state === state)
    const box = (await canvas.boundingBox())!
    return { x: box.x + found.x, y: box.y + found.y }
  }
  const chip = viewport.getByTestId('pick-edge-chip')

  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Chamfer/ })
    .click()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()

  for (const name of ['front-left', 'front-right', 'back-right', 'back-left']) {
    const label = `Stock · ${name} corner`
    if (name === 'back-left') {
      // behind the block from the iso view: from the left
      await viewport.focus()
      await page.keyboard.press('Shift+Digit3')
      await expect(viewport).toHaveAccessibleDescription(/View: Left\./)
      await page.waitForTimeout(1000) // the camera settles
    }
    const at = await anchor(label, 'free')
    await page.mouse.move(at.x, at.y)
    await expect(chip).toHaveText(label)
    await page.mouse.click(at.x, at.y)
    await anchor(label, 'picked')
  }
  await viewport.focus()
  await page.keyboard.press('Digit4')
  const edges = inspector.getByRole('list', { name: 'Edges' })
  await expect(edges.getByRole('listitem')).toHaveCount(1)
  await expect(edges.getByText('Stock · 4 corners')).toBeVisible()
  await expect(navigator.getByRole('button', { name: /^Chamfer 1/ })).toContainText('4 corners')
  // the outline stays free for a bevel of its own
  await anchor('Stock top · front', 'free')
  if (EB3C_SHOTS !== undefined) {
    await page.mouse.move(640, 790)
    await page.waitForTimeout(1000) // the solid settles
    await page.screenshot({ path: `${EB3C_SHOTS}/eb3c-3d-corners.png` })
  }
  await viewport.focus()
  await page.keyboard.press('Escape')
  await expect(canvas).not.toHaveAttribute('data-pick-anchors')

  const partId = (await bridgeCall<{ parts: { id: string }[] }>(page, 'design.part.list')).parts[0]!
    .id
  // 3 × 45° corners, then a 1 mm bevel all round the top (it follows the clipped corners)
  await bridgeCall(page, 'design.edgeBreak.update', {
    partId,
    featureId: 'edgeBreak1',
    width: '3',
  })
  await bridgeCall(page, 'design.edgeBreak.add', {
    partId,
    name: 'Top bevel',
    width: '1',
    targets: [{ edgeOf: 'stock.top' }],
  })
  const { part } = await bridgeCall<{ part: { features?: object[]; operations: object[] } }>(
    page,
    'design.part.get',
    { partId },
  )
  expect(part.features).toEqual([
    expect.objectContaining({
      kind: 'edgeBreak',
      on: 'stock.top',
      targets: [{ n: 1, edgeOf: 'stock.top', corners: [0, 1, 2, 3] }],
    }),
    expect.objectContaining({ kind: 'edgeBreak', name: 'Top bevel' }),
  ])
  expect(part.operations).toContainEqual(
    expect.objectContaining({
      id: 'edgeBreak1_edge1_frontLeft',
      kind: 'pocket',
      through: true,
      stockCorner: { corner: 0, size: 3 },
    }),
  )

  // ── Plan: one operation of the four corners, before the bevel; both generate ─────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  const corners = navigator.getByRole('button', { name: /Chamfer 1/ })
  await expect(corners).toHaveCount(1)
  await expect(corners).toContainText('4 corners')
  const bevel = navigator.getByRole('button', { name: /Top bevel/ })
  await expect(bevel).toHaveCount(1)
  expect((await corners.boundingBox())!.y).toBeLessThan((await bevel.boundingBox())!.y)
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 120_000 })
  if (EB3C_SHOTS !== undefined) {
    await corners.click()
    await page.screenshot({ path: `${EB3C_SHOTS}/eb3c-plan.png` })
  }

  // ── the simulation plays it to the end (the bevel's: after the corners) ──────────────────
  await bevel.click()
  await page
    .getByRole('radiogroup', { name: 'Canvas view' })
    .getByRole('radio', { name: 'Simulation' })
    .click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 90_000 })
  const time = bar.getByTestId('plan-sim-time')
  await expect(time).toHaveText(/^0:00 \/ \d+:\d\d$/)
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await bar.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  if (EB3C_SHOTS !== undefined) {
    await page.waitForTimeout(1500) // the stock settles
    await page.screenshot({ path: `${EB3C_SHOTS}/eb3c-simulation.png` })
  }
  expect(dfyom.rendererErrors).toEqual([])
})

test('edge breaks DF665: Esc ends Pick edges with the new Name field focused, a list first @design', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await lid(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(navigator.getByRole('button', { name: /^Profile 1/ })).toBeVisible()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const banner = viewport.getByRole('status').filter({ hasText: /^Pick edges/ })
  const pickButton = (name: string) => inspector.getByRole('button', { name, exact: true })
  const name = inspector.getByRole('textbox', { name: 'Name', exact: true })

  // ── Add › Chamfer: picking, focus in the new edge break's Name; one Esc ends it ──────────
  const addChamfer = async () => {
    await navigator.getByRole('button', { name: 'Add', exact: true }).click()
    await page
      .getByRole('menu')
      .getByRole('menuitem', { name: /^Chamfer/ })
      .click()
    await expect(banner).toBeVisible()
  }
  await addChamfer()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 1' })).toBeVisible()
  await expect(name).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(banner).toHaveCount(0)
  await expect(pickButton('Pick edges')).toHaveAttribute('aria-pressed', 'false')
  await expect(name).toHaveValue('Chamfer 1')

  // ── an edited name: the first Esc reverts it, the next ends picking ──────────────────────
  await pickButton('Pick edges').click()
  await expect(banner).toBeVisible()
  await name.fill('Top')
  await page.keyboard.press('Escape')
  await expect(name).toHaveValue('Chamfer 1')
  await expect(banner).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(banner).toHaveCount(0)

  // ── the Add edge list open: Esc closes the list only (DF643), Esc in Name then ends it ───
  await addChamfer()
  await expect(inspector.getByRole('heading', { name: 'Chamfer 2' })).toBeVisible()
  await inspector.getByRole('combobox', { name: 'Add edge' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(banner).toBeVisible()
  // the pointer off the control: its (i) help tip, shown while hovered or focused, keeps its
  // own Escape (WCAG 1.4.13)
  await page.mouse.move(600, 790)
  await name.focus()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(banner).toHaveCount(0)
  expect(dfyom.rendererErrors).toEqual([])
})
