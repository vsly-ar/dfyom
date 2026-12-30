// @module-tag heavy
// Work area calibration (hardening DF221) in the Work area dialog against the fake bridge,
// `run.workArea.set` on the real dispatcher (the library machine): the axes (Z unticked), the
// pre-flight confirm, the progress from the run status, the result (travel, lost steps), Save to
// the library machine, the `$130` line with Apply… (DF266: controller and library), the Z
// preconditions and the closed Details (DF268), the restored-settings notice; axe.
// Spec: docs/modes/run.md#work-area-calibration-df221
import { act, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Machine } from '../../../../core/library/machine'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { machineWorkArea, seekAxisResult } from '../../../../core/run/work-area'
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

async function renderRun(outcome: () => unknown) {
  const s = await planSetup()
  await s.create({ machineLibraryItemId: s.machineId })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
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
  const calls: { axes?: unknown; stop: number } = { stop: 0 }
  let finish: (() => void) | undefined
  bridge.handle('run.workArea.calibrate', (a) => {
    calls.axes = (a as { axes: unknown }).axes
    queueMicrotask(() => push({ calibration: { step: 'far', axis: 'x' } }))
    return ok({ jobId: 'cal-1' })
  })
  bridge.handle('run.workArea.calibrateStop', () => {
    calls.stop++
    finish?.()
    return ok({})
  })
  bridge.handle(
    'job.wait',
    () =>
      new Promise<CallReply>((resolve) => {
        finish = () => {
          const { calibration: _c, ...rest } = status
          status = rest as RunStatus
          act(() => bridge.emitRunStatus(status))
          resolve(ok({ state: 'finished', outcome: outcome() }))
        }
      }),
  )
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
  const travelX = () => {
    const found = s.library.lookup('machine', s.machineId)
    const v = found.state === 'found' ? found.item.values : undefined
    return v instanceof Machine ? v.travel.x.canonical : undefined
  }
  const replace = (next: RunStatus) => {
    status = next
    act(() => bridge.emitRunStatus(status))
  }
  return {
    ...r,
    nav,
    dock,
    push,
    replace,
    status: () => status,
    bridge,
    library,
    travelX,
    calls,
    finish: () => finish?.(),
  }
}

const dialog = () => screen.getByRole('dialog', { name: 'Work area' })

