// "Start run?" for a cut: a plan never run on this machine has Air pass chosen
// (docs/modes/run-air-pass.md#ui, APQ7), so a test that cuts says so here, right after it opened
// the dialog. Not for a gCode file, a resume or a start at a line: those offer no air pass.
import type { Page } from '@playwright/test'
import { expect } from './app.fixture'

export async function chooseCut(page: Page): Promise<void> {
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  const cut = preflight
    .getByRole('radiogroup', { name: 'Run', exact: true })
    .getByRole('radio', { name: 'Cut', exact: true })
  await cut.click()
  await expect(cut).toBeChecked()
  await expect(preflight.getByRole('button', { name: 'Start air pass' })).toHaveCount(0)
}
