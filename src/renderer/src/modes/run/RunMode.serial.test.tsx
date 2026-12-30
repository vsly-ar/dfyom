// @module-tag heavy
// Run mode UI: the simulation and the serial port, against the fake bridge (run-mode.fixture.tsx: a
// project with a real plan and a scripted machine). One of the RunMode*.test.tsx files, split by
// topic so they run in parallel (hardening DF434). Doc: docs/conventions/ui.md#run-mode-safety-ui,
// #testing
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { closedStatus } from '../../../../core/run/service'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { cssRule } from '../../test/css'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { libraryInput, machineValues } from '../../../../core/library/library.fixture'
import { ok, scriptMachine, renderRun, machineGroup, connectAndHome } from './run-mode.fixture'

// DF227 SM1: docs/modes/run-simulation.md#enter-simulation, #ui-sketch, #safety
describe('Run mode: simulation (hardening DF227 SM1)', () => {
  it('Simulate beside Connect: the primary without serial ports, one click, no port asked for', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () => ok({ ports: [] }))
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await nav.findByRole('combobox', { name: 'Serial port' })
    expect(nav.getByTestId('no-ports-info')).toHaveAccessibleDescription(
      'No serial ports found. Connect the controller by USB and refresh.',
    )
    const simulate = nav.getByRole('button', { name: 'Simulate' })
    expect(simulate).toHaveAttribute('data-variant', 'primary')
    expect(nav.getByRole('button', { name: 'Connect' })).not.toHaveAttribute(
      'data-variant',
      'primary',
    )
    expect(simulate).toHaveAccessibleDescription(
      'Practise on a simulated machine and stock. Nothing is sent to a machine; no machine needs to be connected.',
    )
    // no banner, no frame, before
    expect(screen.queryByText('nothing is sent to a machine')).toBeNull()
    await expectNoAxeViolations(t.container)
    const scans = t.callsOf('run.ports.scan').length
    await t.user.click(simulate)
    // the virtual machine, whatever "Connect to" says; no port listed for it
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', planId: expect.any(String), timeScale: 1 },
    ])
    expect(t.callsOf('run.ports.scan')).toHaveLength(scans)
    await screen.findByRole('group', { name: 'Machine' })
    expect(within(machineGroup()!).getByText('Simulation · 1×')).toBeInTheDocument()
  })

  it('with a port found Connect stays the primary and Simulate is secondary', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () =>
      ok({ ports: [{ path: '/dev/cu.usbmodem1101', usb: true }] }),
    )
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    expect(nav.getByRole('button', { name: 'Connect' })).toHaveAttribute('data-variant', 'primary')
    expect(nav.getByRole('button', { name: 'Simulate' })).not.toHaveAttribute(
      'data-variant',
      'primary',
    )
  })

  it("the dock (DF228 RL1, DF677): Ctrl+Shift+J, Maximise, F6, the bottom inset beside the banner's top", async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    const viewport = screen.getByRole('main', { name: 'Viewport' })
    const dock = within(viewport).getByRole('region', { name: 'Dock' })
    // RL2: Probing is the default tab, never gCode
    expect(within(dock).getByRole('tab', { name: 'Probing' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(viewport.style.getPropertyValue('--viewport-inset-bottom')).toBe('15rem')
    // DF677 HK1: View › Dock by Ctrl+Shift+J: collapsed to its strip, then expanded with the focus on its tab
    await t.user.keyboard('{Control>}{Shift>}J{/Shift}{/Control}')
    expect(within(dock).getByRole('button', { name: 'Dock' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(viewport.style.getPropertyValue('--viewport-inset-bottom')).toBe('2rem')
    await t.user.keyboard('{Control>}{Shift>}J{/Shift}{/Control}')
    expect(within(dock).getByRole('tab', { name: 'Probing' })).toHaveFocus()
    // View › Maximise dock (menu only since DF677): the 3D view hides under it
    act(() => t.shell.ui.getState().requestDock('maximise'))
    expect(viewport).toHaveAttribute('data-dock', 'maximised')
    act(() => t.shell.ui.getState().requestDock('maximise'))
    expect(viewport).not.toHaveAttribute('data-dock')
    // F6 from the dock goes on to the inspector or the toolbar, not back into the dock
    await t.user.keyboard('{F6}')
    expect(dock).not.toContainElement(document.activeElement as HTMLElement)
    // the simulation banner's top inset and the dock's bottom inset together
    await t.user.click(nav.getByRole('button', { name: 'Simulate' }))
    await screen.findByRole('group', { name: 'Machine' })
    expect(viewport.style.getPropertyValue('--viewport-inset-top')).toBe('2rem')
    expect(viewport.style.getPropertyValue('--viewport-inset-bottom')).toBe('15rem')
    await expectNoAxeViolations(t.container)
  })

  it('the banner, the frame, Restart and Stop simulation, and the "Simulated" tag', async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('button', { name: 'Simulate' }))
    await screen.findByRole('group', { name: 'Machine' })
    // the banner: a labelled status region at the top of the viewport, the 3D view below it
    const banner = screen.getByRole('status', { name: 'Simulation: nothing is sent to a machine' })
    // DF228 RL4: "Simulation · 1×" with an (i); the name keeps "nothing is sent to a machine"
    expect(within(banner).getByText('Simulation')).toBeVisible()
    expect(within(banner).getByTestId('sim-banner-info')).toBeInTheDocument()
    expect(banner.querySelector('[data-sim-frame]')).not.toBeNull()
    const viewport = screen.getByRole('main', { name: 'Viewport' })
    expect(viewport.style.getPropertyValue('--viewport-inset-top')).toBe('2rem')
    // the section reads Simulation; Restart and Stop instead of Disconnect; no Connect
    expect(nav.getByText('Simulation', { selector: 'span' })).toBeInTheDocument()
    expect(nav.queryByRole('button', { name: 'Disconnect' })).toBeNull()
    expect(nav.queryByRole('button', { name: 'Connect' })).toBeNull()
    expect(nav.getByRole('combobox', { name: 'Time scale' })).toBeInTheDocument()
    // DF383: the machine rows' buttons have Run's 44 px hit areas (Run.module.css; e2e presses them)
    for (const name of [
      'Home',
      'Unlock',
      'Go to work zero',
      'Restart simulation',
      'Stop simulation',
      'Simulate a lost connection',
    ])
      expect(nav.getByRole('button', { name }).closest('[data-run-target]'), name).not.toBeNull()
    const css = 'src/renderer/src/modes/run/Run.module.css'
    expect(
      cssRule(css, '.buttons[data-run-target] button:not([data-info-trigger])::before'),
    ).toMatchObject({ inset: 'min(0px, calc((100% - var(--target-run)) / 2)) 0' })
    expect(cssRule(css, '.buttons[data-run-target]')).toMatchObject({
      'padding-block': 'var(--hit-pad)',
    })
    await expectNoAxeViolations(t.container)
    // the run dialogs carry the tag beside the title; the dialog's name stays the title
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getByText('Simulated')).toBeInTheDocument()
    expect(within(preflight).getByText('Simulation at 1×')).toBeInTheDocument()
    expect(within(preflight).getByRole('button', { name: 'Start simulation' })).toBeInTheDocument()
    // the real machine's button never shows in a simulation
    expect(within(preflight).queryByRole('button', { name: 'Start on the machine' })).toBeNull()
    await expectNoAxeViolations()
    await t.user.click(within(preflight).getByRole('button', { name: 'Cancel' }))
    // Restart: close, then the same simulation again
    await t.user.click(nav.getByRole('button', { name: 'Restart simulation' }))
    await waitFor(() => expect(t.callsOf('run.connection.open')).toHaveLength(2))
    expect(t.callsOf('run.connection.close')).toHaveLength(1)
    expect(t.callsOf('run.connection.open')[1]).toEqual(t.callsOf('run.connection.open')[0])
    // Stop: the banner, the frame and the tag go
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Stop simulation' }))
    await waitFor(() => expect(screen.queryByText('nothing is sent to a machine')).toBeNull())
    expect(banner.querySelector('[data-sim-frame]')).toBeNull()
    expect(viewport.style.getPropertyValue('--viewport-inset-top')).toBe('')
    expect(await nav.findByRole('button', { name: 'Simulate' })).toBeInTheDocument()
  })

  it('another plan while simulating asks, then restarts the simulation with it', async () => {
    const t = await renderRun()
    const other = await t.s.create({})
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('button', { name: 'Simulate' }))
    await screen.findByRole('group', { name: 'Machine' })
    const plan = nav.getByRole('combobox', { name: 'Plan' })
    expect(plan).toBeEnabled()
    plan.focus()
    await t.user.keyboard('{Enter}')
    fireEvent.keyDown(await screen.findByRole('option', { name: 'Plan 2' }), { key: 'Enter' })
    const ask = await screen.findByRole('alertdialog', {
      name: 'Restart the simulation with Plan 2?',
    })
    expect(within(ask).getByText('Simulated')).toBeInTheDocument()
    await expectNoAxeViolations()
    // Cancel keeps the simulation and the plan
    await t.user.click(within(ask).getByRole('button', { name: 'Cancel' }))
    expect(t.callsOf('run.connection.close')).toHaveLength(0)
    expect(t.callsOf('run.connection.open')).toHaveLength(1)
    plan.focus()
    await t.user.keyboard('{Enter}')
    fireEvent.keyDown(await screen.findByRole('option', { name: 'Plan 2' }), { key: 'Enter' })
    const again = await screen.findByRole('alertdialog', {
      name: 'Restart the simulation with Plan 2?',
    })
    await t.user.click(within(again).getByRole('button', { name: 'Restart simulation' }))
    await waitFor(() => expect(t.callsOf('run.connection.open')).toHaveLength(2))
    expect(t.callsOf('run.connection.close')).toHaveLength(1)
    expect(t.callsOf('run.connection.open')[1]).toEqual({
      target: 'virtual',
      planId: other,
      timeScale: 1,
    })
  })

  it('Simulate is disabled while a real connection is open, and says why', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () =>
      ok({ ports: [{ path: '/dev/cu.usbmodem1101', usb: true }] }),
    )
    t.bridge.handle('run.connection.open', (args) => {
      const { path, baud } = args as { path: string; baud: number }
      queueMicrotask(() =>
        t.machine.push({
          connection: { state: 'open', target: 'serial', timeScale: 1, port: { path, baud } },
          state: 'Alarm',
        }),
      )
      return ok({ settings: {} })
    })
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    // DF1674: folded while connected
    await t.user.click(nav.getByRole('button', { name: 'Connection' }))
    const simulate = nav.getByRole('button', { name: 'Simulate' })
    expect(simulate).toBeDisabled()
    expect(simulate).toHaveAccessibleDescription('Disconnect from the machine to simulate.')
    // nothing of the simulation on a real connection
    expect(screen.queryByText('nothing is sent to a machine')).toBeNull()
    expect(screen.queryByText(/^Simulation ·/)).toBeNull()
    expect(nav.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })
})

