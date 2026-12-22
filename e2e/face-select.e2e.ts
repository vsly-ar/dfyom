// Face selection and the 3D measure in the real app (dogfood DF19–DF22): the canvas only takes
// clicks in the built app. A part is created through the bridge, the view set to Top; a click on
// the stock top selects that face ("Face: Stock top"), and "Add drilling here" creates the drilling
// on it. Then the main toolbar's Measure: two clicks measure, a third only clears, Escape clears
// the points before it ends the tool. Windows stay hidden (fixture). With DFYOM_RENDERS=1 it writes
// the review renders df22-face-{light,dark}.png (the selected face, the translucent view cube with
// its toolbar to the right, Measure in the main toolbar) and df20-measure-axis-{light,dark}.png.
// Docs: docs/conventions/ui.md#selection-and-picking, #snap-and-measure
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, test } from './app.fixture'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
/** DF1193's captures, light and dark. */
const SHOTS = process.env['DFYOM_SHOTS']
const rendersDir = resolve(__dirname, '../design/features/renders')

/** With DFYOM_RENDERS=1: light and dark; `before` restores what the Settings dialog changed. */
async function render(page: Page, name: string, before: () => Promise<void>): Promise<void> {
  if (!RENDERS) return
  const settings = page.getByRole('dialog', { name: 'Settings' })
  for (const theme of ['light', 'dark'] as const) {
    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(settings).toBeHidden()
    await before()
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${rendersDir}/${name}-${theme}.png` })
  }
}

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

test('face selection: a click on the stock top selects it, Add puts a drilling there @design', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Faces', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Faces',
    stockLibraryItemId: stock.id,
  })

  const viewport = page.getByRole('region', { name: '3D viewport' })
  await expect(viewport).toHaveAccessibleDescription(/Part with/)
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  const box = (await viewport.boundingBox())!
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  // the camera settles before the click lands on the top
  await expect(async () => {
    await page.mouse.click(centre.x, centre.y)
    await expect(viewport).toHaveAccessibleDescription(/Selected face: Stock top/, {
      timeout: 1000,
    })
  }).toPass({ timeout: 10_000 })

  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await expect(inspector.getByRole('heading', { name: 'Face: Stock top' })).toBeVisible()
  await expect(inspector.getByText(/Facing up \(\+Z\)/)).toBeVisible()
  await render(page, 'df22-face', async () => {
    await page.mouse.click(centre.x, centre.y)
    await expect(inspector.getByRole('heading', { name: 'Face: Stock top' })).toBeVisible()
    await page.mouse.move(box.x + 20, box.y + box.height - 20)
  })
  await inspector.getByRole('button', { name: 'Add drilling here' }).click()
  await expect(inspector.getByRole('heading', { name: 'Drilling 1' })).toBeVisible()
  const { operations } = await bridgeCall<{ operations: { on?: string }[] }>(
    page,
    'design.operation.list',
    { partId },
  )
  expect(operations.at(-1)?.on).toBe('stock.top')

  // Measure from the main toolbar (DF19): two points, a third click only clears (DF21)
  const measure = page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', {
    name: /Measure/,
  })
  await measure.click()
  await expect(measure).toHaveAttribute('aria-pressed', 'true')
  const status = viewport.getByRole('status')
  await expect(status).toHaveText(/Click two points/)
  await page.mouse.click(centre.x - 40, centre.y)
  await expect(status).toHaveText(/Click the second point/)
  await page.mouse.click(centre.x + 40, centre.y)
  await expect(page.getByTestId('measure-chip')).toBeVisible()
  await expect(status).toHaveText(/Click or press Esc to clear/)
  await page.mouse.click(centre.x, centre.y + 10)
  await expect(page.getByTestId('measure-chip')).toHaveCount(0)
  await expect(status).toHaveText(/Click two points/)
  // Escape: clears the point first, then ends the tool
  await page.mouse.click(centre.x - 40, centre.y)
  await expect(status).toHaveText(/Click the second point/)
  await page.keyboard.press('Escape')
  await expect(status).toHaveText(/Click two points/)
  await page.keyboard.press('Escape')
  await expect(measure).toHaveAttribute('aria-pressed', 'false')

  // the axis lock (DF20): Shift after the first point, the dashed guide along X
  await render(page, 'df20-measure-axis', async () => {
    await page.keyboard.up('Shift')
    if ((await measure.getAttribute('aria-pressed')) !== 'true') await measure.click()
    await page.mouse.click(centre.x - 40, centre.y)
    await page.mouse.move(centre.x + 30, centre.y + 6)
    await page.keyboard.down('Shift')
    await page.mouse.move(centre.x + 40, centre.y + 8)
    await expect(status).toHaveText(/Along X/)
  })
  await page.keyboard.up('Shift')
})

test('DF1193: a double click on a pocket floor selects the floor, one click the pocket @design', async ({
  dfyom,
}) => {
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Floors', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Floors',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.pocket.add', {
    partId,
    on: 'stock.top',
    shape: { kind: 'rectangle', center: ['50', '30'], length: '60', width: '40' },
    depth: '5',
  })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  const box = (await viewport.boundingBox())!
  const centre = [box.x + box.width / 2, box.y + box.height / 2] as const
  await expect(async () => {
    await page.mouse.click(...centre)
    await expect(inspector.getByRole('heading', { name: 'Pocket 1' })).toBeVisible({
      timeout: 1000,
    })
  }).toPass({ timeout: 20_000 })
  await page.keyboard.press('Escape')
  await page.mouse.dblclick(...centre)
  await expect(inspector.getByRole('heading', { name: 'Face: Pocket 1 floor' })).toBeVisible()
  await expect(viewport).toHaveAccessibleDescription(/Selected face: Pocket 1 floor/)
  if (SHOTS !== undefined)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
        theme,
      )
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${SHOTS}/df1193-floor-${theme}.png` })
    }
})

