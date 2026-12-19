// Picking the placement from the bed's holes in the real app (hardening DF198 BH3): a 3020 (300 ×
// 200 travel) with the bed-hole-pattern doc's worked example (BQ1 open: a fixture, not the user's
// bed). Plan, the setup inspector's On the machine: Pick from bed holes… with the stock hole
// (14, 13) over B2 places the board at X 22.8, Y 17 and the readout names the match; the
// steppers move it one hole and back; a corner into two bolts places it at X 21.8, Y 15, which
// `plan.get`'s `bedMatch` names; the edge mode is shown. Windows stay hidden (fixture).
// With DFYOM_BH3_SHOTS=<dir>: bh3-pick-{hole,edge,corner} and bh3-plan, light and dark, 1280 wide.
// Doc: docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_BH3_SHOTS']

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** With DFYOM_BH3_SHOTS: `name`-light.png and -dark.png (the theme set as Settings does). */
async function shots(page: Page, name: string, show?: Locator): Promise<void> {
  if (SHOTS === undefined) return
  await show?.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

interface PlanView {
  plan: { setups: { id: string; placement?: { x?: number; y?: number } }[] }
  reach?: { setupId: string; bedMatch?: string }[]
}

test('bed pick (DF198 BH3): the placement picked from the bed holes, stepped by a hole, matched @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const stock = await call<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Board',
      shape: 'block',
      length: '288',
      width: '160',
      thickness: '12',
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
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'manual', maxSpeed: '24000' },
      programUnits: 'mm',
      toolChanger: 'none',
      homingCorner: 'backRight',
      pullOff: '1',
      softLimits: true,
      bed: {
        grids: [{ at: ['16.8', '10'], pitch: ['20', '20'], count: [15, 10] }],
        holeDiameter: '6.5',
        thread: 'M6',
        bolt: { headDiameter: '10', headHeight: '8' },
      },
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
  const get = () => call<PlanView>(page, 'plan.get', { planId })
  const placement = async () => (await get()).plan.setups[0]!.placement

  // ── Plan: open the pick panel on the setup ───────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Plan' }).click()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const setups = navigator.getByRole('list', { name: 'Setups in machining order' })
  await setups.getByRole('button', { name: /^Top G54/ }).click({ position: { x: 64, y: 12 } })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const onMachine = inspector.getByRole('region', { name: 'On the machine' })
  await expect(onMachine).toBeVisible()
  await onMachine.getByRole('button', { name: 'Pick from bed holes…' }).click()
  const panel = onMachine.getByRole('group', { name: 'Pick from bed holes' })
  await expect(panel).toBeVisible()
  const choose = async (name: string, option: string) => {
    await panel.getByRole('combobox', { name }).click()
    await page.getByRole('option', { name: option }).click()
  }

  // ── Stock hole over a bed hole: (14, 13) over B2 ─────────────────────────────────────────
  for (const [name, value] of [
    ['Stock hole X', '14'],
    ['Stock hole Y', '13'],
  ] as const) {
    const f = panel.getByRole('combobox', { name })
    await f.click()
    await f.fill(value)
    await f.press('Enter')
  }
  await choose('Bed hole', 'B2 · X 36.8 · Y 30 mm')
  await expect(panel.getByText('X 22.8 mm · Y 17 mm')).toBeVisible()
  await shots(page, 'bh3-pick-hole', panel)
  // the edge and corner modes, shown before the apply
  await panel.getByRole('radio', { name: 'Edge against a bolt line' }).click()
  await expect(panel.getByText('X 21.8 mm')).toBeVisible()
  await shots(page, 'bh3-pick-edge', panel)
  await panel.getByRole('radio', { name: 'Corner into two bolts' }).click()
  await expect(panel.getByText('X 21.8 mm · Y 15 mm')).toBeVisible()
  await shots(page, 'bh3-pick-corner', panel)
  await panel.getByRole('radio', { name: 'Stock hole over a bed hole' }).click()
  await expect(panel.getByText('X 22.8 mm · Y 17 mm')).toBeVisible()
  await panel.getByRole('button', { name: 'Apply' }).click()
  await expect(panel).toBeHidden()
  await expect.poll(placement).toEqual({ x: 22.8, y: 17 })
  await expect(onMachine.getByText('stock hole (14, 13) over B2')).toBeVisible()
  // the Plan view with the board on its holes (B2 under the stock hole)
  await shots(page, 'bh3-plan', onMachine)

  // ── One hole over and back ────────────────────────────────────────────────────────────────
  await onMachine.getByRole('button', { name: 'One hole left' }).click()
  await expect.poll(placement).toEqual({ x: 2.8, y: 17 })
  // the same stock hole, now over the next column's hole
  await expect(onMachine.getByText('stock hole (14, 13) over A2')).toBeVisible()
  await onMachine.getByRole('button', { name: 'One hole right' }).click()
  await expect.poll(placement).toEqual({ x: 22.8, y: 17 })
  await expect(onMachine.getByText('stock hole (14, 13) over B2')).toBeVisible()

  // ── Corner into two bolts: plan.get names the match for agents ────────────────────────────
  await onMachine.getByRole('button', { name: 'Pick from bed holes…' }).click()
  await panel.getByRole('radio', { name: 'Corner into two bolts' }).click()
  await panel.getByRole('button', { name: 'Apply' }).click()
  await expect.poll(placement).toEqual({ x: 21.8, y: 15 })
  await expect(
    onMachine.getByText('left edge against column A · front edge against row 1'),
  ).toBeVisible()
  expect((await get()).reach?.[0]?.bedMatch).toBe(
    'left edge 5 mm from column A; front edge 5 mm from row 1',
  )
})
