// Plan's 3D view at the selected step (hardening DF1125, proposal-part-at-step.md PS3) in the built
// app, hidden like every window: the bracket of two setups. Each selection of the table draws its
// step (`data-part-step`: the design operations cut), Finished the finished part; walking the list
// quickly ends on the last row's step; a click on a surface selects its operation. Then the same in
// Design (DF1126, PS4), with a pocket moved, a floor double-clicked and an edge pick at a step. With
// DFYOM_DF1125_SHOTS=<dir> it writes captures of each case in light and dark (1440 × 900).
// Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows, #design
import type { Page } from '@playwright/test'
import { expect, test } from './app.fixture'
import { bracketPlan, bridgeCall } from './bracket.fixture'

const SHOTS = process.env['DFYOM_DF1125_SHOTS']

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(720, 890)
  await shotsHeld(page, name)
}

/** The pointer where it is (a drag in progress). */
async function shotsHeld(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      ;(
        globalThis as unknown as {
          document: { documentElement: { dataset: Record<string, string> } }
        }
      ).document.documentElement.dataset['theme'] = t
    }, theme)
    await page.waitForTimeout(900)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` })
  }
}

test('DF1125: Plan’s 3D view follows the selected step @plan', async ({ dfyom }) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const { planId, partId } = await bracketPlan(page, { bottom: true })
  const { plan } = await bridgeCall<{
    plan: { setups: { name: string; operations: { designOperationIds: string[] }[] }[] }
  }>(page, 'plan.get', { planId })
  expect(plan.setups).toHaveLength(2)
  /** The design operations cut after operation `n` (from 0) in machining order. */
  const all = plan.setups.flatMap((s) => s.operations)
  const upTo = (n: number) =>
    String(all.slice(0, n + 1).reduce((k, o) => k + o.designOperationIds.length, 0))
  const place = (design: string) => all.findIndex((o) => o.designOperationIds.includes(design))

  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeChecked()
  const nav = page.getByRole('navigation', { name: 'Navigator' })
  const row = (name: RegExp) => nav.getByRole('button', { name }).first()
  const view = page.getByRole('region', { name: '3D viewport' })
  const part = page.getByRole('radiogroup', { name: 'Part in the 3D view' })

  // nothing selected: the finished part, In process chosen
  await expect(row(/^Pocket 1/)).toBeVisible()
  await expect(part.getByRole('radio', { name: 'In process' })).toBeChecked()
  await expect(view).not.toHaveAttribute('data-part-step')
  await shots(page, '0-plan')

  // a setup: its operations
  await nav.locator('button[aria-pressed]', { hasText: /^1\. / }).first().click()
  await expect(view).toHaveAttribute('data-part-step', upTo(plan.setups[0]!.operations.length - 1))
  await shots(page, '1-first-setup')

  // operations, in the 3D view
  await row(/^Pocket 1/).click()
  await page.getByRole('radio', { name: '3D', exact: true }).click()
  await expect(view).toHaveAttribute('data-part-step', upTo(place('pocket1')))
  await shots(page, '2-pocket')
  await row(/× 2/).click()
  await expect(view).toHaveAttribute('data-part-step', upTo(place('hole1_drill')))
  await shots(page, '3-hole-group')
  await row(/^Profile 1/).click()
  await expect(view).toHaveAttribute('data-part-step', upTo(place('profile1')))
  await shots(page, '4-profile')

  // rows chosen faster than their pictures: the last one's stays
  for (const r of [/^Pocket 1/, /× 2/, /^Profile 1/, /^Pocket 1/]) await row(r).click()
  await expect(view).toHaveAttribute('data-part-step', upTo(place('pocket1')))
  await page.waitForTimeout(500)
  await expect(view).toHaveAttribute('data-part-step', upTo(place('pocket1')))

  // Finished: the finished part, whatever is selected; kept for the window
  await part.getByRole('radio', { name: 'Finished' }).click()
  await expect(view).not.toHaveAttribute('data-part-step')
  await shots(page, '5-pocket-finished')
  await page.keyboard.press('Escape')
  await expect(part.getByRole('radio', { name: 'Finished' })).toBeChecked()
  await part.getByRole('radio', { name: 'In process' }).click()

  // an edit: the step is made again
  await row(/^Pocket 1/).click()
  await expect(view).toHaveAttribute('data-part-step', upTo(place('pocket1')))
  await bridgeCall(page, 'design.pocket.update', { partId, operationId: 'pocket1', depth: '9' })
  await bridgeCall(page, 'project.apply', {})
  await expect(view).toContainText(`In process: the part after ${upTo(place('pocket1'))}`)
  await expect(view).not.toContainText('updating')
  await page.keyboard.press('Escape')
  await expect(row(/^Pocket 1/)).toHaveAttribute('aria-pressed', 'false')

  // a click on the pocket's floor, seen from above, selects it
  await expect(view).not.toHaveAttribute('data-part-step')
  await view.focus()
  await page.keyboard.press('1')
  await page.waitForTimeout(900)
  const box = (await page.getByTestId('viewport-canvas').boundingBox())!
  await page.mouse.move(box.x + box.width / 2 - 2, box.y + box.height / 2)
  await page.waitForTimeout(200)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(row(/^Pocket 1/)).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

test('DF1126: Design’s 3D view follows the selected step; a pick is made before its item @design', async ({
  dfyom,
}) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  const { partId } = await bracketPlan(page, { bottom: true })
  const nav = page.getByRole('navigation', { name: 'Navigator' })
  const row = (name: RegExp) => nav.getByRole('button', { name }).first()
  const view = page.getByRole('region', { name: '3D viewport' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const part = page.getByRole('radiogroup', { name: 'Part in the 3D view' })
  const step = (n: number) => expect(view).toHaveAttribute('data-part-step', String(n))
  const rest = async () => {
    await expect(async () => {
      const [now, end] = await view.evaluate((e) => {
        const d = (e as unknown as { dataset: Record<string, string> }).dataset
        return [d['cameraPosition'], d['cameraPositionEnd']]
      })
      expect(now).toBe(end)
    }).toPass({ timeout: 15_000 })
    await page.waitForTimeout(700) // the pose's turn
  }

  // Finished at first: the selection changes nothing
  await row(/^Pocket 1/).click()
  await expect(part.getByRole('radio', { name: 'Finished' })).toBeChecked()
  await expect(view).not.toHaveAttribute('data-part-step')
  await shots(page, 'design-0-finished')

  // facing 1, pocket 1, the hole and its copy, the profile, two chamfers
  await part.getByRole('radio', { name: 'In process' }).click()
  await step(2)
  await shots(page, 'design-1-pocket')
  await row(/× ?2/).click()
  await step(4)
  await shots(page, 'design-2-clones')
  await row(/^Profile 1/).click()
  await step(5)
  for (const r of [/^Pocket 1/, /× ?2/, /^Profile 1/, /^Pocket 1/]) await row(r).click()
  await step(2)
  await page.waitForTimeout(500)
  await step(2)

  // the pocket moved at its step: it follows, the later operations stay away
  await view.focus()
  await page.keyboard.press('1')
  await expect(view).toHaveAccessibleDescription(/View: Top\./)
  await rest()
  const box = (await view.boundingBox())!
  await page.mouse.move(box.x + 40, box.y + box.height / 2)
  await page.keyboard.down('Control')
  const grip = (await view.locator('[data-op-grip="move"]').boundingBox())!
  const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }
  const east = (await view.locator('[data-op-grip="e"]').boundingBox())!
  const mm = (east.x + east.width / 2 - at.x) / 25
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 40, at.y, { steps: 5 })
  await step(2)
  await shotsHeld(page, 'design-3-drag')
  await page.mouse.up()
  await page.keyboard.up('Control')
  const x = async () =>
    (
      await bridgeCall<{
        part: { operations: { id: string; shape: { center: { source: string }[] } }[] }
      }>(page, 'design.part.get', { partId })
    ).part.operations.find((o) => o.id === 'pocket1')!.shape.center[0]!.source
  await expect.poll(x).not.toBe('60')
  await step(2)
  await expect(view).not.toContainText('updating')
  await shots(page, 'design-4-moved')

  // Coordinates reads the part drawn (Z 0 is the stock top): the hole at 24, 20 is only in the
  // finished part
  const coordinates = page
    .getByRole('toolbar', { name: 'Tools' })
    .getByRole('button', { name: /Coordinates/ })
  const read = view.getByTestId('coord-readout').getByTestId('coord-text')
  const overHole = async () => {
    await page.mouse.move(at.x - 36 * mm, at.y + 20 * mm - 3)
    await page.mouse.move(at.x - 36 * mm, at.y + 20 * mm)
  }
  await coordinates.click()
  await overHole()
  await expect(read).toHaveText(/^X 2[34]\S* Y (19|20)\S* Z 0\.000$/)
  await part.getByRole('radio', { name: 'Finished' }).click()
  await expect(async () => {
    await overHole()
    const text = (await read.count()) === 0 ? '' : await read.textContent()
    expect(text).not.toMatch(/Z 0\.000$/)
  }).toPass({ timeout: 10_000 })
  await part.getByRole('radio', { name: 'In process' }).click()
  await coordinates.click()
  await step(2)

  // a double click on its floor: the floor, still at that step
  await page.mouse.dblclick(at.x + 10, at.y + 10)
  await expect(inspector.getByRole('heading', { name: 'Face: Pocket 1 floor' })).toBeVisible()
  await step(2)

  await page.keyboard.press('Escape')
  await expect(view).not.toHaveAttribute('data-part-step')

  // edges are picked on the part before the chamfer, Finished or not
  await part.getByRole('radio', { name: 'Finished' }).click()
  await row(/^Chamfer 1/).click()
  await expect(view).not.toHaveAttribute('data-part-step')
  await inspector.getByRole('button', { name: 'Pick edges', exact: true }).click()
  await step(5)
  await expect(part).toHaveCount(0)
  await shots(page, 'design-5-pick')
  await page.keyboard.press('Escape')
  await expect(view).not.toHaveAttribute('data-part-step')
  expect(dfyom.rendererErrors).toEqual([])
})
