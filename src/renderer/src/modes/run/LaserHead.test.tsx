// @module-tag heavy
// The laser head in Run's UI (DF234 LZ3): the head-change dialog asks its power check and no key
// confirms it, laser mode's and the pending restore's notices, the pre-flight's line. Against the
// fake bridge (run-mode.fixture.tsx). Doc: docs/modes/run-laser.md#testing
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '../../../../shared/errors/app-error'
import { expectNoAxeViolations } from '../../test/render'
import { PRIMARY_KEY_ARM_MS } from '../../ui/Dialog/primary-key'
import { aimStepMm } from './machine-state'
import { connectAndHome, machineGroup, ok, renderRun } from './run-mode.fixture'
import { runStoreOf } from './run-store'

const LASER = { name: 'IR 2 W', powerCheck: true }
const LINES = ['$32=1', '$30=1000', '$31=0']
const change = (over: object = {}) => ({
  headChange: {
    n: 1,
    to: 'laser' as const,
    name: 'IR 2 W',
    line: 12,
    stage: 'confirm' as const,
    powerCheck: true,
    settings: LINES,
    ...over,
  },
})

async function connected() {
  const t = await renderRun()
  await connectAndHome(t)
  t.bridge.handle('run.job.headChange', () => ok({}))
  t.machine.push({ laser: LASER, state: 'Idle' })
  return t
}

