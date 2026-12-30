// @module-tag heavy
// Run mode UI: the controls, homing, jog settings, machine settings and the start of a run, against
// the fake bridge (run-mode.fixture.tsx: a project with a real plan and a scripted machine). One of
// the RunMode*.test.tsx files, split by topic so they run in parallel (hardening DF434). Doc:
// docs/conventions/ui.md#run-mode-safety-ui, #testing
import { TOOL_OUT_TEXT } from '../../../../core/post/grbl/head-change'
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { type AppSettings } from '../../../../shared/settings'
import { expectNoAxeViolations } from '../../test/render'
import {
  ok,
  renderRun,
  machineGroup,
  infoText,
  selectTab,
  openSettings,
  typeIn,
  connectAndHome,
  TWO_PASSES,
} from './run-mode.fixture'

describe('Run mode', () => {
  it('says once why the disconnected controls are disabled, and each control points at it', async () => {
    const t = await renderRun()
    // DF228 RL4: on screen a short chip; the sentence is the (i)'s and the description
    expect(within(t.nav()).getByRole('status', { name: 'Status' })).toHaveTextContent(
      'Not connected',
    )
    expect(within(t.nav()).getByTestId('reason-info')).toHaveAccessibleDescription(
      'Connect to a machine first.',
    )
    for (const name of ['Home', 'Jog X+']) {
      const button = within(t.nav()).getByRole('button', { name })
      expect(button).toBeDisabled()
      expect(button).toHaveAccessibleDescription(/Connect to a machine first\.$/)
      const ids = button.getAttribute('aria-describedby')!.split(' ')
      // described by the reason chip's hidden sentence
      expect(ids.some((id) => t.nav().querySelector(`[data-run-reason] > [id="${id}"]`))).toBe(true)
    }
    // DF88: no "Zero X Y Z"; the per-axis zero buttons are in the Position table
    expect(within(t.nav()).queryByRole('button', { name: /^Zero / })).toBeNull()
    // DF215: Probing is the tool panels' first tab
    expect(within(t.dock()).getByRole('tab', { name: 'Probing' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('DF228 RL4: compact homing: a header chip and (i), one row of buttons; readiness chips', async () => {
    const t = await renderRun()
    const homing = t.nav().querySelector<HTMLElement>('[data-run-homing]')!
    const h = within(homing)
    // the header: title, chip, (i) (a Tab stop named "About Homing")
    const info = h.getByRole('button', { name: 'About Homing' })
    expect(info).toHaveAttribute('tabindex', '0')
    expect(infoText(info)).toMatch(/^Home \(\$H\) finds machine zero at each limit switch/)
    // one row: Home, Unlock, Go to work zero, each disabled with its reason as the description
    for (const name of ['Home', 'Go to work zero']) {
      expect(h.getByRole('button', { name })).toBeDisabled()
      expect(h.getByRole('button', { name })).toHaveAccessibleDescription(
        /Connect to a machine first\./,
      )
    }
    // no sentence on screen in the section: the go-to hint is a tooltip
    expect(h.queryByText(/Rises to the safe height/)).toBeNull()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }))
    const ready = inspector.getByRole('list', { name: 'Ready to run' })
    expect(
      within(ready)
        .getAllByRole('listitem')
        .map((li) => li.dataset['done']),
    ).toEqual([undefined, undefined, undefined])
    // DF1596: a step to do looks unlike a done one before it is read
    const tone = (label: string) =>
      within(ready).getByText(label).closest('[data-tone]')?.getAttribute('data-tone')
    expect(['Connected', 'Homed', 'Work zero'].map(tone)).toEqual(['todo', 'todo', 'todo'])
    await connectAndHome(t)
    expect(['Connected', 'Homed', 'Work zero'].map(tone)).toEqual(['success', 'success', 'todo'])
    expect(h.getByText('Homed')).toBeVisible()
    expect(
      within(inspector.getByRole('list', { name: 'Ready to run' }))
        .getAllByRole('listitem')
        .map((li) => li.dataset['done']),
    ).toEqual(['true', 'true', undefined])
    await expectNoAxeViolations(t.container)
  })

  it('DF228 RL2: the tool panels are dock tabs (Probing first); the navigator keeps no tab strip; arrow keys, remembered', async () => {
    const t = await renderRun()
    const nav = within(t.nav())
    const dock = within(t.dock())
    // the navigator: no tab strip, no "More tabs"; the jog pad its last control
    expect(nav.queryByRole('tablist')).toBeNull()
    expect(nav.queryByRole('button', { name: 'More tabs' })).toBeNull()
    const jog = nav.getByRole('button', { name: 'Jog X+' })
    const navHtml = t.nav().innerHTML
    const list = dock.getByRole('tablist', { name: 'Dock tabs' })
    expect(
      within(list)
        .getAllByRole('tab')
        .map((x) => x.textContent),
    ).toEqual([
      'Probing',
      'Calibration',
      'Spindle',
      'Quick cuts',
      'gCode',
      'Console',
      'Machine settings',
    ])
    // Probing: everything probing; the spindle hidden
    const probing = dock.getByRole('tabpanel', { name: 'Probing' })
    expect(within(probing).getByRole('button', { name: 'Set X/Y zero…' })).toBeInTheDocument()
    expect(within(probing).getByRole('button', { name: 'Map stock surface…' })).toBeInTheDocument()
    expect(dock.queryByRole('button', { name: 'Start spindle' })).toBeNull()
    // arrow keys move between the tabs (a proper tablist)
    dock.getByRole('tab', { name: 'Probing' }).focus()
    await t.user.keyboard('{ArrowRight}')
    // Calibration: the work area, homing repeatability and the calibration cut, disabled until
    // connected, described by the tab's own reason chip ("Connect to a machine first.")
    expect(dock.getByRole('tab', { name: 'Calibration' })).toHaveAttribute('aria-selected', 'true')
    const calibration = within(dock.getByRole('tabpanel', { name: 'Calibration' }))
    for (const name of ['Work area…', 'Test homing repeatability…', 'Calibration cut…']) {
      const button = calibration.getByRole('button', { name })
      expect(button).toBeDisabled()
      expect(button).toHaveAccessibleDescription('Connect to a machine first.')
      const ids = button.getAttribute('aria-describedby')!.split(' ')
      expect(ids.some((id) => t.dock().querySelector(`[data-run-reason] > [id="${id}"]`))).toBe(
        true,
      )
    }
    expect(calibration.getByText('Not connected')).toBeVisible()
    await t.user.keyboard('{ArrowRight}')
    const spindleTab = dock.getByRole('tab', { name: 'Spindle' })
    expect(spindleTab).toHaveFocus()
    expect(spindleTab).toHaveAttribute('aria-selected', 'true')
    const spindle = dock.getByRole('tabpanel', { name: 'Spindle' })
    expect(within(spindle).getByRole('button', { name: 'Start spindle' })).toBeInTheDocument()
    expect(dock.queryByRole('button', { name: 'Set X/Y zero…' })).toBeNull()
    // remembered as UI state in the app settings (the dock's layout), not in the project
    const last = t.bridge.settingsPatches.at(-1) as Pick<AppSettings, 'dockLayouts'>
    expect(last.dockLayouts['run.narrow']?.panes[0]?.selected).toBe('spindle')
    // the jog pad never moves: the navigator is the same while the dock's tab changes
    expect(nav.getByRole('button', { name: 'Jog X+' })).toBe(jog)
    expect(t.nav().innerHTML).toBe(navHtml)
    await t.user.keyboard('{Home}')
    expect(dock.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
    await expectNoAxeViolations()
  })

  it('DF655: the Spindle tab shows a speed above the machine once, as one card over its operations', async () => {
    const t = await renderRun({ spindleOver: true })
    const dock = within(t.dock())
    selectTab(dock.getByRole('tab', { name: 'Spindle' }))
    const panel = within(dock.getByRole('tabpanel', { name: 'Spindle' }))
    const checks = await panel.findByRole('region', { name: 'Spindle checks of this setup' })
    const cards = within(checks).getByRole('list', { name: 'Plan checks' })
    expect(cards.querySelectorAll(':scope > li')).toHaveLength(1)
    const n = t.plan().setups[0]!.operations.filter((o) => o.tool !== undefined).length
    expect(n).toBeGreaterThan(2)
    expect(cards).toHaveTextContent('Spindle speed out of range')
    expect(within(cards).getByRole('button', { name: `${n} operations` })).toBeInTheDocument()
    // the plan is changed in Plan: no fix here
    expect(within(cards).queryByRole('button', { name: /^Use \d+ rpm$/ })).toBeNull()
    await expectNoAxeViolations()
  })

  it('DF215/DF216: the Spindle tab: the current tool in bold with its planned speed, presets, the dot while it turns', async () => {
    const t = await renderRun()
    const dock = within(t.dock())
    selectTab(dock.getByRole('tab', { name: 'Spindle' }))
    const panel = within(dock.getByRole('tabpanel', { name: 'Spindle' }))
    // the setup's first tool and its preset's speed (Flat 6, Alu finish 18000 rpm)
    const tool = t.dock().querySelector('[data-planned-tool]')!
    expect(tool).toHaveTextContent('Tool Flat 6 · planned 18000 rpm')
    expect(tool.querySelector('strong')).toHaveTextContent('Flat 6')
    // DF345: the current tool's planned speed, not the range's middle
    const slider = panel.getByRole('slider', { name: 'Spindle speed' })
    expect(slider).toHaveAttribute('aria-valuetext', '18000 rpm')
    // presets at 25/50/75/100 % of the range's top; the chosen one pressed
    const presets = within(panel.getByRole('group', { name: 'Speed presets' }))
    expect(presets.getAllByRole('button').map((b) => b.textContent)).toEqual([
      '6000',
      '12000',
      '18000',
      '24000',
    ])
    expect(presets.getByRole('button', { name: '18000 rpm' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(panel.getByRole('button', { name: 'Use 18000 rpm' })).toBeDisabled()
    await t.user.click(presets.getByRole('button', { name: '6000 rpm' }))
    expect(slider).toHaveAttribute('aria-valuetext', '6000 rpm')
    // "Use 18000 rpm": the planned speed
    await t.user.click(panel.getByRole('button', { name: 'Use 18000 rpm' }))
    expect(slider).toHaveAttribute('aria-valuetext', '18000 rpm')
    expect(panel.getByRole('button', { name: 'Use 18000 rpm' })).toBeDisabled()
    // off: a preset only chooses the speed Start uses (nothing sent)
    expect(t.callsOf('run.machine.spindle')).toEqual([])
    // the Probing tab shows the spindle turning behind it
    await connectAndHome(t)
    selectTab(dock.getByRole('tab', { name: 'Probing' }))
    t.machine.push({ spindle: 18000, spindleDirection: 'cw' })
    expect(await dock.findByRole('tab', { name: 'Spindle, on' })).toBeInTheDocument()
    t.machine.push({ spindle: 0 })
    expect(await dock.findByRole('tab', { name: 'Spindle' })).toBeInTheDocument()
    // DF216: the current tool in bold, under Tools in the navigator since DF1674
    const line = t.nav().querySelector('[data-current-tool]')!
    expect(line).toHaveTextContent('Current tool Flat 6 (T1)')
    expect(line.querySelector('strong')).toHaveTextContent('Flat 6')
    t.machine.progress = { done: 5, total: 20, label: `Tool: ${TOOL_OUT_TEXT}` }
    // DF1203: its diameter as jog steps
    expect(within(t.nav()).getByRole('radio', { name: '1/2 D, 3 mm' })).toBeEnabled()
    // DF785: a stop has the tool taken out for the laser: the laser from there on
    t.machine.push({
      laser: { name: 'IR 2 W', powerCheck: false },
      state: 'Hold:0',
      ...t.machine.job('programPause', { pause: 1 }),
    })
    const now = () => document.querySelector('[data-current-tool]')
    await waitFor(() => expect(now()).toHaveTextContent('Current tool Laser: IR 2 W'))
    expect(now()!.querySelector('strong')).toHaveTextContent('IR 2 W')
    t.machine.push({ state: 'Run', ...t.machine.job('streaming') })
    expect(now()).toHaveTextContent('Current tool Laser: IR 2 W')
    // DF1674: the Spindle tab and the jog pad are back in a hold
    t.machine.push({ state: 'Hold:0', ...t.machine.job('held') })
    selectTab(await dock.findByRole('tab', { name: 'Spindle' }, { timeout: 5000 }))
    await waitFor(() => expect(t.dock().querySelector('[data-planned-tool]')).toBeNull())
    expect(
      within(t.nav()).getByRole('radio', { name: '1 D: no tool known', hidden: true }),
    ).toBeDisabled()
    // … until a tool change puts one in
    t.machine.push({
      state: 'Idle',
      ...t.machine.job('toolChange', { toolChange: { n: 1, name: 'Flat 6' } }),
    })
    await waitFor(() => expect(now()).toHaveTextContent('Current tool Flat 6 (T1)'))
    await expectNoAxeViolations()
  })

  it('connects to the virtual machine; the badge, chip and Stop then show in every mode', async () => {
    const t = await renderRun()
    expect(machineGroup()).toBeNull()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    expect(t.callsOf('run.connection.open')).toEqual([
      { target: 'virtual', planId: expect.any(String), timeScale: 1 },
    ])
    const group = await screen.findByRole('group', { name: 'Machine' })
    // DF46: GRBL's start-up lock is "Needs homing", not a red alarm; Home is the primary action
    expect(within(group).getByText('Needs homing')).toHaveAttribute('data-state', 'needsHoming')
    expect(within(t.nav()).getByRole('button', { name: 'Home' })).toHaveAttribute(
      'data-variant',
      'primary',
    )
    expect(within(group).getByText('Simulation · 1×')).toBeInTheDocument()
    for (const mode of ['Design', 'Plan', 'Run']) {
      await t.user.click(screen.getByRole('radio', { name: mode }))
      expect(within(machineGroup()!).getByRole('button', { name: 'Stop' })).toBeVisible()
    }
    // in Alarm, jog and work zero say why they are disabled
    expect(within(t.nav()).getByRole('button', { name: 'Jog X+' })).toBeDisabled()
    expect(within(t.nav()).getAllByText('Home the machine first.').length).toBeGreaterThan(0)
    // hardening DF244: no probe input group on the Probing tab (the Inputs line shows the pin)
    expect(within(t.dock()).queryByRole('group', { name: 'Probe input' })).toBeNull()
    expect(within(t.dock()).queryByText('Touch plate to bit')).toBeNull()
    await expectNoAxeViolations()
  })

  it('says "Not homed" once, in the Homing header; gated controls give the reason (DF238)', async () => {
    const t = await renderRun({ plate: '10' })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    const homing = t.nav().querySelector<HTMLElement>('[data-run-homing]')!
    const once = () => {
      const all = screen.getAllByText('Not homed', { exact: true })
      expect(all).toHaveLength(1)
      expect(homing).toContainElement(all[0]!)
    }
    for (const state of ['Alarm', 'Idle'] as const) {
      // GRBL's start-up lock, then after Unlock: idle, still not homed
      if (state === 'Idle') t.machine.push({ state: 'Idle', homed: false })
      await waitFor(() => once())
      // DF344: the navigator's reason line says nothing more (the badge and the Homing header
      // say it); the gated controls keep the sentence as their description
      const reason = within(t.nav().querySelector<HTMLElement>('[data-run-reason]')!)
      expect(reason.queryByText('Home first')).toBeNull()
      // DF344: no "Needs homing" panel at the navigator's end either
      expect(within(t.nav()).queryByRole('region', { name: 'Needs homing' })).toBeNull()
      // Position: no chip; its numbers' description says it
      expect(within(inspector).queryByText('Not homed', { exact: true })).toBeNull()
      expect(
        within(inspector).getByRole('table', { name: 'Position' }),
      ).toHaveAccessibleDescription('Not homed: positions count from power-up.')
      // Start run: disabled with the reason as its description; the readiness chips say it
      const start = within(inspector).getByRole('button', { name: 'Start run' })
      expect(start).toBeDisabled()
      expect(start).toHaveAccessibleDescription('Home the machine first.')
      expect(within(inspector).queryByText('Home first')).toBeNull()
    }
    // in the lock, jog and work zero are disabled with the reason
    t.machine.push({ state: 'Alarm', homed: false })
    await waitFor(() =>
      expect(within(t.nav()).getByRole('button', { name: 'Jog X+' })).toBeDisabled(),
    )
    expect(within(t.nav()).getByRole('button', { name: 'Jog X+' })).toHaveAccessibleDescription(
      /Home the machine first\.$/,
    )
    const dro = within(inspector).getByRole('table', { name: 'Position' })
    expect(within(dro).getByRole('button', { name: 'Set X zero' })).toHaveAccessibleDescription(
      'Home the machine first.',
    )
    once()
    // the Machine settings tab's position gates: a neutral hint, the sentence described
    const settings = openSettings(t)
    const use = settings.getByRole('button', { name: 'Use current position' })
    expect(use).toBeDisabled()
    expect(use).toHaveAccessibleDescription(
      'Home the machine first: the tool setter is a machine position.',
    )
    once()
    await expectNoAxeViolations()
  })

  it('the position reads unknown until homed (DF46)', async () => {
    const t = await renderRun()
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    const dro = within(inspector).getByRole('table', { name: 'Position' })
    const cell = (name: string) => within(dro).getByRole('cell', { name })
    expect(cell('Machine position X')).toHaveTextContent('—')
    expect(dro).toHaveAccessibleDescription('Position unknown until homed.')
    // "Connect … first" is never a visible sentence (DF228 RL4): the navigator's chip says "Not
    // connected" once (and RL2: the dock's tab its own chip); the readiness chips say what a run
    // needs; the idle hint describes Start run
    expect(within(t.nav()).getAllByText('Not connected')).toHaveLength(1)
    const shownChips = within(t.dock())
      .getAllByText('Not connected')
      .filter((e) => e.closest('[role="tabpanel"]')?.hasAttribute('hidden') === false)
    expect(shownChips).toHaveLength(1)
    expect(within(inspector).getByRole('list', { name: 'Ready to run' })).toHaveTextContent(
      /Connected.*to do.*Homed.*to do.*Work zero.*to do/,
    )
    expect(within(dro).getByRole('button', { name: 'Set X zero' })).toHaveAccessibleDescription(
      'Connect to a machine first.',
    )
    expect(
      within(inspector).getByRole('button', { name: 'Start run' }),
    ).toHaveAccessibleDescription(/^No run yet/)
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    t.machine.push({ mpos: [-400, -400, -50] })
    // DF173 G3: connected and not homed, GRBL's numbers, muted, counted from power-up
    expect(cell('Machine position X')).toHaveTextContent('-400.000')
    expect(dro).toHaveAttribute('data-known', 'false')
    expect(dro).toHaveAccessibleDescription('Not homed: positions count from power-up.')
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Home' }))
    await within(machineGroup()!).findByText('Idle')
    expect(cell('Machine position X')).toHaveTextContent('-1.000')
    expect(dro).not.toHaveAccessibleDescription()
    await expectNoAxeViolations()
  })

  it('homes, jogs by the chosen step and sets the work zero', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    expect(within(t.nav()).getByText('Homed')).toBeInTheDocument()
    await t.user.click(within(t.nav()).getByRole('radio', { name: '100 mm' }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X−' }))
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog Z+' }))
    // DF88: the jog feed (2000 mm/min) on every axis (a plan without a machine: no Z cap)
    expect(t.callsOf('run.machine.jog')).toEqual([
      { by: [-100, 0, 0], feed: 2000 },
      { by: [0, 0, 100], feed: 2000 },
    ])
    // DF88: the zero buttons in the Position table, one axis each
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const dro = screen.getByRole('table', { name: 'Position' })
    for (const axis of ['X', 'Y', 'Z'])
      await t.user.click(within(dro).getByRole('button', { name: `Set ${axis} zero` }))
    expect(t.callsOf('run.workZero.set')).toEqual([
      { axes: ['x'] },
      { axes: ['y'] },
      { axes: ['z'] },
    ])
    await expectNoAxeViolations()
  })

  it('remembers the jog feed per machine and jogs at it; Z at most its max (DF88)', async () => {
    // the plan's machine comes from the library (machine fixture: X/Y 5000, Z 1000 mm/min)
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    const slider = within(t.nav()).getByRole('slider', { name: 'Jog feed' })
    expect(slider).toHaveAttribute('aria-valuemax', '5000')
    slider.focus()
    await t.user.keyboard('{ArrowRight}{ArrowRight}')
    expect(slider).toHaveAttribute('aria-valuetext', '2200 mm/min')
    const patch = t.bridge.settingsPatches.at(-1) as { jogFeed?: Record<string, number> }
    expect(Object.values(patch.jogFeed ?? {})).toEqual([2200])
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog Y+' }))
    expect(t.callsOf('run.machine.jog').at(-1)).toEqual({ by: [0, 10, 0], feed: 2200 })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog Z−' }))
    expect(t.callsOf('run.machine.jog').at(-1)).toEqual({ by: [0, 0, -10], feed: 1000 })
  })

  it('v0.5 RV1: while the spindle turns the jog uses the cutting jog feed (600 mm/min, remembered); Home waits', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    expect(within(t.nav()).getByRole('slider', { name: 'Jog feed' })).toHaveAttribute(
      'aria-valuetext',
      '2000 mm/min',
    )
    t.machine.push({ spindle: 12000, spindleDirection: 'cw' })
    const cutting = within(t.nav()).getByRole('slider', { name: 'Cutting jog feed' })
    expect(cutting).toHaveAttribute('aria-valuetext', '600 mm/min')
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Jog X+' }))
    expect(t.callsOf('run.machine.jog').at(-1)).toEqual({ by: [10, 0, 0], feed: 600 })
    cutting.focus()
    await t.user.keyboard('{ArrowLeft}')
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ cuttingJogFeed: { [t.s.machineId]: 500 } })
    // the DRO's spindle value in the accent; Home refused with the reason
    expect(within(t.nav()).getByRole('button', { name: 'Home' })).toBeDisabled()
    // off: the jog feed again
    t.machine.push({ spindle: 0 })
    expect(within(t.nav()).getByRole('slider', { name: 'Jog feed' })).toHaveAttribute(
      'aria-valuetext',
      '2000 mm/min',
    )
  })

  it('DF169: Machine settings › Tool change sets the tool-change Z (machine) and saves it', async () => {
    const t = await renderRun({ plate: '10' })
    const inspector = openSettings(t)
    expect(inspector.getByText('Tool change')).toBeInTheDocument()
    const group = inspector
    const z = group.getByRole('combobox', { name: 'Tool-change Z (machine)' })
    expect(z).toHaveValue('')
    expect(group.getByRole('combobox', { name: 'Tool-change X (machine)' })).toBeInTheDocument()
    expect(group.getByRole('combobox', { name: 'Tool-change Y (machine)' })).toBeInTheDocument()
    await typeIn(t, z, '-5{Enter}')
    await t.user.click(inspector.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(t.callsOf('library.machine.update')).toHaveLength(1))
    const update = t.callsOf('library.machine.update')[0] as { values: { toolChange?: object } }
    expect(update.values.toolChange).toEqual({ z: '-5' })
    await expectNoAxeViolations()
  })

  it('v0.5 RV2: Machine settings edits the library machine (Save, Revert) and shows the controller $$', async () => {
    const t = await renderRun({ plate: '10' })
    // DF228 RL8: the dock's last tab, not a group in the inspector
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const side = within(screen.getByRole('complementary', { name: 'Inspector' }))
    expect(side.queryByRole('region', { name: 'Machine settings' })).toBeNull()
    expect(side.queryByRole('button', { name: 'Machine settings' })).toBeNull()
    expect(within(t.dock()).getAllByRole('tab').at(-1)).toHaveTextContent('Machine settings')
    const inspector = openSettings(t)
    // the bar: the library machine, Revert and Save (disabled without a draft)
    const bar = within(
      screen
        .getByRole('tabpanel', { name: 'Machine settings' })
        .querySelector('[data-settings-bar]')!,
    )
    expect(bar.getByText('Library machine')).toBeInTheDocument()
    expect(bar.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(bar.getByRole('button', { name: 'Revert' })).toBeDisabled()
    // the sub-groups are the tab's own groups (h3), in the doc's order
    expect(inspector.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Probe',
      'Travel',
      // DF198 BH7: the bed's holes after Travel (collapsed, its summary in the heading)
      'Bed holes· None',
      'Homing and limits',
      'Tool change',
      'Tool setter',
      'Max rate',
      // DF581: the acceleration after the max rate, as the Library editor (DF562)
      'Acceleration (mm/s²)',
      'Spindle',
    ])
    const accel = (a: string) =>
      inspector.getByLabelText(`Acceleration ${a}`, { selector: 'input' })
    expect(accel('X')).toHaveValue('')
    expect(accel('X')).toHaveAttribute('placeholder', 'Assumed: 200')
    expect(accel('Z')).toHaveAttribute('placeholder', 'Assumed: 100')
    const plate = inspector.getByRole('combobox', { name: 'Touch plate thickness' })
    expect(plate).toHaveValue('10')
    // DF228: the label on screen, the plan-copy sentence behind its (i)
    expect(
      inspector.getByRole('button', { name: 'About Library machine' }),
    ).toHaveAccessibleDescription(/plan uses its own copy/)
    // a draft: Unsaved, Revert drops it
    await t.user.clear(plate)
    await typeIn(t, plate, '12{Enter}')
    expect(bar.getByText('Unsaved')).toBeInTheDocument()
    await t.user.click(inspector.getByRole('button', { name: 'Revert' }))
    expect(inspector.getByRole('combobox', { name: 'Touch plate thickness' })).toHaveValue('10')
    expect(inspector.queryByText('Unsaved')).toBeNull()
    // Save: one library.machine.update; Probe Z then uses the library machine's plate
    const again = inspector.getByRole('combobox', { name: 'Touch plate thickness' })
    await t.user.clear(again)
    await typeIn(t, again, '12{Enter}')
    await t.user.click(inspector.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(inspector.queryByText('Unsaved')).toBeNull())
    const update = t.callsOf('library.machine.update').at(-1) as {
      id: string
      values: { probePlateThickness?: string }
    }
    expect(update.id).toBe(t.s.machineId)
    expect(update.values.probePlateThickness).toBe('12')
    // main's library broadcast (the fake bridge does not send it by itself)
    act(() =>
      t.bridge.emitLibraryChange({
        kind: 'machine',
        id: t.s.machineId,
        change: 'updated',
        revision: 3,
      }),
    )
    expect(await within(t.dock()).findByText(/Touch plate 12\.000 mm/)).toBeInTheDocument()
    await expectNoAxeViolations()

    // connected: the controller's $$ read-only, a difference with its line to copy
    t.bridge.handle('run.settings.check', () =>
      ok({
        settings: { '20': 1, '22': 1, '110': 4000, '111': 5000, '999': 3 },
        // DF174: the developer's controller's $I
        controller: {
          version: '1.1f.20250929',
          options: { letters: 'VMZHL', blocks: 35, rx: 254 },
        },
      }),
    )
    await connectAndHome(t)
    const table = within(await inspector.findByRole('table', { name: 'Controller settings' }))
    expect(table.getByRole('rowheader', { name: /\$110 X max rate/ })).toBeInTheDocument()
    // DF229 HL2: each GRBL setting with its name and an (i) holding its help tip (no sentence on
    // screen); a fork's own without
    const row110 = table.getByRole('rowheader', { name: /\$110/ })
    expect(row110).toHaveTextContent(/^\$110.*X max rate$/)
    expect(row110.querySelector('[data-setting-description]')).toBeNull()
    expect(
      within(row110).getByRole('button', { name: 'About $110 X max rate' }),
    ).toHaveAccessibleDescription(/Max X rate, also for G0 rapids\..*GRBL setting 110\./)
    for (const r of table.getAllByRole('rowheader').filter((h) => /\$\d+ \S/.test(h.textContent)))
      expect(within(r).getByRole('button', { name: /^About \$\d+ / })).toBeInTheDocument()
    expect(table.getByRole('rowheader', { name: /\$999/ }).textContent).toBe('$999 ')
    // DF174: the controller info: firmware, build options by name, buffers, the forced origin
    const info = within(inspector.getByRole('region', { name: 'Controller' }))
    expect(info.getByText('Grbl 1.1f.20250929')).toBeInTheDocument()
    expect(info.getByText(/Z Homing force origin/)).toBeInTheDocument()
    expect(info.getByText(/L Homing lock at power-up disabled/)).toBeInTheDocument()
    expect(info.getByText('planner 35 blocks · RX buffer 254 bytes')).toBeInTheDocument()
    expect(info.getByText(/Machine 0 is the homed position/)).toBeInTheDocument()
    const differs = table.getByRole('row', { name: /\$110/ })
    expect(differs).toHaveAttribute('data-differs')
    // DF233: the controller's value is a field (with its unit)
    expect(within(differs).getByRole('textbox', { name: '$110 X max rate' })).toHaveValue('4000')
    expect(differs).toHaveTextContent('mm/min')
    expect(differs).toHaveTextContent('5000 mm/min')
    expect(table.getByRole('row', { name: /\$111/ })).not.toHaveAttribute('data-differs')
    expect(table.getByRole('row', { name: /\$999/ })).toHaveTextContent('—')
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await t.user.click(table.getByRole('button', { name: 'Copy $110=5000' }))
    expect(write).toHaveBeenCalledWith('$110=5000')
    write.mockRestore()
    await expectNoAxeViolations()
  })

  it('DF233: edits controller settings: pending list, invalid labels, confirm old → new, results', async () => {
    const t = await renderRun({ plate: '10' })
    const panel = openSettings(t)
    let settings: Record<string, number> = { '10': 1, '20': 1, '22': 1, '110': 4000, '111': 5000 }
    t.bridge.handle('run.settings.check', () => ok({ settings }))
    t.bridge.handle('run.settings.write', (a) => {
      const { changes } = a as { changes: { n: number; value: number }[] }
      const results = changes.map((c) => ({
        n: c.n,
        from: settings[String(c.n)],
        to: c.value,
        status: c.n === 111 ? 'error' : 'written',
        readBack: c.n === 111 ? settings['111'] : c.value,
        ...(c.n === 111 ? { error: { code: 3, text: 'Bad' } } : {}),
      }))
      settings = {
        ...settings,
        ...Object.fromEntries(changes.filter((c) => c.n !== 111).map((c) => [c.n, c.value])),
      }
      return ok({ results, settings, warnings: [] })
    })
    t.bridge.handle('library.machine.settings.preview', () => ok({ changes: [] }))
    await connectAndHome(t)
    const table = within(await panel.findByRole('table', { name: 'Controller settings' }))
    const x = table.getByRole('textbox', { name: '$110 X max rate' })
    const y = table.getByRole('textbox', { name: '$111 Y max rate' })
    const write = () => panel.getByRole('button', { name: /^Write \d+ setting/ })
    expect(write()).toBeDisabled()
    // a bad value: its short label, Write refused with a chip
    await t.user.clear(x)
    await typeIn(t, x, '0')
    expect(table.getByRole('row', { name: /\$110/ })).toHaveAttribute('data-invalid')
    expect(table.getByText('1–1000000 mm/min')).toBeInTheDocument()
    expect(panel.getByText('Invalid values')).toBeInTheDocument()
    // two good values: pending rows and the list
    await t.user.clear(x)
    await typeIn(t, x, '4500')
    await t.user.clear(y)
    await typeIn(t, y, '5200')
    expect(table.getByRole('row', { name: /\$110/ })).toHaveAttribute('data-pending')
    expect(panel.getByText('2 pending')).toBeInTheDocument()
    const list = within(panel.getByRole('list', { name: 'Pending changes' }))
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '$110 X max rate 4000 → 4500 mm/min',
      '$111 Y max rate 5000 → 5200 mm/min',
    ])
    await expectNoAxeViolations()
    // the confirmation lists old → new; Write sends both
    await t.user.click(write())
    const dialog = within(await screen.findByRole('alertdialog'))
    expect(dialog.getByText('$110 X max rate 4000 → 4500 mm/min')).toBeInTheDocument()
    await expectNoAxeViolations()
    await t.user.click(dialog.getByRole('button', { name: 'Write 2 settings' }))
    await waitFor(() => expect(panel.getByText('1 written · 1 failed')).toBeInTheDocument())
    expect(t.callsOf('run.settings.write').at(-1)).toMatchObject({
      changes: [
        { n: 110, value: 4500 },
        { n: 111, value: 5200 },
      ],
      reason: 'edit',
    })
    const rows = table.getAllByRole('row')
    const x110 = rows.find((r) => r.textContent?.startsWith('$110'))!
    expect(x110.querySelector('[data-setting-result]')).toHaveAttribute(
      'data-setting-result',
      'written',
    )
    const y111 = rows.find((r) => r.textContent?.startsWith('$111'))!
    expect(y111).toHaveTextContent('error:3')
    expect(panel.queryByRole('list', { name: 'Pending changes' })).toBeNull()
  })

  it('remembers the jog step and feed per machine across restarts (DF140)', async () => {
    const t = await renderRun({ plate: '10' })
    await t.user.click(within(t.nav()).getByRole('radio', { name: '50 mm' }))
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ jogStep: { [t.s.machineId]: { step: 50 } } })
    t.unmount()
    // a restart: the window starts from the saved settings
    const r = await renderRun({
      plate: '10',
      settings: (id) => ({
        jogStep: { [id]: { step: 2.5, custom: 2.5 } },
        jogFeed: { [id]: 1500 },
      }),
    })
    const presets = within(r.nav()).getByRole('radiogroup', { name: 'Jog step presets' })
    expect(within(presets).queryByRole('radio', { checked: true })).toBeNull()
    expect(within(r.nav()).getByRole('textbox', { name: 'Custom jog step (mm)' })).toHaveValue(
      '2.5',
    )
    expect(within(r.nav()).getByRole('slider', { name: 'Jog feed' })).toHaveAttribute(
      'aria-valuetext',
      '1500 mm/min',
    )
    await connectAndHome(r)
    await r.user.click(within(r.nav()).getByRole('button', { name: 'Jog X+' }))
    expect(r.callsOf('run.machine.jog').at(-1)).toEqual({ by: [2.5, 0, 0], feed: 1500 })
  })

  it('without a library machine the jog step is remembered app-wide (DF140)', async () => {
    const t = await renderRun()
    await t.user.click(within(t.nav()).getByRole('radio', { name: '5 mm' }))
    expect(t.bridge.settingsPatches.at(-1)).toEqual({ jogStep: { '*': { step: 5 } } })
  })

  // DF173 G9: `$X` moves nothing and the position stays shown: no confirmation
  it('unlock unlocks at once, without a confirmation', async () => {
    const t = await renderRun()
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('group', { name: 'Machine' })
    await t.user.click(within(t.nav()).getByRole('button', { name: 'Unlock' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(t.callsOf('run.machine.unlock')).toHaveLength(1)
  })

  // DF173 G6: a controller built with H homes one axis at a time
  // DF262: Home X, Y, Z sit in the menu of Home's caret (a split button)
  it('Home X, Y, Z on a controller with single-axis homing', async () => {
    const t = await renderRun({ settings: () => ({ advancedUser: true }) })
    await connectAndHome(t)
    const nav = within(t.nav())
    expect(nav.queryByRole('button', { name: 'Home one axis' })).toBeNull()
    t.machine.push({ singleAxisHoming: true, homed: false, homedAxes: ['Z'] })
    expect(nav.getByText('Homed: Z')).toBeInTheDocument()
    expect(nav.queryByRole('button', { name: 'Home X' })).toBeNull()
    const caret = nav.getByRole('button', { name: 'Home one axis' })
    expect(caret).toHaveAttribute('aria-haspopup', 'menu')
    caret.focus()
    await t.user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: 'Home one axis' })
    await expectNoAxeViolations()
    await t.user.click(within(menu).getByRole('menuitem', { name: 'Home X' }))
    await waitFor(() => expect(t.callsOf('run.machine.home').at(-1)).toEqual({ axis: 'X' }))
    // the gate of Home holds for the caret too (a pressed switch of unknown end)
    t.machine.push({ state: 'Idle', pins: 'X' })
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    expect(nav.getByRole('button', { name: 'Home one axis' })).toBeDisabled()
  })

  // DF173 G4: a pressed switch of unknown end: Home waits; an advanced user may "Home anyway"
  it('Home anyway with a pressed switch of unknown end, for an advanced user', async () => {
    const t = await renderRun({ settings: () => ({ advancedUser: true }) })
    await connectAndHome(t)
    t.machine.push({ state: 'Idle', pins: 'X' })
    const nav = within(t.nav())
    expect(nav.getByRole('button', { name: 'Home' })).toBeDisabled()
    await t.user.click(await nav.findByRole('button', { name: 'Home anyway' }))
    await waitFor(() => expect(t.callsOf('run.machine.home').at(-1)).toEqual({ force: true }))
    t.machine.push({ state: 'Idle', pins: 'X', switchEnds: { X: 1 } })
    expect(nav.queryByRole('button', { name: 'Home anyway' })).toBeNull()
    expect(nav.getByRole('button', { name: 'Home' })).toBeEnabled()
  })

  // DF173 G2: a hard limit waiting for its reset: one "Reset and unlock" in place of Unlock
  it('a pending hard limit offers Reset and unlock in one click', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    t.machine.push({ state: 'Alarm', alarm: { code: 1, text: 'Hard limit' } })
    const nav = within(t.nav())
    const button = await nav.findByRole('button', { name: 'Reset and unlock' })
    expect(nav.queryByRole('button', { name: 'Unlock' })).toBeNull()
    await t.user.click(button)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(t.callsOf('run.machine.resetUnlock')).toHaveLength(1)
  })

  it('DF227 SM6: in a simulation the pre-flight lays the setup before its check', async () => {
    const t = await renderRun()
    t.bridge.handle('run.simulation.stock', () => ({ ok: true, value: {}, revision: 0 }))
    await connectAndHome(t)
    t.machine.push({ simulation: { cell: 0.5, removedVolume: 0, findings: [], revision: 1 } })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    await within(preflight).findByText('Inside the travel at this work zero.')
    // the stock the run will cut, before the soft-limit check and "Zero at stock corner"
    const order = t.bridge.calls
      .map((c) => c.name)
      .filter((n) => n === 'run.simulation.stock' || n === 'run.job.check')
    expect(order).toEqual(['run.simulation.stock', 'run.job.check'])
    const [check] = t.callsOf('run.job.check') as { setupId: string }[]
    expect(t.callsOf('run.simulation.stock')).toEqual([
      { lay: { planId: t.plan().id, setupId: check!.setupId } },
    ])
  })

  it('starts through the pre-flight dialog; progress, Escape = feed hold, resume, stop', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = screen.getByRole('dialog', { name: 'Start run?' })
    expect(within(preflight).getAllByRole('listitem').length).toBeGreaterThan(0)
    expect(within(preflight).getByText('Simulation at 1×')).toBeInTheDocument()
    const start = within(preflight).getByRole('button', { name: 'Start simulation' })
    // DF46: the soft-limit result, then Start run is enabled and focused
    await within(preflight).findByText('Inside the travel at this work zero.')
    await waitFor(() => expect(start).toHaveFocus())
    // DF129 RC3: the first check also reads the program for "Start at"
    expect(t.callsOf('run.job.check')).toEqual([
      { planId: t.plan().id, setupId: expect.any(String), program: true },
    ])
    expect(within(preflight).getByRole('combobox', { name: 'Start at' })).toHaveTextContent(
      'Beginning',
    )
    await expectNoAxeViolations()
    await t.user.click(start)
    expect(t.callsOf('run.job.start')).toHaveLength(1)

    t.machine.progress = { done: 5, total: 20, label: 'pocket1 · tool 1: Flat 6' }
    await within(inspector).findByText('Line 5 / 20')
    expect(within(inspector).getByText('pocket1 · tool 1: Flat 6')).toBeInTheDocument()
    expect(within(inspector).getByText('01:05')).toBeInTheDocument()
    expect(within(inspector).getByRole('progressbar', { name: 'Run progress' })).toHaveAttribute(
      'aria-valuenow',
      '5',
    )
    const group = machineGroup()!
    expect(within(group).getByText('Running')).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: 'Feed hold' })).toBeInTheDocument()

    // Escape holds the feed wherever the focus is
    await t.user.keyboard('{Escape}')
    expect(t.callsOf('job.pause')).toEqual([{ jobId: 'run-1' }])
    await within(group).findByText('Feed hold', { selector: '[data-state]' })
    // resume only while held; never a single key
    await t.user.click(within(group).getByRole('button', { name: 'Resume' }))
    expect(t.callsOf('job.resume')).toEqual([{ jobId: 'run-1' }])
    // DF82: while the hold still decelerates (Hold:1) Resume waits, the badge says "Holding…"
    t.machine.push({ state: 'Hold:1', job: { ...t.machine.status.job!, phase: 'held' } })
    await within(group).findByText('Holding…', { selector: '[data-state]' })
    expect(within(group).getByRole('button', { name: 'Resume' })).toBeDisabled()
    t.machine.push({ state: 'Hold:0' })
    await waitFor(() =>
      expect(within(group).getByRole('button', { name: 'Resume' })).not.toBeDisabled(),
    )
    // stop is never confirmed
    await t.user.click(within(group).getByRole('button', { name: 'Stop' }))
    expect(t.callsOf('job.abort')).toEqual([{ jobId: 'run-1' }])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('pre-flight "Start at": the tool wait names the floor its tool is zeroed on (DF718)', async () => {
    const t = await renderRun()
    const marker = TWO_PASSES.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE'))
    t.machine.planLines = TWO_PASSES.toSpliced(
      marker,
      0,
      '(Z0 for tool 1: Facing 1 floor, 0.50 below the stock top)',
      '(Touch off Z here, X20 Y15: set Z0 on that surface)',
    )
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = within(screen.getByRole('dialog', { name: 'Start run?' }))
    await preflight.findByText('Inside the travel at this work zero.')
    await t.user.click(preflight.getByRole('combobox', { name: 'Start at' }))
    await t.user.click(screen.getByRole('option', { name: /· Pass 2 · line 17$/ }))
    // (never the spot, DF1692)
    const place = 'on Facing 1 floor, 0.50 below the stock top'
    const leadIn = within(await preflight.findByRole('region', { name: 'Lead-in' }))
    expect(leadIn.getAllByRole('listitem')[1]).toHaveTextContent(
      `Waits at tool 1 (the tool-change dialog): set Z zero ${place}.`,
    )
    expect(
      preflight.getByText(
        `Nothing cuts before you continue: check or change the bit, set Z zero ${place} (Probe Z or Set Z zero here), then Continue.`,
      ),
    ).toBeInTheDocument()
  })

  it('pre-flight "Start at": a pass start, the lead-in with its tool wait, a risky line, the start (DF129 RC3)', async () => {
    const t = await renderRun()
    await connectAndHome(t)
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = screen.getByRole('complementary', { name: 'Inspector' })
    await t.user.click(within(inspector).getByRole('button', { name: 'Start run' }))
    const preflight = within(screen.getByRole('dialog', { name: 'Start run?' }))
    await preflight.findByText('Inside the travel at this work zero.')
    // a pass start from the list, grouped by its operation
    await t.user.click(preflight.getByRole('combobox', { name: 'Start at' }))
    // DF248: each option names its operation too
    expect(
      screen.getByRole('option', { name: 'Pocket 1 · Operation start · line 10' }),
    ).toBeInTheDocument()
    await t.user.click(screen.getByRole('option', { name: /· Pass 2 · line 15$/ }))
    expect(await preflight.findByText('The run first waits at tool 1: Flat 6')).toBeInTheDocument()
    expect(t.callsOf('run.job.check').at(-1)).toMatchObject({ fromLine: 15 })
    expect(t.callsOf('run.job.check').at(-1)).not.toHaveProperty('program')
    expect(
      preflight.getByText('Lines 1–14 are skipped: the machine runs from line 15 on.'),
    ).toBeInTheDocument()
    const leadIn = within(preflight.getByRole('region', { name: 'Lead-in' }))
    expect(leadIn.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Spindle and coolant off, then straight up to the tool-change height.',
      'Waits at tool 1 (the tool-change dialog).',
      'Spindle on at 18,000 rpm, then waits 3 s for it to spin up.',
      'Rapid to X 10 Y 10 mm at the top.',
      'Rapid down to Z 5 mm.',
      'Runs the program from line 15.',
    ])
    // the gCode panel behind the dialog (inert while it is open): lines before the start
    // skipped, the start line marked
    const list = document.querySelector('[data-gcode-panel] [role="list"]')!
    expect(list.querySelector('[aria-current="location"]')).toHaveAttribute('data-line', '15')
    expect(list.querySelector('[data-line="14"]')).toHaveAttribute('data-state', 'skipped')
    const start = preflight.getByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(start).toBeEnabled())
    await expectNoAxeViolations()

    // any line behind "Choose a line…": inside the ramp, in the material
    await t.user.click(preflight.getByRole('combobox', { name: 'Start at' }))
    await t.user.click(screen.getByRole('option', { name: 'Choose a line…' }))
    const field = preflight.getByRole('textbox', { name: 'Line' })
    await t.user.clear(field)
    await t.user.type(field, '16{Enter}')
    expect(
      await preflight.findByText(
        /^This line is part of a ramp; starting here plunges straight down/,
      ),
    ).toBeInTheDocument()
    expect(
      preflight.getByText(/^The line starts in the material at Z -1\.500 mm/),
    ).toBeInTheDocument()
    expect(preflight.getByText(/^Line 16 is not an operation or pass start/)).toBeInTheDocument()
    // allowed after reading; the ramp's first line a click away
    await waitFor(() =>
      expect(preflight.getByRole('button', { name: 'Start at line 16' })).toBeEnabled(),
    )
    await expectNoAxeViolations()
    await t.user.click(preflight.getAllByRole('button', { name: 'Start at line 15' })[0]!)
    expect(preflight.getByRole('combobox', { name: 'Start at' })).toHaveTextContent(
      'Pass 2 · line 15',
    )
    const go = preflight.getByRole('button', { name: 'Start at line 15' })
    await waitFor(() => expect(go).toBeEnabled())
    await t.user.click(go)
    expect(t.callsOf('run.job.start')).toEqual([
      { planId: t.plan().id, setupId: expect.any(String), fromLine: 15, programHash: 'hash-1' },
    ])
  })
})
