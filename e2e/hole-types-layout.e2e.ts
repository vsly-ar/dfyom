// DF181 in the built app: the bolt hole's five Type cards (Simple, Counterbore, Countersink,
// Recessed, Hex nut) take the whole inspector width; at the inspector's minimum width (SIDE_MIN,
// 16 rem) no card's label overlaps a neighbour's or runs past its card. No screenshot comparison:
// the label boxes are measured (getBoundingClientRect of each label's text). Windows stay hidden
// (fixture). With DFYOM_RENDERS=1 it writes hole-types-min-dark.png to DFYOM_RENDERS_DIR
// (default design/features/renders).
// Docs: docs/conventions/inspector-layout.md#full-width-field-df181
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { elementShot, expect, test } from './app.fixture'

const RENDERS = process.env['DFYOM_RENDERS'] === '1'
const rendersDir =
  process.env['DFYOM_RENDERS_DIR'] ?? resolve(__dirname, '../design/features/renders')

async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

interface Box {
  label: string
  card: { left: number; right: number; top: number; bottom: number }
  text: { left: number; right: number; top: number; bottom: number }
}

test('hole type cards: labels never overlap or clip at the minimum inspector width (DF181) @design', async ({
  dfyom,
}) => {
  test.setTimeout(60_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1280, height: 860 })
  const stock = await bridgeCall<{ id: string }>(page, 'library.stock.add', {
    values: {
      name: 'Aluminium',
      shape: 'block',
      length: '60',
      width: '40',
      thickness: '10',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  await bridgeCall(page, 'project.create', { name: 'Types', unitSystem: 'mm' })
  const { partId } = await bridgeCall<{ partId: string }>(page, 'design.part.add', {
    name: 'Plate',
    stockLibraryItemId: stock.id,
  })
  await bridgeCall(page, 'design.hole.add', { partId, center: ['30', '20'], fastener: 'M5' })

  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await navigator.getByRole('button', { name: /^Bolt hole 1, / }).click()
  if (!(await inspector.isVisible())) await page.getByRole('button', { name: 'Inspector' }).click()
  await expect(inspector.getByRole('heading', { name: 'Bolt hole 1' })).toBeVisible()

  // drag the inspector's edge to its minimum (16 rem = 256 px), in steps so it stops there
  // instead of collapsing
  const handle = page.getByRole('separator', { name: 'Resize inspector' })
  const h = await handle.boundingBox()
  if (!h) throw new Error('no inspector handle')
  const width = async () => (await inspector.boundingBox())?.width ?? 0
  const x = h.x + h.width / 2
  const y = h.y + h.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + ((await width()) - 256), y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(width).toBeLessThan(262)
  expect(await width()).toBeGreaterThan(250)

  const group = inspector.getByRole('radiogroup', { name: 'Type' })
  await expect(group.getByRole('radio')).toHaveCount(5)
  // the selected card's thumb settles before measuring
  await page.waitForTimeout(400)
  const boxes = await group.evaluate((el): Box[] =>
    [...el.querySelectorAll('button')].map((b) => {
      const textNode = [...b.childNodes].find((n) => n.nodeType === 3) // the label's text node
      const range = b.ownerDocument.createRange()
      if (textNode) range.selectNodeContents(textNode)
      const c = b.getBoundingClientRect()
      const t = range.getBoundingClientRect()
      return {
        label: textNode?.textContent ?? '',
        card: { left: c.left, right: c.right, top: c.top, bottom: c.bottom },
        text: { left: t.left, right: t.right, top: t.top, bottom: t.bottom },
      }
    }),
  )
  expect(boxes.map((b) => b.label)).toEqual([
    'Simple',
    'Counterbore',
    'Countersink',
    'Recessed',
    'Hex nut',
  ])
  const overlaps = (
    a: Box['text'],
    b: Box['text'], // strictly overlapping areas; touching edges are fine
  ) =>
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5
  const g = await group.boundingBox()
  if (!g) throw new Error('no type group')
  for (const [i, b] of boxes.entries()) {
    // the label sits inside its card (not clipped), the card inside the group and the inspector
    expect(b.text.left, `${b.label} left`).toBeGreaterThanOrEqual(b.card.left - 0.5)
    expect(b.text.right, `${b.label} right`).toBeLessThanOrEqual(b.card.right + 0.5)
    expect(b.text.right - b.text.left, `${b.label} width`).toBeGreaterThan(10)
    expect(b.card.right, `${b.label} in the group`).toBeLessThanOrEqual(g.x + g.width + 0.5)
    for (const other of boxes.slice(i + 1)) {
      expect(overlaps(b.text, other.text), `${b.label} / ${other.label} labels`).toBe(false)
      expect(overlaps(b.card, other.card), `${b.label} / ${other.label} cards`).toBe(false)
    }
  }
  // the side label is gone visually: the group starts at the field's left edge
  const i = await inspector.boundingBox()
  if (!i) throw new Error('no inspector')
  expect(g.x - i.x).toBeLessThan(24)

  // a card on the second row (arrow keys: HoleInspector.test.tsx): the thumb follows it down
  const recessed = group.getByRole('radio', { name: 'Recessed countersink' })
  await recessed.click()
  await expect(recessed).toHaveAttribute('aria-checked', 'true')
  await expect
    .poll(async () => {
      const [t, c] = await Promise.all([
        group.locator('span[aria-hidden="true"]').first().boundingBox(),
        recessed.boundingBox(),
      ])
      return t && c ? Math.abs(t.y - c.y) + Math.abs(t.x - c.x) : 999
    })
    .toBeLessThan(1)

  if (RENDERS) {
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('radio', { name: 'Dark' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(settings).toBeHidden()
    await page.waitForTimeout(400)
    await elementShot(inspector.getByRole('region', { name: 'Type' }), {
      path: `${rendersDir}/hole-types-min-dark.png`,
    })
  }
})
