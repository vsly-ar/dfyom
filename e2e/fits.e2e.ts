// Fits in the real app (docs/modes/fits.md#ui, FR1): a Ø 22 +0.02/+0.01 bearing seat; its walls
// pass shows Size adjustment (default 0) and the Cut size line, Ø 22.015 with its limits; Measured…
// with 21.96 adds wanted − measured, +0.055, in one command; the cut size follows and the design
// keeps its size. With DFYOM_SHOTS=<dir>: <dir>/fits-{walls,measured,adjusted}-{light,dark}.png
// (DFYOM_SHOTS_ONLY=<name>-<theme> for one per run). FR2 (docs/modes/fits.md#bores-fr2): a
// Ø 10 +0.02/+0.01 bore by the Ø 6 end mill has its walls pass by itself, with the cut size
// Ø 10.015 (shots fits-bore-{light,dark}.png). FR4 (docs/modes/design-v0.2.md#tool-choice-fixes-df51-df52-df54-df55):
// a profile added in a hardwood lid with a 1/4" and a 1/8" end mill in the library gets a 6.35 mm
// slot, and Apply chooses the 1/4" (shots fits-slot-{light,dark}.png). Windows stay hidden (fixture).
// Doc: docs/modes/fits.md, docs/conventions/testing.md#end-to-end
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, openDockTab, revealField, test } from './app.fixture'

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

const SHOTS = process.env['DFYOM_SHOTS']

/**
 * Both themes of the page, the window kept hidden. `DFYOM_SHOTS_ONLY=<name>-<theme>` takes that
 * one alone: where a hidden window paints only once, one run per capture.
 */
async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  const only = process.env['DFYOM_SHOTS_ONLY']
  for (const theme of ['dark', 'light'] as const) {
    if (only !== undefined && only !== `${name}-${theme}`) continue
    await page.mouse.move(1, 1)
    await page.evaluate((t) => {
      const doc = (
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document
      doc.documentElement.setAttribute('data-theme', t)
    }, theme)
    await page.waitForTimeout(1000)
    await page.screenshot({ path: `${SHOTS}/fits-${name}-${theme}.png`, animations: 'disabled' })
  }
}

/**
 * An aluminium block, a Ø 6 flat end mill, a machine and a part with the bearing seat (FR2: or a
 * bore of Ø 10 +0.02/+0.01, helically bored by the end mill).
 */
async function seat(
  page: Page,
  feature: 'pocket' | 'bore' = 'pocket',
): Promise<{ partId: string; machineId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '60',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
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
          name: 'Alu',
          materialClass: 'aluminum',
          spindleSpeed: '18000',
          feedRate: '1500',
          plungeRate: '300',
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
  await call('project.create', { name: 'Bearing seat', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Housing',
    stockLibraryItemId: stock.id,
  })
  if (feature === 'pocket')
    await call('design.pocket.add', {
      partId,
      on: 'stock.top',
      shape: { kind: 'circle', center: ['30', '30'], diameter: '22 +0.02/+0.01' },
      depth: '7',
    })
  else
    await call('design.drilling.add', {
      partId,
      on: 'stock.top',
      center: ['30', '30'],
      diameter: '10 +0.02/+0.01',
      bottom: 'flat',
      depth: '7',
    })
  await call('project.apply')
  return { partId, machineId: machine.id }
}

test('fits: the walls pass cuts to the limits and takes a measured correction @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await seat(page)
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+2')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible()

  // ── Walls: Size adjustment 0 (default), the cut size at the middle of the limits ───────────
  const dock = await openDockTab(page, 'Passes')
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await passes.getByRole('button', { name: /^Walls/ }).click()
  const walls = dock.getByRole('region', { name: 'Walls', exact: true })
  const adjustment = walls.getByRole('combobox', { name: 'Size adjustment' })
  await expect(adjustment).toBeVisible()
  await expect(adjustment).toHaveValue(/^0( mm)?$/)
  const cut = walls.getByTestId('cut-size')
  await expect(cut).toContainText('Ø 22.015')
  await expect(cut).toContainText('limits 22.01 – 22.02')
  await cut.scrollIntoViewIfNeeded()
  await shots(page, 'walls')

  // ── Measured…: 21.96 measured, 22.015 wanted → +0.055 ──────────────────────────────────────
  await walls.getByRole('button', { name: 'Measured…' }).click()
  const form = page.getByTestId('measured-form')
  await expect(form).toBeVisible()
  const measured = form.getByRole('combobox', { name: 'Measured' })
  await measured.fill('21.96')
  await measured.press('Enter')
  await expect(form.getByRole('combobox', { name: 'Wanted' })).toHaveValue(/^22\.015/)
  await expect(form).toContainText('Adjustment +0.055')
  await shots(page, 'measured')
  await form.getByRole('button', { name: 'Apply' }).click()
  await expect(form).toBeHidden()
  await expect(adjustment).toHaveValue(/^0\.055/)
  await expect(cut).toContainText('Ø 22.07')
  await shots(page, 'adjusted')

  // one walls pass param; the design keeps its size
  const plan = await bridgeCall<{ operations: { kind: string; passes?: unknown }[] }>(
    page,
    'plan.operation.list',
    { planId },
  )
  expect(JSON.stringify(plan.operations.find((o) => o.kind === 'pocket'))).toContain(
    'sizeAdjustment',
  )
  const { part } = await bridgeCall<{
    part: { operations: { shape?: { diameter?: { source?: string } } }[] }
  }>(page, 'design.part.get', { partId })
  expect(part.operations[0]!.shape!.diameter!.source).toBe('22 +0.02/+0.01')
  expect(dfyom.rendererErrors).toEqual([])
})

