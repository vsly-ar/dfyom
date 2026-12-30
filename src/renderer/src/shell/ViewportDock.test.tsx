// Hardening DF228 RL1: the dock under the 3D view against the fake bridge: its region, tab list and
// panel (axe in each state), the splitter's keys and `aria-value*`, the double-clicks, View › Dock
// and Maximise dock (the ui store's requests), Escape left alone, the inset on the viewport, the
// layout remembered in the app settings, a hidden tab's summary, a user-initiated reveal, a tab's
// click on a collapsed dock, and the motion order (inset after sliding up, before sliding down).
// RL2: portal mounting (a tab's content keeps its DOM node and state across collapse, maximise
// and another tab appearing before it) and a tab shown only at times. DF690: a tab no pane shows
// holds its run view still (no re-render per status push) and catches up when shown.
// Doc: docs/modes/run-layout.md#33-states, #34-splitter-keys-double-click, #39-accessibility,
// #310-motion
// RL6: panes side by side (split menu, context-menu moves, Close pane, the pane splitter, fold and
// unfold with hysteresis, a refused split's reason). Doc: #35-panes-two-or-more-tabs-side-by-side
// RL7: tabs dragged (into a strip, to an edge, refused, cancelled), the keyboard path, the motion
// (FLIP, a pane sliding in) and reduced motion. Doc: #implementation-rl7
import { act, fireEvent, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../../../shared/settings'
import { createFakeBridge } from '../test/bridge'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { createShell, ShellProvider } from './ShellContext'
import { ViewportDock, type DockTab } from './ViewportDock'
import { closedStatus } from '../../../core/run/service'
import { useRun } from '../modes/run/run-store'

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
      arranged: true,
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

// RL6: panes side by side. Doc: docs/modes/run-layout.md#35-panes-two-or-more-tabs-side-by-side
describe('ViewportDock panes (DF228 RL6)', () => {
  function Counter(): React.JSX.Element {
    const [n, setN] = useState(0)
    return (
      <button type="button" onClick={() => setN((x) => x + 1)}>
        {`Count ${n}`}
      </button>
    )
  }
  const LIST: DockTab[] = [
    { id: 'probing', minWidthRem: 18, label: 'Probing', content: <Counter /> },
    { id: 'spindle', minWidthRem: 18, label: 'Spindle', content: <p>Spindle speed</p> },
    { id: 'quickCuts', minWidthRem: 24, label: 'Quick cuts', content: <p>Surface form</p> },
    ...tabs(false),
  ]
  /** The dock measured `px` wide (16 px rem in jsdom); `resize` changes it. */
  function renderPanes(px = 0, initial: AppSettings = DEFAULT_SETTINGS) {
    let width = px
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({ width, height: 200, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 200 }) as DOMRect,
    )
    const bridge = createFakeBridge(initial)
    const shell = createShell(bridge)
    const r = renderUi(
      <ShellProvider shell={shell}>
        <main aria-label="Viewport">
          <ViewportDock mode="run" tabs={LIST} />
        </main>
      </ShellProvider>,
    )
    const layout = () =>
      (bridge.settingsPatches.at(-1) as Pick<AppSettings, 'dockLayouts'> | undefined)?.dockLayouts[
        'run.narrow'
      ]
    const resize = (to: number) => {
      width = to
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
    }
    return { ...r, bridge, layout, resize }
  }
  const lists = () => screen.getAllByRole('tablist').map((l) => l.getAttribute('aria-label'))

  it('DF1674: a pane whose tabs are away leaves its width to the others, which fill the dock', () => {
    const initial: AppSettings = {
      ...DEFAULT_SETTINGS,
      dockLayouts: {
        'run.narrow': {
          state: 'expanded',
          height: 15,
          panes: [
            { tabs: ['probing'], selected: 'probing', fraction: 0.25 },
            { tabs: ['spindle', 'quickCuts'], selected: 'spindle', fraction: 0.5 },
            { tabs: ['gcode'], selected: 'gcode', fraction: 0.25 },
          ],
        },
      },
    }
    const away = LIST.map((t) =>
      t.id === 'spindle' || t.id === 'quickCuts' ? { ...t, away: true } : t,
    )
    const { container } = renderUi(
      <ShellProvider shell={createShell(createFakeBridge(initial))}>
        <main aria-label="Viewport">
          <ViewportDock mode="run" tabs={away} />
        </main>
      </ShellProvider>,
    )
    const panes = [...container.querySelectorAll<HTMLElement>('[data-dock-pane]')]
    expect(panes.map((p) => p.style.flexGrow)).toEqual(['0.5', '0.5'])
  })

  it('DF690: a tab no pane shows holds its run view still and catches up when shown', async () => {
    // each tab's renders counted, with the feed it shows
    const renders: Record<string, number> = { probing: 0, gcode: 0 }
    function Feed({ id }: { id: string }): React.JSX.Element {
      const feed = useRun((s) => s.status.feed)
      renders[id]! += 1
      return <p>{`${id} feed ${feed}`}</p>
    }
    const bridge = createFakeBridge()
    const shell = createShell(bridge)
    const list: DockTab[] = [
      { id: 'probing', minWidthRem: 18, label: 'Probing', content: <Feed id="probing" /> },
      {
        id: 'gcode',
        minWidthRem: 28,
        notDefault: true,
        label: 'gCode',
        content: <Feed id="gcode" />,
      },
    ]
    const r = renderUi(
      <ShellProvider shell={shell}>
        <main aria-label="Viewport">
          <ViewportDock mode="run" tabs={list} />
        </main>
      </ShellProvider>,
    )
    const dock = screen.getByRole('region', { name: 'Dock' })
    expect(within(dock).getByRole('tab', { name: 'Probing' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const hidden = renders['gcode']!
    for (const feed of [100, 200, 300]) act(() => bridge.emitRunStatus({ ...closedStatus(), feed }))
    expect(within(dock).getByText('probing feed 300')).toBeVisible()
    // the hidden gCode tab did not re-render for the pushes
    expect(renders['gcode']).toBe(hidden)
    await r.user.click(within(dock).getByRole('tab', { name: 'gCode' }))
    expect(within(dock).getByText('gcode feed 300')).toBeVisible()
  })

  it('shows a tab beside the pane from the split menu, announced; its content keeps its node and state', async () => {
    const t = renderPanes()
    expect(lists()).toEqual(['Dock tabs'])
    await t.user.click(screen.getByRole('button', { name: 'Count 0' }))
    const node = screen.getByRole('button', { name: 'Count 1' })
    await t.user.click(screen.getByRole('button', { name: 'Show beside' }))
    const menu = screen.getByRole('menu', { name: 'Show beside' })
    // the tabs not visible (Probing is)
    expect(within(menu).queryByRole('menuitem', { name: 'Probing' })).toBeNull()
    await t.user.click(within(menu).getByRole('menuitem', { name: 'Spindle' }))
    expect(lists()).toEqual(['Dock tabs, pane 1 of 2', 'Dock tabs, pane 2 of 2'])
    expect(screen.getByRole('status')).toHaveTextContent('Spindle beside Probing')
    expect(screen.getByRole('tab', { name: 'Spindle' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
    expect(t.layout()?.panes.map((p) => p.tabs)).toEqual([
      ['probing', 'quickCuts', 'gcode'],
      ['spindle'],
    ])
    expect(t.layout()?.arranged).toBe(true)
    // Probing moves into the second pane by its context menu (keyboard): the same node and count
    const probing = screen.getByRole('tab', { name: 'Probing' })
    probing.focus()
    await t.user.keyboard('{Shift>}{F10}{/Shift}')
    await t.user.click(screen.getByRole('menuitem', { name: 'Move to the pane on the right' }))
    expect(t.layout()?.panes.map((p) => p.tabs)).toEqual([
      ['quickCuts', 'gcode'],
      ['spindle', 'probing'],
    ])
    expect(screen.getByRole('button', { name: 'Count 1' })).toBe(node)
    expect(screen.getByRole('status')).toHaveTextContent('Probing with Spindle')
    await expectNoAxeViolations()
  })

  it('offers the tab moves in its context menu and closes a pane from its strip menu', async () => {
    const t = renderPanes()
    const quick = screen.getByRole('tab', { name: 'Quick cuts' })
    fireEvent.contextMenu(quick)
    expect(screen.getByRole('menuitem', { name: 'Move to the pane on the left' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('menuitem', { name: 'Merge pane into the left one' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await t.user.click(screen.getByRole('menuitem', { name: 'Move to new pane on the right' }))
    expect(lists()).toHaveLength(2)
    // the second pane's strip menu closes it into the first
    const second = screen.getAllByRole('tablist')[1]!
    fireEvent.contextMenu(second.parentElement!)
    await t.user.click(
      screen.getByRole('menuitem', { name: 'Close pane (merge into the left one)' }),
    )
    expect(lists()).toEqual(['Dock tabs'])
    expect(screen.getByRole('status')).toHaveTextContent('1 pane')
    expect(t.layout()?.panes).toEqual([
      { tabs: ['probing', 'spindle', 'gcode', 'quickCuts'], selected: 'probing', fraction: 1 },
    ])
  })

  it('refuses a split without room, its reason as tooltip text and description', async () => {
    // 40 rem: one pane of 24 (Quick cuts) fits, two do not
    renderPanes(40 * 16)
    const split = screen.getByRole('button', { name: 'Show beside' })
    expect(split).toHaveAttribute('aria-disabled', 'true')
    expect(split).toHaveAccessibleDescription('No room: widen the window or narrow the side panels')
    fireEvent.click(split)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('resizes two panes by their splitter (keys, double-click), within the minimums', async () => {
    // 80 rem; two panes of 0.5 each: Probing 40 | Spindle 40
    const t = renderPanes(80 * 16, {
      ...DEFAULT_SETTINGS,
      dockLayouts: {
        'run.narrow': {
          arranged: true,
          state: 'expanded',
          height: 15,
          panes: [
            { tabs: ['probing', 'quickCuts', 'gcode'], selected: 'probing', fraction: 0.5 },
            { tabs: ['spindle'], selected: 'spindle', fraction: 0.5 },
          ],
        },
      },
    })
    const splitter = screen.getByRole('separator', { name: 'Resize panes' })
    expect(splitter).toHaveAttribute('aria-orientation', 'vertical')
    expect(splitter).toHaveAttribute('aria-valuemin', '28')
    const now = () => Number(splitter.getAttribute('aria-valuenow'))
    expect(now()).toBe(40)
    splitter.focus()
    await t.user.keyboard('{ArrowRight}')
    expect(now()).toBe(41)
    await t.user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
    expect(now()).toBe(37)
    await t.user.keyboard('{End}')
    // the right pane keeps its 18
    expect(now()).toBe(62)
    await t.user.keyboard('{Home}')
    expect(now()).toBe(28)
    fireEvent.doubleClick(splitter)
    expect(now()).toBe(40)
    expect(t.layout()?.panes.map((p) => p.fraction)).toEqual([0.5, 0.5])
    await expectNoAxeViolations()
  })

  it('folds the rightmost pane when the dock narrows and unfolds it with 2 rem to spare', () => {
    const t = renderPanes(80 * 16, {
      ...DEFAULT_SETTINGS,
      dockLayouts: {
        'run.narrow': {
          arranged: true,
          state: 'expanded',
          height: 15,
          panes: [
            { tabs: ['probing', 'quickCuts'], selected: 'probing', fraction: 0.5 },
            { tabs: ['spindle', 'gcode'], selected: 'spindle', fraction: 0.5 },
          ],
        },
      },
    })
    expect(lists()).toHaveLength(2)
    // 24 + 28 + the gap: 50 rem folds the second pane into the first, its tabs marked
    t.resize(50 * 16)
    expect(lists()).toEqual(['Dock tabs'])
    expect(screen.getByRole('tab', { name: 'Spindle' })).toHaveAttribute('data-folded')
    expect(screen.getByRole('tab', { name: 'Probing' })).not.toHaveAttribute('data-folded')
    expect(screen.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
    // a folded tab selected shows in the merged strip; the layout is unchanged
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'gCode' }), { button: 0 })
    expect(screen.getByRole('tab', { name: 'gCode' })).toHaveAttribute('aria-selected', 'true')
    expect(t.layout()?.panes).toHaveLength(2)
    // back to the width it folded at: still folded; 2 rem more unfolds it as it was
    t.resize(52.2 * 16)
    expect(lists()).toEqual(['Dock tabs'])
    t.resize(54.2 * 16)
    expect(lists()).toHaveLength(2)
    expect(screen.getByRole('tab', { name: 'gCode' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: 'Spindle', selected: true })).toBeNull()
  })

  describe('drag (RL7)', () => {
    const TWO: AppSettings = {
      ...DEFAULT_SETTINGS,
      dockLayouts: {
        'run.narrow': {
          arranged: true,
          state: 'expanded',
          height: 15,
          panes: [
            { tabs: ['probing', 'quickCuts', 'gcode'], selected: 'probing', fraction: 0.5 },
            { tabs: ['spindle'], selected: 'spindle', fraction: 0.5 },
          ],
        },
      },
    }
    const STRIP = 32
    const BOTTOM = 240
    const TAB = 100
    /**
     * A dock `px` wide with a box for every part the drag measures (jsdom has no layout): the panes
     * share the width, each strip 32 px tall, each tab 100 px wide from its strip's start.
     */
    function renderDrag(px: number, initial: AppSettings = TWO) {
      const box = (left: number, top: number, width: number, height: number) =>
        ({
          x: left,
          y: top,
          left,
          top,
          width,
          height,
          right: left + width,
          bottom: top + height,
        }) as DOMRect
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        const panes = [...document.querySelectorAll<HTMLElement>('[data-dock-pane]')]
        const pane = this.closest<HTMLElement>('[data-dock-pane]')
        if (pane === null || this.closest('[role="tabpanel"]') !== null)
          return box(0, 0, px, BOTTOM)
        const w = (px - (panes.length - 1)) / panes.length
        const left = panes.indexOf(pane) * (w + 1)
        if (this === pane) return box(left, 0, w, BOTTOM)
        if (this.hasAttribute('data-tab-strip')) return box(left, 0, w, STRIP)
        if (this.getAttribute('role') === 'tab') {
          const tabs = [...pane.querySelectorAll('[data-tab-strip] [role="tab"]')]
          return box(left + tabs.indexOf(this) * TAB, 0, TAB, STRIP)
        }
        return box(left, 0, w, BOTTOM)
      })
      const bridge = createFakeBridge(initial)
      const shell = createShell(bridge)
      const r = renderUi(
        <ShellProvider shell={shell}>
          <main aria-label="Viewport">
            <ViewportDock mode="run" tabs={LIST} />
          </main>
        </ShellProvider>,
      )
      const layout = () =>
        (bridge.settingsPatches.at(-1) as Pick<AppSettings, 'dockLayouts'> | undefined)
          ?.dockLayouts['run.narrow']
      const zone = () => document.querySelector<HTMLElement>('[data-drop-kind]')
      /** Presses `name`'s tab and moves the pointer to (`x`, `y`) past the threshold. */
      const drag = (name: string, x: number, y: number) => {
        const tab = screen.getByRole('tab', { name })
        fireEvent.pointerDown(tab, { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 12 })
        fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y })
        return tab
      }
      const release = (x: number, y: number) => {
        fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y })
      }
      return { ...r, layout, zone, drag, release }
    }

    it("moves a tab into another pane's strip: the insertion line, the drop announced", async () => {
      // 80 rem: panes 0–639 and 641–1280
      const t = renderDrag(1281)
      // over Spindle's left half: before it
      const tab = t.drag('Probing', 660, 10)
      expect(t.zone()).toHaveAttribute('data-drop-kind', 'strip')
      expect(t.zone()).not.toHaveAttribute('data-refused')
      expect(t.zone()?.style.left).toBe('640px')
      expect(tab).toHaveAttribute('data-drag-source')
      expect(screen.getByRole('region', { name: 'Dock' })).toHaveAttribute('data-tab-dragging')
      // a drag in progress stays accessible (the ghost and the zone are decorative)
      await expectNoAxeViolations()
      t.release(660, 10)
      expect(t.layout()?.panes.map((p) => p.tabs)).toEqual([
        ['quickCuts', 'gcode'],
        ['probing', 'spindle'],
      ])
      expect(screen.getByRole('tab', { name: 'Probing' })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('status')).toHaveTextContent('Probing with Spindle')
      expect(t.zone()).toBeNull()
      expect(screen.getByRole('region', { name: 'Dock' })).not.toHaveAttribute('data-tab-dragging')
    })

    it("makes a pane at an edge; its own pane's strip is no target; a short press is a click", () => {
      const t = renderDrag(1281)
      // its own strip: nothing shows
      t.drag('Quick cuts', 300, 10)
      expect(t.zone()).toBeNull()
      // the right edge zone of the second pane (the outer quarter): the half a new pane takes
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 1270, clientY: 120 })
      expect(t.zone()).toHaveAttribute('data-drop-kind', 'edge')
      expect(t.zone()).toHaveAttribute('data-side', 'right')
      expect(t.zone()?.style.left).toBe('961px')
      t.release(1270, 120)
      expect(t.layout()?.panes.map((p) => p.tabs)).toEqual([
        ['probing', 'gcode'],
        ['spindle'],
        ['quickCuts'],
      ])
      expect(screen.getByRole('status')).toHaveTextContent('Quick cuts beside Spindle')
      // a press without travel selects the tab, no drag
      const before = t.layout()
      const code = screen.getByRole('tab', { name: 'gCode' })
      fireEvent.pointerDown(code, { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 11, clientY: 11 })
      expect(t.zone()).toBeNull()
      t.release(11, 11)
      expect(t.layout()?.panes.map((p) => p.tabs)).toEqual(before?.panes.map((p) => p.tabs))
    })

    it('shows a refused zone hatched with a short label; the drop springs back, announced', async () => {
      // 60 rem: a third pane (28 + 18 + 24) does not fit
      const t = renderDrag(960)
      t.drag('Quick cuts', 950, 120)
      expect(t.zone()).toHaveAttribute('data-drop-kind', 'edge')
      expect(t.zone()).toHaveAttribute('data-refused')
      expect(t.zone()).toHaveTextContent('No room')
      expect(screen.getByRole('region', { name: 'Dock' })).toHaveAttribute('data-drop-refused')
      await expectNoAxeViolations()
      const before = t.layout()
      t.release(950, 120)
      expect(t.layout()).toBe(before)
      expect(screen.getByRole('status')).toHaveTextContent(
        'Not moved: No room: widen the window or narrow the side panels',
      )
      // jsdom cannot animate: the ghost is gone at once
      expect(document.querySelector('[data-back]')).toBeNull()
      expect(screen.getByRole('tab', { name: 'Quick cuts' })).not.toHaveAttribute(
        'data-drag-source',
      )
    })

    it('cancels with Escape, which still reaches the app (feed hold); a pointer cancel likewise', () => {
      const t = renderDrag(1281)
      t.drag('Probing', 660, 10)
      expect(t.zone()).not.toBeNull()
      // fireEvent returns false when a listener prevented the default
      expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
      expect(t.zone()).toBeNull()
      t.release(660, 10)
      expect(t.layout()).toBeUndefined()
      t.drag('Probing', 660, 10)
      fireEvent.pointerCancel(window, { pointerId: 1 })
      expect(t.zone()).toBeNull()
      expect(t.layout()).toBeUndefined()
    })

    it('offers the keyboard path: a new pane on the left, announced', async () => {
      const t = renderDrag(1281)
      const quick = screen.getByRole('tab', { name: 'Quick cuts' })
      quick.focus()
      await t.user.keyboard('{Shift>}{F10}{/Shift}')
      await t.user.click(screen.getByRole('menuitem', { name: 'Move to new pane on the left' }))
      expect(t.layout()?.panes.map((p) => p.tabs)).toEqual([
        ['quickCuts'],
        ['probing', 'gcode'],
        ['spindle'],
      ])
      expect(screen.getByRole('status')).toHaveTextContent('Quick cuts beside Probing')
    })

    it('animates: tabs travel (FLIP), a new pane slides in; reduced motion: instant, the zone still shows', async () => {
      document.documentElement.style.setProperty('--motion-base', '180ms')
      const runs: { el: Element; keyframes: Keyframe[] }[] = []
      Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true,
        value(this: HTMLElement, keyframes: Keyframe[]) {
          runs.push({ el: this, keyframes })
          return { onfinish: null, oncancel: null, cancel: () => {} }
        },
      })
      try {
        const t = renderDrag(1281)
        const quick = screen.getByRole('tab', { name: 'Quick cuts' })
        fireEvent.contextMenu(quick)
        await t.user.click(screen.getByRole('menuitem', { name: 'Move to new pane on the right' }))
        expect(t.layout()?.panes.map((p) => p.tabs)).toEqual([
          ['probing', 'gcode'],
          ['quickCuts'],
          ['spindle'],
        ])
        // the new pane grows from nothing
        const slide = runs.find((r) => r.el.getAttribute('data-dock-pane') === '1')
        expect(slide?.keyframes[0]).toMatchObject({ flexGrow: 0, opacity: 0 })
        // gCode moved one tab to the left in its strip: it travels from its old place
        const code = runs.find((r) => r.el.getAttribute('data-value') === 'gcode')
        expect(code?.keyframes[0]?.['transform']).toBe('translate(100px, 0px)')
        // Spindle's pane moved right by a third of the dock: its tab travels too
        expect(runs.some((r) => r.el.getAttribute('data-value') === 'spindle')).toBe(true)
        // reduced motion (the tokens zeroed): nothing animates; a drag still shows its zone
        document.documentElement.style.setProperty('--motion-base', '0ms')
        const before = runs.length
        fireEvent.contextMenu(screen.getByRole('tab', { name: 'Quick cuts' }))
        await t.user.click(screen.getByRole('menuitem', { name: 'Merge pane into the left one' }))
        expect(t.layout()?.panes).toHaveLength(2)
        expect(runs).toHaveLength(before)
        t.drag('Probing', 1270, 10)
        expect(t.zone()).toHaveAttribute('data-drop-kind', 'strip')
        t.release(1270, 10)
        expect(runs).toHaveLength(before)
      } finally {
        delete (HTMLElement.prototype as { animate?: unknown }).animate
      }
    })
  })
})
