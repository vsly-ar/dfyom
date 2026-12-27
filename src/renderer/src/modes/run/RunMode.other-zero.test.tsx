// Start run? asks when the work zero is not the setup's (hardening DF1484).
// Doc: docs/modes/run.md#the-work-zero-of-another-setup-df1484
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RunStatus } from '../../../../core/run/service'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

async function twoSetups() {
  const t = await renderRun({ bottom: true })
  const [first, second] = t.plan().setups.map((s) => s.id) as [string, string]
  const store = runStoreOf(t.bridge)
  const choose = (id: string) => act(() => store.getState().setSetup(id))
  const open = async () => {
    act(() => store.getState().setPreflightOpen(true))
    const dialog = screen.getByRole('dialog', { name: 'Start run?' })
    await waitFor(() => expect(store.getState().preflightCheck.state).toBe('done'))
    return dialog
  }
  const close = () => act(() => store.getState().setPreflightOpen(false))
  const asked = (d: HTMLElement) => d.querySelector('[data-other-zero]')
  const startOf = (d: HTMLElement) => within(d).getByRole('button', { name: 'Start simulation' })
  const job = (setupId: string): NonNullable<RunStatus['job']> => ({
    jobId: 'run-9',
    phase: 'streaming',
    line: 1,
    startedAt: '2026-12-26T10:00:00Z',
    elapsedSeconds: 1,
    plan: { planId: t.plan().id, setupId } as NonNullable<NonNullable<RunStatus['job']>['plan']>,
  })
  await connectAndHome(t)
  return { ...t, first, second, store, choose, open, close, asked, startOf, job }
}

describe('Start run? on the zero of another setup (DF1484)', () => {
  it('setup 1 stopped midway, setup 2 chosen: asked per axis until set or said to fit', async () => {
    const t = await twoSetups()
    // zeroed for setup 1, the default one, and run
    t.machine.push({ workZero: [-9, -8, -7], workZeroSet: true })
    let d = await t.open()
    expect(t.asked(d)).toBeNull()
    expect(t.startOf(d)).toBeEnabled()
    t.close()
    t.machine.push({ state: 'Run', job: t.job(t.first) })
    act(() => {
      const { job: _, ...rest } = t.machine.status
      t.machine.status = rest
    })
    t.machine.push({ state: 'Idle' })
    // the same setup again: nothing to ask
    d = await t.open()
    expect(t.asked(d)).toBeNull()
    t.close()

    t.choose(t.second)
    d = await t.open()
    expect(t.asked(d)).toHaveTextContent('Zero of another setup: X, Y, Z')
    expect(t.startOf(d)).toBeDisabled()
    await expectNoAxeViolations()
    const tick = within(d).getByRole('checkbox', { name: 'Already right for this setup' })
    await t.user.click(tick)
    await waitFor(() => expect(t.startOf(d)).toBeEnabled())
    // the tick is for the open dialog
    t.close()
    d = await t.open()
    expect(t.startOf(d)).toBeDisabled()
    // set again for this setup: said only of the axes left, then no more
    t.machine.push({ workZero: [-19, -8, -7] })
    await waitFor(() => expect(t.asked(d)).toHaveTextContent('Zero of another setup: Y, Z'))
    t.machine.push({ workZero: [-19, -18, -17] })
    await waitFor(() => expect(t.asked(d)).toBeNull())
    await waitFor(() => expect(t.startOf(d)).toBeEnabled())
  })

  it('Setup change steps… opens the setup change; an axis set for the setup counts there', async () => {
    const t = await twoSetups()
    t.machine.push({ workZero: [-9, -8, -7], workZeroSet: true })
    t.choose(t.second)
    t.machine.push({ workZero: [-19, -8, -7] })
    const d = await t.open()
    await t.user.click(within(d).getByRole('button', { name: 'Setup change steps…' }))
    const change = await screen.findByRole('dialog', { name: /^Setup change: setup 2/ })
    expect(change.querySelector('[data-last-zero]')).toHaveTextContent('Y, Z')
    expect(screen.queryByRole('dialog', { name: 'Start run?' })).toBeNull()
  })

  it('a zero put back by Undo is whose it was', async () => {
    const t = await twoSetups()
    t.machine.push({ workZero: [-9, -8, -7], workZeroSet: true })
    t.choose(t.second)
    // a quick slot's zero for setup 2, then undone: setup 1's again
    t.bridge.handle('run.workZero.set', (a) => {
      const { values } = a as { values: number[] }
      const { mpos, workZero } = t.machine.status
      const g54 = [mpos[0] - values[0]!, mpos[1] - values[1]!, workZero[2]] as const
      t.machine.push({ workZero: g54 })
      return { ok: true, value: { workZero: g54 }, revision: 0 }
    })
    await act(() => t.store.getState().setXyZero({ x: -30, y: -40 }))
    let d = await t.open()
    expect(t.asked(d)).toHaveTextContent('Zero of another setup: Z')
    t.close()
    await act(() => t.store.getState().undoXyZero())
    d = await t.open()
    expect(t.asked(d)).toHaveTextContent('Zero of another setup: X, Y, Z')
  })
})
