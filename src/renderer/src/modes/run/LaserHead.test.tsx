// @module-tag heavy
// The laser head in Run's UI (DF234 LZ3): the head-change dialog asks its power check and no key
// confirms it, laser mode's and the pending restore's notices, the pre-flight's line. Against the
// fake bridge (run-mode.fixture.tsx). Doc: docs/modes/run-laser.md#testing
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations } from '../../test/render'
import { PRIMARY_KEY_ARM_MS } from '../../ui/Dialog/primary-key'
import { connectAndHome, machineGroup, ok, renderRun } from './run-mode.fixture'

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
    await t.user.click(within(second).getByRole('button', { name: 'Close (stay paused)' }))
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
})