test('DF1200: the selected operation’s side lies up; the view names and tabs follow @design', async ({
  dfyom,
}) => {
  test.setTimeout(90_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Block',
      shape: 'block',
      length: '100',
      width: '60',
      thickness: '20',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Sides', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Sides',
    stockLibraryItemId: stock.id,
  })
  const pocket = (on: string, center: [string, string]) =>
    bridgeCall(page, 'design.pocket.add', {
      partId,
      on,
      shape: { kind: 'rectangle', center, length: '30', width: '20' },
      depth: '4',
    })
  await pocket('stock.top', ['30', '30'])
  await pocket('stock.bottom', ['65', '25'])
  await bridgeCall(page, 'design.profile.add', {
    partId,
    on: 'stock.bottom',
    shape: { kind: 'rectangle', center: ['50', '30'], length: '90', width: '50' },
    side: 'outside',
    slotWidth: '6',
    tabs: { count: '2', positions: ['45', '185'], width: '8', thickness: '3' },
  })
  const viewport = page.getByRole('region', { name: '3D viewport' })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const rest = async () => {
    await expect(async () => {
      const at = () =>
        viewport.evaluate((e) => {
          const d = (e as unknown as { dataset: Record<string, string> }).dataset
          return [d['cameraPosition'], d['cameraPositionEnd']]
        })
      const [now, end] = await at()
      expect(now).toBe(end)
    }).toPass({ timeout: 15_000 })
    await page.waitForTimeout(700) // the pose's turn
  }
  const shots = async (name: string) => {
    if (SHOTS === undefined) return
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (t) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.settings.update({ theme: t }),
        theme,
      )
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${SHOTS}/df1200-${name}-${theme}.png` })
    }
  }
  await navigator.getByRole('button', { name: /^Pocket 1/ }).click()
  await expect(viewport).not.toHaveAttribute('data-posed', '')
  await rest()
  await shots('top')
  await navigator.getByRole('button', { name: /^Pocket 2/ }).click()
  await expect(viewport).toHaveAttribute('data-pose-up', '-z')
  await expect(page.getByTestId('pose-chip')).toHaveText('Bottom up')
  await rest()
  await shots('bottom')

  // the bottom's own view, by its key: the face straight on; its name is the part's
  await viewport.focus()
  await page.keyboard.press('Shift+1')
  await expect(viewport).toHaveAccessibleDescription(/View: Bottom\./)
  await rest()
  // a tab of the bottom profile follows the pointer
  await navigator.getByRole('button', { name: /^Profile 1/ }).click()
  await rest()
  await shots('tabs')
  const tab = viewport.locator('[data-tab-marker="0"]')
  const centre = async () => {
    const b = (await tab.boundingBox())!
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }
  const from = await centre()
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 60, from.y, { steps: 6 })
  await page.mouse.up()
  await expect(async () => {
    const to = await centre()
    expect(Math.abs(to.x - from.x - 60)).toBeLessThan(15)
    expect(Math.abs(to.y - from.y)).toBeLessThan(5)
  }).toPass({ timeout: 10_000 })

  // the part's name turns the top up again
  await navigator.getByRole('button', { name: 'Sides', exact: true }).click()
  await expect(viewport).not.toHaveAttribute('data-posed', '')

  // switched off in the settings, the top stays up
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const turn = settings.getByRole('switch', { name: 'Turn to the selected side' })
  await expect(turn).toBeChecked()
  await turn.scrollIntoViewIfNeeded()
  await shots('setting')
  await turn.click()
  await settings.getByRole('button', { name: 'Done' }).click()
  await navigator.getByRole('button', { name: /^Pocket 2/ }).click()
  await expect(viewport).not.toHaveAttribute('data-posed', '')
  expect(dfyom.rendererErrors).toEqual([])
})
