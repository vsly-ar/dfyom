// Stock model SM-10e in the built app, hidden like every window: a plane made in Design (Add ›
// Plane, its angle set in the inspector, drawn in the viewport, listed under Planes), a pocket on
// it and one on the top; Plan's tilted setup (its row's tilt and fixture, the inspector's fixture
// and fixture height), its toolpaths generated, the Simulation view of the plane's pocket drawing
// the stock model after it (not played: `tilted`); the export's header names the plane. With
// DFYOM_SM10E_SHOTS=<dir> it writes the review captures (1280 × 800, light and dark).
// Doc: docs/architecture/stock-model.md#sm-10e-implemented
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_SM10E_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Light and dark captures of the window as it is (the pointer parked in a corner). */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const theme = (t: string | null) =>
    page.evaluate((v) => {
      const el = (
        globalThis as unknown as {
          document: {
            documentElement: {
              setAttribute(n: string, v: string): void
              removeAttribute(n: string): void
            }
          }
        }
      ).document.documentElement
      if (v === null) el.removeAttribute('data-theme')
      else el.setAttribute('data-theme', v)
    }, t)
  await page.mouse.move(1, 1)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/sm10e-${name}-${t}.png` })
  }
  await theme(null)
}

async function setField(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true }).and(scope.locator('input'))
  await field.fill(value)
  await field.press('Enter')
  await field.blur()
}

/** A walnut block, a flat end mill, a machine; a project with the part. */
async function library(page: Page): Promise<{ partId: string; machineId: string }> {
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
  await call('project.create', { name: 'Tilted', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Block',
    stockLibraryItemId: stock.id,
  })
  return { partId, machineId: machine.id }
}

test('SM-10e: a plane in Design, its pocket in a tilted setup, the stock after it, the header', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await library(page)
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()

  // ── Design: Add › Plane, the angle, the plane drawn and listed ─────────────────────────────
  await navigator.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Plane' }).click()
  const planeInspector = inspector.locator('[data-plane-inspector]')
  await expect(planeInspector).toBeVisible()
  await expect(planeInspector.locator('[data-plane-readout]')).toHaveText('15° · Front edge')
  await setField(planeInspector, 'Angle', '12')
  await expect(planeInspector.locator('[data-plane-readout]')).toHaveText('12° · Front edge')
  await expect(navigator.locator('[data-plane-row]')).toHaveCount(1)
  await expect(viewport.getByTestId('plane-angle-chip')).toHaveText('12°')
  // a pocket on the plane (positions on it), one on the top
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    on: 'plane1',
    shape: {
      kind: 'rectangle',
      center: ['50', '30'],
      length: '30',
      width: '16',
      cornerRadius: '4',
    },
    depth: '4',
  })
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: {
      kind: 'rectangle',
      center: ['15', '10'],
      length: '14',
      width: '10',
      cornerRadius: '3',
    },
    depth: '3',
  })
  await navigator.locator('[data-plane-row] button').first().click()
  await expect(planeInspector).toBeVisible()
  await shoot(page, 'design-plane')

  // ── Plan: the tilted setup, its fixture ────────────────────────────────────────────────────
  await bridgeCall(page, 'project.apply', {})
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })
  const tilted = navigator.locator('li[data-tilted]')
  await expect(tilted).toHaveCount(1)
  await expect(tilted.first()).toContainText('Plane 1')
  await expect(tilted.first()).toContainText('12° · Front edge · Wedge')
  await tilted.first().locator('button[aria-pressed]').first().click()
  const fixture = inspector.locator('[data-setup-field="fixture"]')
  await expect(fixture).toBeVisible()
  await fixture.getByRole('combobox').click()
  await page.getByRole('option', { name: 'Sine vise' }).click()
  await expect(tilted.first()).toContainText('12° · Front edge · Sine vise')
  await setField(inspector, 'Fixture height', '30')
  type PlanView = { plan: { setups: { id: string; plane?: string; fixtureHeight?: unknown }[] } }
  const tiltedSetup = async () =>
    (await bridgeCall<PlanView>(page, 'plan.get', { planId })).plan.setups.find(
      (s) => s.plane === 'plane1',
    )!
  await expect.poll(async () => (await tiltedSetup()).fixtureHeight).toBeDefined()
  await shoot(page, 'plan-tilted-setup')

  // ── the Simulation view of the plane's pocket: the stock model after it ────────────────────
  await tilted
    .first()
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'tilted', { timeout: 30_000 })
  await expect(viewport).toHaveAttribute('data-in-process-stock', /^\d+$/, { timeout: 60_000 })
  await page.waitForTimeout(800)
  await shoot(page, 'simulation')

  // ── the export's header names the plane and the fixture ────────────────────────────────────
  const tiltedId = (await tiltedSetup()).id
  const target = join(dfyom.dataDir, 'tilted.nc')
  await bridgeCall(page, 'plan.export', { planId, setupId: tiltedId, target, confirm: true })
  const program = readFileSync(target, 'utf8')
  expect(program).toMatch(/Plane 1/)
  expect(program).toMatch(/12/)
  expect(dfyom.rendererErrors).toEqual([])
})
