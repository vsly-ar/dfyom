// Stock placement in the real app (hardening DF198 SP4) on the virtual machine: a 288 mm board on
// 300 mm of X travel. Plan: the setup inspector's On the machine places it at X 22.8 (the readout
// says the right 10.8 mm is out of reach). Run: home, set X/Y zero at the stock corner: the
// placement follows the zero (DF620, "Placement moved"); Undo brings the typed X 22.8 back and the
// Position panel shows the 7.2 mm difference from the plan, "Save as the setup's placement" stores
// it: the placement equals G54 − travelMin, as `run.status.get { planId, setupId }.stockCorner`
// says. DF621: X zero 10 mm before the travel's right end moves the stock there, the toolpaths are
// generated again and "Cut past the X reach" shows before Start; DF638: ⌘Z takes the move and its
// chip back; DF639: a zero set at the corner from outside the DRO: Start run? names the cause by
// title, the outline "Unknown", and "Use the current zero" stores the corner and checks again.
// Back in Plan, Take from Run is offered.
// Windows stay hidden (fixture). With DFYOM_SP4_SHOTS=<dir>: screenshots of both there.
// Doc: docs/modes/stock-placement.md#ui-sketch, #slices
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_SP4_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

interface PlanView {
  plan: { setups: { id: string; placement?: { x?: number; y?: number } }[] }
}

