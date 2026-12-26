// DF1205: a leftover `G92` or tool length offset in the Run navigator and the tool-change dialog:
// its values, Clear, and what waits for it. Doc: docs/modes/run-machine.md#leftover-offsets-df1205
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { goToGate, runGates, shortReason, spindleStartGate, stopGate } from './machine-state'
import { connectAndHome, ok, renderRun } from './run-mode.fixture'

describe('a leftover offset (DF1205)', () => {
  it('shows its values and Clear; zeroing waits, jogging does not', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.bridge.handle('run.workOffset.clear', () => ok({}))
    const notice = () => t.nav().querySelector<HTMLElement>('[data-work-offset]')
    expect(notice()).toBeNull()
    t.machine.push({
      state: 'Idle',
      workOffset: { g92: [5, 0, -3.2], toolLength: [0, 0, 1.5] },
    })
    await waitFor(() => expect(notice()).not.toBeNull())
    expect(notice()).toHaveTextContent('Leftover offset')
    expect(notice()).toHaveTextContent('G92: X 5.000 Z −3.200 mm')
    expect(notice()).toHaveTextContent('Tool length: Z 1.500 mm')
    await expectNoAxeViolations()
    await t.user.click(within(notice()!).getByRole('button', { name: 'Clear' }))
    expect(t.callsOf('run.workOffset.clear')).toHaveLength(1)
    const { workOffset: _gone, ...rest } = t.machine.status
    t.machine.status = rest
    t.machine.push({})
    await waitFor(() => expect(notice()).toBeNull())
  })

  it('at a tool change: going on waits for Clear in the dialog', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.bridge.handle('run.workOffset.clear', () => ok({}))
    t.machine.push({
      state: 'Idle',
      workOffset: { g92: [0, 0, 2] },
      ...t.machine.job('toolChange', { toolChange: { n: 2, name: 'Drill 6' } }),
    })
    const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
    expect(within(dialog).getByRole('button', { name: 'Z is already right' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Set Z zero here' })).toBeDisabled()
    await t.user.click(within(dialog).getByRole('button', { name: 'Clear' }))
    expect(t.callsOf('run.workOffset.clear')).toHaveLength(1)
  })

  it('gates only what depends on it', () => {
    const s: RunStatus = {
      ...closedStatus(),
      connection: { state: 'open', target: 'virtual', timeScale: 1 },
      state: 'Idle',
      homed: true,
      workOffset: { g92: [1, 0, 0] },
    }
    const why = 'Clear the leftover offset first.'
    const gates = runGates(s, { planChosen: true })
    expect(gates).toMatchObject({ workZero: why, start: why, jog: null, home: null })
    expect(shortReason(why)).toEqual({ label: 'Leftover offset', tone: 'warning' })
    expect(goToGate(s)).toBeNull()
    expect(spindleStartGate(s)).toBeNull()
    expect(stopGate({ ...s, state: 'Run' })).toBeNull()
  })
})
