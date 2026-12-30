// @module-tag heavy
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import {
  createFakeBridge,
  designDispatcher,
  fixtureDispatcher,
  type FakeBridge,
} from '../test/bridge'
import { cssRule } from '../test/css'
import { untipped } from '../test/help-coverage'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { APP_NAME } from '../../../shared/identity'
import { createShell, ShellProvider } from './ShellContext'

// WebGL does not run in jsdom: the canvas and the scene are stubbed (ui.md#testing)
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

function renderShell(bridge: FakeBridge = createFakeBridge()) {
  const shell = createShell(bridge)
  return {
    bridge,
    shell,
    ...renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    ),
  }
}

/** A project without a part opens the Stock dialog by itself (D45); these tests close it. */
async function closeStockDialog(user: { keyboard: (keys: string) => Promise<void> }) {
  const dialog = await screen.findByRole('dialog', { name: 'Stock' })
  await user.keyboard('{Escape}')
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
}

afterEach(() => {
  delete document.documentElement.dataset['theme']
  delete document.documentElement.dataset['motion']
  document.title = ''
})

describe('AppShell', () => {
  it('lays out the landmarks: toolbar, modes, navigator, viewport, status bar', async () => {
    renderShell()
    expect(screen.getByRole('banner', { name: 'Main toolbar' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Modes' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Navigator' })).toBeInTheDocument()
    expect(
      within(screen.getByRole('main', { name: 'Viewport' })).getByRole('region', {
        name: '3D viewport',
      }),
    ).toBeInTheDocument()
    const status = screen.getByRole('contentinfo', { name: 'Status bar' })
    expect(await within(status).findByText('No project')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'No project open' })).toBeInTheDocument()
    expect(document.title).toBe(APP_NAME)
  })

  it('paints the side background on the side panels’ scroll box (DF893 PR6)', () => {
    renderShell()
    // the scroll box is the resizable panel around each side: content past the first screen
    // height lies on it, so it carries the side's background (it showed the window's before)
    // (jsdom's window is narrow: the inspector overlays there, so the navigator stands for both)
    expect(screen.getByRole('navigation', { name: 'Navigator' }).parentElement).toHaveClass(
      'sidePanel',
    )
    expect(cssRule('src/renderer/src/shell/AppShell.module.css', '.sidePanel')).toEqual({
      background: 'var(--bg-app)',
    })
  })

  it('keeps the scroll bar’s place in Design’s and Plan’s side panels (UI1)', async () => {
    const { user } = renderShell()
    const box = () => screen.getByRole('navigation', { name: 'Navigator' }).parentElement
    expect(box()).toHaveClass('sideScroll')
    expect(cssRule('src/renderer/src/shell/AppShell.module.css', '.sideScroll')).toEqual({
      overflow: 'hidden auto !important',
      'scrollbar-gutter': 'stable',
    })
    // Run's panel scrolls inside and keeps the place itself: not twice
    await user.click(screen.getByRole('radio', { name: 'Run' }))
    await waitFor(() => expect(box()).not.toHaveClass('sideScroll'))
    expect(cssRule('src/renderer/src/ui/base.css', '*')).toEqual({
      'scrollbar-width': 'thin',
      'scrollbar-color': 'var(--border-control) transparent',
    })
  })

  it('switches modes by the switcher and by Ctrl/Cmd+1/2/3, not while typing', async () => {
    const { user } = renderShell()
    const mode = (name: string) => screen.getByRole('radio', { name })
    await user.click(mode('Plan'))
    expect(mode('Plan')).toBeChecked()
    expect(screen.getByRole('heading', { name: 'Plan', level: 2 })).toBeInTheDocument()
    await user.keyboard('{Control>}3{/Control}')
    expect(mode('Run')).toBeChecked()
    await user.keyboard('{Control>}1{/Control}')
    expect(mode('Design')).toBeChecked()

    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    await user.keyboard('{Control>}2{/Control}')
    expect(mode('Design')).toBeChecked()
    input.remove()
  })

  it('opens a project file in the mode it was left in and remembers the next one (DF362)', async () => {
    const bridge = createFakeBridge()
    bridge.projectViews.set('/p/bracket.dfyom', { mode: 'run' })
    bridge.bind(fixtureDispatcher('Bracket'), 'p1', { file: '/p/bracket.dfyom' })
    const { user } = renderShell(bridge)
    const mode = (name: string) => screen.getByRole('radio', { name })
    await waitFor(() => expect(mode('Run')).toBeChecked())
    await user.keyboard('{Control>}2{/Control}')
    await waitFor(() =>
      expect(bridge.projectViews.get('/p/bracket.dfyom')).toEqual({ mode: 'plan' }),
    )
    // another file whose plan is gone opens in Design
    bridge.projectViews.set('/p/plate.dfyom', { mode: 'plan', planId: 'gone' })
    act(() => bridge.bind(fixtureDispatcher('Plate'), 'p2', { file: '/p/plate.dfyom' }))
    // Design opens the Stock dialog of a project without a part
    await closeStockDialog(user)
    expect(mode('Design')).toBeChecked()
    await waitFor(() =>
      expect(bridge.projectViews.get('/p/plate.dfyom')).toEqual({ mode: 'design' }),
    )
  })

  it('a project without a file is remembered from its first save on (DF362)', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher('Bracket'), 'p1')
    const { user } = renderShell(bridge)
    await closeStockDialog(user)
    await user.keyboard('{Control>}3{/Control}')
    expect(screen.getByRole('radio', { name: 'Run' })).toBeChecked()
    expect(bridge.projectViews.size).toBe(0)
  })

  it('shows the bound project: title, save state, unit system; edits arrive by the replica', async () => {
    const bridge = createFakeBridge()
    const d = fixtureDispatcher('Bracket')
    bridge.bind(d, 'p1', { file: '/p/bracket.dfyom' })
    const { user } = renderShell(bridge)
    await closeStockDialog(user)
    const status = screen.getByRole('contentinfo', { name: 'Status bar' })
    expect(await within(status).findByText('Saved')).toBeInTheDocument()
    expect(within(status).getByText('Unit system: millimetres')).toBeInTheDocument()
    expect(document.title).toBe('Bracket')

    // an edit (any source) reaches the window through the patch stream
    await act(async () => {
      await bridge.call('project.name.update', { name: 'Plate' })
    })
    await waitFor(() => expect(document.title).toBe('Plate — Edited'))
    expect(within(status).getByText('Unsaved changes')).toBeInTheDocument()

    // undo names the step, then reverts it through history.undo
    const undo = await screen.findByRole('button', { name: 'Undo Rename project' })
    await user.click(undo)
    // undo is a commit too: the revision moved past the save, so still edited
    await waitFor(() => expect(document.title).toBe('Bracket — Edited'))
    expect(await screen.findByRole('button', { name: 'Redo Rename project' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()

    // shortcuts dispatch the same commands
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}')
    await waitFor(() => expect(document.title).toBe('Plate — Edited'))
    await user.keyboard('{Control>}z{/Control}')
    await waitFor(() => expect(document.title).toBe('Bracket — Edited'))
  })

  it('an undo in Plan that reverts a Design edit names it with its mode; Show switches (DF356)', async () => {
    const bridge = createFakeBridge()
    bridge.bind(await designDispatcher())
    const { user, shell } = renderShell(bridge)
    await closeStockDialog(user)
    const stock = await bridge.call('library.stock.add', {
      values: {
        name: 'Ply',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '10',
        material: { name: 'Birch ply', class: 'sheetGood' },
      },
    })
    if (!stock.ok) throw new Error('stock')
    await act(async () => {
      await bridge.call('design.part.add', {
        name: 'Tray',
        stockLibraryItemId: (stock.value as { id: string }).id,
      })
    })
    act(() => shell.ui.getState().setMode('plan'))
    await user.click(await screen.findByRole('button', { name: /^Undo Add part/ }))
    const toast = await screen.findByText(/^Undid Add part.* · Design$/)
    expect(shell.ui.getState().mode).toBe('plan')
    const status = toast.closest('li') as HTMLElement
    await user.click(within(status).getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(shell.ui.getState().mode).toBe('design'))
    await waitFor(() => expect(screen.queryByText(/^Undid Add part/)).toBeNull())
  })

  it('has New / Open / Save in the toolbar; Save shows unsaved changes (DF14)', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher('Bracket'), 'p1', { file: '/p/bracket.dfyom' })
    const { user, shell } = renderShell(bridge)
    await closeStockDialog(user)
    const file = screen.getByRole('toolbar', { name: 'File' })
    expect(within(file).getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(within(file).getByRole('button', { name: 'Open project…' })).toBeEnabled()
    // New project… opens the same dialog as File → New project…
    await user.click(within(file).getByRole('button', { name: 'New project…' }))
    expect(shell.files.getState().dialog).toEqual({ kind: 'new' })
    await act(async () => shell.files.getState().closeDialog())
    await act(async () => {
      await bridge.call('project.name.update', { name: 'Plate' })
    })
    const save = await within(file).findByRole('button', { name: 'Save (unsaved changes)' })
    await user.click(save)
    await waitFor(() => expect(bridge.calls.some((c) => c.name === 'project.save')).toBe(true))
  })

  it('disables Save without a project (DF14)', async () => {
    renderShell()
    const file = await screen.findByRole('toolbar', { name: 'File' })
    expect(within(file).getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('names the agent when the top step is not the user’s', async () => {
    const bridge = createFakeBridge()
    const d = fixtureDispatcher()
    bridge.bind(d)
    const { user } = renderShell(bridge)
    await closeStockDialog(user)
    await act(async () => {
      const agent = { kind: 'agent', id: 'http-1' } as const
      const r = await d.dispatch('project.name.update', { name: 'X' }, agent, {
        expectedRevision: d.revision,
      })
      expect(r.isOk()).toBe(true)
    })
    expect(
      await screen.findByRole('button', { name: 'Undo Rename project – by agent' }),
    ).toBeInTheDocument()
  })

  it('sends a mode without its input to the mode that makes it', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher())
    const { user } = renderShell(bridge)
    await closeStockDialog(user)
    // Run needs no plan: manual control of a library machine (DF31)
    await user.click(screen.getByRole('radio', { name: 'Run' }))
    expect(await screen.findByRole('combobox', { name: 'Plan' })).toHaveTextContent(
      'No plan (manual control)',
    )
    await user.click(screen.getByRole('radio', { name: 'Plan' }))
    await user.click(await screen.findByRole('button', { name: 'Go to Design' }))
    expect(screen.getByRole('radio', { name: 'Design' })).toBeChecked()
  })

  it('applies and persists the settings: theme, reduced motion, local agents', async () => {
    const { user, bridge } = renderShell()
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    // DF962: the version, without scrolling, in the footer
    expect(within(dialog).getByText(`${APP_NAME} 1.2.3`)).toBeVisible()
    // DF1528: tabs, General first, their groups with the inspectors' header style (DF110 S6)
    const tab = (name: string) => user.click(within(dialog).getByRole('tab', { name }))
    const groups = () =>
      within(dialog)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent)
    expect(
      within(dialog)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['General', 'Design', 'Run', 'Hotkeys'])
    expect(groups()).toEqual(['Appearance', 'Agents', 'Functions'])
    expect(
      within(within(dialog).getByRole('region', { name: 'Appearance' })).getByRole('switch', {
        name: 'Reduce motion',
      }),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.dataset['theme']).toBe('dark')
    await user.click(within(dialog).getByRole('switch', { name: 'Reduce motion' }))
    expect(document.documentElement.dataset['motion']).toBe('reduce')
    // PW16: Show why, off by default
    const why = within(dialog).getByRole('switch', { name: 'Show why' })
    expect(why).not.toBeChecked()
    await user.click(why)
    const agents = within(dialog).getByRole('switch', { name: 'Allow local agents to connect' })
    expect(agents).toBeChecked()
    expect(agents).toHaveAccessibleDescription(/port 41234/)
    await user.click(agents)
    expect(bridge.settingsPatches).toEqual([
      { theme: 'dark' },
      { reduceMotion: true },
      { showWhy: true },
      { allowLocalAgents: false },
    ])
    await user.click(within(dialog).getByRole('radio', { name: 'System' }))
    expect(document.documentElement.dataset['theme']).toBeUndefined()
    await tab('Design')
    expect(groups()).toEqual(['Editing', 'Snapping'])
    // the default anchor of new pockets and profiles: nine points named from above (task F2)
    const anchor = within(dialog).getByRole('radiogroup', { name: 'Default anchor' })
    expect(within(anchor).getByRole('radio', { name: 'Centre' })).toBeChecked()
    await user.click(within(anchor).getByRole('radio', { name: 'Front left' }))
    expect(bridge.settingsPatches.at(-1)).toEqual({ defaultAnchor: { u: 'min', v: 'min' } })
    expect(within(anchor).getByRole('radio', { name: 'Front left' })).toBeChecked()
    // auto-apply after a quiet spell (DF28): 10 s by default, Off turns it off
    const auto = within(dialog).getByRole('combobox', { name: 'Auto-apply after' })
    expect(auto).toHaveTextContent('10 s')
    await user.click(auto)
    await user.click(await screen.findByRole('option', { name: 'Off' }))
    expect(bridge.settingsPatches.at(-1)).toEqual({ autoApplyDelay: 0 })
    await tab('Run')
    expect(groups()).toEqual(['Safety', 'During a run', 'Height maps'])
    // DF143: "Advanced user", off by default; the back-off distance shows for everyone (DF173 G2)
    const advanced = within(dialog).getByRole('switch', { name: 'Advanced user' })
    expect(advanced).not.toBeChecked()
    expect(advanced).toHaveAccessibleDescription(/^Fewer questions .* counts as air/)
    expect(within(dialog).getByRole('combobox', { name: 'Back-off distance' })).toBeVisible()
    await user.click(advanced)
    expect(bridge.settingsPatches.at(-1)).toEqual({ advancedUser: true })
    expect(advanced).toBeChecked()
    // DF177: the controller's work zero before homing, off by default, with its warning
    const stored = within(dialog).getByRole('switch', {
      name: 'Use the controller’s work zero before homing',
    })
    expect(stored).not.toBeChecked()
    expect(stored).toHaveAccessibleDescription(
      /Right only if the machine was switched on at its home/,
    )
    await user.click(stored)
    expect(bridge.settingsPatches.at(-1)).toEqual({ storedWorkZeroUnhomed: true })
    await expectNoAxeViolations()
  })

  it('follows settings changed in another window', async () => {
    const { bridge } = renderShell()
    act(() =>
      bridge.emitSettings({
        theme: 'light',
        reduceMotion: false,
        showWhy: false,
        allowLocalAgents: true,
        panelSizes: {},
        defaultAnchor: { u: 'centre', v: 'centre' },
        libraryUnits: 'mm',
        libraryGroups: {},
        snapGrid: { mm: 1, inch: 1 / 16 },
        autoApplyDelay: 10,
        sidePanels: {},
        lastMachine: null,
        lastStock: null,
        jogKeys: 'game',
        hotkeys: {},
        customJogKeys: {},
        skipHomeConfirm: [],
        autoReconnect: true,
        holdSpindleStop: false,
        probeToneMuted: false,
        advancedUser: false,
        experimental: false,
        storedWorkZeroUnhomed: false,
        limitBackOff: 3,
        jogFeed: {},
        cuttingJogFeed: {},
        jogStep: {},
        inspectorGroups: {},
        showPlanes: true,
        turnToSide: true,
        inspectorTabs: {},
        infoChoices: {},
        homingRepeatability: {},
        calibration: {},
        surfaceMaps: {},
        surfaceMapMaxRange: 1,
        bedMaps: {},
        bedMapMaxAge: 30,
        quickSlots: {},
        quickSlotFrame: 'machine',
        dockLayouts: {},
        simQuality: 'balanced',
        simPractice: false,
      }),
    )
    await waitFor(() => expect(document.documentElement.dataset['theme']).toBe('light'))
  })

  it('DF248: with a project open, its own settings have a tab: Mark as cut after a run, off by default', async () => {
    const bridge = createFakeBridge()
    const d = await designDispatcher()
    bridge.bind(d)
    const { user } = renderShell(bridge)
    await closeStockDialog(user)
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    await user.click(within(dialog).getByRole('tab', { name: 'Project' }))
    const mark = within(within(dialog).getByRole('region', { name: 'This project' })).getByRole(
      'switch',
      { name: 'Mark as cut after a run' },
    )
    expect(mark).not.toBeChecked()
    expect(mark).toHaveAccessibleDescription(/Off \(default\), for batches/)
    await user.click(mark)
    await waitFor(() => expect(d.doc.settings).toEqual({ markCutAfterRun: true }))
    await waitFor(() => expect(mark).toBeChecked())
    await expectNoAxeViolations(dialog)
    // off is the default: cleared, not stored
    await user.click(mark)
    await waitFor(() => expect(d.doc.settings).toBeUndefined())
  })

  it('shows connected agents in the status bar and links to the setting', async () => {
    const { user, bridge } = renderShell()
    expect(screen.queryByRole('button', { name: /agent/i })).toBeNull()
    act(() =>
      bridge.emitSessions([
        { source: 'agent:http-2', client: 'Claude Code', key: 'p1' },
        { source: 'agent:stdio-1' },
      ]),
    )
    await user.click(await screen.findByRole('button', { name: '2 agents connected' }))
    const pop = await screen.findByRole('dialog', { name: 'Connected agents' })
    expect(within(pop).getByText('Claude Code')).toBeInTheDocument()
    expect(within(pop).getByText('agent:http-2')).toBeInTheDocument()
    expect(within(pop).getByText('Unknown client')).toBeInTheDocument()
    // RL10: how agents act is the (i) beside Agent settings, not a line of text
    expect(within(pop).getByRole('button', { name: 'About agents' })).toHaveAccessibleDescription(
      /Agents act through the same commands as you/,
    )
    expect(within(pop).queryByText(/Agents act through/)).not.toBeVisible()
    await user.click(within(pop).getByRole('button', { name: 'Agent settings' }))
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
  })

  it('shows an agent’s running script with Stop (code mode)', async () => {
    const { user, bridge } = renderShell()
    act(() =>
      bridge.emitSessions([
        { source: 'agent:stdio-1', client: 'Claude Code', script: { calls: 12 } },
      ]),
    )
    await user.click(await screen.findByRole('button', { name: 'Agent connected' }))
    const pop = await screen.findByRole('dialog', { name: 'Connected agents' })
    expect(within(pop).getByText('Running a script · 12 calls')).toBeInTheDocument()
    await user.click(within(pop).getByRole('button', { name: 'Stop the script of Claude Code' }))
    expect(bridge.stoppedScripts).toEqual(['agent:stdio-1'])
  })

  it('confirms closing a project with unsaved changes with its last window', async () => {
    const { user, bridge } = renderShell()
    act(() => bridge.emitCloseRequest({ kind: 'unsavedChanges', name: 'Bracket' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Close “Bracket” with unsaved changes?',
    })
    // the safe choice is focused first
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.click(within(dialog).getByRole('button', { name: 'Close without saving' }))
    expect(bridge.closeCalls).toEqual([true])
  })

  it('shows why a project cannot be closed', async () => {
    const { bridge } = renderShell()
    act(() =>
      bridge.emitCloseRequest({
        kind: 'refused',
        error: { code: 'run.busy', message: 'a run job is running', issues: [], frames: [] },
      }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'The project cannot be closed now' })
    expect(dialog).toHaveTextContent('The machine is busy with another connection or run.')
    expect(bridge.closeCalls).toEqual([])
  })

  it('shows running jobs in the status bar after the indicator delay', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher())
    let state: 'running' | 'finished' = 'running'
    bridge.handle('job.list', () => ({
      ok: true,
      revision: 0,
      value: {
        jobs: [
          {
            jobId: 'j1',
            name: 'design.part.evaluate',
            state,
            startRevision: 0,
            progress: { done: 1, total: 4 },
          },
        ],
      },
    }))
    bridge.handle('job.abort', () => {
      state = 'finished'
      return { ok: true, revision: 0, value: { state: 'finished' } }
    })
    const { user } = renderShell(bridge)
    await closeStockDialog(user)
    const trigger = await screen.findByRole('button', { name: 'Evaluate part' })
    await user.click(trigger)
    await user.click(await screen.findByRole('button', { name: 'Cancel Evaluate part' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Evaluate part' })).toBeNull())
    expect(bridge.calls.map((c) => c.name)).toContain('job.abort')
  })

  it('remembers per mode whether the navigator is shown (DF30)', async () => {
    const { user, bridge } = renderShell()
    const toggle = () => screen.getByRole('button', { name: 'Navigator' })
    const mode = (name: string) => screen.getByRole('radio', { name })
    // jsdom lays nothing out, so the panels do not collapse here: the toggle writes the mode's
    // choice, and the e2e suite (shell.e2e.ts) checks the panels following it
    await user.click(toggle())
    expect(bridge.settingsPatches.at(-1)).toEqual({
      sidePanels: { design: { navigator: false, inspector: true } },
    })
    await user.click(mode('Plan'))
    await user.click(toggle())
    expect(bridge.settingsPatches.at(-1)).toMatchObject({
      sidePanels: { plan: { inspector: true } },
    })
    expect(screen.getByRole('navigation', { name: 'Navigator' })).toHaveAttribute(
      'data-side',
      'navigator',
    )
  })

  it('opens the inspector over the viewport in a narrow window', async () => {
    const { user } = renderShell()
    expect(screen.queryByRole('complementary', { name: 'Inspector' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Inspector' }))
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeInTheDocument()
  })

  it('moves between regions with F6', async () => {
    const { user } = renderShell()
    await screen.findByRole('heading', { name: 'No project open' })
    await user.keyboard('{F6}')
    expect(screen.getByRole('banner')).toContainElement(document.activeElement as HTMLElement)
    await user.keyboard('{F6}')
    expect(screen.getByRole('navigation', { name: 'Navigator' })).toContainElement(
      document.activeElement as HTMLElement,
    )
    await user.keyboard('{F6}')
    expect(screen.getByRole('region', { name: '3D viewport' })).toHaveFocus()
    await user.keyboard('{Shift>}{F6}{/Shift}')
    expect(screen.getByRole('navigation', { name: 'Navigator' })).toContainElement(
      document.activeElement as HTMLElement,
    )
  })

  // hardening DF677 (docs/conventions/ui.md#app-hotkeys-df677)
  it('Settings › Hotkeys: records a key, refuses some, swaps a key in use, resets; custom jog keys', async () => {
    const { user, bridge, shell } = renderShell()
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    await user.click(within(dialog).getByRole('tab', { name: 'Hotkeys' }))
    const group = within(within(dialog).getByRole('region', { name: 'Hotkeys' }))
    const row = (name: string) =>
      group.getByRole('button', { name: `Record a key for ${name}` }).closest('[data-hotkey-row]')!
    expect(row('Home')).toHaveTextContent('Ctrl+Shift+H')
    // a key without Ctrl/Cmd or Alt is refused, and so is Alt for a key that moves an axis (DF1518)
    await user.click(group.getByRole('button', { name: 'Record a key for Home' }))
    expect(row('Home')).toHaveTextContent('Press a key')
    await user.keyboard('k')
    expect(row('Home')).toHaveTextContent('Needs Ctrl/Cmd or Alt')
    await user.click(group.getByRole('button', { name: 'Record a key for Home' }))
    await user.keyboard('{Alt>}{Shift>}K{/Shift}{/Alt}')
    expect(row('Home')).toHaveTextContent('Moves an axis: needs Ctrl/Cmd')
    // a system key is refused, named
    await user.click(group.getByRole('button', { name: 'Record a key for Jog' }))
    await user.keyboard('{Control>}c{/Control}')
    expect(row('Jog')).toHaveTextContent('Taken: Copy')
    expect(bridge.settingsPatches).toEqual([])
    // Escape cancels a recording and keeps the dialog
    await user.click(group.getByRole('button', { name: 'Record a key for Home' }))
    await user.keyboard('{Escape}')
    expect(dialog).toBeInTheDocument()
    expect(row('Home')).toHaveTextContent('Ctrl+Shift+H')
    // a free key is taken
    await user.click(group.getByRole('button', { name: 'Record a key for Home' }))
    await user.keyboard('{Control>}k{/Control}')
    expect(bridge.settingsPatches.at(-1)).toEqual({ hotkeys: { home: 'Mod+KeyK' } })
    expect(row('Home')).toHaveTextContent('Ctrl+K')
    // another action's key: Swap gives that action the old key, but never Alt to one that moves
    await user.click(group.getByRole('button', { name: 'Record a key for Probe Z' }))
    await user.keyboard('{Control>}k{/Control}')
    expect(row('Probe Z')).toHaveTextContent('In use: Home')
    expect(group.queryByRole('button', { name: 'Swap' })).toBeNull()
    await user.click(group.getByRole('button', { name: 'Record a key for Probe Z' }))
    await user.keyboard('{Alt>}t{/Alt}')
    expect(row('Probe Z')).toHaveTextContent('In use: Check alignment')
    await user.click(group.getByRole('button', { name: 'Swap' }))
    expect(bridge.settingsPatches.at(-1)).toEqual({
      hotkeys: { home: 'Mod+KeyK', probeZ: 'Alt+KeyT', checkAlign: 'Alt+KeyP' },
    })
    // reset one, then all
    await user.click(group.getByRole('button', { name: 'Reset Home to its default key' }))
    expect(bridge.settingsPatches.at(-1)).toEqual({
      hotkeys: { probeZ: 'Alt+KeyT', checkAlign: 'Alt+KeyP' },
    })
    await user.click(group.getByRole('button', { name: 'Reset all' }))
    expect(bridge.settingsPatches.at(-1)).toEqual({ hotkeys: {}, customJogKeys: {} })
    // while recording, no app hotkey acts (the jog overlay stays closed)
    await user.click(group.getByRole('button', { name: 'Record a key for Dock' }))
    await user.keyboard('{Control>}j{/Control}')
    expect(shell.ui.getState().jogOverlayOpen).toBe(false)
    expect(row('Dock')).toHaveTextContent('In use: Jog')
    // the custom jog style: a row per direction, one plain key each
    await user.click(group.getByRole('combobox', { name: 'Jog keys' }))
    await user.click(await screen.findByRole('option', { name: 'Custom' }))
    expect(bridge.settingsPatches.at(-1)).toEqual({ jogKeys: 'custom' })
    await user.click(group.getByRole('button', { name: 'Record a key for Jog X+' }))
    await user.keyboard('l')
    expect(bridge.settingsPatches.at(-1)).toEqual({ customJogKeys: { 'x+': 'KeyL' } })
    await user.click(group.getByRole('button', { name: 'Record a key for Jog X−' }))
    await user.keyboard('g')
    expect(row('Jog X−')).toHaveTextContent('Taken')
    await expectNoAxeViolations()
  })

  it('HL7: every setting has its help tip with More ›; no hint lines under the controls', async () => {
    const { user } = renderShell()
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    let count = 0
    for (const name of ['Design', 'Run', 'Hotkeys', 'General']) {
      await user.click(within(dialog).getByRole('tab', { name }))
      const { missing, checked } = untipped(dialog)
      expect(missing).toEqual([])
      count += checked
    }
    expect(count).toBeGreaterThanOrEqual(13)
    // the explanations moved into the (i)s: the rows hold labels and controls only (DF228)
    expect(dialog.querySelectorAll('p')).toHaveLength(1) // the dialog's own description
    // a tip opens on the (i) with its More › to the App settings article
    await user.click(within(dialog).getByRole('tab', { name: 'Design' }))
    await user.click(within(dialog).getByRole('button', { name: 'About Default anchor' }))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent(/^The point of a new pocket or profile/)
    expect(within(tip).getByRole('button', { name: /More/ })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('tab', { name: 'General' }))
    expect(
      within(dialog).getByRole('switch', { name: 'Reduce motion' }).closest('[data-help-article]'),
    ).toHaveAttribute('data-help-article', 'app-settings#appearance')
    await expectNoAxeViolations()
  })

  it('HL7: the toolbar tooltips carry a short line; the status bar explains save state and units', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher('Bracket'), 'p1', { file: '/p/bracket.dfyom' })
    const { user } = renderShell(bridge)
    await closeStockDialog(user)
    const toolbar = screen.getByRole('banner', { name: 'Main toolbar' })
    await user.hover(within(toolbar).getByRole('button', { name: 'Library' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      /Machines, tools, stock and workholding/,
    )
    await user.unhover(within(toolbar).getByRole('button', { name: 'Library' }))
    const status = screen.getByRole('contentinfo', { name: 'Status bar' })
    const save = within(status).getByRole('button', { name: 'About saving' })
    expect(save).toHaveAccessibleDescription(/Whether the project file has your latest changes/)
    expect(save.closest('[data-help-article]')).toHaveAttribute(
      'data-help-article',
      'projects#saving',
    )
    expect(within(status).getByRole('button', { name: 'About the unit system' })).toHaveAttribute(
      'data-help-article',
      'unit-system',
    )
    await expectNoAxeViolations()
  })

  it('has no axe violations, with a project and an agent', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher())
    renderShell(bridge)
    act(() => bridge.emitSessions([{ source: 'agent:http-2', client: 'Claude Code' }]))
    await screen.findByRole('button', { name: 'Agent connected' })
    await expectNoAxeViolations()
  })
})
