// Hardening DF616 in the built app, hidden like every window: Plan mode with a plan's setup shown,
// the main toolbar's Coordinates turns the tool on; the stock top under the pointer reads its work
// coordinates live (Z 0 on the top of a Top setup zeroed there); clicks pin two points, a click on
// a label copies its reading, Delete removes the selected pin, Clear pins the rest; a pin made in
// Plan reads the part frame in Design; Escape ends the tool. DF637: Run on the simulated machine,
// connected and homed: the simulated stock and the bed read Work and Machine lines, pin and copy.
// DF1188: the hole's rim shows its centre and quadrants, and a quadrant is picked.
// With DFYOM_COORD_SHOTS=<dir> it writes the review captures (coord-plan.png, coord-design.png,
// coord-run.png, coord-edge-*.png).
// Doc: docs/conventions/ui.md#coordinates-df616df619
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_COORD_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A 100 × 60 × 20 block with one hole, a drill and a flat end mill, a machine, the plan. */
async function holePlan(page: Page, pocket = false): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const alu = {
    name: 'Alu',
    materialClass: 'aluminum',
    spindleSpeed: '18000',
    feedRate: '600',
    plungeRate: '150',
    stepdown: '1',
    stepover: '2.4',
  }
  for (const tool of [
    { name: 'Flat 6', type: 'flatEndMill', diameter: '6', fluteLength: '20' },
    { name: 'Drill 5', type: 'drill', diameter: '5', fluteLength: '30', pointAngle: '118' },
  ])
    await call('library.tool.add', {
      values: {
        overallLength: '60',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [alu],
        ...tool,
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
  await call('project.create', { name: 'Coordinates', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await call('design.hole.add', { partId, center: ['85', '45'], diameter: '5' })
  if (pocket)
    await call('design.pocket.add', {
      partId,
      shape: {
        kind: 'rectangle',
        center: ['20', '45'],
        length: '30',
        width: '20',
        cornerRadius: '8',
      },
      depth: '5',
    })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

/** "X 12.500 Y −3.000 Z 0.000" → numbers. */
function values(text: string): number[] {
  return [...text.matchAll(/[XYZ] ([−-]?\d+\.\d+)/g)].map((m) => Number(m[1]!.replace('−', '-')))
}

test('DF616: Plan reads work coordinates, pins, copies, removes; a pin reads the part frame in Design @plan', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await holePlan(page, true)
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()

  const view = page.getByRole('region', { name: '3D viewport' })
  const tools = page.getByRole('banner').getByRole('button', { name: 'Coordinates' })
  await tools.click()
  await expect(tools).toHaveAttribute('aria-pressed', 'true')
  await expect(view).toHaveAttribute('data-coordinates', 'work')
  await expect(view.getByTestId('coord-banner')).toHaveText('Click to pin a point · Esc ends')

  // the Top view, framed: the stock fills the middle of the view
  await view.focus()
  await page.keyboard.press('1')
  await page.waitForTimeout(800)
  const canvas = (await view.getByTestId('viewport-canvas').boundingBox())!
  const cx = canvas.x + canvas.width / 2
  const cy = canvas.y + canvas.height / 2

  // ── hover reads the stock top live, in work coordinates ─────────────────────────────────
  const readout = view.getByTestId('coord-readout')
  // the view may still be settling (the framing ease, a late resize): read until two hovers agree
  let live: number[] = []
  await expect
    .poll(
      async () => {
        await page.mouse.move(cx - 20, cy + 10)
        await page.mouse.move(cx, cy)
        if (!((await readout.textContent()) ?? '').includes('Work · mm')) return false
        const now = values((await readout.getByTestId('coord-text').textContent())!)
        const same =
          now.length === live.length && now.every((v, i) => Math.abs(v - live[i]!) < 0.05)
        live = now
        return same
      },
      { intervals: [300] },
    )
    .toBe(true)
  expect(live).toHaveLength(3)
  // the Top setup's work zero is on the stock top: Z 0 there, X Y inside the 100 × 60 block
  expect(live[2]).toBe(0)
  expect(live[0]).toBeGreaterThan(0)
  expect(live[0]).toBeLessThan(100)
  expect(live[1]).toBeGreaterThan(0)
  expect(live[1]).toBeLessThan(60)

  // ── DF1188: the rim of the hole at X 85 Y 45 lights up with its points ───────────────────
  await page.mouse.move(cx + 100, cy)
  const across = async () =>
    values((await readout.getByTestId('coord-text').textContent())!)[0]! - live[0]!
  await expect.poll(across).toBeGreaterThan(5)
  const pxPerMm = 100 / (await across())
  const over = (x: number, y: number) =>
    page.mouse.move(cx + (x - live[0]!) * pxPerMm, cy - (y - live[1]!) * pxPerMm)
  await over(85 + 2.5 * Math.cos(0.8), 45 + 2.5 * Math.sin(0.8))
  await expect(view.getByTestId('edge-mark').first()).toBeAttached()
  await over(87.5, 45)
  await expect(view.getByTestId('snap-glyph')).toHaveAttribute('data-kind', 'quadrant')
  await expect(view.getByTestId('edge-mark')).toHaveCount(4)
  await expect(readout.getByTestId('coord-text')).toHaveText('X 87.500 Y 45.000 Z 0.000')
  await over(85, 45)
  await expect(view.getByTestId('snap-glyph')).toHaveAttribute('data-kind', 'centre')
  await expect(readout.getByTestId('coord-text')).toHaveText('X 85.000 Y 45.000 Z 0.000')

  // the pocket's corner, and its centre inside the pocket with the arc still lit
  await over(5 + 8 * (1 - Math.cos(0.5)), 35 + 8 * (1 - Math.sin(0.5)))
  await expect(view.getByTestId('edge-mark')).toHaveCount(4)
  if (SHOTS !== undefined)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        // runs in the renderer; this tsconfig has no DOM lib
        type Doc = { documentElement: { dataset: Record<string, string> } }
        const { document } = globalThis as unknown as { document: Doc }
        document.documentElement.dataset['theme'] = t
      }, theme)
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${SHOTS}/coord-edge-${theme}.png` })
    }
  await over(10, 40)
  await over(13, 43)
  await expect(view.getByTestId('snap-glyph')).toHaveAttribute('data-kind', 'centre')
  await expect(readout.getByTestId('coord-text')).toHaveText('X 13.000 Y 43.000 Z 0.000')

  // ── two pins ────────────────────────────────────────────────────────────────────────────
  await page.mouse.click(cx, cy)
  await page.mouse.click(cx - canvas.width / 8, cy + canvas.height / 10)
  const pins = view.getByTestId('coord-pin')
  await expect(pins).toHaveCount(2)
  await expect(view.getByTestId('coord-banner')).toContainText('2 pins')
  const first = (await pins.nth(0).getByTestId('coord-text').textContent())!
  // the same spot (the camera may still settle by a fraction of a pixel)
  values(first).forEach((v, i) => expect(Math.abs(v - live[i]!)).toBeLessThan(0.2))
  if (SHOTS !== undefined) {
    await page.mouse.move(cx + canvas.width / 6, cy - canvas.height / 8)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/coord-plan.png` })
  }

  // ── a click on a label copies its reading (ASCII minus) and selects the pin ─────────────
  await pins.nth(0).getByRole('button').click()
  await expect(pins.nth(0)).toHaveAttribute('data-selected', '')
  const note = view.getByTestId('coord-note')
  await expect(note).toHaveText(/^(Copied X|Could not copy)/)
  if ((await note.textContent())!.startsWith('Copied')) {
    const copied = await dfyom.app.evaluate(({ clipboard }) => clipboard.readText())
    expect(copied).toBe(first.replaceAll('−', '-'))
  }

  // ── Delete removes the selected pin; Clear pins the rest ─────────────────────────────────
  await view.focus()
  await page.keyboard.press('Delete')
  await expect(pins).toHaveCount(1)

  // ── the pin stays on the part in Design and reads the part frame there ───────────────────
  await page.keyboard.press('ControlOrMeta+1')
  await expect(view).toHaveAttribute('data-coordinates', 'part')
  await expect(pins).toHaveCount(1)
  await expect(pins.nth(0)).toContainText('Part · mm')
  if (SHOTS !== undefined) {
    await page.mouse.move(1, 1)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/coord-design.png` })
  }
  await view.getByRole('button', { name: 'Clear pins' }).click()
  await expect(pins).toHaveCount(0)

  // ── Escape ends the tool ─────────────────────────────────────────────────────────────────
  await view.focus()
  await page.keyboard.press('Escape')
  await expect(view).not.toHaveAttribute('data-coordinates')
  await expect(tools).toHaveAttribute('aria-pressed', 'false')
  expect(dfyom.rendererErrors).toEqual([])
})

test('DF637: Run on the simulated machine reads Work and Machine, pins and copies @run', async ({
  dfyom,
}) => {
  test.setTimeout(240_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await holePlan(page)

  // Run: the virtual machine at Max, connected and homed (the simulated stock is laid)
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  await navigator.getByRole('radio', { name: 'Simulation' }).click()
  await navigator.getByRole('combobox', { name: 'Time scale' }).click()
  await page.getByRole('option', { name: 'Max' }).click()
  await navigator.getByRole('button', { name: 'Connect', exact: true }).click()
  await navigator.getByRole('button', { name: 'Home' }).click()
  await expect(page.getByRole('group', { name: 'Machine' }).getByText('Idle')).toBeVisible({
    timeout: 60_000,
  })
  const view = page.getByRole('region', { name: '3D viewport' })
  await expect(view).toContainText('Simulated stock shown as cut', { timeout: 30_000 })

  const tools = page.getByRole('banner').getByRole('button', { name: 'Coordinates' })
  await tools.click()
  await expect(view).toHaveAttribute('data-coordinates', 'work')
  await expect(view.getByTestId('coord-banner')).toHaveText('Click to pin a point · Esc ends')
  // the view frames the simulated stock: its middle is under the canvas's middle
  await page.waitForTimeout(1200)
  const canvas = (await view.getByTestId('viewport-canvas').boundingBox())!
  const cx = canvas.x + canvas.width / 2
  const cy = canvas.y + canvas.height / 2

  // ── hover: the Work line and the muted Machine line ──────────────────────────────────────
  await page.mouse.move(cx - 20, cy + 10)
  await page.mouse.move(cx, cy)
  const readout = view.getByTestId('coord-readout')
  await expect(readout).toContainText('Work · mm')
  await expect(readout.getByTestId('coord-machine')).toContainText('Machine')
  const work = values((await readout.getByTestId('coord-text').textContent())!)
  const machine = values((await readout.getByTestId('coord-machine').textContent())!)
  expect(work).toHaveLength(3)
  expect(machine).toHaveLength(3)
  // homed at the travel's top right back corner: machine coordinates lie inside the travel
  for (const [i, v] of machine.entries()) {
    expect(v).toBeLessThanOrEqual(0.001)
    expect(v).toBeGreaterThanOrEqual(i === 2 ? -100 : -800)
  }

  // ── a pin, then a copy of its reading ────────────────────────────────────────────────────
  await page.mouse.click(cx, cy)
  const pins = view.getByTestId('coord-pin')
  await expect(pins).toHaveCount(1)
  await expect(pins.nth(0)).toContainText('Work · mm')
  await expect(pins.nth(0).getByTestId('coord-machine')).toBeVisible()
  const pinned = (await pins.nth(0).getByTestId('coord-text').textContent())!
  values(pinned).forEach((v, i) => expect(Math.abs(v - work[i]!)).toBeLessThan(0.2))
  if (SHOTS !== undefined) {
    await page.mouse.move(cx + canvas.width / 6, cy - canvas.height / 10)
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${SHOTS}/coord-run.png` })
  }
  await pins.nth(0).getByRole('button').click()
  const note = view.getByTestId('coord-note')
  await expect(note).toHaveText(/^(Copied X|Could not copy)/)
  if ((await note.textContent())!.startsWith('Copied')) {
    const copied = await dfyom.app.evaluate(({ clipboard }) => clipboard.readText())
    expect(copied).toBe(pinned.replaceAll('−', '-'))
  }

  // ── beside the stock: the bed reads too ──────────────────────────────────────────────────
  await page.mouse.move(canvas.x + 60, canvas.y + canvas.height - 60)
  await expect(readout).toContainText('Work · mm')

  await view.focus()
  await page.keyboard.press('Escape')
  await expect(view).not.toHaveAttribute('data-coordinates')
  await navigator.getByRole('button', { name: 'Stop simulation' }).click()
  expect(dfyom.rendererErrors).toEqual([])
})
