// The dock under the 3D view, as a pure model (hardening DF228 RL1): its state (collapsed to the
// tab strip, expanded at a height, maximised), its panes of tabs, the default per window size
// class, the default tab rule (gCode is never a default), the height bounds and the reveal of a
// tab. No DOM: `ViewportDock` renders it; the app settings keep it per mode and size class
// (`dockLayouts`). RL1 keeps one pane; RL6 adds the split, move, merge and fold operations here.
// Doc: docs/modes/run-layout.md#33-states, #36-persistence, #311-implementation-notes
import type { DockLayoutSetting, DockState } from '../../../shared/settings'

export type { DockState }

/** The strip's height (rem): the collapsed dock. */
export const DOCK_STRIP_REM = 2
/** The expanded dock's default height (rem; first launch, double-click on the splitter). */
export const DOCK_DEFAULT_REM = 15
/** The expanded dock's least height (rem). */
export const DOCK_MIN_REM = 8
/** The expanded dock's largest share of the viewport region (below the simulation banner). */
export const DOCK_MAX_SHARE = 0.7
/** The 3D view keeps at least this much (rem) above an expanded dock. */
export const VIEW_MIN_REM = 12
/** Keyboard steps of the splitter (rem): arrows, Shift+arrows. */
export const DOCK_STEP_REM = 1
export const DOCK_BIG_STEP_REM = 4
/** The largest height while the viewport region is not measured yet. */
export const DOCK_UNMEASURED_MAX_REM = 40

/**
 * Window size classes (by the window's width, not the dock's): below 1280 px the inspector
 * overlays the viewport (`WIDE_QUERY`); from 1680 px three panes fit (OQ2, RL6).
 */
export const DOCK_SIZE_CLASSES = ['narrow', 'wide', 'xwide'] as const
export type DockSizeClass = (typeof DOCK_SIZE_CLASSES)[number]
export const DOCK_WIDE_PX = 1280
export const DOCK_XWIDE_PX = 1680

export function sizeClassOf(windowPx: number): DockSizeClass {
  return windowPx >= DOCK_XWIDE_PX ? 'xwide' : windowPx >= DOCK_WIDE_PX ? 'wide' : 'narrow'
}

/** The settings key of a mode's layout in a size class (`run.wide`). */
export function dockKey(mode: string, cls: DockSizeClass): string {
  return `${mode}.${cls}`
}

export interface DockPane {
  readonly tabs: readonly string[]
  readonly selected: string
  /** The pane's share of the dock's width (one pane: 1). */
  readonly fraction: number
}

export interface DockLayout {
  readonly state: DockState
  /** The expanded height (rem), kept while collapsed or maximised. */
  readonly height: number
  readonly panes: readonly DockPane[]
}

/** What the model needs to know of a tab (the mode's registry: `RUN_DOCK_TABS`). */
export interface DockTabSpec {
  readonly id: string
  /** The least width (rem) of a pane showing it (RL6 folds panes below their minimums). */
  readonly minWidthRem: number
  /** Never a default pane's selected tab (gCode, the user's request: "not default"). */
  readonly notDefault?: boolean
}

/**
 * The tab a pane selects by default: the first of `tabs` not marked `notDefault`; when every tab
 * is (RL1: gCode alone), the first.
 */
export function defaultTab(tabs: readonly DockTabSpec[]): string | undefined {
  return (tabs.find((t) => t.notDefault !== true) ?? tabs[0])?.id
}

/**
 * A size class's default layout: expanded at the default height, one pane of every tab with the
 * default tab selected. RL6 gives `wide` and `xwide` their two and three panes (OQ2).
 */
export function defaultLayout(tabs: readonly DockTabSpec[], cls: DockSizeClass): DockLayout {
  void cls // RL6: two panes in `wide`, three in `xwide` (docs/modes/run-layout.md#36-persistence)
  const selected = defaultTab(tabs)
  return {
    state: 'expanded',
    height: DOCK_DEFAULT_REM,
    panes: selected === undefined ? [] : [{ tabs: tabs.map((t) => t.id), selected, fraction: 1 }],
  }
}

/**
 * A remembered layout made to fit today's tabs: unknown tabs dropped, missing ones appended to the
 * first pane, empty panes removed, each pane's selection one of its tabs (else its default), the
 * fractions summing to 1. Undefined (none or unreadable) gives the class default.
 */
