// "Start run?" for a cut: Cut is chosen, also for a plan never run on this machine
// (docs/modes/run-air-pass.md#ui, APQ7), and a test that cuts says so here, right after it opened
// the dialog. Not for a gCode file, a resume or a start at a line: those offer no air pass.
import type { Page } from '@playwright/test'
import { expect } from './app.fixture'

export async function chooseCut(page: Page): Promise<void> {
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(
    preflight
      .getByRole('radiogroup', { name: 'Run', exact: true })
      .getByRole('radio', { name: 'Cut', exact: true }),
  ).toBeChecked()
}

/** The window as it is, for the design review: only with DFYOM_RUN_SHOTS=<folder>. */
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['DFYOM_RUN_SHOTS']
  if (dir !== undefined) await page.screenshot({ path: `${dir}/${name}.png` })
}
