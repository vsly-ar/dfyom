// A simulated run of a plan whose setup only lasers, through the window: connect to the virtual
// machine, home, the pre-flight with its laser safety list, the change to the laser (focus check,
// start), the change back, to "complete".
// Doc: docs/modes/run-laser.md
import type { Locator, Page } from '@playwright/test'
import type { RunStatus } from '../src/core/run/service'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect, homeAndWait } from './app.fixture'
import { chooseCut } from './run-start'

async function call<T>(page: Page, name: string, args: object = {}): Promise<T> {
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

/** Runs `planId` to its end; what the simulation removed and found. */
export async function runLaserOnly(
  page: Page,
  planId: string,
): Promise<NonNullable<RunStatus['simulation']>> {
  const navigator = page.getByRole('navigation', { name: 'Navigator' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await page.getByRole('radio', { name: 'Run' }).click()
  await expect(page.getByRole('radio', { name: 'Run' })).toBeChecked()
  const machine = page.getByRole('group', { name: 'Machine' })
  const status = () => call<RunStatus>(page, 'run.status.get')
  await call(page, 'run.connection.open', {
    target: 'virtual',
    planId,
    timeScale: 10,
    prepare: true,
  })
  await homeAndWait(page, navigator.getByRole('button', { name: 'Home' }))
  await expect(machine.getByText('Idle')).toBeVisible({ timeout: 60_000 })
  await inspector.getByRole('button', { name: 'Start run' }).click()
  await chooseCut(page)
  const preflight = page.getByRole('dialog', { name: 'Start run?' })
  await expect(preflight.locator('[data-leg-zero]')).toHaveText('None · laser leg')
  const start = preflight.getByRole('button', { name: 'Start simulation' })
  const ticks = preflight.getByRole('group', { name: 'Laser safety' }).getByRole('checkbox')
  await expect(start).toBeDisabled()
  for (const t of await ticks.all()) await t.click()
  await expect(start).toBeEnabled({ timeout: 30_000 })
  await start.click()

  const toLaser = page.getByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
  const toSpindle = page.getByRole('dialog', { name: 'Head change 2: spindle' })
  await expect(toLaser).toBeVisible({ timeout: 180_000 })
  await toLaser.getByRole('checkbox', { name: 'Spindle power off' }).click()
  await toLaser.getByRole('button', { name: 'Switch to laser' }).click()
  const step = (name: string) => toLaser.getByRole('button', { name, exact: true })
  const ready = step('Start laser')
  await expect(ready).toBeEnabled({ timeout: 60_000 })
  // as in e2e/laser-only.e2e.ts: a step's lock is recorded as it happens (DF816)
  const watched = async (name: string, button: Locator): Promise<void> => {
    await call(page, 'run.timeScale.set', { scale: 1 })
    const lock = await button.evaluateHandle((b) => {
      const seenLock = { locked: false }
      const { MutationObserver: Observer } = globalThis as unknown as {
        MutationObserver: new (changed: () => void) => {
          observe(node: unknown, options: { attributes: boolean; attributeFilter: string[] }): void
        }
      }
      new Observer(() => {
        if (b.hasAttribute('disabled')) seenLock.locked = true
      }).observe(b, { attributes: true, attributeFilter: ['disabled'] })
      return seenLock
    })
    await step(name).click()
    await expect.poll(() => lock.evaluate((s) => s.locked)).toBe(true)
    await call(page, 'run.timeScale.set', { scale: 10 })
    await expect(button).toBeEnabled({ timeout: 60_000 })
  }
  await watched('Focus check', ready)
  expect((await status()).wpos[2]).toBeCloseTo(0, 2)
  await ready.click()
  await expect(toLaser).toBeHidden()

  await expect(toSpindle).toBeVisible({ timeout: 240_000 })
  await toSpindle.getByRole('checkbox', { name: 'Laser power off' }).click()
  await toSpindle.getByRole('button', { name: 'Continue with spindle' }).click()
  await expect(page.getByText(/^(Run|Simulation) complete: /)).toBeVisible({ timeout: 60_000 })
  return (await status()).simulation!
}
