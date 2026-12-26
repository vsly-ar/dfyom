// Run flows on the virtual machine that must catch a state (hardening DF437): a test that polls the
// UI and then clicks reads at the window's pace, a few frames a second on a software renderer
// (Linux CI), while the simulation runs at 10×, so the state it waited for ran out between the
// read and the click. These helpers act in the app's main process instead, on the machine's status
// pushes on their way to the window (`pushRunStatus`): when the running operation reaches a
// progress, its commands go out at once, at the machine's pace, however far the window is behind
// (they ran in the window before: 4 s late on CI, 38 s in a throttled one). They hold, slow or set
// the run's pace; the test then checks the UI under that state at its own pace.
// Doc: docs/conventions/testing.md#ci-e2e-job
import type { ElectronApplication, Page } from '@playwright/test'
import { IPC, RUN_STATUS_IPC_CHANNEL } from '../src/shared/preload-api'
import { expect, GO_ON } from './app.fixture'

/** A command `atProgress` sends; `args: 'job'` sends `{ jobId }` of the running job (`job.pause`). */
export interface PaceCall {
  readonly name: string
  readonly args: object | 'job'
}

/**
 * Arms a trigger in the main process: once the run's operation at the executing line is `label`
 * (`RunStatus.job.operation.label`, e.g. "Pocket 1 · Walls") and running at `progress` (0–1) or
 * more, or a later one runs, `calls` are sent in order, as `page`'s window would send them. Arm it
 * before the run reaches `label`. Returns a check that resolves true once all were answered; a
 * refused command fails the check with its reply.
 */
export async function atProgress(
  app: ElectronApplication,
  page: Page,
  label: string,
  progress: number,
  calls: readonly PaceCall[],
): Promise<() => Promise<boolean>> {
  const key = `dfyomPace${Math.random().toString(36).slice(2)}`
  const windowId = await (await app.browserWindow(page)).evaluate((w) => w.id)
  await app.evaluate(
    ({ BrowserWindow, ipcMain }, { key, windowId, label, progress, calls, channels }) => {
      interface Status {
        job?: {
          jobId: string
          operation?: { index: number; label: string; phase: string; progress: number }
        }
      }
      type Handler = (event: object, name: string, args: object) => Promise<{ ok: boolean }>
      const state: { done: boolean; refused?: string } = { done: false }
      ;(globalThis as unknown as Record<string, unknown>)[key] = state
      const contents = BrowserWindow.fromId(windowId)!.webContents
      // the handler `ipcRenderer.invoke` reaches (Electron keeps them in this map)
      const handler = (
        ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
      )._invokeHandlers.get(channels.call)
      if (handler === undefined) throw new Error(`no handler for ${channels.call}`)
      let fired = false
      // the operation's place once seen: a status push that comes after it ended fires too
      let index: number | undefined
      const onStatus = (s: Status): void => {
        const op = s.job?.operation
        if (fired || s.job === undefined || op === undefined) return
        if (op.label === label) index ??= op.index
        const past = index !== undefined && op.index > index
        const reached = op.label === label && op.phase === 'running' && op.progress >= progress
        if (!past && !reached) return
        fired = true
        const jobId = s.job.jobId
        void (async () => {
          try {
            const event = { sender: contents, senderFrame: contents.mainFrame }
            for (const c of calls) {
              const r = await handler(event, c.name, c.args === 'job' ? { jobId } : c.args)
              if (!r.ok) state.refused ??= `${c.name}: ${JSON.stringify(r)}`
            }
          } catch (e) {
            state.refused ??= String(e)
          }
          state.done = true
        })()
      }
      const send = contents.send.bind(contents)
      contents.send = (channel: string, ...args: unknown[]) => {
        if (channel === channels.status) onStatus(args[0] as Status)
        send(channel, ...args)
      }
    },
    {
      key,
      windowId,
      label,
      progress,
      calls,
      channels: { call: IPC.call, status: RUN_STATUS_IPC_CHANNEL },
    },
  )
  return async () => {
    const state = await app.evaluate(
      (_e, k) => (globalThis as unknown as Record<string, { done: boolean; refused?: string }>)[k]!,
      key,
    )
    expect(state.refused).toBeUndefined()
    return state.done
  }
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
  const waits = () =>
    page.getByRole('dialog', { name: /^(Tool change|Program pause) \d+( · Air pass)?$/ })
  await expect
    .poll(
      async () => {
        if (await waits().isVisible())
          await waits()
            .getByRole('button', { name: GO_ON })
            .click()
            .catch(() => undefined)
        return fired()
      },
      { timeout },
    )
    .toBe(true)
}
