// Hardening DF1674 RS1: Run's Connection row: folded with an "OK" chip once a machine is connected,
// open again when the connection goes, Reset (immediate) in the row whatever is folded, and in the
// main toolbar while the navigator is closed; the tool-change window's large tool name.
// Doc: docs/modes/run-layout.md#connection-row-df1674
import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ShellProvider } from '../../shell/ShellContext'
import { cssRule } from '../../test/css'
import { renderUi } from '../../test/render'
import { MachineToolbar } from './MachineToolbar'
import { connectAndHome, renderRun } from './run-mode.fixture'

type T = Awaited<ReturnType<typeof renderRun>>
const OPEN = {
  state: 'open',
  target: 'serial',
  timeScale: 1,
  port: { path: '/dev/ttyTEST', baud: 115200 },
} as const
const RESET = { name: 'Reset (immediate)' }
const fold = (t: T) => within(t.nav()).queryByRole('button', { name: 'Connection' })
const body = (t: T) => within(t.nav()).queryByRole('region', { name: 'Connection' })

describe('Run: the Connection row (DF1674)', () => {
  it('folds once a machine is connected, opens to disconnect and when the connection is lost', async () => {
    const t = await renderRun()
    // nothing to fold before: the port picker shows
    expect(fold(t)).toBeNull()
    expect(body(t)).toBeVisible()
    expect(screen.queryByRole('button', RESET)).toBeNull()

    t.machine.push({ connection: OPEN, state: 'Idle', homed: true })
    expect(fold(t)).toHaveAttribute('aria-expanded', 'false')
    expect(body(t)).toBeNull()
    expect(within(t.nav()).queryByRole('button', { name: 'Disconnect' })).toBeNull()
    expect(within(t.nav()).getByText('OK')).toBeVisible()

    await t.user.click(fold(t)!)
    expect(within(t.nav()).getByRole('button', { name: 'Disconnect' })).toBeEnabled()

    // lost: open, and folded anew on the next connect
    t.machine.push({ connection: { state: 'closed', target: 'serial', timeScale: 1 } })
    expect(fold(t)).toBeNull()
    expect(body(t)).toBeVisible()
    t.machine.push({ connection: OPEN, state: 'Idle' })
    expect(fold(t)).toHaveAttribute('aria-expanded', 'false')
  })

  it("a simulation's stays open: its time scale and Restart are in it", async () => {
    const t = await renderRun()
    await connectAndHome(t)
    expect(fold(t)).toHaveAttribute('aria-expanded', 'true')
    expect(within(t.nav()).getByRole('button', { name: 'Stop simulation' })).toBeVisible()
  })

  it('Reset is in the row, outside what scrolls and folds, and resets at once', async () => {
    const t = await renderRun()
    t.machine.push({ connection: OPEN, state: 'Run', homed: true })
    t.bridge.handle('run.machine.reset', () => ({ ok: true, value: {}, revision: 0 }))
    const reset = within(t.nav()).getByRole('button', RESET)
    expect(reset.closest('[data-run-connection-bar]')).not.toBeNull()
    expect(reset.closest('[data-run-connection]')).toBeNull()
    expect(reset).toHaveAccessibleDescription(/Resets the controller at once/)
    await t.user.click(reset)
    expect(t.callsOf('run.machine.reset')).toHaveLength(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('the main toolbar has it beside Stop where the shell says the navigator is closed', async () => {
    const t = await renderRun()
    t.machine.push({ connection: OPEN, state: 'Idle', homed: true })
    const machine = () => within(screen.getAllByRole('group', { name: 'Machine' }).at(-1)!)
    expect(machine().queryByRole('button', RESET)).toBeNull()
    renderUi(
      <ShellProvider shell={t.shell}>
        <MachineToolbar reset />
      </ShellProvider>,
    )
    expect(machine().getByRole('button', RESET)).toBeEnabled()
    expect(machine().getByRole('button', { name: 'Stop' })).toBeInTheDocument()
  })
})

describe('Run: the tool-change window (DF1674)', () => {
  it("shows the tool's name larger than its diameter and stickout", () => {
    const css = 'src/renderer/src/modes/run/Run.module.css'
    expect(
      cssRule(css, '.stepCard[data-tool] > .stepBody > p:first-child > strong, .toolNameLarge'),
    ).toMatchObject({ 'font-size': 'var(--text-xl)' })
    expect(cssRule(css, '.stepBody > .toolStickout')).toMatchObject({
      'font-size': 'var(--text-md)',
    })
  })
})
