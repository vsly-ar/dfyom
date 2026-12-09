// @module-tag heavy
// Work area (v0.5 RV7, hardening DF268) in the app against the fake bridge, `run.workArea.set` on
// the real dispatcher (the library machine): the Calibration tab opens it, no hand marking, the
// stored far mark's `$13n=` line with Apply…, the closed Details, the margin, Clear; axe. The
// library list answers late.
// Spec: docs/modes/run.md#work-area-rv7
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Machine } from '../../../../core/library/machine'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { machineWorkArea } from '../../../../core/run/work-area'
import type { CallReply } from '../../../../shared/preload-api'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'

const ok = (value: unknown = {}): CallReply => ({ ok: true, value, revision: 0 })
const envelope = {
  travel: [800, 600, 100] as [number, number, number],
  homingMask: 0,
  pullOff: 1,
  softLimits: true,
}

async function renderRun() {
  const s = await planSetup()
  await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  // the window reads the library machine late, as under load (hardening P15): the dialog must not
  // offer a write on the stale revision, and the test waits on state, not on that read
  const real = createFakeBridge()
  real.bind(s.d)
  bridge.handle('library.machine.list', async (a) => {
    await new Promise((r) => setTimeout(r, 200))
    return real.call('library.machine.list', a)
  })
  let status: RunStatus = closedStatus()
  const push = (patch: Partial<RunStatus>) => {
    status = { ...status, ...patch }
    act(() => bridge.emitRunStatus(status))
  }
  bridge.handle('run.status.get', () => ok(status))
  bridge.handle('run.connection.open', () => {
    queueMicrotask(() =>
      push({ connection: { state: 'open', target: 'virtual', timeScale: 1 }, state: 'Alarm' }),
    )
    return ok({})
  })
  bridge.handle('run.machine.home', () => {
    queueMicrotask(() =>
      push({
        state: 'Idle',
        homed: true,
        envelope,
        mpos: [-1, -1, -1],
        wpos: [0, 0, 0],
        workZero: [-1, -1, -1],
      }),
    )
    return ok({ jobId: 'home-1' })
  })
  bridge.handle('job.wait', () => ok({ state: 'finished', outcome: { ok: true, value: {} } }))
  bridge.handle('run.machine.jog', () => ok({}))
  const shell = createShell(bridge)
  shell.ui.getState().setMode('run')
  const r = renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  const nav = () => screen.getByRole('navigation', { name: 'Navigator' })
  const dock = () => screen.getByRole('region', { name: 'Dock' })
  await within(nav()).findByRole('button', { name: 'Connect' })
  await r.user.click(within(nav()).getByRole('radio', { name: 'Simulation' }))
  await r.user.click(within(nav()).getByRole('button', { name: 'Connect' }))
  await screen.findByRole('group', { name: 'Machine' })
  const library = () => {
    const found = s.library.lookup('machine', s.machineId)
    const v = found.state === 'found' ? found.item.values : undefined
    return v instanceof Machine ? machineWorkArea(v) : undefined
  }
  /** Stores far marks on the library machine (as a saved calibration would). */
  const setMarks = async (marks: Record<string, { min?: number; max?: number }>) => {
    const found = s.library.lookup('machine', s.machineId)
    const revision = found.state === 'found' ? found.item.revision : 0
    const w = await real.call('run.workArea.set', { machineId: s.machineId, revision, marks })
    expect(w.ok).toBe(true)
  }
  return { ...r, nav, dock, push, library, setMarks }
}

const dialog = () => screen.getByRole('dialog', { name: 'Work area' })

describe('Work area (v0.5 RV7, DF268)', () => {
  it('keeps the stored marks: the $13n line, the margin, Details, Clear; no hand marking', async () => {
    const t = await renderRun()
    // a far mark stored before (a calibration saved it): 780 mm from the switch at 0
    await t.setMarks({ x: { min: -780 } })
    // DF215: in the navigator's Calibration tab (Radix selects on mousedown; jsdom's panel
    // group prevents the pointerdown, so no user-event click)
    fireEvent.mouseDown(within(t.dock()).getByRole('tab', { name: 'Calibration' }), { button: 0 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Work area…' }))
    // not homed yet: Calibrate waits, with the reason
    const start = () => within(dialog()).getByRole('button', { name: 'Calibrate…' })
    expect(start()).toBeDisabled()
    expect(await within(dialog()).findByText(/marks are machine coordinates/)).toBeInTheDocument()
    // DF268: no jog pad, no Mark buttons
    expect(within(dialog()).queryByRole('button', { name: /^Mark / })).toBeNull()
    expect(within(dialog()).queryByText(/mark the ends by hand/i)).toBeNull()
    t.push({ state: 'Idle', homed: true, envelope, mpos: [-1, -1, -1] })
    await waitFor(() => expect(start()).toBeEnabled())
    // 780 mm against $130 = 800: the line to copy, Apply… (DF266)
    const line = await within(dialog()).findByRole('button', { name: 'Copy $130=780.000' })
    expect(line).toBeInTheDocument()
    expect(within(dialog()).getByRole('button', { name: 'Apply…' })).toBeEnabled()
    // Details: closed, then the table with the far mark and the area (marks less the 2 mm margin)
    expect(within(dialog()).queryByRole('table', { name: 'Work area per axis' })).toBeNull()
    await t.user.click(within(dialog()).getByRole('button', { name: 'Details' }))
    const table = within(dialog()).getByRole('table', { name: 'Work area per axis' })
    expect(within(table).getByText('-780.000 mm', { selector: '[data-mark="x-min"]' }))
    expect(within(table).getByText(/-778.000 … 0.000 mm/, { selector: '[data-area="x"]' }))
    await expectNoAxeViolations()
    // the margin is saved with the machine
    const margin = within(dialog()).getByRole('textbox', { name: /Margin/ })
    await t.user.clear(margin)
    await t.user.type(margin, '3{Enter}')
    await waitFor(() => expect(t.library()?.margin).toBe(3))
    // Clear: back to the travel (enabled once the window has read the machine's new revision)
    const clear = within(dialog()).getByRole('button', { name: 'Clear work area' })
    await waitFor(() => expect(clear).toBeEnabled())
    await t.user.click(clear)
    await waitFor(() => expect(t.library()).toBeUndefined())
    await waitFor(() =>
      expect(within(dialog()).queryByRole('button', { name: /Copy \$13/ })).toBeNull(),
    )
    // X homing to − ($23 bit 0): the far side is X max
    t.push({ envelope: { ...envelope, homingMask: 1 } })
    await waitFor(() =>
      expect(within(dialog()).getByText('—', { selector: '[data-mark="x-max"]' })).toBeVisible(),
    )
  })
})