describe('Work area calibration (DF221)', () => {
  it('confirms, shows the progress and the result, saves the far marks, offers $130', async () => {
    const t = await renderRun(() => ({
      ok: true,
      value: {
        axes: [seekAxisResult('x', 3, -780.3, 3.05), seekAxisResult('y', 3, -590, 3.9)],
        positionUnverified: true,
      },
    }))
    // DF215: the button is in the Calibration tab (Radix tabs select on mouse down)
    fireEvent.mouseDown(within(t.dock()).getByRole('tab', { name: 'Calibration' }), { button: 0 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Work area…' }))
    const start = () => within(dialog()).getByRole('button', { name: 'Calibrate…' })
    // not homed: waits
    expect(start()).toBeDisabled()
    t.push({ state: 'Idle', homed: true, envelope, mpos: [-1, -1, -1] })
    await waitFor(() => expect(start()).toBeEnabled())
    // X and Y ticked, Z not
    const axes = within(dialog()).getByRole('group', { name: 'Axes to calibrate' })
    expect(within(axes).getByRole('checkbox', { name: 'X' })).toBeChecked()
    expect(within(axes).getByRole('checkbox', { name: 'Y' })).toBeChecked()
    const z = within(axes).getByRole('checkbox', { name: 'Z' })
    expect(z).not.toBeChecked()
    // DF268: Z only with the tool out and nothing below the spindle
    expect(within(dialog()).queryByRole('checkbox', { name: 'Tool removed' })).toBeNull()
    await t.user.click(z)
    expect(start()).toBeDisabled()
    await t.user.click(within(dialog()).getByRole('checkbox', { name: 'Tool removed' }))
    expect(start()).toBeDisabled()
    await t.user.click(within(dialog()).getByRole('checkbox', { name: 'Clear below the spindle' }))
    expect(start()).toBeEnabled()
    await expectNoAxeViolations()
    await t.user.click(z)
    expect(within(dialog()).queryByRole('checkbox', { name: 'Tool removed' })).toBeNull()
    // DF268: no hand marking
    expect(within(dialog()).queryByRole('button', { name: /^Mark / })).toBeNull()
    // the pre-flight, every time
    await t.user.click(start())
    const confirm = await screen.findByRole('alertdialog', { name: 'Calibrate the work area?' })
    expect(within(confirm).getByText(/\$20=0, \$21=0/)).toBeVisible()
    expect(
      within(confirm).getByText(/moves X and Y from end to end: out to the far stop switch/),
    ).toBeVisible()
    await t.user.click(within(confirm).getByRole('button', { name: 'Calibrate' }))
    await waitFor(() => expect(t.calls.axes).toEqual(['x', 'y']))
    expect(await within(dialog()).findByText('X: seeking the far switch…')).toBeVisible()
    await t.user.click(within(dialog()).getByRole('button', { name: 'Stop calibration' }))
    // the result
    const lines = await within(dialog()).findByRole('list', { name: 'Calibration result' })
    expect(within(lines).getByText('X 783.300 mm')).toBeVisible()
    expect(within(lines).getByText('Y 593.000 mm')).toBeVisible()
    expect(within(dialog()).getByText(/Y came back 0.900 mm off its home switch/)).toBeVisible()
    expect(within(dialog()).getByText(/position is unverified/)).toBeVisible()
    // the bound −778.3 is 778.3 from the switch at 0 against $130 = 800
    expect(within(dialog()).getByRole('button', { name: 'Copy $130=778.300' })).toBeVisible()
    await expectNoAxeViolations()
    // save: X's far mark only (Y lost steps)
    await t.user.click(
      within(dialog()).getByRole('button', { name: 'Save to the machine in the library' }),
    )
    await waitFor(() => expect(t.library()).toEqual({ marks: { x: { min: -780.3 } }, margin: 2 }))
    // DF268: the per-axis table is closed under Details
    expect(within(dialog()).queryByRole('table', { name: 'Work area per axis' })).toBeNull()
    await t.user.click(within(dialog()).getByRole('button', { name: 'Details' }))
    const details = within(dialog()).getByRole('table', { name: 'Work area per axis' })
    expect(
      within(details).getByRole('columnheader', { name: 'Between the switches' }),
    ).toBeVisible()
    expect(within(details).getByText('$130 800.000 mm')).toBeVisible()
    await expectNoAxeViolations()
  })

  it('Apply… writes $130 to the controller, then the read-back to the library machine (DF266)', async () => {
    const t = await renderRun(() => ({
      ok: true,
      value: { axes: [seekAxisResult('x', 3, -780.3, 3.02)], positionUnverified: false },
    }))
    const writes: unknown[] = []
    t.bridge.handle('run.settings.write', (a) => {
      writes.push(a)
      return ok({ results: [{ n: 130, from: 800, to: 778.3, status: 'written', readBack: 778.3 }] })
    })
    fireEvent.mouseDown(within(t.dock()).getByRole('tab', { name: 'Calibration' }), { button: 0 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Work area…' }))
    t.push({ state: 'Idle', homed: true, envelope, mpos: [-1, -1, -1] })
    const start = () => within(dialog()).getByRole('button', { name: 'Calibrate…' })
    await waitFor(() => expect(start()).toBeEnabled())
    await t.user.click(within(dialog()).getByRole('checkbox', { name: 'Y' }))
    await t.user.click(start())
    const confirm = await screen.findByRole('alertdialog', { name: 'Calibrate the work area?' })
    await t.user.click(within(confirm).getByRole('button', { name: 'Calibrate' }))
    await t.user.click(await within(dialog()).findByRole('button', { name: 'Stop calibration' }))
    await t.user.click(await within(dialog()).findByRole('button', { name: 'Apply…' }))
    const apply = await screen.findByRole('alertdialog', { name: 'Apply the travel?' })
    expect(within(apply).getByText('$130 X 800.000 → 778.300 mm')).toBeVisible()
    expect(within(apply).getByRole('checkbox', { name: 'Library machine' })).toBeChecked()
    expect(within(apply).getByRole('checkbox', { name: 'Controller' })).toBeChecked()
    await expectNoAxeViolations()
    // DF1510: the library machine may differ only when it does not get the travel too
    const travel = () => within(apply).getByText(/^Soft limits and the settings check/).textContent
    expect(travel()).not.toContain('may then differ')
    await t.user.click(within(apply).getByRole('checkbox', { name: 'Library machine' }))
    expect(travel()).toContain('the library machine may then differ')
    await t.user.click(within(apply).getByRole('checkbox', { name: 'Library machine' }))
    await t.user.click(within(apply).getByRole('button', { name: 'Apply' }))
    await waitFor(() =>
      expect(writes).toEqual([{ changes: [{ n: 130, value: 778.3 }], reason: 'edit' }]),
    )
    await waitFor(() => expect(t.travelX()).toBeCloseTo(778.3, 3))
    expect(
      await within(dialog()).findByText('Controller: 1 written · Library machine updated'),
    ).toBeVisible()
  })

  it('Apply… with the machine busy: the library machine only (DF266)', async () => {
    const t = await renderRun(() => ({
      ok: true,
      value: { axes: [seekAxisResult('x', 3, -780.3, 3.02)], positionUnverified: false },
    }))
    const writes: unknown[] = []
    t.bridge.handle('run.settings.write', (a) => {
      writes.push(a)
      return ok({ results: [] })
    })
    fireEvent.mouseDown(within(t.dock()).getByRole('tab', { name: 'Calibration' }), { button: 0 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Work area…' }))
    t.push({ state: 'Idle', homed: true, envelope, mpos: [-1, -1, -1] })
    const start = () => within(dialog()).getByRole('button', { name: 'Calibrate…' })
    await waitFor(() => expect(start()).toBeEnabled())
    await t.user.click(within(dialog()).getByRole('checkbox', { name: 'Y' }))
    await t.user.click(start())
    const confirm = await screen.findByRole('alertdialog', { name: 'Calibrate the work area?' })
    await t.user.click(within(confirm).getByRole('button', { name: 'Calibrate' }))
    await t.user.click(await within(dialog()).findByRole('button', { name: 'Stop calibration' }))
    await within(dialog()).findByRole('button', { name: 'Apply…' })
    t.push({ state: 'Jog' })
    await t.user.click(within(dialog()).getByRole('button', { name: 'Apply…' }))
    const apply = await screen.findByRole('alertdialog', { name: 'Apply the travel?' })
    const controller = within(apply).getByRole('checkbox', { name: /Controller \(Machine busy\)/ })
    expect(controller).toBeDisabled()
    expect(controller).not.toBeChecked()
    await t.user.click(within(apply).getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(t.travelX()).toBeCloseTo(778.3, 3))
    expect(writes).toEqual([])
  })

  it('a stop: settings back; a lost connection: written back at the next connect', async () => {
    const t = await renderRun(() => ({
      ok: false,
      error: {
        code: 'op.aborted',
        message: 'the calibration was stopped',
        issues: [],
        frames: [{ where: 'runWorkAreaSeek', data: { restored: true } }],
      },
    }))
    // DF215: the button is in the Calibration tab (Radix tabs select on mouse down)
    fireEvent.mouseDown(within(t.dock()).getByRole('tab', { name: 'Calibration' }), { button: 0 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Work area…' }))
    t.push({ state: 'Idle', homed: true, envelope, mpos: [-1, -1, -1] })
    const start = () => within(dialog()).getByRole('button', { name: 'Calibrate…' })
    await waitFor(() => expect(start()).toBeEnabled())
    await t.user.click(within(dialog()).getByRole('checkbox', { name: 'Y' }))
    await t.user.click(start())
    const confirm = await screen.findByRole('alertdialog', { name: 'Calibrate the work area?' })
    expect(within(confirm).getByText(/moves X from end to end/)).toBeVisible()
    await t.user.click(within(confirm).getByRole('button', { name: 'Calibrate' }))
    await waitFor(() => expect(t.calls.axes).toEqual(['x']))
    await t.user.click(await within(dialog()).findByRole('button', { name: 'Stop calibration' }))
    expect(t.calls.stop).toBe(1)
    expect(await within(dialog()).findByText(/Calibration stopped/)).toBeVisible()
    // the next connection wrote the settings back (main's pending restore)
    t.push({ settingsRestored: ['$20=1', '$21=1'] })
    expect(
      await within(dialog()).findByText(/Restored \$20=1 \$21=1: an interrupted work area/),
    ).toBeVisible()
  })

  it('an alarm ends it: the error, and that the settings are back (DF239)', async () => {
    const t = await renderRun(() => ({
      ok: false,
      error: {
        code: 'machine.alarm',
        message: 'alarm 1 during the calibration: Hard limit triggered.',
        issues: [],
        frames: [{ where: 'runWorkAreaSeek', data: { restored: true } }],
      },
    }))
    fireEvent.mouseDown(within(t.dock()).getByRole('tab', { name: 'Calibration' }), { button: 0 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Work area…' }))
    t.push({ state: 'Idle', homed: true, envelope, mpos: [-1, -1, -1] })
    const start = () => within(dialog()).getByRole('button', { name: 'Calibrate…' })
    await waitFor(() => expect(start()).toBeEnabled())
    await t.user.click(start())
    const confirm = await screen.findByRole('alertdialog', { name: 'Calibrate the work area?' })
    await t.user.click(within(confirm).getByRole('button', { name: 'Calibrate' }))
    await t.user.click(await within(dialog()).findByRole('button', { name: 'Stop calibration' }))
    expect(
      await within(dialog()).findByText('Hard and soft limits are back as before.'),
    ).toBeVisible()
  })

  it('a pending restore not written back by itself is offered and written on a click (DF237)', async () => {
    const t = await renderRun(() => ({ ok: true, value: { axes: [], positionUnverified: false } }))
    const writes: unknown[] = []
    t.bridge.handle('run.workArea.restoreSettings', (a) => {
      writes.push(a)
      const { pendingRestore: _p, ...rest } = t.status()
      queueMicrotask(() => t.replace({ ...rest, settingsRestored: ['$21=1'] } as RunStatus))
      return ok({ lines: ['$21=1'] })
    })
    fireEvent.mouseDown(within(t.dock()).getByRole('tab', { name: 'Calibration' }), { button: 0 })
    await t.user.click(within(t.dock()).getByRole('button', { name: 'Work area…' }))
    t.push({
      state: 'Idle',
      homed: true,
      envelope,
      mpos: [-1, -1, -1],
      pendingRestore: {
        settings: { '21': 1 },
        lines: ['$21=1'],
        at: '2026-12-06T19:12:01.828Z',
      },
    })
    expect(
      await within(dialog()).findByText(
        /Not written back: \$21=1 \(a work area calibration interrupted on 2026-12-06/,
      ),
    ).toBeVisible()
    await t.user.click(within(dialog()).getByRole('button', { name: 'Write $21=1' }))
    expect(writes).toEqual([{}])
    expect(
      await within(dialog()).findByText(/Restored \$21=1: an interrupted work area/),
    ).toBeVisible()
    expect(within(dialog()).queryByRole('button', { name: 'Write $21=1' })).toBeNull()
    await expectNoAxeViolations(dialog())
  })
})
