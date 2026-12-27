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
  await settings.getByRole('tab', { name: 'Design' }).click()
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

test('DF1190: Ctrl held, the selected pocket moves and resizes in the view @design', async ({
  dfyom,
}) => {
  test.setTimeout(120_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 800 })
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
  await bridgeCall(page, 'project.create', { name: 'Moves', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Moves',
    stockLibraryItemId: stock.id,
  })
  const add = (on: string, shape: object) =>
    bridgeCall(page, 'design.pocket.add', { partId, on, shape, depth: '4' })
  await add('stock.top', { kind: 'rectangle', center: ['30', '30'], length: '30', width: '20' })
  await add('stock.bottom', { kind: 'circle', center: ['60', '25'], diameter: '20' })
  await bridgeCall(page, 'project.variable.set', { name: 'gap', value: '35' })
  interface Q {
    readonly source: string
  }
  type Shape = Partial<Record<'length' | 'width' | 'diameter', Q>> & { readonly center: Q[] }
  const values = async (i: number) => {
    const { part } = await bridgeCall<{ part: { operations: { shape: Shape }[] } }>(
      page,
      'design.part.get',
      { partId },
    )
    const s = part.operations[i]!.shape
    return [...s.center, s.length, s.width, s.diameter].flatMap((q) => (q ? [q.source] : []))
  }
  const viewport = page.getByRole('region', { name: '3D viewport' })
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const grip = (g: string) => viewport.locator(`[data-op-grip="${g}"]`)
  const chip = page.getByTestId('op-drag-chip')
  const rest = async () => {
    await expect(async () => {
      const [now, end] = await viewport.evaluate((e) => {
        const d = (e as unknown as { dataset: Record<string, string> }).dataset
        return [d['cameraPosition'], d['cameraPositionEnd']]
      })
      expect(now).toBe(end)
    }).toPass({ timeout: 15_000 })
    await page.waitForTimeout(700) // the pose's turn
  }
  const centre = async (g: string) => {
    const b = (await grip(g).boundingBox())!
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }
  const shots = async (name: string) => {
    if (SHOTS === undefined) return
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => {
        const doc = (
          globalThis as unknown as {
            document: { documentElement: { setAttribute(n: string, v: string): void } }
          }
        ).document
        doc.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${SHOTS}/df1190-${name}-${theme}.png` })
    }
  }

  await navigator.getByRole('button', { name: /^Pocket 1/ }).click()
  await expect(page.getByTestId('move-hint')).toHaveText('Ctrl Move · Resize')
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  await rest()
  await expect(grip('move')).toHaveCount(0)

  // the handles come with the key and go with it
  const box = (await viewport.boundingBox())!
  await page.mouse.move(box.x + 40, box.y + box.height / 2)
  await page.keyboard.down('Control')
  await expect(grip('ne')).toBeVisible()
  await shots('handles')
  const c = await centre('move')
  const e = await centre('e')
  const mm = (e.x - c.x) / 15
  await page.keyboard.up('Control')
  await expect(grip('ne')).toHaveCount(0)

  // a drag inside the outline moves; the key released on the way changes nothing
  const from = { x: c.x + 8 * mm, y: c.y + 5 * mm }
  await page.keyboard.down('Control')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 6 * mm, from.y - 4 * mm, { steps: 6 })
  await expect(chip).toHaveText(/^30 × 20 · X 3\d(\.\d+)? Y 3\d(\.\d+)?$/)
  await shots('move')
  await page.keyboard.up('Control')
  await expect(chip).toBeVisible()
  const moved = /X (\S+) Y (\S+)$/.exec((await chip.textContent())!)!
  expect(await values(0)).toEqual(['30', '30', '30', '20'])
  await page.mouse.up()
  await expect.poll(() => values(0)).toEqual([moved[1], moved[2], '30', '20'])
  await expect(grip('move')).toHaveCount(0)
  await bridgeCall(page, 'history.undo')
  await expect.poll(() => values(0)).toEqual(['30', '30', '30', '20'])

  // the right side to the part's centre line; Escape drops the next drag
  await page.keyboard.down('Control')
  await page.mouse.move(from.x, from.y)
  await expect(grip('e')).toBeVisible()
  await page.mouse.move(e.x, e.y)
  await page.mouse.down()
  await page.mouse.move(e.x + 5.3 * mm, e.y, { steps: 6 })
  await expect(chip).toHaveText('35 × 20 · X 32.5 Y 30')
  await shots('resize')
  await page.mouse.up()
  await expect.poll(() => values(0)).toEqual(['32.5', '30', '35', '20'])
  await expect.poll(async () => (await centre('e')).x).toBeGreaterThan(e.x + 4 * mm)
  const ne = await centre('ne')
  await page.mouse.move(ne.x, ne.y)
  await page.mouse.down()
  await page.mouse.move(ne.x + 40, ne.y - 30, { steps: 4 })
  await expect(chip).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(chip).toHaveCount(0)
  await page.mouse.up()
  await page.keyboard.up('Control')
  expect(await values(0)).toEqual(['32.5', '30', '35', '20'])
  // still selected
  await expect(page.getByTestId('move-hint')).toBeVisible()

  // a formula keeps its X
  await bridgeCall(page, 'design.pocket.update', {
    partId,
    operationId: 'pocket1',
    shape: { kind: 'rectangle', center: ['gap', '30'], length: '30', width: '20' },
  })
  await page.keyboard.down('Control')
  await page.mouse.move(c.x, c.y)
  await expect(grip('move')).toBeVisible()
  await expect.poll(async () => (await centre('move')).x).toBeGreaterThan(c.x + 3 * mm)
  const m = await centre('move')
  await page.mouse.move(m.x, m.y)
  await page.mouse.down()
  await page.mouse.move(m.x + 9 * mm, m.y + 6 * mm, { steps: 6 })
  await expect(chip).toHaveText(/X ƒ 35 Y 2\d/)
  await shots('formula')
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect.poll(async () => (await values(0))[1]).toMatch(/^2/)
  expect((await values(0))[0]).toBe('gap')

  // the bottom, turned up (DF1200): the pocket follows the pointer on screen
  await navigator.getByRole('button', { name: /^Pocket 2/ }).click()
  await expect(viewport).toHaveAttribute('data-pose-up', '-z')
  await rest()
  await page.keyboard.down('Control')
  await page.mouse.move(box.x + 40, box.y + box.height / 2)
  await expect(grip('n')).toBeVisible()
  const b = await centre('move')
  await page.mouse.move(b.x, b.y)
  await page.mouse.down()
  await page.mouse.move(b.x + 40, b.y - 20, { steps: 6 })
  await expect(chip).toHaveText(/^⌀ 20 · u \d+ v \d+$/)
  await shots('bottom')
  await page.mouse.up()
  await expect(async () => {
    const to = await centre('move')
    expect(Math.abs(to.x - b.x - 40)).toBeLessThan(12)
    expect(Math.abs(to.y - b.y + 20)).toBeLessThan(12)
  }).toPass({ timeout: 10_000 })
  expect(await values(1)).not.toEqual(['60', '25', '20'])
  await page.keyboard.up('Control')

  // a copy names its original
  await bridgeCall(page, 'design.clones.add', {
    partId,
    source: { operationIds: ['pocket1'] },
    rows: [{ kind: 'offset', count: 1, du: '38', dv: '0' }],
  })
  await navigator.getByRole('button', { name: 'Moves', exact: true }).click()
  await rest()
  await viewport.focus()
  await page.keyboard.press('1')
  await expect(viewport).toHaveAccessibleDescription(/View: Top\./)
  await rest()
  const at = { x: c.x + (35 + 38 - 30) * mm, y: c.y - (Number((await values(0))[1]) - 30) * mm }
  await page.mouse.click(at.x, at.y)
  await rest()
  await page.keyboard.down('Control')
  await page.mouse.move(at.x + 3, at.y)
  await expect(page.getByTestId('move-refused')).toHaveText('Copy of Pocket 1')
  await shots('copy')
  await page.keyboard.up('Control')
  await expect(page.getByTestId('move-refused')).toHaveCount(0)
})