test('stock placement (DF198 SP4, DF620): typed in Plan, follows the zero in Run @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1400, height: 900 })
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '288',
      width: '200',
      thickness: '18',
      material: { name: 'Birch ply', class: 'softwood' },
    },
  })
  await call(page, 'library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '20',
      overallLength: '50',
      maxStickout: '30',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>(page, 'library.machine.add', {
    values: {
      name: '3020',
      controller: 'grbl',
      travel: { x: '300', y: '300', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
    },
  })
  await call(page, 'project.create', { name: 'Jewellery box', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>(page, 'design.part.add', {
    name: 'Box layer',
    stockLibraryItemId: stock.id,
  })
  await call(page, 'design.facing.add', { partId, depth: '0.5' })
  await call(page, 'project.apply', {})
  const { planId } = await call<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const plan = async () => (await call<PlanView>(page, 'plan.get', { planId })).plan
  const setupId = (await plan()).setups[0]!.id

  // ── Plan: type the placement ──────────────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const onMachine = inspector.getByRole('region', { name: 'On the machine' })
  await expect(onMachine).toBeVisible()
  await expect(onMachine.getByText('Reach on the stock: X anywhere · Y anywhere')).toBeVisible()
  const left = onMachine.getByRole('combobox', { name: 'Stock left edge' })
  await left.click()
  await left.fill('22.8')
  await left.press('Enter')
  await expect(
    onMachine.getByText('Reach on the stock: X −22.8 – 277.2 mm (right 10.8 mm out) · Y anywhere'),
  ).toBeVisible()
  expect((await plan()).setups[0]!.placement).toEqual({ x: 22.8 })
  // Take from Run waits for Run
  await expect(onMachine.getByRole('button', { name: 'Take from Run' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await onMachine.scrollIntoViewIfNeeded()
  await shot(page, 'sp4-plan')

  // ── Run: set X/Y zero at the stock corner, save the placement ─────────────────────────────
  await page.getByRole('radio', { name: 'Run' }).click()
  const runInspector = page.getByRole('complementary', { name: 'Inspector', includeHidden: true })
  const machineGroup = page.getByRole('group', { name: 'Machine', includeHidden: true })
  const dro = runInspector.getByRole('table', { name: 'Position', includeHidden: true })
  const idle = () => expect(machineGroup.getByText('Idle')).toBeVisible()
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '10×' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(navigator.getByText('Homed', { exact: true })).toBeVisible({ timeout: 60_000 })
  await idle()
  // the stock corner 30 mm from the X travel's left end, 50 mm from the Y front end
  await call(page, 'run.machine.jog', { to: [-270, -250, -40], feed: 5000 })
  await expect
    .poll(async () => (await call<{ mpos: number[] }>(page, 'run.status.get')).mpos)
    .toEqual([-270, -250, -40])
  await idle()
  for (const axis of ['X', 'Y']) await dro.getByRole('button', { name: `Set ${axis} zero` }).click()
  const line = runInspector.getByRole('region', { name: 'Stock on the machine' })
  // DF228 RL4: labels and values; what they mean is the (i)
  await expect(line.getByText('Stock corner X 30.000 Y 50.000 mm')).toBeVisible()
  // DF620: the placement followed the zero (one move over both axes, or two under load: one chip
  // either way, DF627); both axes moved before Undo, which then goes back before both
  await expect.poll(async () => (await plan()).setups[0]!.placement).toEqual({ x: 30, y: 50 })
  await expect(line.getByText('Placement moved')).toBeVisible()
  await expect(line.getByText('Placement matches')).toBeVisible()
  // Undo: the typed X 22.8 again, Y anywhere: the comparison and the save as before
  await line.getByRole('button', { name: 'Undo' }).click()
  await expect(line.getByText('Planned X 22.800 mm · Y anywhere')).toBeVisible()
  await expect(line.getByRole('status')).toContainText(
    'The stock sits 7.200 mm further right than planned',
  )
  await shot(page, 'sp4-run')
  await line.getByRole('button', { name: "Save as the setup's placement" }).click()
  await expect(line.getByText('Placement matches')).toBeVisible()

  // the placement is G54 − travelMin (the travel spans [−300, 0] homing to the back right)
  const st = await call<{ workZero: number[]; stockCorner?: { x: number; y: number } }>(
    page,
    'run.status.get',
    { planId, setupId },
  )
  const placed = (await plan()).setups[0]!.placement!
  expect(placed.x).toBeCloseTo(st.workZero[0]! + 300, 3)
  expect(placed.y).toBeCloseTo(st.workZero[1]! + 300, 3)
  expect(st.stockCorner).toEqual(placed)
  expect(placed).toEqual({ x: 30, y: 50 })

  // ── DF621: X zero far right: the reach finding shows before Start ─────────────────────────
  await call(page, 'run.machine.jog', { to: [-10, -250, -40], feed: 5000 })
  await expect
    .poll(async () => (await call<{ mpos: number[] }>(page, 'run.status.get')).mpos)
    .toEqual([-10, -250, -40])
  await idle()
  await dro.getByRole('button', { name: 'Set X zero' }).click()
  await expect.poll(async () => (await plan()).setups[0]!.placement).toEqual({ x: 290, y: 50 })
  await expect(line.getByText('Cut past the X reach')).toBeVisible({ timeout: 30_000 })
  await expect(line.getByText('Placement moved')).toBeVisible()
  await shot(page, 'df621-run')
  // DF638: ⌘Z (not the chip's Undo) takes the move back, and the chip with it
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await plan()).setups[0]!.placement).toEqual({ x: 30, y: 50 })
  await expect(line.getByText('Placement moved')).toHaveCount(0)
  await expect(line.getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await shot(page, 'df638-after-undo')
  // the zero again: the placement follows again
  await dro.getByRole('button', { name: 'Set X zero' }).click()
  await expect.poll(async () => (await plan()).setups[0]!.placement).toEqual({ x: 290, y: 50 })

  // ── DF639: the zero back at the corner from outside the DRO (an agent): Start run? says the
  // cause and offers the current zero as the placement. DF1630: it is where the stock was before
  // the X zero moved the placement, so no warning ─────────────────────────────────────────────
  await call(page, 'run.machine.jog', { to: [-270, -250, -40], feed: 5000 })
  await expect
    .poll(async () => (await call<{ mpos: number[] }>(page, 'run.status.get')).mpos)
    .toEqual([-270, -250, -40])
  await idle()
  await call(page, 'run.workZero.set', { axes: ['x', 'y'], values: [0, 0, 0] })
  await expect(line.getByText('X as before the move')).toBeVisible()
  await runInspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const placementRow = preflight.locator('[data-preflight-placement]')
  await expect(placementRow).toContainText('X as before the move')
  await expect(preflight.locator('[data-outline-row]')).toContainText('Unknown', {
    timeout: 30_000,
  })
  await expect(preflight.getByText(/A check of the plan failed/)).toHaveCount(0)
  await shot(page, 'df639-preflight')
  await preflight.getByRole('button', { name: 'Use the current zero' }).click()
  await expect.poll(async () => (await plan()).setups[0]!.placement).toEqual({ x: 30, y: 50 })
  await expect(placementRow).toHaveCount(0)
  // checked again at the new placement (the 288 mm board still overhangs X 270 by its facing)
  await expect(preflight.getByRole('alert').filter({ hasText: 'placed at X 30 ' })).toBeVisible({
    timeout: 30_000,
  })
  await shot(page, 'df639-preflight-fixed')
  await preflight.getByRole('button', { name: 'Cancel' }).click()
  await expect(preflight).toHaveCount(0)

  // ── Plan: Take from Run is offered for this setup ─────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  // the setup is still selected (a click would deselect it)
  await expect(onMachine.getByRole('button', { name: 'Take from Run' })).toBeEnabled()
  await expect(
    onMachine.getByText('Reach on the stock: X −30 – 270 mm (right 18 mm out) · Y −50 – 250 mm'),
  ).toBeVisible()
  await shot(page, 'sp4-plan-saved')
})