describe('Run mode: serial port (docs/modes/run-machine.md#ports-and-the-port-picker)', () => {
  const PORT = '/dev/cu.usbmodem1101'
  function scriptSerial(t: Awaited<ReturnType<typeof renderRun>>, matches: boolean) {
    t.bridge.handle('run.ports.scan', () =>
      ok({
        ports: [
          { path: PORT, manufacturer: 'Arduino (www.arduino.cc)', vendorId: '2341', usb: true },
          { path: '/dev/tty.Bluetooth-Incoming-Port', usb: false },
        ],
      }),
    )
    t.bridge.handle('run.connection.open', (args) => {
      const { path, baud } = args as { path: string; baud: number }
      queueMicrotask(() =>
        t.machine.push({
          connection: { state: 'open', target: 'serial', timeScale: 1, port: { path, baud } },
          state: 'Alarm',
        }),
      )
      return ok({
        target: 'serial',
        settingsCheck: {
          against: 'plan',
          matches,
          homingEnabled: true,
          notInMachine: [],
          differences: matches
            ? []
            : [{ setting: '$130', field: 'travel.x', controller: '400 mm', machine: '300 mm' }],
        },
      })
    })
  }

  it('DF264: offers to update the library machine when the controller’s $$ differs from it', async () => {
    const t = await renderRun({ plate: '10' })
    scriptSerial(t, true)
    // the user's controller after a work area calibration (soft and hard limits off)
    t.bridge.handle('run.settings.check', () =>
      ok({ settings: { '20': 0, '21': 0, '22': 1, '130': 304.3, '131': 201.741, '132': 100 } }),
    )
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    const notice = await waitFor(() => {
      const n = t.nav().querySelector('[data-library-differs]')
      expect(n).not.toBeNull()
      return within(n as HTMLElement)
    })
    expect(notice.getByText('Travel X ($130): 800 mm → 304.3 mm')).toBeInTheDocument()
    expect(notice.getByText('Travel Y ($131): 800 mm → 201.741 mm')).toBeInTheDocument()
    expect(notice.getByText('Soft limits ($20): not set (on) → off')).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    await t.user.click(notice.getByRole('button', { name: 'Update library machine' }))
    await waitFor(() => expect(t.callsOf('library.machine.settings.import')).toHaveLength(1))
    expect(t.callsOf('library.machine.settings.import')[0]).toMatchObject({
      accept: ['$130', '$131', '$20'],
    })
    // the machine now matches: the notice goes
    await waitFor(() => expect(t.nav().querySelector('[data-library-differs]')).toBeNull())
  })

  /** Connected with the controller's $$ of a calibration: travel and soft limits differ. */
  async function differing(libraryMachineId?: string) {
    const t = await renderRun({ plate: '10' })
    scriptSerial(t, true)
    t.bridge.handle('run.settings.check', () =>
      ok({
        settings: { '20': 0, '21': 0, '22': 1, '130': 304.3, '131': 201.741, '132': 100 },
        libraryMachineId: libraryMachineId ?? t.s.machineId,
      }),
    )
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    const button = await nav.findByRole('button', { name: 'Write to controller…' })
    return { ...t, button }
  }

  it('DF1481: the library’s values go to the controller through the settings write only', async () => {
    const t = await differing()
    // in Alarm after the connect: it waits
    expect(t.button).toBeDisabled()
    expect(within(t.nav()).getByText('Not idle')).toBeInTheDocument()
    act(() => t.machine.push({ state: 'Idle' }))
    await waitFor(() => expect(t.button).toBeEnabled())
    t.bridge.handle('run.settings.write', () =>
      ok({
        results: [
          { n: 130, from: 304.3, to: 800, status: 'written', readBack: 800 },
          { n: 131, from: 201.741, to: 800, status: 'error', error: { code: 3, message: 'no' } },
        ],
        warnings: [],
      }),
    )
    await t.user.click(t.button)
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Write 2 settings to the controller?',
    })
    // old → new; the soft limits the machine leaves unset are DFYOM's default, not written
    expect(confirm).toHaveTextContent('$130 X max travel 304.3 → 800 mm')
    expect(confirm).toHaveTextContent('$131 Y max travel 201.741 → 800 mm')
    expect(confirm).not.toHaveTextContent('$20')
    expect(confirm).toHaveTextContent('saved as a backup on')
    // DF1510: one line for both, and it does not say the library may differ from its own values
    const warnings = within(confirm).getAllByText(/^Soft limits and the settings check/)
    expect(warnings.map((x) => x.textContent)).toEqual([
      '$130 $131 Soft limits and the settings check use the travel.',
    ])
    expect(t.callsOf('run.settings.write')).toHaveLength(0)
    // Cancel sends nothing and leaves them pending
    await t.user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(t.callsOf('run.settings.write')).toHaveLength(0)
    expect(await screen.findByText('2 pending')).toBeInTheDocument()
    // again, and confirmed; a part that failed is said
    await t.user.click(t.button)
    const again = await screen.findByRole('alertdialog')
    await t.user.click(within(again).getByRole('button', { name: 'Write 2 settings' }))
    expect(await screen.findByText('1 written · 1 failed')).toBeInTheDocument()
    expect(t.callsOf('run.settings.write')).toEqual([
      {
        changes: [
          { n: 130, value: 800 },
          { n: 131, value: 800 },
        ],
        reason: 'edit',
      },
    ])
  })

  it('DF1510: a travel changed from the library’s value: the warning says the library may differ', async () => {
    const t = await differing()
    act(() => t.machine.push({ state: 'Idle' }))
    await waitFor(() => expect(t.button).toBeEnabled())
    await t.user.click(t.button)
    const first = await screen.findByRole('alertdialog')
    await t.user.click(within(first).getByRole('button', { name: 'Cancel' }))
    const y = screen.getByRole('textbox', { name: /^\$131/ })
    fireEvent.change(y, { target: { value: '700' } })
    await t.user.click(screen.getByRole('button', { name: 'Write 2 settings' }))
    const confirm = await screen.findByRole('alertdialog')
    expect(
      within(confirm)
        .getAllByText(/^Soft limits and the settings check/)
        .map((x) => x.textContent),
    ).toEqual([
      '$130 $131 Soft limits and the settings check use the travel; the library machine may then differ.',
    ])
  })

  it('DF1481: the values of another machine than the connected one are not offered', async () => {
    const t = await differing('another')
    act(() => t.machine.push({ state: 'Idle' }))
    expect(await within(t.nav()).findByText('Another machine')).toBeInTheDocument()
    expect(t.button).toBeDisabled()
  })

  it('DF363: preselects the machine’s last port and baud when present; a connect remembers them', async () => {
    const other = '/dev/tty.Bluetooth-Incoming-Port'
    const t = await renderRun({ plate: '10', lastPort: { path: other, baud: 57_600 } })
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent(other),
    )
    expect(nav.getByRole('combobox', { name: 'Baud' })).toHaveTextContent('57600')
    // the USB port chosen here is the one remembered after the connect
    const select = nav.getByRole('combobox', { name: 'Serial port' })
    select.focus()
    await t.user.keyboard('{Enter}')
    const option = await screen.findByRole('option', { name: new RegExp(`^${PORT} · Arduino`) })
    act(() => option.focus())
    await t.user.keyboard('{Enter}')
    await waitFor(() => expect(select).toHaveTextContent(PORT))
    await t.user.click(await nav.findByRole('button', { name: 'Connect' }))
    await waitFor(() =>
      expect(t.bridge.machinePorts.get(t.s.machineId)).toEqual({
        path: PORT,
        baud: 57_600,
        vendorId: '2341',
      }),
    )
  })

  it('DF1480: the last port is selected again after Refresh; another path is marked', async () => {
    const ch340 = (path: string) => ({ path, vendorId: '1a86', productId: '7523', usb: true })
    const built = { path: '/dev/ttyS0', usb: false }
    const t = await renderRun({
      plate: '10',
      lastPort: { path: '/dev/ttyUSB0', baud: 115_200, vendorId: '1a86', productId: '7523' },
    })
    let ports: object[] = [built]
    t.bridge.handle('run.ports.scan', () => ok({ ports }))
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    const select = nav.getByRole('combobox', { name: 'Serial port' })
    // not there: nothing is selected in its place, and the select names what is missing
    await waitFor(() => expect(select).toHaveTextContent('ttyUSB0 not found'))
    expect(nav.getByRole('button', { name: 'Connect' })).toBeDisabled()
    ports = [ch340('/dev/ttyUSB0'), built]
    await t.user.click(nav.getByRole('button', { name: 'Refresh ports' }))
    await waitFor(() => expect(select).toHaveTextContent('/dev/ttyUSB0'))
    expect(nav.queryByText('Other port than last time')).toBeNull()
    ports = [ch340('/dev/ttyUSB1'), built]
    await t.user.click(nav.getByRole('button', { name: 'Refresh ports' }))
    await waitFor(() => expect(select).toHaveTextContent('/dev/ttyUSB1'))
    expect(select).toHaveAccessibleDescription('Other port than last time')
    // selecting never connects
    expect(t.callsOf('run.connection.open')).toEqual([])
    await expectNoAxeViolations(t.container)
  })

  it('picks a USB port, connects, warns about differing settings and confirms the first Home', async () => {
    const t = await renderRun()
    scriptSerial(t, false)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    // the USB port is chosen; the time scale is the virtual machine's only
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent(
        `${PORT} · Arduino`,
      ),
    )
    expect(nav.queryByRole('combobox', { name: 'Time scale' })).toBeNull()
    expect(nav.getByRole('combobox', { name: 'Baud' })).toHaveTextContent('115200')
    await expectNoAxeViolations(t.container)
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    expect(t.callsOf('run.connection.open').at(-1)).toMatchObject({
      target: 'serial',
      path: PORT,
      baud: 115_200,
    })
    const group = await screen.findByRole('group', { name: 'Machine' })
    expect(within(group).getByText(`Serial · usbmodem1101`)).toBeInTheDocument()
    const alert = await nav.findByRole('alert')
    expect(alert).toHaveTextContent('$130 travel.x is 400 mm on the controller, 300 mm in the plan')
    expect(within(alert).getByRole('button', { name: 'Review' })).toBeInTheDocument()
    await expectNoAxeViolations(t.container)
    // Home on a real machine that is not homed asks first
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Home the machine?' })
    expect(t.callsOf('run.machine.home')).toHaveLength(0)
    await t.user.click(within(dialog).getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(1))
  })

  // DF262: an axis chosen in Home's menu asks the same way; the confirmation keeps the focus
  it('Home Y from the Home menu asks first on a real machine', async () => {
    const t = await renderRun({ plate: '10' })
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ singleAxisHoming: true })
    nav.getByRole('button', { name: 'Home one axis' }).focus()
    await t.user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Home one axis' })
    await t.user.click(within(menu).getByRole('menuitem', { name: 'Home Y' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Home the Y axis?' })
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
    expect(t.callsOf('run.machine.home')).toHaveLength(0)
    await t.user.click(within(dialog).getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home').at(-1)).toEqual({ axis: 'Y' }))
  })

  it('"Don\'t ask again" skips the Home confirmation for this machine; Settings asks again (DF88)', async () => {
    // a library machine in the plan: the key the choice is stored under
    const t = await renderRun({ plate: '10' })
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Home the machine?' })
    const dontAsk = within(dialog).getByRole('checkbox', {
      name: 'Don’t ask again for this machine',
    })
    expect(dontAsk).not.toBeChecked()
    await expectNoAxeViolations()
    await t.user.click(dontAsk)
    await t.user.click(within(dialog).getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(1))
    const patch = t.bridge.settingsPatches.at(-1) as { skipHomeConfirm?: string[] }
    expect(patch.skipHomeConfirm).toHaveLength(1)
    // locked again (not homed): Home again, no question
    t.machine.push({ state: 'Alarm', homed: false })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(t.callsOf('run.machine.home')).toHaveLength(2))
    expect(screen.queryByRole('alertdialog', { name: 'Home the machine?' })).toBeNull()
    // Settings → Homing confirmation → "Ask again for every machine"
    act(() => t.shell.ui.getState().setSettingsOpen(true))
    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    await t.user.click(within(settings).getByRole('tab', { name: 'Run' }))
    await t.user.click(
      within(settings).getByRole('button', { name: 'Ask again for every machine' }),
    )
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ skipHomeConfirm: [] })
    expect(
      within(settings).getByRole('button', { name: 'Ask again for every machine' }),
    ).toBeDisabled()
    act(() => t.shell.ui.getState().setSettingsOpen(false))
    t.machine.push({ state: 'Alarm', homed: false })
    await t.user.click(nav.getByRole('button', { name: 'Home' }))
    await screen.findByRole('alertdialog', { name: 'Home the machine?' })
    expect(t.callsOf('run.machine.home')).toHaveLength(2)
  })

  it('the settings warning is checked again after a library change (DF87)', async () => {
    const t = await renderRun()
    scriptSerial(t, false)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await nav.findByRole('alert')
    // the user fixed the machine in the Library: the warning goes without reconnecting
    t.bridge.handle('run.settings.check', () =>
      ok({
        settingsCheck: {
          against: 'plan',
          matches: true,
          homingEnabled: true,
          notInMachine: [],
          differences: [],
        },
      }),
    )
    t.bridge.emitLibraryChange({ kind: 'machine', id: 'm', change: 'updated', revision: 2 })
    await waitFor(() => expect(nav.queryByRole('alert')).toBeNull())
    expect(t.callsOf('run.settings.check').at(-1)).toMatchObject({ planId: expect.any(String) })
  })

  // Hardening DF611 (user 2026-12-11): "'Settings differ' didn't go away after updating the machine
  // in the plan & rebuilding it. Reconnecting did help." The library change re-asked the check while
  // the plan's copy was still the old one; the copy's update itself (Apply, or the plan's "library
  // changed" update) asked nothing.
  it.each([
    ['a draft plan following the library on Apply', 'apply'],
    ["the plan's copy updated from the library", 'libraryItem'],
  ] as const)('DF611: the settings warning is checked again after %s', async (_, how) => {
    const t = await renderRun()
    scriptSerial(t, false)
    await act(async () => {
      await t.s.run('plan.machine.set', {
        planId: t.plan().id,
        machineLibraryItemId: t.s.machineId,
      })
    })
    // the controller's $130 is 810 mm: matches once the plan's machine copy says so
    const copyTravelX = () => {
      const p = t.plan()
      const copy = p.snapshots.find((x) => x.id === p.machine)!
      return (copy.values as { travel: { x: { source: string } } }).travel.x.source
    }
    t.bridge.handle('run.settings.check', () => {
      const matches = copyTravelX() === '810'
      return ok({
        settingsCheck: {
          against: 'plan',
          matches,
          homingEnabled: true,
          notInMachine: [],
          differences: matches
            ? []
            : [{ setting: '$130', field: 'travel.x', controller: '810 mm', machine: '800 mm' }],
        },
      })
    })
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    expect(await nav.findByRole('alert')).toHaveTextContent('$130')
    // the user fixes the library machine: the check is asked again, the plan's copy still differs
    const item = t.s.query('library.machine.get', { id: t.s.machineId }) as { revision: number }
    const asked = t.callsOf('run.settings.check').length
    await act(async () => {
      await t.s.run('library.machine.update', {
        id: t.s.machineId,
        revision: item.revision,
        values: {
          ...libraryInput(machineValues()),
          travel: { x: '810', y: '800', z: '100' },
        },
      })
      t.bridge.emitLibraryChange({
        kind: 'machine',
        id: t.s.machineId,
        change: 'updated',
        revision: item.revision + 1,
      })
    })
    await waitFor(() => expect(t.callsOf('run.settings.check').length).toBeGreaterThan(asked))
    expect(nav.getByRole('alert')).toHaveTextContent('$130')
    // then updates the plan's copy (Apply rebuilds a draft plan with the library's machine)
    await act(async () => {
      if (how === 'apply') await t.s.run('project.apply', {})
      else {
        const p = t.plan()
        await t.s.run('plan.libraryItem.update', { planId: p.id, snapshotId: p.machine! })
      }
    })
    expect(copyTravelX()).toBe('810')
    // the warning goes without reconnecting
    await waitFor(() => expect(nav.queryByRole('alert')).toBeNull())
    expect(t.callsOf('run.connection.open')).toHaveLength(1)
  })

  it('DF234: a controller in laser mode is named in the connection warning and refuses the start', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    t.bridge.handle('run.connection.open', () => {
      queueMicrotask(() =>
        t.machine.push({
          connection: {
            state: 'open',
            target: 'serial',
            timeScale: 1,
            port: { path: PORT, baud: 115200 },
          },
          state: 'Idle',
          homed: true,
          laserMode: true,
        }),
      )
      return ok({
        target: 'serial',
        settingsCheck: {
          against: 'plan',
          mode: 'laser',
          matches: false,
          homingEnabled: true,
          notInMachine: [],
          differences: [{ setting: '$32', field: 'laserMode', controller: 'on', machine: 'off' }],
        },
      })
    })
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    const alert = await nav.findByRole('alert')
    expect(alert).toHaveTextContent('Laser mode on ($32=1)')
    expect(alert).toHaveTextContent('until it is in spindle mode')
    // one notice, not the settings' difference beside it
    expect(nav.getAllByRole('alert')).toHaveLength(1)
    expect(nav.getByRole('button', { name: 'Switch to spindle mode' })).toBeEnabled()
    await expectNoAxeViolations(t.container)
  })

  it('DF178: another plan may be chosen on the open serial connection; its copy is checked', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    const other = await t.s.create({})
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    const plan = nav.getByRole('combobox', { name: 'Plan' })
    expect(plan).toBeEnabled()
    t.bridge.handle('run.settings.check', () =>
      ok({
        settingsCheck: {
          against: 'plan',
          matches: false,
          homingEnabled: true,
          notInMachine: [],
          differences: [
            { setting: '$132', field: 'travel.z', controller: '100 mm', machine: '90 mm' },
          ],
        },
      }),
    )
    plan.focus()
    await t.user.keyboard('{Enter}')
    await screen.findByRole('option', { name: 'Plan 2' })
    await t.user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(t.callsOf('run.settings.check').at(-1)).toEqual({ planId: other }))
    expect(await nav.findByRole('alert')).toHaveTextContent('$132 travel.z')
    await expectNoAxeViolations(t.container)
  })

  it('DF178: the pre-flight names a differing machine copy (the simulation keeps its plan until restarted)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.bridge.handle('run.job.check', () =>
      ok({ findings: [], machineDiffers: ['name', 'spindle.maxRpm'] }),
    )
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(
      await within(preflight).findByText(
        /differs from the connected machine \(name, spindle\.maxRpm\)/,
      ),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('DF1229: a machine without a laser is named, with what to do', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    const message = 'the program uses a laser; this machine has none'
    const issues = [{ path: ['file'], rule: 'noLaser', message }]
    t.bridge.handle('run.job.check', () => ({
      ok: false,
      error: { code: 'run.noLaser', message, issues, frames: [] },
      retryable: true,
    }))
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect((await within(preflight).findAllByText('No laser on this machine'))[0]).toBeVisible()
    expect(within(preflight).getByRole('alert')).toHaveTextContent(
      /Add the laser to this machine in the Library/,
    )
  })

  it('the real-machine pre-flight: plan status, the air pass choice, "Start on the machine" (M2)', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ state: 'Idle', homed: true })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getByText(`Serial port ${PORT} at 115200 baud`)).toBeInTheDocument()
    // docs/modes/run-air-pass.md: the choice replaces the hint to raise Z zero by hand
    expect(within(preflight).getByRole('radiogroup', { name: 'Run' })).toBeInTheDocument()
    expect(within(preflight).queryByText(/Run it in the air/)).toBeNull()
    expect(within(preflight).getByText('Plan status')).toBeInTheDocument()
    expect(within(preflight).getByText('Draft')).toBeInTheDocument()
    // a draft plan does not run on a real machine as it is (said before the click); DF143:
    // "Finalize and start" finalizes it (one step, DF991), then the checks continue
    expect(within(preflight).queryByRole('button', { name: 'Start on the machine' })).toBeNull()
    const finalize = within(preflight).getByRole('button', { name: 'Finalize and start' })
    await expectNoAxeViolations(t.container)
    // DF1484: the controller kept this zero from before the app started: whose it is, is not known
    const zero = await within(preflight).findByRole('group', { name: 'Zero set earlier: X, Y, Z' })
    expect(finalize).toBeDisabled()
    await t.user.click(within(zero).getByRole('checkbox', { name: 'Already right for this setup' }))
    const why = within(preflight).getByText(/A real machine runs only finalized plans/)
    expect(finalize.getAttribute('aria-describedby')).toBe(why.id)
    await t.user.click(finalize)
    await waitFor(() =>
      expect(t.callsOf('plan.status.set')).toEqual([
        { planId: expect.any(String), status: 'finalized' },
      ]),
    )
    // once the replica shows it finalized and the checks pass, it starts on the machine
    await waitFor(() => expect(t.callsOf('run.job.start')).toHaveLength(1))
    expect(within(preflight).queryByText('Draft')).toBeNull()
  })

  // docs/modes/run.md#why-start-waits-alpha-uxr8
  it('nothing is finalized while a check refuses the start: the reason is first, and beside the button (UXR8)', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ state: 'Idle', homed: true, workZero: [0, 0, 0] })
    // no work zero: every height the check says is of the machine's corner
    t.machine.findings = [
      { rule: 'toolChangeLow', params: { toolChangeZ: -5, clearanceZ: 5 } },
      {
        rule: 'softLimit',
        params: {
          axis: 'z',
          min: -3,
          max: 15,
          travel: 100,
          rangeMin: -100,
          rangeMax: 0,
          shift: -10,
        },
      },
    ]
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const dialog = screen.getByRole('dialog', { name: 'Start run?' })
    const finalize = within(dialog).getByRole('button', { name: 'Finalize and start' })
    const why = await within(dialog).findByText('No work zero is set: set X, Y and Z on the stock.')
    expect(finalize).toBeDisabled()
    expect(finalize).toHaveAccessibleDescription(/^No work zero is set/)
    expect(within(dialog).getByText('No work zero')).toBeVisible()
    expect(within(dialog).queryByText(/Tool changes would move down/)).toBeNull()
    expect(within(dialog).queryByText(/move the zero/i)).toBeNull()
    expect(within(dialog).getByText('Not checked')).toBeVisible()
    // before the facts
    const facts = within(dialog).getByText('Plan status')
    expect(why.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    await expectNoAxeViolations()
    expect(t.callsOf('plan.status.set')).toEqual([])
    // the zero set and the program inside the travel: now it can be finalized
    t.machine.findings = []
    t.machine.push({ workZero: [-400, -300, -60], workZeroSet: true })
    await waitFor(() => expect(finalize).toBeEnabled())
    expect(within(dialog).queryByText('No work zero')).toBeNull()
  })

  it('a lost real connection says the machine may still move, in the navigator and the failure dialog (M2)', async () => {
    const t = await renderRun()
    scriptSerial(t, true)
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
    await t.user.click(nav.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ state: 'Idle', homed: true })
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    // the run fails with machine.connection and the connection closes as lost
    t.machine.outcome = {
      ok: false,
      error: {
        code: 'machine.connection',
        message: 'port closed',
        issues: [],
        frames: [{ where: 'GrblSender', data: { reason: 'device disconnected' } }],
      },
    }
    const closed = closedStatus()
    t.machine.push({
      ...closed,
      connection: {
        ...closed.connection,
        lost: { target: 'serial', port: { path: PORT, baud: 115_200 } },
      },
    })
    // alpha UXR5: the advice is the dialog's headline, the toolbar keeps a red badge
    const dialog = await screen.findByRole('dialog', {
      name: 'May still be moving: use the emergency stop',
    })
    const badge = () => document.querySelector('[role="group"][aria-label="Machine"] [data-state]')
    expect(badge()).toHaveTextContent('Connection lost')
    expect(badge()).toHaveAttribute('data-state', 'alarm')
    expect(within(dialog).getByText(/spindle may still be on/)).toBeInTheDocument()
    expect(within(dialog).getByText(/connect again and home the machine/)).toBeInTheDocument()
    await t.user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(badge()).toHaveTextContent('Connection lost')
    // no Stop beside it: none would reach the machine
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    // the navigator keeps the warning until the next connect
    expect(within(t.nav()).getByRole('alert')).toHaveTextContent(
      'Connection to the machine lost. It may still be moving',
    )
    await expectNoAxeViolations(t.container)
  })

  it('chooses a serial port by default, listed first, and lists the ports at once (DF101)', async () => {
    const bridge = createFakeBridge()
    const s = await planSetup()
    await s.create()
    bridge.bind(s.d)
    scriptMachine(bridge)
    bridge.handle('run.ports.scan', () =>
      ok({ ports: [{ path: PORT, manufacturer: 'Arduino (www.arduino.cc)', usb: true }] }),
    )
    const shell = createShell(bridge)
    shell.ui.getState().setMode('run')
    renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    const nav = within(screen.getByRole('navigation', { name: 'Navigator' }))
    const choice = await nav.findByRole('radiogroup', { name: 'Connect to' })
    const radios = within(choice).getAllByRole('radio')
    expect(radios.map((r) => r.textContent)).toEqual(['Serial port', 'Simulation'])
    expect(radios[0]).toBeChecked()
    // the ports are listed without choosing Serial port first; the USB one is chosen
    await waitFor(() =>
      expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent(
        `${PORT} · Arduino`,
      ),
    )
    expect(bridge.calls.filter((c) => c.name === 'run.ports.scan')).toHaveLength(1)
    expect(nav.queryByRole('combobox', { name: 'Time scale' })).toBeNull()
    await waitFor(() => expect(nav.getByRole('button', { name: 'Connect' })).toBeEnabled())
  })

  it('says when no port is found', async () => {
    const t = await renderRun()
    t.bridge.handle('run.ports.scan', () => ok({ ports: [] }))
    const nav = within(t.nav())
    await t.user.click(nav.getByRole('radio', { name: 'Serial port' }))
    // DF228: the select says it; what to do is behind the (i)
    expect(await nav.findByTestId('no-ports-info')).toHaveAccessibleDescription(
      'No serial ports found. Connect the controller by USB and refresh.',
    )
    expect(nav.getByRole('combobox', { name: 'Serial port' })).toHaveTextContent('No serial ports')
    expect(nav.getByRole('button', { name: 'Connect' })).toBeDisabled()
    await expectNoAxeViolations(t.container)
  })
})
