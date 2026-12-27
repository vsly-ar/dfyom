// Markdown notes (DF1533), windows hidden: written with the pencil in Design, shown in Plan above
// the operation's own, kept in the file; an image in one is not requested. With DFYOM_SHOTS=<dir>
// it writes screenshots there. Doc: docs/modes/notes.md
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { elementShot, expect, test } from './app.fixture'
import { bracketPlan, bridgeCall } from './bracket.fixture'

const SHOTS = process.env['DFYOM_SHOTS']
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  await page.waitForTimeout(500)
  await elementShot(page.locator('body'), { path: join(SHOTS, `${name}.png`) })
}

test('a note is written in Design and shown in Plan @design @plan', async ({ dfyom }) => {
  test.setTimeout(180_000)
  const page = await dfyom.app.firstWindow()
  await bridgeCall(page, 'project.create', { name: 'Bracket', unitSystem: 'mm' })
  const { planId } = await bracketPlan(page)
  const asked: string[] = []
  page.on('request', (r) => asked.push(r.url()))

  await page.getByRole('radio', { name: 'Design' }).click()
  await page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('button', { name: 'Pocket 1', exact: true })
    .click()
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await shot(page, 'note-none')
  await inspector.getByRole('button', { name: 'Add note' }).click()
  const dialog = page.getByRole('dialog', { name: 'Note: Pocket 1' })
  await dialog
    .getByRole('textbox', { name: 'Text' })
    .fill(
      'Flat 6 **on purpose**: the 3 mm chatters here.\n\n- blow the chips out at `Z -4`\n- check the clamp\n\n![shot](https://example.invalid/a.png) [data](https://example.invalid/b)',
    )
  await shot(page, 'note-dialog')
  await dialog.getByRole('button', { name: 'Save' }).click()
  const note = inspector.getByRole('group', { name: 'Note: Pocket 1' })
  await expect(note.locator('strong')).toHaveText('on purpose')
  await expect(note.locator('img, a')).toHaveCount(0)
  await shot(page, 'note-design')

  await page.getByRole('radio', { name: 'Plan' }).click()
  const { plan } = await bridgeCall<{
    plan: { setups: { id: string; operations: { id: string; designOperationIds: string[] }[] }[] }
  }>(page, 'plan.get', { planId })
  const op = plan.setups[0]!.operations.find((o) => o.designOperationIds.includes('pocket1'))!
  await bridgeCall(page, 'plan.update', {
    planId,
    notes: { [op.id]: 'Listen at the first level.', [plan.setups[0]!.id]: 'Clamps on the *left*.' },
  })
  await page
    .getByRole('navigation', { name: 'Navigator' })
    .getByRole('button', { name: /^Pocket 1/ })
    .first()
    .click()
  await expect(inspector.getByRole('group', { name: 'Design note: Pocket 1' })).toContainText(
    'on purpose',
  )
  await expect(inspector.getByRole('group', { name: 'Note: Pocket 1', exact: true })).toContainText(
    'Listen',
  )
  await shot(page, 'note-plan')
  expect(asked.filter((u) => u.includes('example.invalid'))).toEqual([])
})
