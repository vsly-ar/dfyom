// The dock under the 3D view, as a pure model (hardening DF228 RL1): its state (collapsed to the
// tab strip, expanded at a height, maximised), its panes of tabs, the default per window size
// class, the default tab rule (gCode is never a default), the height bounds and the reveal of a
// tab; RL2: tabs shown only at times (Simulation while simulating) and the seed of a first layout;
// RL6: panes side by side (the size classes' default arrangements, a tab shown beside, moved to a
// pane, a pane merged into its left neighbour, the pane widths and their splitters, the fold of the
// rightmost panes when the dock is too narrow and their unfold with a hysteresis).
// No DOM: `ViewportDock` renders it; the app settings keep it per mode and size class
// (`dockLayouts`). Every operation names tabs, not pane indices, so a pane the view leaves out
// (only hidden tabs) never shifts what an operation acts on.
// Doc: docs/modes/run-layout.md#33-states, #35-panes-two-or-more-tabs-side-by-side, #36-persistence,
// #311-implementation-notes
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
  /**
   * RL6: the pane (0-based) of a size class's default arrangement the tab starts in; the first
   * pane where a class is not named. Within a pane the tabs keep the registry's order.
   */
  readonly defaultPane?: Partial<Record<DockSizeClass, number>>
  /**
   * Never a default pane's selected tab (gCode, the user's request: "not default"; RL2: the
   * Simulation tab, which shows only while simulating).
   */
  readonly notDefault?: boolean
}

/**
 * The tab a pane selects by default: the first of `tabs` not marked `notDefault`; when every tab
 * is (RL1: gCode alone), the first.
 */
export function defaultTab(tabs: readonly DockTabSpec[]): string | undefined {
  return (tabs.find((t) => t.notDefault !== true) ?? tabs[0])?.id
}

/** `seed` when it names one of `tabs` that may be a default, else the default tab. */
function seeded(tabs: readonly DockTabSpec[], seed: string | undefined): string | undefined {
  const s = tabs.find((t) => t.id === seed && t.notDefault !== true)
  return s?.id ?? defaultTab(tabs)
}

/**
 * A size class's default layout: expanded at the default height; RL6: the tabs in the panes their
 * `defaultPane` names for the class (OQ2: one pane in `narrow`, two in `wide`, three in `xwide`;
 * at most `DOCK_MAX_PANES`, empty panes left out), each pane's default tab selected (RL2: or
 * `seed`, the tab DF215's navigator strip remembered, `run.tools`, in its pane when it may be a
 * default), the widths in proportion to the panes' minimums.
 */
export function defaultLayout(
  tabs: readonly DockTabSpec[],
  cls: DockSizeClass,
  seed?: string,
): DockLayout {
  const groups: DockTabSpec[][] = []
  for (const t of tabs) {
    const at = Math.min(DOCK_MAX_PANES - 1, Math.max(0, Math.floor(t.defaultPane?.[cls] ?? 0)))
    ;(groups[at] ??= []).push(t)
  }
  const filled = groups.filter((g) => g !== undefined && g.length > 0)
  const mins = filled.map((g) => Math.max(...g.map((t) => t.minWidthRem)))
  const sum = mins.reduce((a, b) => a + b, 0)
  return {
    state: 'expanded',
    height: DOCK_DEFAULT_REM,
    panes: filled.map((g, i) => ({
      tabs: g.map((t) => t.id),
      selected: seeded(g, seed)!,
      fraction: sum > 0 ? mins[i]! / sum : 1 / filled.length,
    })),
  }
}

/**
 * A remembered layout made to fit today's tabs: unknown tabs dropped, missing ones added at their
 * place in the registry's order (RL2: the tool tabs join RL1's gCode before it) to the pane their
 * `defaultPane` names for the class, the last pane when the layout has fewer (RL8: Machine
 * settings joins the extra-wide third pane, the wide first one, or a user's own arrangement's
 * last pane), empty panes removed, each pane's selection one of its tabs (else its default), the
 * fractions summing to 1. A pane that held only `notDefault` tabs (RL1's gCode alone) and gains
 * others selects the default (or `seed`): gCode is never the selection of a default pane.
 * Undefined (none or unreadable) gives the class default. Not a migration: the setting's shape
 * is unchanged.
 */
