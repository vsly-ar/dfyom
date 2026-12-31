// Hardening DF989: a dialog the run waits in is minimized to a small panel that names the wait; the
// app stays usable, no key acts on the hidden dialog, and the panel goes with the wait.
// Doc: docs/modes/run.md#a-minimized-wait-df989
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { closedStatus } from '../../../../core/run/service'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, renderRun } from './run-mode.fixture'
import { PRIMARY_KEY_ARM_MS } from '../../ui/Dialog/primary-key'
import { runStoreOf } from './run-store'

vi.setConfig({ testTimeout: 30_000 })

type Run = Awaited<ReturnType<typeof renderRun>>

const DRILL = { toolChange: { n: 2, name: 'Drill 6' } }
const panel = () => screen.queryByRole('group', { name: 'Tool change 2' })

async function minimizedToolChange(opts: Parameters<typeof renderRun>[0] = {}): Promise<Run> {
  const t = await renderRun(opts)
  await connectAndHome(t)
  t.machine.push({ state: 'Idle', ...t.machine.job('toolChange', DRILL) })
  const dialog = await screen.findByRole('dialog', { name: 'Tool change 2' })
  expect(panel()).toBeNull()
  await t.user.click(within(dialog).getByRole('button', { name: 'Minimize' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  return t
}

describe('a minimized wait (DF989)', () => {
  it('names what the run waits for in every mode, and opens the dialog again', async () => {
    const t = await minimizedToolChange()
    expect(panel()).toHaveTextContent('Drill 6')
    await expectNoAxeViolations()
    // the run waits as before: nothing was sent
    expect(t.callsOf('run.job.continue')).toEqual([])
    expect(t.callsOf('job.abort')).toEqual([])
    act(() => t.shell.ui.getState().setMode('design'))
    expect(panel()).toBeVisible()
    await t.user.click(within(panel()!).getByRole('button', { name: 'Show instructions' }))
    expect(await screen.findByRole('dialog', { name: 'Tool change 2' })).toBeVisible()
    expect(t.shell.ui.getState().mode).toBe('run')
    expect(panel()).toBeNull()
    // Escape minimizes too
    await t.user.keyboard('{Escape}')
    await waitFor(() => expect(panel()).toBeVisible())
  })

  it('Probe Z at a spot of a piece that is not new: the key opens the question, never answers it (DF1692)', async () => {
    const t = await minimizedToolChange({ plate: '10' })
    const toolChange = { n: 2, name: 'Drill 6', surface: 'Facing 1 floor', level: -1, unsure: true }
    t.machine.push({ state: 'Idle', ...t.machine.job('toolChange', { toolChange }) })
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    await t.user.keyboard('{Alt>}p{/Alt}')
    const asks = await screen.findByRole('alertdialog', {
      name: 'Is the tool over Facing 1 floor?',
    })
    expect(asks).toHaveTextContent('Earlier cuts may be there.')
    t.machine.push({ pins: 'P' })
    t.machine.push({ pins: '' })
    const probe = within(asks).getByRole('button', { name: 'Probe' })
    await waitFor(() => expect(probe).toBeEnabled())
    await t.user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    fireEvent.keyDown(asks, { key: 'Enter', code: 'Enter', repeat: true })
    expect(asks).toBeInTheDocument()
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    await t.user.click(probe)
    expect(t.callsOf('run.machine.probeZ')).toEqual([{ plateThickness: 10, overSurface: true }])
  })

  it('no key continues the run or presses the hidden dialog’s buttons; Stop stops', async () => {
    const t = await minimizedToolChange({ plate: '10' })
    // Z is set for the tool: in the open dialog Enter would continue
    t.machine.push({ workZero: [0, 0, -3] })
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    await t.user.keyboard('{Enter}{Control>}{Enter}{/Control}')
    expect(t.callsOf('run.job.continue')).toEqual([])
    expect(t.callsOf('run.job.start')).toEqual([])
    // a touch made now is not the dialog's: Alt+P asks first, as without a dialog (DF980)
    t.machine.push({ pins: 'P' })
    t.machine.push({ pins: '' })
    await t.user.keyboard('{Alt>}p{/Alt}')
    const confirm = await screen.findByRole('alertdialog', { name: 'Probe Z?' })
    expect(t.callsOf('run.machine.probeZ')).toEqual([])
    await t.user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    // Home stays refused while the run waits; Go to opens, and its end leaves the wait minimized
    // (DF1199)
    const homes = t.callsOf('run.machine.home').length
    await t.user.keyboard('{Control>}{Shift>}h{/Shift}{/Control}')
    expect(t.callsOf('run.machine.home')).toHaveLength(homes)
    expect(screen.queryByRole('dialog')).toBeNull()
    await t.user.keyboard('g')
    const goTo = await screen.findByRole('dialog', { name: 'Go to' })
    await t.user.click(within(goTo).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(panel()).toBeVisible()
    // Jog opens its own window, the dialog stays minimized
    await t.user.keyboard('{Control>}j{/Control}')
    expect(await screen.findByRole('dialog', { name: 'Jog' })).toBeVisible()
    expect(panel()).toBeVisible()
    await t.user.keyboard('{Control>}j{/Control}')
    await t.user.click(
      within(screen.getByRole('group', { name: 'Machine' })).getByRole('button', { name: /^Stop/ }),
    )
    await waitFor(() => expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }]))
    t.machine.push({ state: 'Idle', ...t.machine.job('stopped') })
    await waitFor(() => expect(panel()).toBeNull())
  })

  it('goes when the wait ends elsewhere; the next wait opens its dialog', async () => {
    const t = await minimizedToolChange()
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    await waitFor(() => expect(panel()).toBeNull())
    t.machine.push({ state: 'Hold:0', ...t.machine.job('programPause', { pause: 1 }) })
    const pause = await screen.findByRole('dialog', { name: 'Program pause 1' })
    await t.user.click(within(pause).getByRole('button', { name: 'Minimize' }))
    expect(await screen.findByRole('group', { name: 'Program pause 1' })).toBeVisible()
    // a lost connection ends the wait here
    t.machine.push({ ...closedStatus(), ...t.machine.job('stopped') })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Program pause 1' })).toBeNull())
  })

  it('a setup change: named, its Start not pressed by a key, gone while something else runs', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const plan = t.plan()
    act(() => runStoreOf(t.bridge).getState().openSetupChange(plan.id, plan.setups[0]!.id))
    const dialog = await screen.findByRole('dialog', { name: /^Setup change: setup 1/ })
    await t.user.click(within(dialog).getByRole('button', { name: 'Minimize' }))
    const small = () => screen.queryByRole('group', { name: /^Setup change: setup 1/ })
    await waitFor(() => expect(small()).toBeVisible())
    await new Promise((r) => setTimeout(r, PRIMARY_KEY_ARM_MS))
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    await t.user.keyboard('{Enter}')
    expect(t.callsOf('run.job.start')).toEqual([])
    await t.user.click(within(small()!).getByRole('button', { name: 'Show instructions' }))
    expect(await screen.findByRole('dialog', { name: /^Setup change: setup 1/ })).toBeVisible()
    expect(small()).toBeNull()
  })
})
