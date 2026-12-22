// Plan's 3D view at the selected step (hardening DF1125, proposal-part-at-step.md PS3) in the built
// app, hidden like every window: the bracket of two setups. Each selection of the table draws its
// step (`data-part-step`: the design operations cut), Finished the finished part; walking the list
// quickly ends on the last row's step; a click on a surface selects its operation. With
// DFYOM_DF1125_SHOTS=<dir> it writes captures of each case in light and dark (1440 × 900).
// Doc: docs/plans/proposal-part-at-step.md#what-each-selection-shows
import type { Page } from '@playwright/test'
import { expect, test } from './app.fixture'
import { bracketPlan, bridgeCall } from './bracket.fixture'

const SHOTS = process.env['DFYOM_DF1125_SHOTS']

async function shots(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return
  await page.mouse.move(720, 890)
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
