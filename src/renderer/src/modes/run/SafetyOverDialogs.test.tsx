// Alpha UXR9: with a dialog or a menu open during a run, the first click on Feed hold holds and the
// first click on Stop stops; the dialog stays. Their keys work there too.
// The layer itself is CSS: e2e. Doc: docs/conventions/ui.md#run-mode-safety-ui
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { connectAndHome, renderRun } from './run-mode.fixture'

let t: Awaited<ReturnType<typeof renderRun>>
const machine = () =>
  within(document.querySelector<HTMLElement>('[role="group"][aria-label="Machine"]')!)
// a modal hides the toolbar from the accessibility tree: found by its text
const control = (name: string) => machine().getByText(name, { selector: 'button' })
// jsdom has no stylesheet, so no lift above the dialog: e2e/run-hold-spindle.e2e.ts checks that
const press = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never })
const settings = () => screen.queryByRole('dialog', { name: 'Settings' })

beforeEach(async () => {
  t = await renderRun()
  await connectAndHome(t)
  t.machine.push({
    state: 'Run',
    job: { jobId: 'run-1', phase: 'streaming', line: 5, startedAt: '', elapsedSeconds: 1 },
  })
  await waitFor(() => expect(control('Feed hold')).toBeInTheDocument())
  act(() => t.shell.ui.getState().setSettingsOpen(true))
  await screen.findByRole('dialog', { name: 'Settings' })
})

describe('Feed hold and Stop with a dialog open (alpha UXR9)', () => {
  it('the first click on Feed hold holds, the dialog stays', async () => {
    await press.click(control('Feed hold'))
    expect(t.callsOf('job.pause')).toEqual([{ jobId: 'run-1' }])
    expect(settings()).toBeInTheDocument()
  })

  it('the first click on Stop stops, the dialog stays', async () => {
    await press.click(control('Stop'))
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
    expect(settings()).toBeInTheDocument()
  })

  it('Escape holds, also while Settings records a hotkey, and so does Stop’s key stop', async () => {
    const record = () => within(settings()!).getAllByRole('button', { name: /^Record/ })[0]!
    await t.user.click(within(settings()!).getByRole('tab', { name: 'Hotkeys' }))
    await t.user.click(record())
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('job.pause')).toEqual([{ jobId: 'run-1' }])
    await t.user.click(record())
    await t.user.keyboard('{Control>}.{/Control}')
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
  })
})
