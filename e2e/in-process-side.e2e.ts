// Stock model SM-6 in the built app: a pocket on the right side (+x face, a side setup) marked
// already cut is drawn in Run's in-process stock. With a side setup the truth is the tri-dexel,
// and the solid's surface holds the pocket's floor: squares facing +x at x = 100 − 5 inside the
// stock (before SM-6 the side cut was not drawn and no face stood there).
// Windows stay hidden (app.fixture.ts).
// Docs: docs/architecture/stock-model.md#the-tri-dexel-sm-6, docs/modes/cut-state.md#in-process-stock-display-c5
import type { Locator } from '@playwright/test'
import type { PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

test('in-process stock: a side setup’s pocket is cut out of the solid @plan @library', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const call = async <T>(name: string, args: object): Promise<T> => {
    const r = await page.evaluate(
      ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
      [name, args] as const,
    )
    expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
    return (r as { ok: true; value: T }).value
  }
  await call('library.tool.add', {
    values: {
      name: 'Flat 3',
      type: 'flatEndMill',
      diameter: '3',
      fluteLength: '12',
      overallLength: '50',
      fluteCount: '2',
      toolMaterial: 'carbide',
      presets: [
        {
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '450',
          plungeRate: '200',
          stepdown: '0.75',
          stepover: '1.2',
        },
      ],
    },
  })

  // ── a 100 × 72 × 20 part; a 20 × 8 pocket, 5 deep, on its right side (+x) ─────────────────
  await navigator.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Side cut')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  const stock = page.getByRole('dialog', { name: 'Stock' })
  const setup = page.getByRole('region', { name: 'Set up the part' })
  await setField(setup, 'Length (X)', '100')
  await setField(setup, 'Width (Y)', '72')
  await setField(setup, 'Thickness (Z)', '20')
  await stock.getByRole('button', { name: 'Create part' }).click()
  await expect(stock).toBeHidden()
  const { parts } = await call<{ parts: { id: string }[] }>('design.part.list', {})
  const partId = parts[0]!.id
  await call('design.pocket.add', {
    partId,
    on: 'stock.side[1]',
    shape: { kind: 'rectangle', center: ['36', '10'], length: '20', width: '8', cornerRadius: '2' },
    depth: '5',
  })

  // ── Plan: generate, then mark the pocket cut ────────────────────────────────────────────────
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const start = page.getByRole('dialog', { name: 'Plan the part' })
  await start.getByRole('button', { name: 'New machine…' }).click()
  const newMachine = page.getByRole('dialog', { name: 'New machine' })
  await newMachine.getByRole('textbox', { name: 'Name' }).fill('Router')
  await setField(newMachine, 'Travel Z', '100')
  await newMachine.getByRole('button', { name: 'Add machine' }).click()
  await expect(newMachine).toBeHidden()
  await start.getByRole('button', { name: 'Create plan' }).click()
  await expect(start).toBeHidden()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  await call('design.part.update', { partId, alreadyCut: ['pocket1'] })
  const view = page.getByRole('region', { name: '3D viewport' })
  await page.keyboard.press('ControlOrMeta+3')
  await expect(view).toHaveAttribute('data-in-process-stock', '1', { timeout: 60_000 })

  // ── the solid: squares facing +x at the pocket's floor, x = 95, within the pocket ──────────
  const { plans } = await call<{ plans: { id: string }[] }>('plan.list', {})
  const floor = await page.evaluate(async (planId) => {
    const api = (globalThis as unknown as { dfyom: PreloadApi }).dfyom
    const r = await api.stock.inProcess({ planId })
    if (!r.ok || r.mesh === null) return { ok: false, triangles: 0, floor: 0 }
    const { positions: p, indices: ix } = r.mesh
    let floor = 0
    for (let t = 0; t < ix.length; t += 3) {
      const xs = [0, 1, 2].map((k) => p[3 * ix[t + k]!]!)
      if (xs.every((x) => Math.abs(x - 95) < 1e-3)) floor++
    }
    return { ok: true, triangles: ix.length / 3, floor }
  }, plans[0]!.id)
  expect(floor.ok).toBe(true)
  expect(floor.floor).toBeGreaterThan(0)
})