test('fits: a toleranced helical bore gets its walls lap at the cut size @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await seat(page, 'bore')
  const { planId } = await bridgeCall<{ planId: string }>(page, 'plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.keyboard.press('ControlOrMeta+2')
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await navigator
    .getByRole('button', { name: /^Drilling 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('heading', { name: 'Drilling 1' })).toBeVisible()

  const dock = await openDockTab(page, 'Passes')
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await passes.getByRole('button', { name: /^Walls/ }).click()
  const walls = dock.getByRole('region', { name: 'Walls', exact: true })
  await expect(walls.getByRole('combobox', { name: 'Finishing allowance' })).toBeVisible()
  await expect(walls.getByRole('combobox', { name: 'Size adjustment' })).toHaveValue(/^0( mm)?$/)
  const cut = walls.getByTestId('cut-size')
  await expect(cut).toContainText('Ø 10.015')
  await expect(cut).toContainText('limits 10.01 – 10.02')
  await cut.scrollIntoViewIfNeeded()
  await shots(page, 'bore')

  // the plan operation has its drill and walls passes
  const { plan } = await bridgeCall<{ plan: { setups: { passes: { type: string }[] }[] } }>(
    page,
    'plan.get',
    { planId },
  )
  expect(plan.setups[0]!.passes.map((p) => p.type)).toEqual(['drill', 'walls'])
  expect(dfyom.rendererErrors).toEqual([])
})

test('fits: a new outline takes the slot of the fastest end mill up to 1/4" (FR4) @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Lid',
      shape: 'block',
      length: '140',
      width: '100',
      thickness: '15',
      material: { name: 'Oak', class: 'hardwood' },
    },
  })
  const flat = (name: string, diameter: string, fluteLength: string, overallLength: string) =>
    call('library.tool.add', {
      values: {
        name,
        type: 'flatEndMill',
        diameter,
        fluteLength,
        overallLength,
        fluteCount: '2',
        toolMaterial: 'carbide',
      },
    })
  await flat('Flat 1/4', '1/4"', '1"', '2 1/2"')
  await flat('Flat 1/8 long', '1/8"', '1"', '2"')
  await call('library.machine.add', {
    values: {
      name: 'Router 3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'manual', minSpeed: '6200', maxSpeed: '24000', power: '800' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Lid', unitSystem: 'mm' })
  await call('design.part.add', { name: 'Lid', stockLibraryItemId: stock.id })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await navigator.getByRole('button', { name: 'Add profile' }).click()
  await expect(inspector.getByRole('heading', { name: 'Profile 1' })).toBeVisible()
  await revealField(inspector, 'Slot width')
  const slot = inspector.getByLabel('Slot width', { exact: true }).and(inspector.locator('input'))
  // the 1/4" cuts the 15 mm hardwood about five times faster than the 1/8" in a 6 mm slot
  await expect(slot).toHaveValue('6.35 mm')
  // Apply: the auto choice takes the 1/4" for it
  await page.keyboard.press('ControlOrMeta+Enter')
  const tool = inspector.getByRole('region', { name: 'Tool' })
  await expect(tool.getByRole('combobox', { name: 'Tool' })).toHaveText(/Flat 1\/4/)
  await slot.scrollIntoViewIfNeeded()
  await shots(page, 'slot')
  expect(dfyom.rendererErrors).toEqual([])
})
