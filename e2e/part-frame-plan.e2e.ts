// Stock and part PF3 in the built app, hidden like every window: a 60 × 40 part framed at (20, 10)
// on a 100 × 60 × 20 walnut block, faced 0.5 and pocketed on its left side. Plan draws the frame
// (outline and the waste tinted) in its 3D view and its Simulation; the toolpaths use the waste:
// the facing faces the frame plus its overshoot, not the whole block, and the pocket runs past the
// frame into the waste by no more than its reach. With DFYOM_PF3_SHOTS=<dir> it writes the review
// captures (pf3-plan-3d.png, pf3-plan-sim.png).
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf3
import { resolve } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_PF3_SHOTS']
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

/** The frame on the block (stock coordinates, mm). */
const FRAME = { x0: 20, y0: 10, x1: 80, y1: 50 }

interface Move {
  readonly kind: string
  readonly to?: readonly number[]
}

test('part frame PF3: Plan draws the frame; the facing faces it, the pocket opens into the waste @plan', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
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
  const machine = await call<{ id: string }>('library.machine.add', {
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
  await call('project.create', { name: 'Framed tray', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
    frame: { size: ['60', '40'], at: ['20', '10'] },
  })
  await call('design.facing.add', { partId, depth: '0.5' })
  // on the part's left side: part frame x 0…12, the frame's edge
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['6', '20'], length: '12', width: '16', cornerRadius: '4' },
    depth: '3',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })

  // ── Plan: the toolpaths generated; the frame drawn in the 3D view ───────────────────────────
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await page.mouse.move(1, 1)
  await page.waitForTimeout(800)
  await shot(viewport, 'pf3-plan-3d')

  // ── the toolpaths use the waste ───────────────────────────────────────────────────────────
  const { plan } = await call<{ plan: { setups: { operations: { id: string }[] }[] } }>(
    'plan.get',
    { planId },
  )
  const cuts = async (id: string): Promise<number[][]> => {
    const { toolpath } = await call<{ toolpath: { passes: { moves: Move[] }[] } }>(
      'plan.toolpath.get',
      { planId, planOperationId: id },
    )
    return toolpath.passes
      .flatMap((p) => p.moves)
      .filter((m) => m.kind !== 'rapid' && m.to !== undefined && m.to[2]! < -1e-6)
      .map((m) => [...m.to!])
  }
  const all = await Promise.all(plan.setups[0]!.operations.map((o) => cuts(o.id)))
  // the facing goes 0.5 deep, the pocket 3.5 (on the facing's floor)
  const deepest = (c: number[][]) => Math.min(...c.map((p) => p[2]!))
  const facing = all.find((c) => deepest(c) > -1)!
  const pocket = all.find((c) => deepest(c) < -1)!
  const fx = facing.map((p) => p[0]!)
  // the facing covers the frame (the Ø6 tool's edge reaches its sides), not the whole block
  expect(Math.min(...fx) - 3).toBeLessThanOrEqual(FRAME.x0)
  expect(Math.max(...fx) + 3).toBeGreaterThanOrEqual(FRAME.x1)
  expect(Math.min(...fx)).toBeGreaterThan(10)
  expect(Math.max(...fx)).toBeLessThan(90)
  const px = pocket.map((p) => p[0]!)
  // the pocket runs past the frame into the waste, within its reach (r (1 + √½) + allowance)
  expect(Math.min(...px)).toBeLessThan(FRAME.x0)
  expect(Math.min(...px)).toBeGreaterThan(FRAME.x0 - 3 * (1 + Math.SQRT1_2) - 1)

  // ── the Simulation draws the frame over the simulated stock ───────────────────────────────
  await navigator
    .getByRole('list', { name: 'Plan operations in machining order' })
    .locator(':scope > li > button')
    .filter({ hasText: /^Pocket 1/ })
    .click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })
  const slider = bar.getByRole('slider', { name: 'Time' })
  await slider.focus()
  await page.keyboard.press('End')
  // wider, so the simulation's side panel leaves the part in view (under 1680 px: no split)
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.getByRole('button', { name: 'Fit' }).click()
  await page.mouse.move(1, 1)
  await page.waitForTimeout(1000)
  await shot(viewport, 'pf3-plan-sim')
  expect(errors).toEqual([])
})