export function normalizeLayout(
  stored: DockLayoutSetting | null | undefined,
  tabs: readonly DockTabSpec[],
  cls: DockSizeClass,
  seed?: string,
): DockLayout {
  if (stored === null || stored === undefined) return defaultLayout(tabs, cls, seed)
  // RL6: a layout written before panes existed (one pane, no `arranged` mark) takes the class's
  // default arrangement once, keeping its state, its height and its selected tab
  if (stored.arranged !== true && stored.panes.length === 1) {
    const arranged = defaultLayout(tabs, cls, seed)
    if (arranged.panes.length > 1) {
      const kept = stored.panes[0]!.selected
      const own = tabs.some((t) => t.id === kept) ? selectTab(arranged, kept) : arranged
      return { ...own, ...pick(stored) }
    }
  }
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
    if (panes.length === 0) return { ...defaultLayout(tabs, cls, seed), ...pick(stored) }
    const order = (id: string): number => tabs.findIndex((t) => t.id === id)
    // the panes that gain tabs, each with whether it held only `notDefault` tabs before
    const gaining = new Map<(typeof panes)[number], boolean>()
    for (const id of missing) {
      const wanted = Math.floor(tabs[order(id)]?.defaultPane?.[cls] ?? 0)
      const pane = panes[Math.min(panes.length - 1, Math.max(0, wanted))]!
      if (!gaining.has(pane))
        gaining.set(
          pane,
          pane.tabs.every((x) => tabs[order(x)]?.notDefault === true),
        )
      const at = pane.tabs.findIndex((x) => order(x) > order(id))
      if (at < 0) pane.tabs.push(id)
      else pane.tabs.splice(at, 0, id)
    }
    for (const [pane, onlyNotDefault] of gaining) {
      if (!onlyNotDefault) continue
      const sel = seeded(
        tabs.filter((t) => pane.tabs.includes(t.id)),
        seed,
      )
      if (sel !== undefined) pane.selected = sel
    }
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

/** The settings form of a layout (RL6: marked `arranged`, written by a dock with panes). */
export function layoutSetting(layout: DockLayout): DockLayoutSetting {
  return {
    arranged: true,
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

/**
 * The layout as shown while only `shown` tabs exist (RL2: Simulation only while simulating): the
 * other tabs left out of each pane, a pane whose selected tab is left out showing its default
 * among the rest (the remembered selection is kept: it shows again with its tab), panes left
 * empty dropped.
 */
export function shownLayout(
  layout: DockLayout,
  tabs: readonly DockTabSpec[],
  shown: ReadonlySet<string>,
): DockLayout {
  if (layout.panes.every((p) => p.tabs.every((id) => shown.has(id)))) return layout
  const panes: DockPane[] = []
  for (const p of layout.panes) {
    const ids = p.tabs.filter((id) => shown.has(id))
    if (ids.length === 0) continue
    const selected = ids.includes(p.selected)
      ? p.selected
      : (defaultTab(tabs.filter((t) => ids.includes(t.id))) ?? ids[0]!)
    panes.push({ tabs: ids, selected, fraction: p.fraction })
  }
  return { ...layout, panes }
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

/** View › Dock (`Ctrl/Cmd+Shift+J`, DF677), the strip's collapse button: collapsed ↔ expanded (maximised collapses). */
export function toggleCollapsed(layout: DockLayout): DockLayout {
  return { ...layout, state: layout.state === 'collapsed' ? 'expanded' : 'collapsed' }
}

/** `Ctrl/Cmd+Shift+J`, the maximise button: maximised ↔ expanded. */
export function toggleMaximised(layout: DockLayout): DockLayout {
  return { ...layout, state: layout.state === 'maximised' ? 'expanded' : 'maximised' }
}

// ── RL6: panes side by side (docs/modes/run-layout.md#35-panes-two-or-more-tabs-side-by-side) ──

/** At most this many panes. */
export const DOCK_MAX_PANES = 4
/** The space between two panes (rem): their 1 px border; the splitter's 6 px zone overlays it. */
export const DOCK_PANE_GAP_REM = 0.1
/** Folded panes unfold when the dock is this much (rem) wider than they need (no flapping). */
export const DOCK_UNFOLD_REM = 2
/** Keyboard steps of a pane splitter (rem): arrows, Shift+arrows. */
export const PANE_STEP_REM = 1
export const PANE_BIG_STEP_REM = 4

/** The least width (rem) of a pane: the largest least width of its tabs (switching never reflows). */
export function paneMinRem(pane: Pick<DockPane, 'tabs'>, tabs: readonly DockTabSpec[]): number {
  let min = 0
  for (const id of pane.tabs) min = Math.max(min, tabs.find((t) => t.id === id)?.minWidthRem ?? 0)
  return min
}

/** The width (rem) the panes need side by side: their minimums and the gaps between them. */
export function layoutNeedRem(
  panes: readonly Pick<DockPane, 'tabs'>[],
  tabs: readonly DockTabSpec[],
): number {
  if (panes.length === 0) return 0
  const sum = panes.reduce((a, p) => a + paneMinRem(p, tabs), 0)
  return sum + DOCK_PANE_GAP_REM * (panes.length - 1)
}

/** Whether the panes fit a dock `widthRem` wide (an unmeasured dock, 0: always). */
export function layoutFits(
  layout: Pick<DockLayout, 'panes'>,
  tabs: readonly DockTabSpec[],
  widthRem: number,
): boolean {
  return !(widthRem > 0) || layoutNeedRem(layout.panes, tabs) <= widthRem + 1e-6
}

/** The index of the pane holding `tab` (-1: none). */
export function paneOf(layout: Pick<DockLayout, 'panes'>, tab: string): number {
  return layout.panes.findIndex((p) => p.tabs.includes(tab))
}

/**
 * How many of the rightmost panes fold (0 to panes − 1) in a dock `widthRem` wide, `current`
 * folded now: more fold while the rest need more than the width (the last kept pane takes the
 * folded ones, needing the largest of their minimums); folded panes unfold one by one only when
 * the width exceeds what they need by `DOCK_UNFOLD_REM` (hysteresis). An unmeasured dock (0)
 * folds nothing.
 */
export function foldCount(mins: readonly number[], widthRem: number, current: number): number {
  const n = mins.length
  if (n <= 1 || !(widthRem > 0)) return 0
  const need = (f: number): number => {
    const keep = n - f
    let sum = 0
    for (let i = 0; i < keep - 1; i++) sum += mins[i]!
    let last = 0
    for (let i = keep - 1; i < n; i++) last = Math.max(last, mins[i]!)
    return sum + last + DOCK_PANE_GAP_REM * (keep - 1)
  }
  let f = Math.min(Math.max(0, Math.floor(current)), n - 1)
  while (f < n - 1 && need(f) > widthRem + 1e-6) f++
  while (f > 0 && need(f - 1) + DOCK_UNFOLD_REM <= widthRem + 1e-6) f--
  return f
}

/** A layout as shown with its rightmost panes folded: the panes, the folded tabs. */
export interface FoldedLayout {
  readonly layout: DockLayout
  /** The tabs shown in their left neighbour's strip (marked with the fold glyph). */
  readonly folded: ReadonlySet<string>
}

/**
 * The view of `layout` with its `count` rightmost panes folded into the last kept one: their tabs
 * join its strip after its own; it shows its own selected tab, unless `front` names a tab of the
 * group (the tab last selected there, or the folded pane that held the focus), whose pane's
 * selection then shows. Folding never changes the layout itself: it is a view of it.
 */
export function foldLayout(layout: DockLayout, count: number, front?: string): FoldedLayout {
  const n = layout.panes.length
  const f = Math.min(Math.max(0, Math.floor(count)), Math.max(0, n - 1))
  if (f === 0) return { layout, folded: new Set() }
  const keep = n - f
  const group = layout.panes.slice(keep - 1)
  const frontPane = group.find((p) => front !== undefined && p.tabs.includes(front)) ?? group[0]!
  const merged: DockPane = {
    tabs: group.flatMap((p) => p.tabs),
    selected: frontPane.selected,
    fraction: group.reduce((a, p) => a + p.fraction, 0),
  }
  return {
    layout: { ...layout, panes: [...layout.panes.slice(0, keep - 1), merged] },
    folded: new Set(group.slice(1).flatMap((p) => p.tabs)),
  }
}

/**
 * Fractions (summing to 1) that give each pane at least its minimum of `availRem` (the dock's
 * width less the gaps): a pane below its minimum takes the shortfall from the others in proportion
 * to what they have above theirs. When the minimums alone exceed the width, in proportion to
 * them; unmeasured (0): only normalised.
 */
export function fitFractions(
  fractions: readonly number[],
  mins: readonly number[],
  availRem: number,
): number[] {
  const n = fractions.length
  if (n === 0) return []
  const total = fractions.reduce((a, b) => a + Math.max(0, b), 0)
  const norm = fractions.map((f) => (total > 0 ? Math.max(0, f) / total : 1 / n))
  if (!(availRem > 0)) return norm
  const minSum = mins.reduce((a, b) => a + b, 0)
  if (minSum >= availRem) return mins.map((m) => (minSum > 0 ? m / minSum : 1 / n))
  const widths = norm.map((f) => f * availRem)
  const short = widths.reduce((a, w, i) => a + Math.max(0, mins[i]! - w), 0)
  if (short <= 1e-9) return norm
  const slack = widths.map((w, i) => Math.max(0, w - mins[i]!))
  const slackSum = slack.reduce((a, b) => a + b, 0)
  return widths.map((w, i) =>
    w < mins[i]! ? mins[i]! / availRem : (w - (short * slack[i]!) / slackSum) / availRem,
  )
}

/** The pane without `tab`: its selection moved to its default when the tab was it. */
function without(pane: DockPane, tab: string, tabs: readonly DockTabSpec[]): DockPane {
  const ids = pane.tabs.filter((id) => id !== tab)
  const selected =
    pane.selected !== tab
      ? pane.selected
      : (defaultTab(tabs.filter((t) => ids.includes(t.id))) ?? ids[0] ?? pane.selected)
  return { ...pane, tabs: ids, selected }
}

/** Panes left empty removed, each giving its width to its left neighbour (the first: its right). */
function dropEmpty(panes: readonly DockPane[]): DockPane[] {
  const out: DockPane[] = []
  let carry = 0
  for (const p of panes) {
    if (p.tabs.length === 0) {
      const prev = out.at(-1)
      if (prev !== undefined)
        out[out.length - 1] = { ...prev, fraction: prev.fraction + p.fraction }
      else carry += p.fraction
      continue
    }
    out.push(carry > 0 ? { ...p, fraction: p.fraction + carry } : p)
    carry = 0
  }
  return out
}

/**
 * DF1230: a move that takes the last shown tab out of a pane leaves its hidden tabs (Laser without a
 * laser) as a pane nobody sees, which would still count against `DOCK_MAX_PANES` and the width. They
 * join the pane beside it instead. A pane whose tabs were all hidden already keeps its place
 * (Simulation in a pane of its own).
 */
export function absorbHidden(
  before: DockLayout,
  after: DockLayout,
  shown: ReadonlySet<string>,
): DockLayout {
  const left = (p: DockPane): boolean =>
    p.tabs.every((id) => !shown.has(id)) &&
    before.panes.some((b) => b.tabs.includes(p.tabs[0]!) && b.tabs.some((id) => shown.has(id)))
  const at = after.panes.findIndex(left)
  if (at < 0 || after.panes.length < 2) return after
  const gone = after.panes[at]!
  const to = at === 0 ? 1 : at - 1
  const panes = after.panes.flatMap((p, i) =>
    i === at
      ? []
      : [
          i === to
            ? { ...p, tabs: [...p.tabs, ...gone.tabs], fraction: p.fraction + gone.fraction }
            : p,
        ],
  )
  return absorbHidden(before, { ...after, panes }, shown)
}

/** The panes with their widths fitted to the minimums in a dock `widthRem` wide. */
function fitted(
  panes: readonly DockPane[],
  tabs: readonly DockTabSpec[],
  widthRem: number,
): DockPane[] {
  const avail = widthRem > 0 ? widthRem - DOCK_PANE_GAP_REM * (panes.length - 1) : 0
  const fr = fitFractions(
    panes.map((p) => p.fraction),
    panes.map((p) => paneMinRem(p, tabs)),
    avail,
  )
  return panes.map((p, i) => ({ ...p, fraction: fr[i]! }))
}

/**
 * The split menu ("Show beside") and "Move to new pane on the right": `tab` leaves its pane for a
 * new pane right after the pane holding `beside`, selected there; the new pane takes half of that
 * pane's width (as an editor split), then the widths fit the minimums. Unchanged (the same
 * object) at `DOCK_MAX_PANES`, for an unknown tab, or a tab alone in its pane put beside itself.
 */
export function showBeside(
  layout: DockLayout,
  tab: string,
  beside: string,
  tabs: readonly DockTabSpec[],
  widthRem = 0,
): DockLayout {
  const from = paneOf(layout, tab)
  const at = paneOf(layout, beside)
  if (from < 0 || at < 0 || layout.panes.length >= DOCK_MAX_PANES) return layout
  if (from === at && layout.panes[from]!.tabs.length === 1) return layout
  const half = layout.panes[at]!.fraction / 2
  const panes: DockPane[] = []
  layout.panes.forEach((p, i) => {
    const q = i === from ? without(p, tab, tabs) : p
    panes.push(i === at ? { ...q, fraction: half } : q)
    if (i === at) panes.push({ tabs: [tab], selected: tab, fraction: half })
  })
  return { ...layout, panes: fitted(dropEmpty(panes), tabs, widthRem) }
}

/** Whether `showBeside(layout, tab, beside)` makes a layout that fits a dock `widthRem` wide. */
export function canShowBeside(
  layout: DockLayout,
  tab: string,
  beside: string,
  tabs: readonly DockTabSpec[],
  widthRem: number,
): boolean {
  const next = showBeside(layout, tab, beside, tabs)
  return next !== layout && layoutFits(next, tabs, widthRem)
}

/**
 * "Move to the pane on the left / right": `tab` joins the pane holding `to` (after its tabs) and
 * is selected there; a pane it leaves empty goes, giving its width to its neighbour.
 */
export function moveToPane(
  layout: DockLayout,
  tab: string,
  to: string,
  tabs: readonly DockTabSpec[],
  widthRem = 0,
): DockLayout {
  const from = paneOf(layout, tab)
  const at = paneOf(layout, to)
  if (from < 0 || at < 0 || from === at) return layout
  const panes = layout.panes.map((p, i) =>
    i === from
      ? without(p, tab, tabs)
      : i === at
        ? { ...p, tabs: [...p.tabs, tab], selected: tab }
        : p,
  )
  return { ...layout, panes: fitted(dropEmpty(panes), tabs, widthRem) }
}

/**
 * "Merge pane into the left one", "Close pane": the pane holding `tab` joins its left neighbour
 * (its tabs after the neighbour's, the neighbour's selection kept, the widths summed). The first
 * pane has no left neighbour: unchanged.
 */
export function mergeLeft(layout: DockLayout, tab: string): DockLayout {
  const i = paneOf(layout, tab)
  if (i <= 0) return layout
  const left = layout.panes[i - 1]!
  const right = layout.panes[i]!
  const merged: DockPane = {
    tabs: [...left.tabs, ...right.tabs],
    selected: left.selected,
    fraction: left.fraction + right.fraction,
  }
  return {
    ...layout,
    panes: [...layout.panes.slice(0, i - 1), merged, ...layout.panes.slice(i + 1)],
  }
}

/**
 * A pane splitter moved: the pane holding `left` grows by `deltaRem` and the pane holding `right`
 * shrinks by as much, neither below its minimum (`availRem`: the dock's width less the gaps).
 */
export function resizePanes(
  layout: DockLayout,
  left: string,
  right: string,
  deltaRem: number,
  tabs: readonly DockTabSpec[],
  availRem: number,
): DockLayout {
  const a = paneOf(layout, left)
  const b = paneOf(layout, right)
  if (a < 0 || b < 0 || a === b || !(availRem > 0)) return layout
  const pa = layout.panes[a]!
  const pb = layout.panes[b]!
  const wa = pa.fraction * availRem
  const wb = pb.fraction * availRem
  const ma = Math.min(paneMinRem(pa, tabs), wa)
  const mb = Math.min(paneMinRem(pb, tabs), wb)
  const d = Math.min(Math.max(deltaRem, ma - wa), wb - mb)
  if (Math.abs(d) < 1e-9) return layout
  return {
    ...layout,
    panes: layout.panes.map((p, i) =>
      i === a
        ? { ...p, fraction: (wa + d) / availRem }
        : i === b
          ? { ...p, fraction: (wb - d) / availRem }
          : p,
    ),
  }
}

/** A pane splitter's double-click: every pane the same width, then fitted to the minimums. */
export function evenPanes(
  layout: DockLayout,
  tabs: readonly DockTabSpec[],
  widthRem: number,
): DockLayout {
  const n = layout.panes.length
  if (n <= 1) return layout
  return {
    ...layout,
    panes: fitted(
      layout.panes.map((p) => ({ ...p, fraction: 1 / n })),
      tabs,
      widthRem,
    ),
  }
}

// ── RL7: dragging a tab (docs/modes/run-layout.md#35-panes-two-or-more-tabs-side-by-side) ──

/** A pane's edge zone: this share of its width on each side … */
export const DOCK_EDGE_SHARE = 0.25
/** … and at least this much (rem), never more than half the pane. */
export const DOCK_EDGE_MIN_REM = 4

/**
 * Where a dragged tab lands: `strip` next to the tab `at` in its pane's strip (`after` it or
 * before it); `pane` at the end of the pane holding `at` (the pane's body outside its edge
 * zones); `edge` in a new pane on the `side` of the pane holding `at`. Named by tabs, as every
 * operation, so a drop on a folded view maps onto the layout.
 */
export type DockDrop =
  | { readonly kind: 'strip'; readonly at: string; readonly after: boolean }
  | { readonly kind: 'pane'; readonly at: string }
  | { readonly kind: 'edge'; readonly at: string; readonly side: 'left' | 'right' }

/** Why a drop is refused: the panes would be too many, or too wide for the dock. */
export type DockDropRefusal = 'maxPanes' | 'noRoom'

/** Whether two layouts arrange the same tabs in the same panes with the same selections. */
export function sameArrangement(
  a: Pick<DockLayout, 'panes'>,
  b: Pick<DockLayout, 'panes'>,
): boolean {
  return (
    a.panes.length === b.panes.length &&
    a.panes.every((p, i) => {
      const q = b.panes[i]!
      return p.selected === q.selected && p.tabs.join('|') === q.tabs.join('|')
    })
  )
}

/**
 * `tab` in a new pane on the `side` of the pane holding `at`, selected there; the new pane takes
 * half of that pane's width, then the widths fit the minimums. Unchanged (the same object) for an
 * unknown tab, a tab alone in its pane put beside itself or where it already is, or more than
 * `DOCK_MAX_PANES` panes after it (a lone tab leaving its pane keeps the count).
 */
export function splitPane(
  layout: DockLayout,
  tab: string,
  at: string,
  side: 'left' | 'right',
  tabs: readonly DockTabSpec[],
  widthRem = 0,
): DockLayout {
  const from = paneOf(layout, tab)
  const to = paneOf(layout, at)
  if (from < 0 || to < 0) return layout
  if (from === to && layout.panes[from]!.tabs.length === 1) return layout
  const half = layout.panes[to]!.fraction / 2
  const fresh: DockPane = { tabs: [tab], selected: tab, fraction: half }
  const panes: DockPane[] = []
  layout.panes.forEach((p, i) => {
    const q = i === from ? without(p, tab, tabs) : p
    if (i === to && side === 'left') panes.push(fresh)
    panes.push(i === to ? { ...q, fraction: half } : q)
    if (i === to && side === 'right') panes.push(fresh)
  })
  const kept = dropEmpty(panes)
  if (kept.length > DOCK_MAX_PANES) return layout
  const next = { ...layout, panes: fitted(kept, tabs, widthRem) }
  return sameArrangement(next, layout) ? layout : next
}

/**
 * The layout after dropping `tab` at `drop` (the same object when nothing changes): into a strip
 * next to a tab (a reorder within its own pane), at the end of a pane, or into a new pane at an
 * edge. A pane the tab leaves empty goes, giving its width to its neighbour; the tab is selected
 * where it lands.
 */
export function dropTab(
  layout: DockLayout,
  tab: string,
  drop: DockDrop,
  tabs: readonly DockTabSpec[],
  widthRem = 0,
): DockLayout {
  if (drop.kind === 'edge') return splitPane(layout, tab, drop.at, drop.side, tabs, widthRem)
  if (drop.kind === 'pane') return moveToPane(layout, tab, drop.at, tabs, widthRem)
  const from = paneOf(layout, tab)
  const to = paneOf(layout, drop.at)
  if (from < 0 || to < 0 || drop.at === tab) return layout
  const panes = layout.panes.map((p, i) => {
    const q = i === from ? without(p, tab, tabs) : p
    if (i !== to) return q
    const ids = q.tabs.filter((id) => id !== tab)
    const at = ids.indexOf(drop.at) + (drop.after ? 1 : 0)
    return { ...q, tabs: [...ids.slice(0, at), tab, ...ids.slice(at)], selected: tab }
  })
  const next = { ...layout, panes: fitted(dropEmpty(panes), tabs, widthRem) }
  return sameArrangement(next, layout) ? layout : next
}

/**
 * Why dropping `tab` at `drop` is refused in a dock `widthRem` wide, if it is: a new pane beyond
 * `DOCK_MAX_PANES`, or a layout that needs more width than the dock has and more than the panes
 * need now (a drop never makes a pane fold; in a dock already too narrow, a drop that needs no
 * more is allowed). An unmeasured dock (0) refuses only for the count. A drop that changes
 * nothing is not refused (it is no target).
 */
export function dropRefusal(
  layout: DockLayout,
  tab: string,
  drop: DockDrop,
  tabs: readonly DockTabSpec[],
  widthRem: number,
): DockDropRefusal | undefined {
  const next = dropTab(layout, tab, drop, tabs)
  if (next === layout) {
    if (drop.kind !== 'edge') return undefined
    const from = paneOf(layout, tab)
    const to = paneOf(layout, drop.at)
    if (from < 0 || to < 0 || (from === to && layout.panes[from]!.tabs.length === 1))
      return undefined
    const lone = layout.panes[from]!.tabs.length === 1
    return layout.panes.length + (lone ? 0 : 1) > DOCK_MAX_PANES ? 'maxPanes' : undefined
  }
  const need = layoutNeedRem(next.panes, tabs)
  return widthRem > 0 && need > widthRem + 1e-6 && need > layoutNeedRem(layout.panes, tabs) + 1e-6
    ? 'noRoom'
    : undefined
}

/**
 * Which edge zone of a pane `widthRem` wide the point `xRem` from its left edge is in: the outer
 * `DOCK_EDGE_SHARE` of each side, at least `DOCK_EDGE_MIN_REM` and at most half the pane.
 */
export function edgeAt(xRem: number, widthRem: number): 'left' | 'right' | undefined {
  if (!(widthRem > 0)) return undefined
  const zone = Math.min(widthRem / 2, Math.max(DOCK_EDGE_MIN_REM, widthRem * DOCK_EDGE_SHARE))
  return xRem < zone ? 'left' : xRem >= widthRem - zone ? 'right' : undefined
}

/** A shown pane's geometry (px, any one origin for all), for `dropAt`. */
export interface DockPaneBox {
  readonly left: number
  readonly right: number
  readonly top: number
  /** Where its strip ends and its body starts. */
  readonly stripBottom: number
  readonly bottom: number
  /** Its strip's visible tabs in order (the ones in the "More tabs" menu left out). */
  readonly tabs: readonly { readonly id: string; readonly left: number; readonly right: number }[]
}

/** A drop's target in the view: the shown pane (index) and the drop. */
export interface DockDropTarget {
  readonly pane: number
  readonly drop: DockDrop
}

/**
 * The drop under the point (`x`, `y`, px) while a tab of shown pane `source` is dragged: over a
 * strip, beside the tab whose middle is nearest (the insertion line); over a body, its edge zones
 * (a new pane) or the rest (the pane's end). The source pane's own strip and body are no target
 * (moving within a pane is not a drag: the context menu's moves are the keyboard path, and a
 * reorder has none); its edges are. A collapsed dock (bodies of no height) has strips only.
 */
export function dropAt(
  boxes: readonly DockPaneBox[],
  source: number,
  x: number,
  y: number,
  remPx: number,
): DockDropTarget | undefined {
  const pane = boxes.findIndex((b) => x >= b.left && x < b.right && y >= b.top && y < b.bottom)
  if (pane < 0) return undefined
  const b = boxes[pane]!
  const first = b.tabs[0]
  const last = b.tabs.at(-1)
  if (first === undefined || last === undefined) return undefined
  if (y < b.stripBottom) {
    if (pane === source) return undefined
    const before = b.tabs.find((t) => x < (t.left + t.right) / 2)
    return {
      pane,
      drop:
        before === undefined
          ? { kind: 'strip', at: last.id, after: true }
          : { kind: 'strip', at: before.id, after: false },
    }
  }
  const side = edgeAt((x - b.left) / remPx, (b.right - b.left) / remPx)
  if (side !== undefined)
    return { pane, drop: { kind: 'edge', at: side === 'left' ? first.id : last.id, side } }
  return pane === source ? undefined : { pane, drop: { kind: 'pane', at: first.id } }
}
