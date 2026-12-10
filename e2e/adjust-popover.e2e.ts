// The adjust popover of a value field near the bottom of the Plan dock (hardening DF245, user
// report: Walls › Finishing allowance with an entered value; the popover opened below the field's
// "Entered" note and "Use default" and the dock's bottom edge cut it off), in the built app,
// hidden like every window: the popover is anchored to the input box (below it or flipped above,
// never moved by the notes under the input), portalled above the dock and wholly inside the
// window. With DFYOM_DF245_SHOTS=<dir> it writes the review captures (1280 × 800, light and dark).
// Doc: docs/conventions/ui.md#field (adjust panel)
import type { Locator, Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const SHOTS = process.env['DFYOM_DF245_SHOTS']

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** A block with a pocket, a flat end mill, a machine and the plan. */
async function pocketPlan(page: Page): Promise<void> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Walnut block',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '20',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  await call('library.tool.add', {
    values: {
      name: 'Flat 6',
      type: 'flatEndMill',
      diameter: '6',
      fluteLength: '22',
      overallLength: '60',
      fluteCount: '2',
      toolMaterial: 'carbide',
    },
  })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router 3020',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '800' },
      rigidity: 'hobby',
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Adjust', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Tray',
    stockLibraryItemId: stock.id,
  })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '40'],
      length: '60',
      width: '40',
      cornerRadius: '4',
    },
    depth: '8',
  })
  await call('project.apply', {})
  await call('plan.create', { partId, machineLibraryItemId: machine.id })
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox()
  expect(b).not.toBeNull()
  return b!
}

/**
 * The popover's box once it is still: its entrance animation (scale 0.98, 4 px slide, 180 ms)
 * has finished and Popper has placed it (two reads a frame apart agree). A box read during the
 * animation is off by up to 4 px.
 */
async function settledBox(popover: Locator): Promise<Box> {
  await popover.evaluate((el) =>
    Promise.all(
      (el as unknown as { getAnimations(): { finished: Promise<unknown> }[] })
        .getAnimations()
        .map((a) => a.finished),
    ),
  )
  let last = await box(popover)
  await expect
    .poll(async () => {
      const next = await box(popover)
      const same = JSON.stringify(next) === JSON.stringify(last)
      last = next
      return same
    })
    .toBe(true)
  return last
}

/** The popover lies wholly inside the window, beside the input box (under it or above it). */
async function wholeBesideInput(
  page: Page,
  popover: Locator,
  input: Locator,
): Promise<{ pop: Box; field: Box }> {
  const pop = await settledBox(popover)
  const field = await box(input)
  const window = page.viewportSize()!
  expect(pop.x).toBeGreaterThanOrEqual(0)
  expect(pop.y).toBeGreaterThanOrEqual(0)
  expect(pop.x + pop.width).toBeLessThanOrEqual(window.width)
  expect(pop.y + pop.height).toBeLessThanOrEqual(window.height)
  const below = pop.y >= field.y + field.height - 0.5
  const above = pop.y + pop.height <= field.y + 0.5
  expect(below || above, JSON.stringify({ pop, field })).toBe(true)
  return { pop, field }
}

/** Light and dark captures of the window with the popover open (`reopen` opens it again). */
async function shoot(page: Page, name: string, reopen: () => Promise<void>): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await reopen()
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

test('DF245: the adjust popover under Walls › Finishing allowance stays whole and anchored to the input @plan', async ({
  dfyom,
}) => {
  test.setTimeout(150_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pocketPlan(page)

  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const list = navigator.getByRole('list', { name: 'Plan operations in machining order' })
  await list.getByRole('button', { name: /^Pocket 1/ }).click()
  const dock = page.getByRole('region', { name: 'Dock' })
  await dock.getByRole('tab', { name: /^Passes/ }).click()
  const passes = dock.getByRole('list', { name: 'Passes of the operation' })
  await passes.getByRole('button', { name: /^Walls/ }).click()
  const walls = dock.getByRole('region', { name: 'Walls' })
  const input = walls.getByRole('combobox', { name: 'Finishing allowance', exact: true })
  await input.scrollIntoViewIfNeeded()

  // without a note: the popover's place against the input box
  await input.click()
  const popover = page.getByRole('dialog', { name: 'Adjust Finishing allowance' })
  await expect(popover).toBeVisible()
  const before = await settledBox(popover)
  const inputBefore = await box(input)

  // an entered value: the "Entered" note and "Use default" under the input
  await input.fill('0.1')
  await input.press('Enter')
  await expect(walls.getByRole('button', { name: 'Use default' }).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.click(1, 1)
  await expect(popover).toHaveCount(0)

  // focus it again: the popover opens at the same place against the input, notes or not
  const reopen = async (): Promise<void> => {
    await page.mouse.click(1, 1)
    await expect(popover).toHaveCount(0)
    await input.click()
    await expect(popover).toBeVisible()
  }
  await reopen()
  await expect(popover).toContainText('Esc reverts')
  const { pop, field } = await wholeBesideInput(page, popover, input)
  // the notes under the input never moved it (same side, same offset from the input box)
  const offset = (p: Box, f: Box) => (p.y >= f.y ? p.y - (f.y + f.height) : f.y - (p.y + p.height))
  if (before.y >= inputBefore.y === pop.y >= field.y)
    expect(Math.abs(offset(pop, field) - offset(before, inputBefore))).toBeLessThan(1)
  // above the dock: the popover is what a press at its corners would hit, nothing clips it
  const hits = await popover.evaluate((el) => {
    const doc = (
      globalThis as unknown as {
        document: { elementFromPoint(x: number, y: number): unknown }
      }
    ).document
    const r = (
      el as unknown as {
        getBoundingClientRect(): { left: number; top: number; right: number; bottom: number }
      }
    ).getBoundingClientRect()
    const node = el as unknown as { contains(n: unknown): boolean }
    return [
      [r.left + 4, r.top + 4],
      [r.right - 4, r.top + 4],
      [r.left + 4, r.bottom - 4],
      [r.right - 4, r.bottom - 4],
    ].map(([x, y]) => node.contains(doc.elementFromPoint(x!, y!)))
  })
  expect(hits).toEqual([true, true, true, true])
  // a step and Escape: the value goes back to the entered one
  await popover.getByRole('button', { name: 'Increase' }).click()
  await expect(input).not.toHaveValue('0.1')
  await expect(input).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
  await expect(input).toHaveValue(/^0\.10?$/)

  await shoot(page, 'df245-walls-finishing-allowance', reopen)

  // a short window (the dock lower): still whole and beside the input
  await page.setViewportSize({ width: 1280, height: 640 })
  await input.scrollIntoViewIfNeeded()
  await reopen()
  await wholeBesideInput(page, popover, input)
  if (SHOTS !== undefined) {
    await page.waitForTimeout(450)
    await page.screenshot({ path: `${SHOTS}/df245-short-window.png` })
  }
})
