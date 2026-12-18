// Stock model SM-10e in the built app, hidden like every window: a plane made in Design (Add ›
// Plane, its angle set in the inspector, drawn in the viewport, listed under Planes), a pocket on
// it and one on the top; Plan's tilted setup (its row's tilt and fixture, the inspector's fixture
// and fixture height), its toolpaths generated, the Simulation view of the plane's pocket; the
// export's header names the plane. SM-10f: the plane picked in the viewport by its border (the
// stock top still picked inside it); the Simulation plays the tilted setup (ready, the Tilted chip,
// scrubbed to the end and back, played); Run's setup-change dialog to the tilted setup names its
// fixture. STQ10: the dialog lays the stock on the fixture, zeroed at its corner, and the run cuts
// it there (the simulation's summary tilted, material removed); the tilted playback with its
// rapids cutting leaves no rapid ring on the plan's own job. With DFYOM_SM10E_SHOTS=<dir> (or DFYOM_SM10F_SHOTS) it
// writes the review captures (1280 × 800, light and dark).
// Doc: docs/architecture/stock-model.md#sm-10e-implemented, #sm-10f-implemented,
// #tilted-playback-and-run-live-stq10
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, samePiece, test } from './app.fixture'
import { chooseCut } from './run-start'

const SHOTS = process.env['DFYOM_SM10F_SHOTS'] ?? process.env['DFYOM_SM10E_SHOTS']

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
    await page.screenshot({ path: `${SHOTS}/sm10f-${name}-${t}.png` })
  }
  await theme(null)
}