describe('the head-change dialog', () => {
  it('asks the power check at each change; Enter never confirms; Close keeps it waiting', async () => {
    const t = await connected()
    t.machine.push(t.machine.job('headChange', change()))
    const dialog = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    expect(machineGroup()).toHaveTextContent('Head change')
    expect(dialog).toHaveTextContent(LINES.join(' · '))
    const go = within(dialog).getByRole('button', { name: 'Switch to laser' })
    expect(go).toBeDisabled()
    const tick = within(dialog).getByRole('checkbox', { name: 'Spindle power off' })
    await expectNoAxeViolations(dialog)
    await t.user.click(tick)
    expect(go).toBeEnabled()
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    dialog.focus()
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.job.headChange')).toEqual([])
    await t.user.click(go)
    await waitFor(() =>
      expect(t.callsOf('run.job.headChange')).toEqual([
        { jobId: 'run-1', n: 1, line: 1, powerOff: true },
      ]),
    )
    // the way back: another check, not ticked by the first
    const back = change({
      n: 2,
      to: 'spindle',
      name: undefined,
      stage: 'power',
      settings: ['$32=0'],
    })
    t.machine.push(t.machine.job('headChange', back))
    const second = await screen.findByRole('dialog', { name: 'Head change 2: spindle' })
    expect(within(second).getByRole('checkbox', { name: 'Laser power off' })).not.toBeChecked()
    expect(within(second).getByRole('button', { name: 'Continue with spindle' })).toBeDisabled()
    await t.user.click(within(second).getByRole('button', { name: 'Minimize' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Show instructions' }))
    expect(await screen.findByRole('dialog', { name: 'Head change 2: spindle' })).toBeVisible()
  })

  it('a signal measured as separate: no check; while it switches nothing can be pressed', async () => {
    const t = await connected()
    t.machine.push(t.machine.job('headChange', change({ powerCheck: false })))
    const dialog = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Switch to laser' })).toBeEnabled()
    t.machine.push(t.machine.job('headChange', change({ powerCheck: false, stage: 'switching' })))
    expect(within(dialog).getByRole('button', { name: 'Switching…' })).toBeDisabled()
  })
})

describe('the zero at a head change (DF1226)', () => {
  it('a leftover offset: its Clear is in the dialog, and the head waits for it', async () => {
    const t = await connected()
    t.bridge.handle('run.workOffset.clear', () => ok({}))
    const steps = { frame: true, focus: true, testFire: true }
    for (const [over, button] of [
      [{ powerCheck: false }, 'Switch to laser'],
      [{ stage: 'laser', steps }, 'Start laser'],
    ] as const) {
      t.machine.push({
        ...t.machine.job('headChange', change(over)),
        workOffset: { g92: [0, 0, -3.2] },
      })
      const dialog = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
      expect(await within(dialog).findByRole('button', { name: button })).toBeDisabled()
      expect(dialog).toHaveTextContent('G92: Z −3.200 mm')
      await t.user.click(within(dialog).getByRole('button', { name: 'Clear' }))
      const { workOffset: _, ...cleared } = t.machine.status
      t.machine.status = cleared
      t.machine.push({})
      await waitFor(() =>
        expect(within(dialog).getByRole('button', { name: button })).toBeEnabled(),
      )
    }
    expect(t.callsOf('run.workOffset.clear')).toHaveLength(2)
  })

  it('a changed zero: the refusal says so', async () => {
    const t = await connected()
    t.bridge.handle('run.job.headChange', () => ({
      ok: false,
      error: new AppError('run.state', 'the work zero changed during the run', {
        issues: [{ path: [], rule: 'workZeroChanged', message: 'put the zero back' }],
      }).toJSON(),
      retryable: true,
    }))
    t.machine.push(t.machine.job('headChange', change({ powerCheck: false })))
    const dialog = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    await t.user.click(within(dialog).getByRole('button', { name: 'Switch to laser' }))
    expect(await within(dialog).findByText('Work zero changed')).toBeVisible()
    expect(dialog).toHaveTextContent('Put it back, or stop the run and start it again.')
  })
})

describe('the connection’s notices', () => {
  it('laser mode: Switch to spindle mode shows its lines and writes after the confirmation', async () => {
    const t = await connected()
    const changes = [
      { n: 30, value: 24000 },
      { n: 32, value: 0 },
    ]
    t.bridge.handle('run.settings.check', () => ok({ spindleMode: changes }))
    t.bridge.handle('run.settings.write', () => ok({ results: [] }))
    t.machine.push({ laserMode: true })
    const nav = within(t.nav())
    await t.user.click(await nav.findByRole('button', { name: 'Keep' }))
    expect(nav.queryByRole('button', { name: 'Keep' })).toBeNull()
    expect(nav.getByText('Laser mode on ($32=1)')).toBeVisible()
    await t.user.click(nav.getByRole('button', { name: 'Switch to spindle mode' }))
    const ask = await screen.findByRole('alertdialog', { name: 'Switch to spindle mode?' })
    expect(ask).toHaveTextContent('$30=24000 · $32=0')
    expect(t.callsOf('run.settings.write')).toEqual([])
    await t.user.click(within(ask).getByRole('button', { name: 'Switch to spindle mode' }))
    await waitFor(() => expect(t.callsOf('run.settings.write')).toEqual([{ changes }]))
    const { laserMode: _, ...spindle } = t.machine.status
    t.machine.status = spindle
    t.machine.push({})
    expect(nav.queryByText('Laser mode on ($32=1)')).toBeNull()
  })

  it('settings a laser run left: Restore, or Keep', async () => {
    const t = await connected()
    t.bridge.handle('run.head.restore', () => ok({}))
    t.machine.push({
      pendingHeadRestore: { lines: ['$32=0', '$30=24000'], at: '2026-12-14T10:00:00Z' },
    })
    const alert = await within(t.nav()).findByRole('alert')
    expect(alert).toHaveTextContent('Spindle settings not restored')
    expect(alert).toHaveTextContent('$32=0 · $30=24000')
    await t.user.click(within(alert).getByRole('button', { name: 'Restore' }))
    await t.user.click(within(alert).getByRole('button', { name: 'Keep' }))
    expect(t.callsOf('run.head.restore')).toEqual([{ keep: false }, { keep: true }])
    await expectNoAxeViolations(t.container)
  })
})

describe('the pre-flight', () => {
  it('reminds of the laser’s supply, unless its signal is measured as separate', async () => {
    const t = await connected()
    t.machine.push({ workZero: [1, 1, 1] })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Laser power off')
    t.machine.push({ laser: { ...LASER, powerCheck: false } })
    expect(dialog).not.toHaveTextContent('Laser power off')
    // laser mode refuses the start on the simulation too (DF770)
    t.machine.push({ laserMode: true })
    expect(dialog).toHaveTextContent('The controller is in laser mode (see Connection).')
  })

  /** The pre-flight of a program with laser marks. */
  const withLaser = async (air: boolean) => {
    const t = await connected()
    t.bridge.handle('run.job.check', () =>
      ok({ findings: [], laser: { name: 'IR 2 W', wavelength: 1064, air } }),
    )
    t.machine.push({ workZero: [1, 1, 1] })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const open = async () => {
      await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
      const dialog = await screen.findByRole('dialog')
      const list = await within(dialog).findByRole('group', { name: 'Laser safety' })
      const start = within(dialog).getByRole('button', { name: 'Start simulation' })
      return { dialog, list, start, ticks: within(list).getAllByRole('checkbox') }
    }
    return { t, open }
  }

  it('Start waits for the laser safety list, asked at every opening', async () => {
    const { t, open } = await withLaser(false)
    const first = await open()
    // no air output on the machine: not asked for
    expect(first.ticks).toHaveLength(2)
    expect(first.list).toHaveTextContent('Goggles for 1064 nm on')
    expect(first.list).not.toHaveTextContent('Air assist')
    expect(first.start).toBeDisabled()
    expect(first.dialog).toHaveTextContent('Tick the laser safety list')
    await t.user.click(first.ticks[0]!)
    expect(first.start).toBeDisabled()
    await t.user.click(first.ticks[1]!)
    await waitFor(() => expect(first.start).toBeEnabled())
    await expectNoAxeViolations(first.dialog)
    await t.user.keyboard('{Escape}')
    const again = await open()
    for (const c of again.ticks) expect(c).not.toBeChecked()
    expect(again.start).toBeDisabled()
    for (const c of again.ticks) await t.user.click(c)
    await waitFor(() => expect(again.start).toBeEnabled())
    expect(t.callsOf('run.job.start')).toEqual([])
    await t.user.click(again.start)
    await waitFor(() => expect(t.callsOf('run.job.start')).toMatchObject([{ laserSafety: true }]))
  })

  it('says that X0 Y0 is the beam’s, and that the offset changed since (DF1230)', async () => {
    const { t, open } = await withLaser(false)
    const offset = (x: number) => t.machine.push({ laser: { ...LASER, offset: [x, 2] } })
    offset(-45)
    const { dialog } = await open()
    const row = () => dialog.querySelector('[data-beam-zero-check]')
    expect(row()).toBeNull()
    act(() => runStoreOf(t.bridge).setState({ beamZero: { g54: [1, 1], offset: [-45, 2] } }))
    expect(row()).toHaveTextContent('At the beam')
    expect(row()).not.toHaveTextContent('Offset changed')
    await expectNoAxeViolations(dialog)
    offset(-44)
    expect(row()).toHaveTextContent('Offset changed')
    offset(-45)
    // zeroed anew by hand
    t.machine.push({ workZero: [2, 1, 1] })
    expect(row()).toBeNull()
  })

  it('with an air output its line is asked too', async () => {
    const { open } = await withLaser(true)
    const { list, ticks } = await open()
    expect(ticks).toHaveLength(3)
    expect(list).toHaveTextContent('Air assist and extraction on')
  })
})

describe('before Start laser', () => {
  const STEPS = { frame: true, focus: true, testFire: true }
  const atLaser = async (steps: object = {}) => {
    const t = await connected()
    t.bridge.handle('run.job.laser', () => ok({}))
    const push = (s: object, over: object = {}) =>
      t.machine.push({
        ...t.machine.job('headChange', change({ stage: 'laser', steps: { ...STEPS, ...s } })),
        laserMode: true,
        state: 'Idle',
        ...over,
      })
    push(steps)
    const dialog = await screen.findByRole('dialog', { name: 'Head change 1: laser IR 2 W' })
    const button = (name: string) => within(dialog).getByRole('button', { name })
    return { t, push, dialog, button }
  }

  it('each step and the start are clicks; Enter starts nothing; LASER in the status bar', async () => {
    const { t, push, dialog, button } = await atLaser()
    expect(document.querySelector('[data-laser-badge]')).toHaveTextContent('LASER')
    await expectNoAxeViolations(dialog)
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    dialog.focus()
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.job.laser')).toEqual([])
    for (const name of ['Frame', 'Focus check', 'Focus here', 'Test fire', 'Start laser']) {
      await waitFor(() => expect(button(name)).toBeEnabled())
      await t.user.click(button(name))
    }
    await waitFor(() => expect(t.callsOf('run.job.laser')).toHaveLength(5))
    expect(t.callsOf('run.job.laser').map((c) => (c as { step: string }).step)).toEqual([
      'frame',
      'focus',
      'focusHere',
      'testFire',
      'start',
    ])
    push({ focusShift: -0.5 })
    expect(dialog).toHaveTextContent('Focus moved −0.500 mm')
  })

  it('a moving step can only be stopped; a test fire stops the run with Esc', async () => {
    const { t, push, button } = await atLaser()
    push({ running: 'frame' }, { state: 'Jog' })
    expect(button('Start laser')).toBeDisabled()
    expect(button('Test fire')).toBeDisabled()
    await t.user.click(button('Stop move'))
    expect(t.callsOf('run.machine.jogCancel')).toHaveLength(1)
    expect(t.callsOf('job.abort')).toEqual([])
    push({ running: 'testFire' }, { state: 'Run' })
    expect(button('Firing…')).toBeDisabled()
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(t.callsOf('job.abort')).toHaveLength(1))
  })

  it('a step the program says too little for is not offered', async () => {
    const { button } = await atLaser({ focus: false })
    expect(button('Focus check')).toBeDisabled()
    expect(button('Focus here')).toBeDisabled()
    expect(button('Frame')).toBeEnabled()
  })
  it('the jog step starts at 1 mm at most and is not the Jog panel’s', async () => {
    const t = await atLaser()
    const { dialog, push } = t
    const step = (name: string, where: HTMLElement) => within(where).getByRole('radio', { name })
    // the Jog panel's default is 10 mm
    expect(step('1 mm', dialog)).toBeChecked()
    t.t.bridge.handle('run.machine.jog', () => ok({}))
    const jogged = () => t.t.callsOf('run.machine.jog').at(-1)
    await t.t.user.click(within(dialog).getByRole('button', { name: 'Jog X+' }))
    await waitFor(() => expect(jogged()).toMatchObject({ by: [1, 0, 0] }))
    await t.t.user.click(step('0.1 mm', dialog))
    expect(step('0.1 mm', dialog)).toBeChecked()
    // while a step runs it stays; after the wait the panel has its own again
    push({ running: 'frame' })
    push({})
    expect(step('0.1 mm', dialog)).toBeChecked()
    t.t.machine.push(t.t.machine.job('streaming'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(step('10 mm', t.t.nav())).toBeChecked()
    expect(t.t.bridge.settingsPatches).toEqual([])
  })

  it('the planned stickout, when the program says it', async () => {
    const { push, dialog } = await atLaser()
    expect(dialog).not.toHaveTextContent('Stickout')
    push({ planned: { stickout: 30, tool: 'Flat 6' } })
    expect(dialog).toHaveTextContent('Stickout 30 mm · exact, Flat 6')
    await expectNoAxeViolations(dialog)
  })
})

describe('aimStepMm', () => {
  it('keeps a small step, else the largest preset of 1 mm at most', () => {
    expect([0.1, 0.4, 1, 5, 100].map((v) => aimStepMm(v, 'mm'))).toEqual([0.1, 0.4, 1, 1, 1])
    expect(aimStepMm(2.54, 'inch')).toBeCloseTo(0.254, 9)
  })
})