export function normalizeLayout(
  stored: DockLayoutSetting | null | undefined,
  tabs: readonly DockTabSpec[],
  cls: DockSizeClass,
): DockLayout {
  if (stored === null || stored === undefined) return defaultLayout(tabs, cls)
  const known = new Set(tabs.map((t) => t.id))
  const seen = new Set<string>()
  const panes: { tabs: string[]; selected: string; fraction: number }[] = []
  for (const p of stored.panes) {
    const ids = p.tabs.filter((id) => known.has(id) && !seen.has(id))
    for (const id of ids) seen.add(id)
    if (ids.length > 0) panes.push({ tabs: ids, selected: p.selected, fraction: p.fraction })
  }
  const missing = tabs.filter((t) => !seen.has(t.id)).map((t) => t.id)
  if (missing.length > 0) {
    if (panes[0] === undefined) return { ...defaultLayout(tabs, cls), ...pick(stored) }
    panes[0].tabs.push(...missing)
  }
  const total = panes.reduce((a, p) => a + p.fraction, 0)
  return {
    ...pick(stored),
    panes: panes.map((p) => ({
      tabs: p.tabs,
      selected: p.tabs.includes(p.selected)
        ? p.selected
        : (defaultTab(tabs.filter((t) => p.tabs.includes(t.id))) ?? p.tabs[0]!),
      fraction: total > 0 ? p.fraction / total : 1 / panes.length,
    })),
  }
}

function pick(stored: DockLayoutSetting): Pick<DockLayout, 'state' | 'height'> {
  return { state: stored.state, height: Math.max(DOCK_MIN_REM, stored.height) }
}

/** The settings form of a layout. */
export function layoutSetting(layout: DockLayout): DockLayoutSetting {
  return {
    state: layout.state,
    height: Math.round(layout.height * 100) / 100,
    panes: layout.panes.map((p) => ({
      tabs: [...p.tabs],
      selected: p.selected,
      fraction: p.fraction,
    })),
  }
}

/**
 * The expanded dock's largest height (rem) in a viewport region of `regionRem` (below the
 * simulation banner): 70 % of it, leaving the 3D view at least 12 rem; never below the minimum.
 * Without a measured region (0: before layout, tests) `DOCK_UNMEASURED_MAX_REM`.
 */
export function dockMaxRem(regionRem: number): number {
  if (!(regionRem > 0)) return DOCK_UNMEASURED_MAX_REM
  return Math.max(DOCK_MIN_REM, Math.min(regionRem * DOCK_MAX_SHARE, regionRem - VIEW_MIN_REM))
}

export function clampHeight(height: number, maxRem: number): number {
  return Math.min(maxRem, Math.max(DOCK_MIN_REM, height))
}

/** How much of the viewport's bottom the dock covers (rem): the strip, else its height. */
export function dockInsetRem(layout: DockLayout, maxRem: number): number {
  return layout.state === 'collapsed' ? DOCK_STRIP_REM : clampHeight(layout.height, maxRem)
}

/** Whether `tab` shows: selected in a pane of a dock that is not collapsed. */
export function isTabVisible(layout: DockLayout, tab: string): boolean {
  return layout.state !== 'collapsed' && layout.panes.some((p) => p.selected === tab)
}

/** The tab selected in its pane (the layout unchanged when the tab is in none). */
export function selectTab(layout: DockLayout, tab: string): DockLayout {
  if (!layout.panes.some((p) => p.tabs.includes(tab) && p.selected !== tab)) return layout
  return {
    ...layout,
    panes: layout.panes.map((p) => (p.tabs.includes(tab) ? { ...p, selected: tab } : p)),
  }
}

/**
 * A user-initiated reveal (an operation row's click, Start at, a loaded file): the tab selected
 * in its pane and a collapsed dock expanded; a visible tab leaves the layout as it is.
 */
export function revealTab(layout: DockLayout, tab: string): DockLayout {
  if (isTabVisible(layout, tab)) return layout
  const selected = selectTab(layout, tab)
  return selected.state === 'collapsed' ? { ...selected, state: 'expanded' } : selected
}

/** `Ctrl/Cmd+J`, the strip's collapse button: collapsed ↔ expanded (maximised collapses). */
export function toggleCollapsed(layout: DockLayout): DockLayout {
  return { ...layout, state: layout.state === 'collapsed' ? 'expanded' : 'collapsed' }
}

/** `Ctrl/Cmd+Shift+J`, the maximise button: maximised ↔ expanded. */
export function toggleMaximised(layout: DockLayout): DockLayout {
  return { ...layout, state: layout.state === 'maximised' ? 'expanded' : 'maximised' }
}