/** DF291-DF293: the UX audit's captures (light and dark) with DFYOM_UX_SHOTS=<dir>. */
async function shootUx(page: Page, name: string): Promise<void> {
  const dir = process.env['DFYOM_UX_SHOTS']
  if (dir === undefined) return
  await page.mouse.move(1, 1)
  for (const t of ['light', 'dark'] as const) {
    await page.evaluate((v) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { setAttribute(n: string, v: string): void } }
        }
      ).document.documentElement.setAttribute('data-theme', v)
    }, t)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${dir}/${name}-${t}.png` })
  }
  await page.evaluate(() => {
    ;(
      globalThis as unknown as {
        document: { documentElement: { removeAttribute(n: string): void } }
      }
    ).document.documentElement.removeAttribute('data-theme')
  })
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

test('SM-10e: a plane in Design, its pocket in a tilted setup, the stock after it, the header @design @plan @run', async ({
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
  await expect(planeInspector.locator('[data-plane-readout]')).toHaveText(
    'Top · 15° · falls toward back',
  )
  await setField(planeInspector, 'Angle', '12')
  await expect(planeInspector.locator('[data-plane-readout]')).toHaveText(
    'Top · 12° · falls toward back',
  )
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

  // SM-10f: the plane picked in the viewport by its border (drawn over the part, hit before any
  // face): from the top, nothing selected, swept in from the left
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  await page.waitForTimeout(800)
  const box = (await viewport.boundingBox())!
  const row = box.y + box.height / 2
  await page.mouse.click(box.x + 8, row)
  await expect(planeInspector).toHaveCount(0)
  // sweep in from the left: the first thing under the pointer is the plane's border
  let edge: number | undefined
  for (let x = box.x + 8; x < box.x + box.width / 2; x += 3) {
    await page.mouse.move(x, row)
    if ((await viewport.getAttribute('data-hover')) !== null) {
      edge = x
      break
    }
  }
  expect(edge, 'the plane border under the pointer').toBeDefined()
  await page.mouse.click(edge!, row)
  await expect(planeInspector).toBeVisible()
  await expect(viewport).toHaveAccessibleDescription(/Plane 1/)
  await page.keyboard.press('4')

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
  await expect(tilted.first()).toContainText('Top · 12° · Front edge · Wedge')
  await tilted.first().locator('button[aria-pressed]').first().click()
  const fixture = inspector.locator('[data-setup-field="fixture"]')
  await expect(fixture).toBeVisible()
  await fixture.getByRole('combobox').click()
  await page.getByRole('option', { name: 'Sine vise' }).click()
  await expect(tilted.first()).toContainText('Top · 12° · Front edge · Sine vise')
  await setField(inspector, 'Fixture height', '30')
  type PlanView = { plan: { setups: { id: string; plane?: string; fixtureHeight?: unknown }[] } }
  const tiltedSetup = async () =>
    (await bridgeCall<PlanView>(page, 'plan.get', { planId })).plan.setups.find(
      (s) => s.plane === 'plane1',
    )!
  await expect.poll(async () => (await tiltedSetup()).fixtureHeight).toBeDefined()
  await shoot(page, 'plan-tilted-setup')

  // DF306: the tilted setup's scene is posed in its WCS (the stock on its fixture); the top
  // setup's is not
  await expect(viewport).toHaveAttribute('data-posed', '')
  await navigator
    .locator('button[aria-pressed]', { hasText: /^1\. Top/ })
    .first()
    .click()
  await expect(viewport).not.toHaveAttribute('data-posed', '')
  await tilted.first().locator('button[aria-pressed]').first().click()
  await expect(viewport).toHaveAttribute('data-posed', '')
  await page.waitForTimeout(800)
  await shoot(page, 'plan-tilted-posed')

  // ── the Simulation view of the plane's pocket: the stock model after it ────────────────────
  await tilted
    .first()
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  // SM-10f: played like an axis setup, in the setup's frame
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  await expect(bar.getByTestId('plan-sim-tilted')).toBeVisible()
  await expect(viewport).toHaveAttribute('data-in-process-stock', /^\d+$/, { timeout: 60_000 })
  const time = bar.getByTestId('plan-sim-time')
  await expect(time).toHaveText(/^0:00 \/ \d+:\d\d$/)
  const total = ((await time.textContent()) ?? '').split(' / ')[1]!
  await page.waitForTimeout(600)
  await shoot(page, 'simulation-start')
  const slider = bar.getByRole('slider', { name: 'Time' })
  await slider.focus()
  await page.keyboard.press('End')
  await expect(time).toHaveText(`${total} / ${total}`)
  await page.waitForTimeout(1000)
  await shoot(page, 'simulation')
  await slider.focus()
  await page.keyboard.press('Home')
  await expect(time).toHaveText(new RegExp(`^0:00 / ${total}$`))
  await bar.getByRole('button', { name: 'Play' }).click()
  await expect(time).not.toHaveText(/^0:00 \//, { timeout: 10_000 })
  await page.waitForTimeout(1000)
  await bar.getByRole('button', { name: 'Pause' }).click()
  await page.waitForTimeout(600)
  await shoot(page, 'simulation-paused')

  // ── the export's header names the plane and the fixture ────────────────────────────────────
  const tiltedId = (await tiltedSetup()).id
  const target = join(dfyom.dataDir, 'tilted.nc')
  await bridgeCall(page, 'plan.export', { planId, setupId: tiltedId, target, confirm: true })
  const program = readFileSync(target, 'utf8')
  expect(program).toMatch(/Plane 1/)
  expect(program).toMatch(/12/)
  expect(dfyom.rendererErrors).toEqual([])
})

test('STQ10: Run’s setup change to a tilted setup names the fixture, lays it live and cuts it @design @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(300_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await library(page)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  await call('design.plane.set', { partId, angle: '12°' })
  const pocket = { kind: 'rectangle', length: '14', width: '10', cornerRadius: '3' }
  await call('design.pocket.add', {
    partId,
    shape: { ...pocket, center: ['15', '10'] },
    depth: '2',
  })
  await call('design.pocket.add', {
    partId,
    on: 'plane1',
    shape: { ...pocket, center: ['50', '30'] },
    depth: '2',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  type PlanView = { plan: { setups: { id: string; plane?: string }[] } }
  const setups = (await call<PlanView>('plan.get', { planId })).plan.setups
  const tilted = setups.find((s) => s.plane === 'plane1')!
  expect(setups[0]!.plane, 'the top first, then the tilted setup').toBeUndefined()
  await call('plan.setup.update', {
    planId,
    setupId: tilted.id,
    fixture: 'sineVise',
    fixtureHeight: '30',
  })
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })

  // Run: simulate at 100×, home, the top setup zeroed at the stock corner and run
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const machine = page.getByRole('group', { name: 'Machine' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: '100×' }).click()
  await navigator.getByRole('button', { name: 'Simulate' }).click()
  await expect(machine.getByText('Simulation · 100×')).toBeVisible()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(machine.getByText('Idle')).toBeVisible()
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const offer = preflight.getByRole('group', { name: 'Zero at stock corner' })
  await expect(offer).toBeVisible({ timeout: 30_000 })
  // DF292: the setup's open Plan checks, with the way to them
  await expect(preflight.locator('[data-plan-checks]')).not.toHaveAttribute(
    'data-plan-checks',
    'reading',
    { timeout: 30_000 },
  )
  await expect(preflight.getByRole('button', { name: 'Show in Plan' })).toBeVisible()
  await shootUx(page, 'start-run-plan-checks')
  await offer.getByRole('button', { name: 'Zero at stock corner' }).click()
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  const change = page.getByRole('dialog', { name: /^Setup change: setup 2\b/ })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible())
          await waits().getByRole('button', { name: 'Continue' }).click()
        return change.isVisible()
      },
      { timeout: 240_000 },
    )
    .toBe(true)

  // the setup change: the fixture line; the stock laid on the fixture, zeroed at its corner
  await expect(change.locator('[data-tilted-fixture]')).toHaveText(
    'Sine vise · 12° · Front edge · 30 mm',
  )
  const note = change.getByRole('region', { name: 'Simulation' })
  await expect(note.locator('[data-sim-laid="tilted"]')).toContainText(
    'laid on the fixture as this setup says',
  )
  await expect(note.locator('[data-sim-refused]')).toHaveCount(0)
  await expect(note.getByRole('group', { name: 'How did you turn the stock?' })).toHaveCount(0)
  type Status = {
    state: string
    job?: { phase: string }
    simulation?: { removedVolume: number; tilted?: true; findings: unknown[] }
  }
  const status = () => call<Status>('run.status.get')
  await expect.poll(async () => (await status()).simulation?.tilted).toBe(true)
  const before = (await status()).simulation!.removedVolume
  await note.getByRole('button', { name: 'Zero at stock corner' }).click()
  await expect(note.getByText('Zero on the stock corner')).toBeVisible()
  // DF291: the card, the facts and the picture say what the program's header says
  const target = join(dfyom.dataDir, 'tilted-run.nc')
  await call('plan.export', { planId, setupId: tilted.id, target, confirm: true })
  const header = (prefix: string) =>
    readFileSync(target, 'utf8')
      .split('\n')
      .find((l) => l.startsWith(`(${prefix}`))
      ?.slice(prefix.length + 1, -1)
  expect(header('Hinge edge ')).toBe('towards you, on the low side of the fixture')
  expect(header('That corner is the ')).toBe('left end of the hinge edge')
  const below = header('Z0 on the plane: ')!.replace(" below the stock's highest point", '')
  await expect(change.locator('[data-zero-to-set]')).toHaveText(
    `X0 Y0 at the left end of the hinge edge · Z0 on the plane, ${below} below the highest point`,
  )
  await expect(change.locator('[data-hinge]')).toHaveText(
    'Front edge of the top face · towards you',
  )
  await expect(
    change.getByRole('listitem').filter({
      hasText:
        'Set the sine vise to 12°: top face up, the front edge of the top face on the low side, towards you.',
    }),
  ).toBeVisible()
  await expect(change.locator('svg[data-posed] [data-fixture]')).toBeVisible()
  await page.mouse.move(1, 1)
  await shoot(page, 'run-setup-change')
  await shootUx(page, 'tilted-setup-change')
  await samePiece(change)
  await change.getByRole('button', { name: /^Start (cutting )?setup 2\b/ }).click()
  await expect(change).toBeHidden()
  await expect
    .poll(
      async () => {
        if (await waits().isVisible())
          await waits().getByRole('button', { name: 'Continue' }).click()
        const s = await status()
        return s.job === undefined || s.job.phase === 'done' ? s.state : 'running'
      },
      { timeout: 240_000 },
    )
    .toBe('Idle')
  // the plane pocket (14 × 10 r3, 2 deep under the plane) cut on the fixture with the block's
  // material above the plane over it (the plane 30 · tan 12° ≈ 6.4 mm under the top at the
  // pocket): ≈ 1.1 cm³, measured 1,106 mm³; no finding
  const done = (await status()).simulation!
  expect(done.tilted).toBe(true)
  expect(done.removedVolume - before).toBeGreaterThan(900)
  expect(done.removedVolume - before).toBeLessThan(1300)
  expect(done.findings).toEqual([])
  await page.waitForTimeout(1200)
  await page.mouse.move(1, 1)
  await shoot(page, 'run-tilted-cut')
  expect(dfyom.rendererErrors).toEqual([])
})

test('STQ10: the tilted playback cuts with its rapids; the plan’s own rapids leave no ring @design @plan @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  const { partId, machineId } = await library(page)
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  await call('design.plane.set', { partId, angle: '15°' })
  // a pocket on the plane and, on the top, a deeper clearing over it (machined first): the plane
  // pocket's toolpath starts low, at the material the clearing leaves (SM-10h)
  await call('design.pocket.add', {
    partId,
    on: 'plane1',
    shape: {
      kind: 'rectangle',
      center: ['50', '20'],
      length: '30',
      width: '16',
      cornerRadius: '4',
    },
    depth: '6',
  })
  await call('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['50', '20'], length: '40', width: '30' },
    depth: '8',
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machineId,
  })
  type PlanView = { plan: { setups: { plane?: string }[] } }
  const setups = (await call<PlanView>('plan.get', { planId })).plan.setups
  expect(setups.some((s) => s.plane === 'plane1')).toBe(true)
  await page.keyboard.press('ControlOrMeta+2')
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('button', { name: 'Generate toolpaths' }).click()
  await expect(navigator.getByText('All toolpaths up to date')).toBeVisible({ timeout: 90_000 })

  // the plan's own playback, rapids cutting: none enters the material (SM-10h), so no ring (a
  // rapid that cuts is ringed: plan/sim tilted-display.test.ts, plan-sim-tilted.test.ts)
  const row = navigator.locator('li[data-tilted]').first()
  await row
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  const canvas = page.getByRole('radiogroup', { name: 'Canvas view' })
  await canvas.getByRole('radio', { name: 'Simulation' }).click()
  const bar = page.getByRole('group', { name: 'Simulation' })
  await expect(bar).toHaveAttribute('data-status', 'ready', { timeout: 60_000 })
  const slider = bar.getByRole('slider', { name: 'Time' })
  const marks = page.locator('[data-sim-findings]')
  await slider.focus()
  await page.keyboard.press('End')
  await page.waitForTimeout(800)
  await expect(marks).toHaveCount(0)

  // played back to the start: the stock as it was
  await page.keyboard.press('Home')
  await expect(bar.getByTestId('plan-sim-time')).toHaveText(/^0:00 \//)
  await expect(marks).toHaveCount(0)
  await page.keyboard.press('End')
  await page.waitForTimeout(1000)
  await shoot(page, 'simulation-tilted-rapids')
  expect(dfyom.rendererErrors).toEqual([])
})
