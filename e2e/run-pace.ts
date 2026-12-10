// Run flows on the virtual machine that must catch a state (hardening DF437): a test that polls the
// UI and then clicks reads at the window's pace, a few frames a second on a software renderer
// (Linux CI), while the simulation runs at 10×, so the state it waited for ran out between the
// read and the click. These helpers act in the renderer on the machine's status pushes instead
// (`dfyom.run.onStatus`, the same status `run.status.get` answers): when the running operation
// reaches a progress, its commands go out at once, at the machine's pace. They hold, slow or set
// the run's pace; the test then checks the UI under that state at its own pace.
// Doc: docs/conventions/testing.md#ci-e2e-job
import type { Page } from '@playwright/test'
import { expect } from './app.fixture'

/** A command `at` sends; `args: 'job'` sends `{ jobId }` of the running job (`job.pause`). */
export interface PaceCall {
  readonly name: string
  readonly args: object | 'job'
}

/**
 * Arms a trigger in the renderer: once the run's operation at the executing line is `label`
 * (`RunStatus.job.operation.label`, e.g. "Pocket 1 · Walls") and running at `progress` (0–1) or
 * more, or a later one runs, `calls` are sent in order. Arm it before the run reaches `label`.
 * Returns a check that resolves true once they were sent.
 */
export async function atProgress(
  page: Page,
  label: string,
  progress: number,
  calls: readonly PaceCall[],
): Promise<() => Promise<boolean>> {
  const key = `dfyomPace${Math.random().toString(36).slice(2)}`
  // Runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`.
  await page.evaluate(
    ({ key, label, progress, calls }) => {
      interface Status {
        job?: {
          jobId: string
          operation?: { index: number; label: string; phase: string; progress: number }
        }
      }
      const g = globalThis as unknown as Record<string, unknown> & {
        dfyom: {
          call(name: string, args: object): Promise<{ ok: boolean }>
          run: { onStatus(l: (s: Status) => void): () => void }
        }
      }
      g[key] = false
      let fired = false
      // the operation's place once seen: a status push that comes after it ended fires too
      let index: number | undefined
      const off = g.dfyom.run.onStatus((s) => {
        const op = s.job?.operation
        if (fired || s.job === undefined || op === undefined) return
        if (op.label === label) index ??= op.index
        const past = index !== undefined && op.index > index
        const reached = op.label === label && op.phase === 'running' && op.progress >= progress
        if (!past && !reached) return
        fired = true
        off()
        const jobId = s.job.jobId
        void (async () => {
          for (const c of calls) await g.dfyom.call(c.name, c.args === 'job' ? { jobId } : c.args)
          g[key] = true
        })()
      })
    },
    { key, label, progress, calls },
  )
  return () =>
    page.evaluate((k) => (globalThis as unknown as Record<string, boolean>)[k] === true, key)
}

/**
 * Waits until `fired` (from `atProgress`) is true, continuing the run's tool changes and program
 * pauses on the way (their sheets' Continue).
 */
export async function untilFired(
  page: Page,
  fired: () => Promise<boolean>,
  timeout = 180_000,
): Promise<void> {
  const waits = () => page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+$/ })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible())
          await waits()
            .getByRole('button', { name: 'Continue' })
            .click()
            .catch(() => undefined)
        return fired()
      },
      { timeout },
    )
    .toBe(true)
}
