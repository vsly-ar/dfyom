// DF1731: Stop and Esc work from the click on Start on, while the program is prepared and checked
// and no status names the job yet; then Stop has nothing to stop again.
// Doc: docs/modes/run.md#stop-only-when-something-can-be-stopped-df35
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { CallReply } from '../../../../shared/preload-api'
import { connectAndHome, machineGroup, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

vi.setConfig({ testTimeout: 30_000 })

type Run = Awaited<ReturnType<typeof renderRun>>

const STARTED: CallReply = { ok: true, value: { jobId: 'run-1' }, revision: 0 }
const ABORTED = {
  ok: false,
  error: { code: 'op.aborted', message: 'stopped', issues: [], frames: [] },
} as const
const stop = () => within(machineGroup()!).getByRole('button', { name: 'Stop' })
const live = () => stop().getAttribute('aria-disabled') !== 'true'

/** Start clicked in the pre-flight; the run is prepared until the test pushes its job. */
async function clicked(reply: () => CallReply | Promise<CallReply> = () => STARTED): Promise<Run> {
  const t = await renderRun()
  await connectAndHome(t)
  t.bridge.handle('run.job.start', reply as () => CallReply)
  // the start's own job is over only once it was aborted
  t.bridge.handle('job.wait', async () => {
    while (t.machine.outcome === undefined) await new Promise((r) => setTimeout(r, 10))
    return { ok: true, value: { state: 'finished', outcome: t.machine.outcome }, revision: 0 }
  })
  t.bridge.handle('job.abort', () => {
    t.machine.outcome = ABORTED
    return { ok: true, value: {}, revision: 0 }
  })
  expect(live()).toBe(false)
  await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
  const inspector = screen.getByRole('complementary', { name: 'Inspector' })
  await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
  const start = await within(screen.getByRole('dialog', { name: 'Start run?' })).findByRole(
    'button',
    { name: 'Start simulation' },
  )
  await waitFor(() => expect(start).toBeEnabled())
  await t.user.click(start)
  expect(t.callsOf('run.job.start')).toHaveLength(1)
  return t
}

/** Said once, without a dialog, and Stop is grey again. */
async function saysStopped() {
  expect(await screen.findByText('Stopped before it started')).toBeVisible()
  expect(screen.queryByText('Run stopped')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await waitFor(() => expect(live()).toBe(false))
}

describe('Stop between Start and the first line (DF1731)', () => {
  it('a click on Stop while the run is prepared stops it', async () => {
    const t = await clicked()
    await waitFor(() => expect(live()).toBe(true))
    await t.user.click(stop())
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
    await saysStopped()
  })

  it('pressed before the start has an id: cancelled at once, aborted once it is known', async () => {
    let answer: (r: CallReply) => void = () => {}
    const t = await clicked(() => new Promise<CallReply>((resolve) => (answer = resolve)))
    await t.user.click(stop())
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    expect(t.callsOf('job.abort')).toEqual([])
    await act(async () => answer(STARTED))
    await waitFor(() => expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }]))
    await saysStopped()
  })

  it('Esc stops it too; the Stop key as well', async () => {
    for (const keys of ['{Escape}', '{Control>}.{/Control}']) {
      const t = await clicked()
      await t.user.keyboard(keys)
      await waitFor(() => expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }]))
      await saysStopped()
      t.unmount()
    }
  })

  it('Esc still closes an open menu or dialog', async () => {
    const t = await clicked()
    act(() => runStoreOf(t.bridge).getState().setPreflightOpen(true))
    expect(await screen.findByRole('dialog', { name: 'Start run?' })).toBeVisible()
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
  })

  it('another start waits, its button says why; Stop ends the first one', async () => {
    const t = await clicked()
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const start = within(inspector).getByRole('button', { name: 'Start run' })
    await waitFor(() => expect(start).toBeDisabled())
    expect(start).toHaveAccessibleDescription('A run is being started.')
    const store = runStoreOf(t.bridge).getState()
    await act(async () => void (await store.startRun()))
    await act(async () => void (await store.startLaserTest({}, {} as never)))
    expect(t.callsOf('run.job.start')).toHaveLength(1)
    expect(t.callsOf('run.laserTest.start')).toHaveLength(0)
    await t.user.click(stop())
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
    await saysStopped()
    await waitFor(() => expect(start).toBeEnabled())
  })

  it('another job named meanwhile: the start is still stopped, and is over with its own job', async () => {
    const t = await clicked()
    t.bridge.handle('job.abort', () => ({ ok: true, value: {}, revision: 0 }))
    t.machine.push({ state: 'Run', ...t.machine.job('streaming', { jobId: 'other' }) })
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    // no job named, the first start not over yet
    t.machine.push({ state: 'Home' })
    await t.user.click(stop())
    expect(t.callsOf('job.abort')).toContainEqual({ jobId: 'run-1' })
    t.machine.push({ state: 'Idle' })
    expect(live()).toBe(true)
    t.machine.outcome = ABORTED
    await waitFor(() => expect(live()).toBe(false))
  })

  it.each([
    ['Home', 'run.machine.reset'],
    ['Run', 'run.machine.reset'],
    ['Hold:0', 'run.machine.reset'],
    ['Door:0', 'run.machine.reset'],
    ['Jog', 'run.machine.jogCancel'],
    ['Idle', 'run.machine.jogCancel'],
  ])('%s while a start never ends: Stop sends %s too', async (state, sent) => {
    const t = await clicked()
    t.bridge.handle('job.abort', () => ({ ok: true, value: {}, revision: 0 }))
    await waitFor(() => expect(live()).toBe(true))
    t.machine.push({ state })
    await t.user.click(stop())
    expect(t.callsOf(sent)).toHaveLength(1)
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
  })

  it('a refused start, and a run that began and ended: nothing to stop', async () => {
    const refused = await clicked(() => ({
      ok: false,
      retryable: false,
      error: { code: 'run.state', message: 'x', issues: [], frames: [] },
    }))
    await waitFor(() => expect(live()).toBe(false))
    refused.unmount()

    const t = await clicked()
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    expect(live()).toBe(true)
    // begun: Esc holds as ever, and a Stop is a stopped run
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('job.pause')).toHaveLength(1)
    expect(t.callsOf('job.abort')).toEqual([])
    await t.user.click(stop())
    const { job: _job, ...idle } = t.machine.status
    t.machine.status = idle
    t.machine.push({ state: 'Idle' })
    expect(await screen.findByText('Run stopped')).toBeVisible()
    expect(live()).toBe(false)
  })
})
