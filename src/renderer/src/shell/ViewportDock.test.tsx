// Hardening DF228 RL1: the dock under the 3D view against the fake bridge: its region, tab list and
// panel (axe in each state), the splitter's keys and `aria-value*`, the double-clicks, View › Dock
// and Maximise dock (the ui store's requests), Escape left alone, the inset on the viewport, the
// layout remembered in the app settings, a hidden tab's summary, a user-initiated reveal, a tab's
// click on a collapsed dock, and the motion order (inset after sliding up, before sliding down).
// RL2: portal mounting (a tab's content keeps its DOM node and state across collapse, maximise
// and another tab appearing before it) and a tab shown only at times.
// Doc: docs/modes/run-layout.md#33-states, #34-splitter-keys-double-click, #39-accessibility,
// #310-motion
import { act, fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../../../shared/settings'
import { createFakeBridge } from '../test/bridge'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { createShell, ShellProvider } from './ShellContext'
import { ViewportDock, type DockTab } from './ViewportDock'

function tabs(summary = true): DockTab[] {
  return [
    {
      id: 'gcode',
      minWidthRem: 28,
      notDefault: true,
      label: 'gCode',
      content: <p>Program lines here</p>,
      ...(summary
        ? {
            summary: ({ onReveal }: { onReveal(): void }) => (
              <button type="button" onClick={onReveal}>
                Line 27 / 537 · Cutting pocket1
              </button>
            ),
          }
        : {}),
    },
  ]
}

function renderDock(initial: AppSettings = DEFAULT_SETTINGS) {
  const bridge = createFakeBridge(initial)
  const shell = createShell(bridge)
  let reveal: (() => void) | undefined
  function Host(): React.JSX.Element {
    const [seq, setSeq] = useState(0)
    reveal = () => setSeq((n) => n + 1)
    return (
      <main aria-label="Viewport" data-testid="viewport">
        <ViewportDock
          mode="run"
          tabs={tabs()}
          {...(seq === 0 ? {} : { reveal: { tab: 'gcode', seq } })}
        />
      </main>
    )
  }
  const r = renderUi(
    <ShellProvider shell={shell}>
      <Host />
    </ShellProvider>,
  )
  const dock = () => screen.getByRole('region', { name: 'Dock' })
  const splitter = () => screen.getByRole('separator', { name: 'Resize the dock' })
  const inset = () =>
    screen.getByTestId('viewport').style.getPropertyValue('--viewport-inset-bottom')
  const lastLayout = () =>
    (bridge.settingsPatches.at(-1) as Pick<AppSettings, 'dockLayouts'> | undefined)?.dockLayouts[
      'run.narrow'
    ]
  return {
    ...r,
    bridge,
    shell,
    dock,
    splitter,
    inset,
    lastLayout,
    reveal: () => act(() => reveal?.()),
  }
}

afterEach(() => {
  document.documentElement.style.removeProperty('--motion-fast')
  document.documentElement.style.removeProperty('--motion-base')
  vi.restoreAllMocks()
})

describe('ViewportDock (DF228 RL1)', () => {
  it('opens expanded at 15 rem with its tab list and panel, the viewport inset, accessible', async () => {
    const t = renderDock()
    const tablist = within(t.dock()).getByRole('tablist', { name: 'Dock tabs' })
    const tab = within(tablist).getByRole('tab', { name: 'gCode' })
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'gCode' })).toBeVisible()
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '15')
    expect(t.splitter()).toHaveAttribute('aria-valuemin', '2')
    expect(t.splitter()).toHaveAttribute('aria-valuemax', '40')
    expect(t.splitter()).toHaveAttribute('aria-orientation', 'horizontal')
    expect(t.splitter()).toHaveAttribute('aria-controls', t.dock().id)
    expect(t.dock().style.height).toBe('15rem')
    expect(t.inset()).toBe('15rem')
    const toggle = screen.getByRole('button', { name: 'Dock' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAttribute('aria-controls', t.dock().id)
    expect(screen.getByRole('button', { name: 'Maximise dock' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    // gCode shows: no summary in the strip
    expect(screen.queryByText(/^Line 27/)).toBeNull()
    // an F6 region of its own
    expect(t.dock()).toHaveAttribute('data-shell-region')
    await expectNoAxeViolations()
  })

  it('resizes by keys from the splitter and keeps the height; Enter collapses and restores', async () => {
    const t = renderDock()
    t.splitter().focus()
    await t.user.keyboard('{ArrowUp}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '16')
    await t.user.keyboard('{Shift>}{ArrowUp}{/Shift}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '20')
    await t.user.keyboard('{Shift>}{ArrowDown}{/Shift}{ArrowDown}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '15')
    await t.user.keyboard('{End}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '40')
    await t.user.keyboard('{Home}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '8')
    await t.user.keyboard('{ArrowDown}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '8')
    expect(t.inset()).toBe('8rem')
    expect(t.lastLayout()).toEqual({
      state: 'expanded',
      height: 8,
      panes: [{ tabs: ['gcode'], selected: 'gcode', fraction: 1 }],
    })
    await t.user.keyboard('{Enter}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '2')
    expect(t.dock().style.height).toBe('2rem')
    expect(t.inset()).toBe('2rem')
    expect(screen.getByRole('button', { name: 'Dock' })).toHaveAttribute('aria-expanded', 'false')
    // the panel hides; its tab stays in the strip
    expect(screen.queryByRole('tabpanel')).toBeNull()
    expect(screen.getByRole('tab', { name: 'gCode' })).toBeVisible()
    expect(t.lastLayout()?.state).toBe('collapsed')
    await expectNoAxeViolations()
    await t.user.keyboard('{Enter}')
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '8')
    // Escape is feed hold while a job streams: never the dock's
    const before = t.bridge.settingsPatches.length
    fireEvent.keyDown(t.splitter(), { key: 'Escape' })
    fireEvent.keyDown(screen.getByRole('tab', { name: 'gCode' }), { key: 'Escape' })
    expect(t.bridge.settingsPatches).toHaveLength(before)
  })

  it('double-click: the splitter resets the height, the strip toggles maximise', async () => {
    const t = renderDock()
    t.splitter().focus()
    await t.user.keyboard('{Home}')
    await t.user.dblClick(t.splitter())
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '15')
    const strip = t.dock().querySelector('[data-tab-strip]')!
    await t.user.dblClick(strip)
    const maximise = screen.getByRole('button', { name: 'Maximise dock' })
    expect(maximise).toHaveAttribute('aria-pressed', 'true')
    expect(t.dock()).toHaveAttribute('data-state', 'maximised')
    expect(t.dock().style.height).toBe('')
    expect(screen.queryByRole('separator')).toBeNull()
    // the viewport hides the 3D view under it and keeps its inset (no canvas resize)
    expect(screen.getByTestId('viewport')).toHaveAttribute('data-dock', 'maximised')
    expect(t.inset()).toBe('15rem')
    await expectNoAxeViolations()
    // a double-click on a tab does not toggle
    await t.user.dblClick(screen.getByRole('tab', { name: 'gCode' }))
    expect(maximise).toHaveAttribute('aria-pressed', 'true')
    await t.user.click(maximise)
    expect(maximise).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('viewport')).not.toHaveAttribute('data-dock')
  })

  it('View › Dock and Maximise dock: collapse leaves the focus on the tab, expand focuses it', async () => {
    const t = renderDock()
    const panel = screen.getByRole('tabpanel', { name: 'gCode' })
    panel.focus()
    act(() => t.shell.ui.getState().requestDock('toggle'))
    expect(screen.getByRole('button', { name: 'Dock' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('tab', { name: 'gCode' })).toHaveFocus()
    screen.getByRole('button', { name: 'Maximise dock' }).focus()
    act(() => t.shell.ui.getState().requestDock('toggle'))
    expect(screen.getByRole('tab', { name: 'gCode' })).toHaveFocus()
    expect(screen.getByRole('tabpanel', { name: 'gCode' })).toBeVisible()
    act(() => t.shell.ui.getState().requestDock('maximise'))
    expect(t.dock()).toHaveAttribute('data-state', 'maximised')
    act(() => t.shell.ui.getState().requestDock('maximise'))
    expect(t.dock()).toHaveAttribute('data-state', 'expanded')
  })

  it("shows a hidden tab's summary in the strip; it, a tab's click or a reveal expands", async () => {
    const t = renderDock()
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    const summary = screen.getByRole('button', { name: 'Line 27 / 537 · Cutting pocket1' })
    await expectNoAxeViolations()
    await t.user.click(summary)
    expect(screen.getByRole('tabpanel', { name: 'gCode' })).toBeVisible()
    expect(screen.queryByText(/^Line 27/)).toBeNull()
    // a tab's click on a collapsed dock expands it; on the expanded dock it does nothing
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    await t.user.click(screen.getByRole('tab', { name: 'gCode' }))
    expect(t.lastLayout()?.state).toBe('expanded')
    const patches = t.bridge.settingsPatches.length
    await t.user.click(screen.getByRole('tab', { name: 'gCode' }))
    expect(t.bridge.settingsPatches).toHaveLength(patches)
    // a user-initiated reveal (an operation row's click) expands a collapsed dock
    await t.user.click(screen.getByRole('button', { name: 'Dock' }))
    t.reveal()
    expect(screen.getByRole('tabpanel', { name: 'gCode' })).toBeVisible()
  })

  it('opens as remembered for the window size class', () => {
    const t = renderDock({
      ...DEFAULT_SETTINGS,
      dockLayouts: {
        'run.narrow': {
          state: 'collapsed',
          height: 20,
          panes: [{ tabs: ['gcode'], selected: 'gcode', fraction: 1 }],
        },
        'run.wide': null,
      },
    })
    expect(t.dock()).toHaveAttribute('data-state', 'collapsed')
    expect(t.inset()).toBe('2rem')
    fireEvent.keyDown(t.splitter(), { key: 'ArrowUp' })
    expect(t.splitter()).toHaveAttribute('aria-valuenow', '20')
  })

  it('motion: the inset waits for the dock to slide up and goes before it slides down', () => {
    document.documentElement.style.setProperty('--motion-fast', '120ms')
    document.documentElement.style.setProperty('--motion-base', '180ms')
    const runs: { keyframes: Keyframe[]; anim: { onfinish: (() => void) | null } }[] = []
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value(keyframes: Keyframe[]) {
        const anim = { onfinish: null as (() => void) | null, cancel: () => {} }
        runs.push({ keyframes, anim })
        return anim
      },
    })
    // jsdom has no layout: a box is as tall as its inline height
    const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return (parseFloat(this.style.height) || 0) * 16
      },
    })
    try {
      const t = renderDock()
      fireEvent.click(screen.getByRole('button', { name: 'Dock' }))
      // collapse: the canvas grows first; the dock still shows while it slides down
      expect(t.inset()).toBe('2rem')
      expect(t.dock()).toHaveAttribute('data-state', 'expanded')
      expect(runs.at(-1)?.keyframes.at(-1)?.['transform']).toMatch(/^translateY/)
      act(() => runs.at(-1)?.anim.onfinish?.())
      expect(t.dock()).toHaveAttribute('data-state', 'collapsed')
      // expand: the dock is up at once and slides; the canvas shrinks once it is there
      fireEvent.click(screen.getByRole('button', { name: 'Dock' }))
      expect(t.dock()).toHaveAttribute('data-state', 'expanded')
      expect(t.inset()).toBe('2rem')
      act(() => runs.at(-1)?.anim.onfinish?.())
      expect(t.inset()).toBe('15rem')
      // reduced motion (the tokens zeroed): every change is instant
      document.documentElement.style.setProperty('--motion-fast', '0ms')
      document.documentElement.style.setProperty('--motion-base', '0ms')
      const before = runs.length
      fireEvent.click(screen.getByRole('button', { name: 'Dock' }))
      expect(t.dock()).toHaveAttribute('data-state', 'collapsed')
      fireEvent.click(screen.getByRole('button', { name: 'Dock' }))
      expect(t.inset()).toBe('15rem')
      expect(runs).toHaveLength(before)
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate
      if (offset !== undefined) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offset)
    }
  })

  it('RL2: mounts each tab once (portal): its node and state survive collapse, maximise and a tab shown before it', async () => {
    function Counter(): React.JSX.Element {
      const [n, setN] = useState(0)
      return (
        <button type="button" onClick={() => setN((x) => x + 1)}>
          {`Count ${n}`}
        </button>
      )
    }
    const bridge = createFakeBridge()
    const shell = createShell(bridge)
    let setSim: ((on: boolean) => void) | undefined
    function Host(): React.JSX.Element {
      const [sim, set] = useState(false)
      setSim = set
      const list: DockTab[] = [
        {
          id: 'simulation',
          minWidthRem: 18,
          notDefault: true,
          label: 'Simulation',
          content: <p>Stock read-outs</p>,
          hidden: !sim,
        },
        { id: 'probing', minWidthRem: 18, label: 'Probing', content: <Counter /> },
        ...tabs(false),
      ]
      return (
        <main aria-label="Viewport">
          <ViewportDock
            mode="run"
            tabs={list}
            {...(sim ? { reveal: { tab: 'simulation', seq: 1 } } : {})}
          />
        </main>
      )
    }
    const r = renderUi(
      <ShellProvider shell={shell}>
        <Host />
      </ShellProvider>,
    )
    // the hidden tab is not in the strip and its content is not rendered; Probing is the default
    expect(screen.queryByRole('tab', { name: 'Simulation' })).toBeNull()
    expect(screen.queryByText('Stock read-outs')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
    await r.user.click(screen.getByRole('button', { name: 'Count 0' }))
    await r.user.click(screen.getByRole('button', { name: 'Count 1' }))
    const node = screen.getByRole('button', { name: 'Count 2' })
    const host = node.closest('[data-dock-tab]')
    expect(host).toHaveAttribute('data-dock-tab', 'probing')
    expect(host?.parentElement?.closest('[role="tabpanel"]')).toHaveAccessibleName('Probing')
    // collapse and expand, maximise and restore: the same node, the same count
    fireEvent.click(screen.getByRole('button', { name: 'Dock' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dock' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maximise dock' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maximise dock' }))
    expect(screen.getByRole('button', { name: 'Count 2' })).toBe(node)
    // the hidden tab shows (first in the strip) and is revealed; Probing keeps its node and state
    act(() => setSim?.(true))
    expect(screen.getByRole('tab', { name: 'Simulation' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Stock read-outs')).toBeVisible()
    await r.user.click(screen.getByRole('tab', { name: 'Probing' }))
    expect(screen.getByRole('button', { name: 'Count 2' })).toBe(node)
    await expectNoAxeViolations()
    // it hides again: its pane shows the default; the remembered selection is the user's
    await r.user.click(screen.getByRole('tab', { name: 'Simulation' }))
    act(() => setSim?.(false))
    expect(screen.queryByRole('tab', { name: 'Simulation' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
    const last = bridge.settingsPatches.at(-1) as Pick<AppSettings, 'dockLayouts'>
    expect(last.dockLayouts['run.narrow']?.panes[0]?.selected).toBe('simulation')
    expect(screen.getByRole('button', { name: 'Count 2' })).toBe(node)
  })
})
