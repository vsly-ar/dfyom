// @module-tag heavy
// Alpha 1c UXR2, DF1242, DF695: the start dialogs name the operations marked as cut in Design and
// wait for "Already cut in this piece" or Clear marks, at every opening and again for a new piece;
// an allowed start says which earlier operation is not known to be finished.
// Doc: docs/modes/cut-state.md#design-marks-at-a-start-uxr2
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, ok, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

type T = Awaited<ReturnType<typeof renderRun>>

const TITLE = 'Marked as cut, left out'
const TICK = 'Already cut in this piece'
const store = (t: T) => runStoreOf(t.bridge).getState()
const preflight = async (t: T) => {
  act(() => store(t).setPreflightOpen(true))
  const d = within(await screen.findByRole('dialog', { name: 'Start run?' }))
  await d.findByText('Inside the travel at this work zero.')
  return { d, start: () => d.getByRole('button', { name: 'Start simulation' }) }
}

describe('operations marked as cut in Design at a start (UXR2)', () => {
  it('Start run? names them and waits for the tick, at each opening', async () => {
    const t = await renderRun({ cut: ['facing1'] })
    await connectAndHome(t)
    const { d, start } = await preflight(t)
    const asked = within(d.getByRole('group', { name: TITLE }))
    expect(asked.getByText('Facing 1')).toBeVisible()
    expect(start()).toBeDisabled()
    expect(start()).toHaveAccessibleDescription(/^Marked operations: already cut in this piece\?/)
    await expectNoAxeViolations()
    await t.user.click(asked.getByRole('checkbox', { name: TICK }))
    expect(start()).toBeEnabled()
    // closed and opened: asked again
    act(() => store(t).setPreflightOpen(false))
    const again = await preflight(t)
    expect(again.d.getByRole('checkbox', { name: TICK })).not.toBeChecked()
    expect(again.start()).toBeDisabled()
    await t.user.click(again.d.getByRole('checkbox', { name: TICK }))
    await t.user.click(again.start())
    expect(t.callsOf('run.job.start').at(-1)).toMatchObject({ markedCut: true })
  })

  it('Clear marks puts them back: nothing asked, nothing said', async () => {
    const t = await renderRun({ cut: ['facing1'] })
    await connectAndHome(t)
    const { d, start } = await preflight(t)
    await t.user.click(d.getByRole('button', { name: 'Clear marks' }))
    await waitFor(() => expect(t.plan().design.part.alreadyCut).toBeUndefined())
    await waitFor(() => expect(start()).toBeEnabled())
    expect(d.queryByRole('group', { name: TITLE })).toBeNull()
    await t.user.click(start())
    expect(t.callsOf('run.job.start').at(-1)).not.toHaveProperty('markedCut')
  })

  it('New piece takes the answer back (DF1242)', async () => {
    const t = await renderRun({ cut: ['facing1'] })
    await connectAndHome(t)
    const { d, start } = await preflight(t)
    await t.user.click(d.getByRole('checkbox', { name: TICK }))
    act(() => store(t).setPiece('new'))
    await waitFor(() => expect(d.getByRole('checkbox', { name: TICK })).not.toBeChecked())
    expect(start()).toBeDisabled()
  })

  it('the setup change asks too', async () => {
    const t = await renderRun({ bottom: true, cut: ['facing2'] })
    t.bridge.handle('plan.warning.list', () => ok({ warnings: [] }))
    await connectAndHome(t)
    const next = t.plan().setups.at(-1)!
    act(() => runStoreOf(t.bridge).setState({ setupChange: next.id, setupChangeOpen: true }))
    const d = within(await screen.findByRole('dialog', { name: /^Setup change: setup 2/ }))
    const start = d.getByRole('button', { name: /^Start (setup|cutting setup) 2/ })
    const tick = await d.findByRole('checkbox', { name: TICK })
    expect(start).toBeDisabled()
    await t.user.click(tick)
    await waitFor(() => expect(d.queryByText(/^Marked operations: already cut/)).toBeNull())
  })

  it('an allowed start says which operation is not known to be finished (DF695)', async () => {
    const t = await renderRun()
    t.machine.unfinished = 'Facing 1'
    await connectAndHome(t)
    const { d, start } = await preflight(t)
    const said = 'Not known to be finished: Facing 1 · may cut more material than planned'
    expect(d.getByText(said)).toBeVisible()
    expect(start()).toBeEnabled()
    await t.user.click(d.getByRole('checkbox', { name: 'Everything before this start is cut' }))
    await waitFor(() => expect(d.queryByText(said)).toBeNull())
  })
})
