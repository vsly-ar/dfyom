// Hardening DF228 RL1: the dock's pure layout model (states, the default tab rule, the defaults
// per size class, the settings parse and reset, missing tabs appended, the height bounds, the
// reveal) and its settings field; RL2: tabs added in the registry's order, RL1's gCode-only pane
// gaining the default, the seed, and a tab shown only at times; RL6: the size classes' default
// arrangements, a layout from before panes, show beside, move, merge, the pane widths, fold and
// unfold with the hysteresis; RL7: drops into a strip, a pane and an edge, their refusals, the edge
// zones and the drop under the pointer; RL8: Machine settings in the defaults and a remembered
// layout gaining it in its default pane. Doc: docs/modes/run-layout.md#33-states, #36-persistence,
// #implementation-rl7, #implementation-rl8
import { describe, expect, it } from 'vitest'
import { AppSettingsSchema, DEFAULT_SETTINGS, mergeSettings } from '../../../shared/settings'
import {
  absorbHidden,
  canShowBeside,
  clampHeight,
  defaultLayout,
  DOCK_MAX_PANES,
  DOCK_PANE_GAP_REM,
  DOCK_UNFOLD_REM,
  evenPanes,
  fitFractions,
  foldCount,
  foldLayout,
  layoutFits,
  layoutNeedRem,
  mergeLeft,
  moveToPane,
  paneMinRem,
  paneOf,
  resizePanes,
  showBeside,
  defaultTab,
  dockInsetRem,
  dockKey,
  dockMaxRem,
  dropAt,
  dropRefusal,
  dropTab,
  edgeAt,
  isTabVisible,
  layoutSetting,
  normalizeLayout,
  revealTab,
  selectTab,
  shownLayout,
  sizeClassOf,
  toggleCollapsed,
  toggleMaximised,
  type DockLayout,
  type DockPaneBox,
  type DockTabSpec,
} from './dock-layout'

const GCODE: DockTabSpec = { id: 'gcode', minWidthRem: 28, notDefault: true }
const PROBING: DockTabSpec = { id: 'probing', minWidthRem: 18 }
const SPINDLE: DockTabSpec = { id: 'spindle', minWidthRem: 18 }

describe('dock layout (DF228 RL1)', () => {
  it('names the window size classes by the window width', () => {
    expect([0, 1279, 1280, 1679, 1680, 2560].map(sizeClassOf)).toEqual([
      'narrow',
      'narrow',
      'wide',
      'wide',
      'xwide',
      'xwide',
    ])
    expect(dockKey('run', 'wide')).toBe('run.wide')
  })

  it('never makes gCode a default tab once another tab exists', () => {
    expect(defaultTab([GCODE])).toBe('gcode')
    expect(defaultTab([GCODE, PROBING, SPINDLE])).toBe('probing')
    expect(defaultTab([PROBING, GCODE])).toBe('probing')
    expect(defaultTab([])).toBeUndefined()
  })

  it('starts expanded at 15 rem with one pane of every tab', () => {
    expect(defaultLayout([GCODE], 'wide')).toEqual({
      state: 'expanded',
      height: 15,
      panes: [{ tabs: ['gcode'], selected: 'gcode', fraction: 1 }],
    })
    expect(defaultLayout([GCODE, PROBING], 'narrow').panes[0]?.selected).toBe('probing')
  })

  it('fits a remembered layout to the tabs: unknown dropped, missing appended, selection kept valid', () => {
    expect(normalizeLayout(undefined, [GCODE], 'wide')).toEqual(defaultLayout([GCODE], 'wide'))
    expect(normalizeLayout(null, [GCODE], 'wide')).toEqual(defaultLayout([GCODE], 'wide'))
    const stored = {
      state: 'collapsed' as const,
      height: 22,
      panes: [{ tabs: ['old', 'gcode'], selected: 'old', fraction: 0.5 }],
    }
    expect(normalizeLayout(stored, [GCODE, PROBING], 'wide')).toEqual({
      state: 'collapsed',
      height: 22,
      panes: [{ tabs: ['gcode', 'probing'], selected: 'probing', fraction: 1 }],
    })
    // a pane of only unknown tabs goes; the state and height stay
    expect(
      normalizeLayout(
        { state: 'maximised', height: 3, panes: [{ tabs: ['x'], selected: 'x', fraction: 1 }] },
        [GCODE],
        'narrow',
      ),
    ).toEqual({ ...defaultLayout([GCODE], 'narrow'), state: 'maximised', height: 8 })
    expect(layoutSetting(normalizeLayout(stored, [GCODE], 'wide'))).toEqual({
      arranged: true,
      state: 'collapsed',
      height: 22,
      panes: [{ tabs: ['gcode'], selected: 'gcode', fraction: 1 }],
    })
  })

  it('bounds the height: 8 rem to 70 % of the region, the 3D view keeps 12 rem', () => {
    expect(dockMaxRem(100)).toBe(70)
    expect(dockMaxRem(30)).toBe(18)
    expect(dockMaxRem(15)).toBe(8)
    expect(dockMaxRem(0)).toBe(40)
    expect([2, 8, 20, 90].map((h) => clampHeight(h, 70))).toEqual([8, 8, 20, 70])
    const l = defaultLayout([GCODE], 'wide')
    expect(dockInsetRem(l, 70)).toBe(15)
    expect(dockInsetRem({ ...l, height: 50 }, 30)).toBe(30)
    expect(dockInsetRem(toggleCollapsed(l), 70)).toBe(2)
  })

  it('toggles collapse and maximise; a reveal selects and expands, a visible tab stays put', () => {
    const l = defaultLayout([GCODE, PROBING], 'wide')
    expect(toggleCollapsed(l).state).toBe('collapsed')
    expect(toggleCollapsed(toggleCollapsed(l)).state).toBe('expanded')
    expect(toggleMaximised(l).state).toBe('maximised')
    expect(toggleMaximised(toggleMaximised(l)).state).toBe('expanded')
    expect(toggleCollapsed(toggleMaximised(l)).state).toBe('collapsed')
    expect(isTabVisible(l, 'gcode')).toBe(false)
    const shown = revealTab(toggleCollapsed(l), 'gcode')
    expect(shown.state).toBe('expanded')
    expect(shown.panes[0]?.selected).toBe('gcode')
    expect(isTabVisible(shown, 'gcode')).toBe(true)
    expect(revealTab(shown, 'gcode')).toBe(shown)
    expect(selectTab(l, 'nope')).toBe(l)
    expect(revealTab(toggleMaximised(l), 'gcode').state).toBe('maximised')
  })

  it('keeps the layouts in the app settings by key; an unreadable entry reads as the default', () => {
    expect(DEFAULT_SETTINGS.dockLayouts).toEqual({})
    const valid = layoutSetting(defaultLayout([GCODE], 'wide'))
    const parsed = AppSettingsSchema.parse({
      dockLayouts: { 'run.wide': valid, 'run.narrow': { state: 'open', panes: 3 } },
    })
    expect(parsed.dockLayouts).toEqual({ 'run.wide': valid, 'run.narrow': null })
    const merged = mergeSettings(parsed, { dockLayouts: { 'run.xwide': valid } })
    expect(Object.keys(merged.dockLayouts).sort()).toEqual(['run.narrow', 'run.wide', 'run.xwide'])
  })

  it('RL2: adds new tabs at their registry place; a pane of gCode alone gains the default or the seed', () => {
    const SIM: DockTabSpec = { id: 'simulation', minWidthRem: 18, notDefault: true }
    const CAL: DockTabSpec = { id: 'calibration', minWidthRem: 16 }
    const registry = [SIM, PROBING, CAL, SPINDLE, GCODE]
    // RL1's remembered layout: gCode alone, selected because nothing else existed
    const rl1 = {
      state: 'collapsed' as const,
      height: 20,
      panes: [{ tabs: ['gcode'], selected: 'gcode', fraction: 1 }],
    }
    expect(normalizeLayout(rl1, registry, 'narrow')).toEqual({
      state: 'collapsed',
      height: 20,
      panes: [
        {
          tabs: ['simulation', 'probing', 'calibration', 'spindle', 'gcode'],
          selected: 'probing',
          fraction: 1,
        },
      ],
    })
    // DF215's remembered tab seeds it, unless it may not be a default
    expect(normalizeLayout(rl1, registry, 'narrow', 'spindle').panes[0]?.selected).toBe('spindle')
    expect(normalizeLayout(rl1, registry, 'narrow', 'simulation').panes[0]?.selected).toBe(
      'probing',
    )
    expect(normalizeLayout(undefined, registry, 'wide', 'calibration').panes[0]?.selected).toBe(
      'calibration',
    )
    expect(defaultLayout(registry, 'wide', 'nope').panes[0]?.selected).toBe('probing')
    // a user's choice among the tool tabs stays, gCode included
    const chosen = {
      ...rl1,
      panes: [{ tabs: ['probing', 'gcode'], selected: 'gcode', fraction: 1 }],
    }
    expect(normalizeLayout(chosen, registry, 'narrow', 'spindle').panes[0]).toEqual({
      tabs: ['simulation', 'probing', 'calibration', 'spindle', 'gcode'],
      selected: 'gcode',
      fraction: 1,
    })
  })

  it('RL2: shows a layout without the hidden tabs, keeping their selection for later', () => {
    const SIM: DockTabSpec = { id: 'simulation', minWidthRem: 18, notDefault: true }
    const registry = [SIM, PROBING, GCODE]
    const l = selectTab(defaultLayout(registry, 'narrow'), 'simulation')
    const all = new Set(['simulation', 'probing', 'gcode'])
    expect(shownLayout(l, registry, all)).toBe(l)
    const without = shownLayout(l, registry, new Set(['probing', 'gcode']))
    expect(without.panes).toEqual([
      { tabs: ['probing', 'gcode'], selected: 'probing', fraction: 1 },
    ])
    expect(l.panes[0]?.selected).toBe('simulation')
    expect(isTabVisible(without, 'probing')).toBe(true)
    expect(shownLayout(l, registry, new Set()).panes).toEqual([])
  })
})

// RL6: panes side by side. Doc: docs/modes/run-layout.md#35-panes-two-or-more-tabs-side-by-side
describe('dock panes (DF228 RL6)', () => {
  const SIM: DockTabSpec = { id: 'simulation', minWidthRem: 18, notDefault: true }
  const PROBE: DockTabSpec = { id: 'probing', minWidthRem: 18 }
  const CAL: DockTabSpec = { id: 'calibration', minWidthRem: 16 }
  const SPIN: DockTabSpec = { id: 'spindle', minWidthRem: 18, defaultPane: { wide: 1, xwide: 1 } }
  const QUICK: DockTabSpec = { id: 'quickCuts', minWidthRem: 24, defaultPane: { xwide: 2 } }
  const CODE: DockTabSpec = {
    id: 'gcode',
    minWidthRem: 28,
    notDefault: true,
    defaultPane: { wide: 1, xwide: 2 },
  }
  const RUN = [SIM, PROBE, CAL, SPIN, QUICK, CODE]
  const tabsOf = (l: DockLayout) => l.panes.map((p) => [...p.tabs])
  const selOf = (l: DockLayout) => l.panes.map((p) => p.selected)
  const sum = (l: DockLayout) => l.panes.reduce((a, p) => a + p.fraction, 0)

  it('arranges each size class by default: one, two and three panes, gCode never selected', () => {
    const narrow = defaultLayout(RUN, 'narrow')
    expect(tabsOf(narrow)).toEqual([RUN.map((t) => t.id)])
    expect(selOf(narrow)).toEqual(['probing'])
    const wide = defaultLayout(RUN, 'wide')
    expect(tabsOf(wide)).toEqual([
      ['simulation', 'probing', 'calibration', 'quickCuts'],
      ['spindle', 'gcode'],
    ])
    expect(selOf(wide)).toEqual(['probing', 'spindle'])
    // widths in proportion to the minimums (24 : 28)
    expect(wide.panes[0]!.fraction).toBeCloseTo(24 / 52)
    const xwide = defaultLayout(RUN, 'xwide')
    expect(tabsOf(xwide)).toEqual([
      ['simulation', 'probing', 'calibration'],
      ['spindle'],
      ['quickCuts', 'gcode'],
    ])
    expect(selOf(xwide)).toEqual(['probing', 'spindle', 'quickCuts'])
    expect(sum(xwide)).toBeCloseTo(1)
    // the seed selects in its own pane only
    expect(selOf(defaultLayout(RUN, 'wide', 'calibration'))).toEqual(['calibration', 'spindle'])
    expect(selOf(defaultLayout(RUN, 'wide', 'spindle'))).toEqual(['probing', 'spindle'])
  })

  it('gives a one-pane layout written before panes their class default once, keeping state, height and tab', () => {
    const old = {
      state: 'collapsed' as const,
      height: 21,
      panes: [{ tabs: RUN.map((t) => t.id), selected: 'calibration', fraction: 1 }],
    }
    const l = normalizeLayout(old, RUN, 'wide')
    expect(tabsOf(l)).toEqual(tabsOf(defaultLayout(RUN, 'wide')))
    expect(selOf(l)).toEqual(['calibration', 'spindle'])
    expect([l.state, l.height]).toEqual(['collapsed', 21])
    // the user's own one pane (written by RL6 or later) stays one pane
    expect(tabsOf(normalizeLayout({ ...old, arranged: true }, RUN, 'wide'))).toEqual([
      RUN.map((t) => t.id),
    ])
    // narrow has one pane anyway
    expect(tabsOf(normalizeLayout(old, RUN, 'narrow'))).toEqual([RUN.map((t) => t.id)])
    // every write marks the layout
    expect(layoutSetting(l).arranged).toBe(true)
  })

  it('shows a tab beside a pane: a new pane to its right, half its width, the source keeping a tab selected', () => {
    const l = defaultLayout(RUN, 'narrow')
    const two = showBeside(l, 'gcode', 'probing', RUN)
    expect(tabsOf(two)).toEqual([
      ['simulation', 'probing', 'calibration', 'spindle', 'quickCuts'],
      ['gcode'],
    ])
    expect(selOf(two)).toEqual(['probing', 'gcode'])
    expect(two.panes.map((p) => p.fraction)).toEqual([0.5, 0.5])
    // the selected tab moved out: its pane selects its default
    const moved = showBeside(two, 'probing', 'probing', RUN)
    expect(tabsOf(moved)[1]).toEqual(['probing'])
    expect(selOf(moved)).toEqual(['calibration', 'probing', 'gcode'])
    // widths fitted to the minimums in a measured dock
    const fitted = showBeside(l, 'gcode', 'probing', RUN, 60)
    expect(fitted.panes[1]!.fraction * (60 - DOCK_PANE_GAP_REM)).toBeGreaterThanOrEqual(28 - 1e-6)
    expect(sum(fitted)).toBeCloseTo(1)
    // a tab alone beside itself, an unknown tab, the fifth pane: unchanged
    const alone = showBeside(two, 'gcode', 'gcode', RUN)
    expect(alone).toBe(two)
    expect(showBeside(two, 'nope', 'probing', RUN)).toBe(two)
    let four = moved
    four = showBeside(four, 'spindle', 'gcode', RUN)
    expect(four.panes).toHaveLength(DOCK_MAX_PANES)
    expect(showBeside(four, 'quickCuts', 'gcode', RUN)).toBe(four)
  })

  it('allows a split only when the new panes fit the dock', () => {
    const l = defaultLayout(RUN, 'narrow')
    // 24 + 28 + gap: no room in 50 rem, room in 60 rem; an unmeasured dock allows it
    expect(layoutNeedRem(showBeside(l, 'gcode', 'probing', RUN).panes, RUN)).toBeCloseTo(
      24 + 28 + DOCK_PANE_GAP_REM,
    )
    expect(canShowBeside(l, 'gcode', 'probing', RUN, 50)).toBe(false)
    expect(canShowBeside(l, 'gcode', 'probing', RUN, 60)).toBe(true)
    expect(canShowBeside(l, 'gcode', 'probing', RUN, 0)).toBe(true)
    expect(layoutFits(l, RUN, 10)).toBe(false)
    expect(paneMinRem({ tabs: ['probing', 'calibration'] }, RUN)).toBe(18)
  })

  it('moves a tab to a pane and merges a pane into its left neighbour', () => {
    const wide = defaultLayout(RUN, 'wide')
    const moved = moveToPane(wide, 'calibration', 'spindle', RUN)
    expect(tabsOf(moved)).toEqual([
      ['simulation', 'probing', 'quickCuts'],
      ['spindle', 'gcode', 'calibration'],
    ])
    expect(selOf(moved)).toEqual(['probing', 'calibration'])
    expect(moveToPane(wide, 'probing', 'calibration', RUN)).toBe(wide)
    // a pane emptied by a move goes; its width goes to its neighbour
    const two = showBeside(defaultLayout(RUN, 'narrow'), 'gcode', 'probing', RUN)
    const back = moveToPane(two, 'gcode', 'probing', RUN)
    expect(back.panes).toHaveLength(1)
    expect(back.panes[0]!.fraction).toBeCloseTo(1)
    expect(back.panes[0]!.selected).toBe('gcode')
    const merged = mergeLeft(wide, 'gcode')
    expect(tabsOf(merged)).toEqual([
      ['simulation', 'probing', 'calibration', 'quickCuts', 'spindle', 'gcode'],
    ])
    expect(selOf(merged)).toEqual(['probing'])
    expect(merged.panes[0]!.fraction).toBeCloseTo(1)
    expect(mergeLeft(wide, 'probing')).toBe(wide)
    expect(paneOf(wide, 'gcode')).toBe(1)
  })

  it('resizes two panes by a splitter within their minimums, and shares the width evenly', () => {
    const two = showBeside(defaultLayout(RUN, 'narrow'), 'gcode', 'probing', RUN)
    // 80 rem available: 40 | 40; the right pane keeps its 28
    const r = resizePanes(two, 'probing', 'gcode', 5, RUN, 80)
    expect(r.panes.map((p) => p.fraction * 80)).toEqual([45, 35].map((x) => expect.closeTo(x)))
    const max = resizePanes(two, 'probing', 'gcode', 100, RUN, 80)
    expect(max.panes[1]!.fraction * 80).toBeCloseTo(28)
    const min = resizePanes(two, 'probing', 'gcode', -100, RUN, 80)
    expect(min.panes[0]!.fraction * 80).toBeCloseTo(24)
    expect(resizePanes(two, 'probing', 'gcode', 1, RUN, 0)).toBe(two)
    const even = evenPanes(max, RUN, 80 + DOCK_PANE_GAP_REM)
    expect(even.panes.map((p) => p.fraction)).toEqual([0.5, 0.5])
    // even, then fitted: 30 | 30 would leave gCode short of 28 only below 56
    const tight = evenPanes(
      { ...max, panes: [...max.panes, { tabs: ['x'], selected: 'x', fraction: 0 }] },
      [...RUN, { id: 'x', minWidthRem: 4 }],
      60,
    )
    expect(tight.panes[1]!.fraction * (60 - 2 * DOCK_PANE_GAP_REM)).toBeGreaterThanOrEqual(
      28 - 1e-6,
    )
  })

  it('fits fractions to the minimums', () => {
    expect(fitFractions([0.5, 0.5], [10, 30], 50)).toEqual([0.4, 0.6])
    expect(fitFractions([1, 3], [0, 0], 0)).toEqual([0.25, 0.75])
    expect(fitFractions([0.5, 0.5], [30, 30], 40)).toEqual([0.5, 0.5])
    expect(fitFractions([0.9, 0.1], [10, 30], 40)).toEqual([0.25, 0.75])
    expect(fitFractions([], [], 10)).toEqual([])
  })

  it('folds the rightmost panes when narrow and unfolds them only with 2 rem to spare', () => {
    const mins = [24, 18, 28]
    const all = 24 + 18 + 28 + 2 * DOCK_PANE_GAP_REM
    expect(foldCount(mins, all, 0)).toBe(0)
    expect(foldCount(mins, all - 0.5, 0)).toBe(1)
    // folded, the last kept pane needs the larger of the two: 24 + 28
    expect(foldCount(mins, 24 + 28 + DOCK_PANE_GAP_REM, 0)).toBe(1)
    expect(foldCount(mins, 40, 0)).toBe(2)
    // hysteresis: back at the width it folded at, it stays folded; 2 rem more unfolds
    expect(foldCount(mins, all, 1)).toBe(1)
    expect(foldCount(mins, all + DOCK_UNFOLD_REM - 0.01, 1)).toBe(1)
    expect(foldCount(mins, all + DOCK_UNFOLD_REM, 1)).toBe(0)
    expect(foldCount(mins, 200, 2)).toBe(0)
    // one pane, an unmeasured dock: nothing folds
    expect(foldCount([24], 10, 0)).toBe(0)
    expect(foldCount(mins, 0, 2)).toBe(0)
  })

  it('shows folded panes in their left neighbour: tabs after its own, its selection unless the front is theirs', () => {
    const xwide = defaultLayout(RUN, 'xwide')
    expect(foldLayout(xwide, 0).layout).toBe(xwide)
    const one = foldLayout(xwide, 1)
    expect(tabsOf(one.layout)).toEqual([
      ['simulation', 'probing', 'calibration'],
      ['spindle', 'quickCuts', 'gcode'],
    ])
    expect(selOf(one.layout)).toEqual(['probing', 'spindle'])
    expect([...one.folded]).toEqual(['quickCuts', 'gcode'])
    expect(one.layout.panes[1]!.fraction).toBeCloseTo(
      xwide.panes[1]!.fraction + xwide.panes[2]!.fraction,
    )
    // the folded pane held the focus (or a folded tab was selected): its selection shows
    expect(selOf(foldLayout(xwide, 1, 'gcode').layout)).toEqual(['probing', 'quickCuts'])
    expect(selOf(foldLayout(xwide, 1, 'probing').layout)).toEqual(['probing', 'spindle'])
    const both = foldLayout(xwide, 5)
    expect(both.layout.panes).toHaveLength(1)
    expect(both.layout.panes[0]!.selected).toBe('probing')
    // the layout itself is untouched
    expect(xwide.panes).toHaveLength(3)
  })

  // RL8: Machine settings, the last tab (Run's registry as RUN_DOCK_TABS has it)
  const SETTINGS: DockTabSpec = {
    id: 'machineSettings',
    minWidthRem: 22,
    defaultPane: { xwide: 2 },
  }
  const RUN8 = [...RUN, SETTINGS]

  it('RL8: puts Machine settings last in each default, never selected, the pane minimums unchanged', () => {
    const narrow = defaultLayout(RUN8, 'narrow')
    expect(tabsOf(narrow)).toEqual([RUN8.map((t) => t.id)])
    expect(selOf(narrow)).toEqual(['probing'])
    const wide = defaultLayout(RUN8, 'wide')
    expect(tabsOf(wide)).toEqual([
      ['simulation', 'probing', 'calibration', 'quickCuts', 'machineSettings'],
      ['spindle', 'gcode'],
    ])
    expect(selOf(wide)).toEqual(['probing', 'spindle'])
    const xwide = defaultLayout(RUN8, 'xwide')
    expect(tabsOf(xwide)).toEqual([
      ['simulation', 'probing', 'calibration'],
      ['spindle'],
      ['quickCuts', 'gcode', 'machineSettings'],
    ])
    expect(selOf(xwide)).toEqual(['probing', 'spindle', 'quickCuts'])
    // its 22 rem is under each pane's minimum, so no default folds sooner
    for (const cls of ['wide', 'xwide'] as const)
      expect(layoutNeedRem(defaultLayout(RUN8, cls).panes, RUN8)).toBe(
        layoutNeedRem(defaultLayout(RUN, cls).panes, RUN),
      )
  })

  it('RL8: gives a remembered layout without Machine settings the tab in its default pane, else the last', () => {
    const keep = { state: 'collapsed' as const, height: 19, arranged: true as const }
    const store = (l: DockLayout) => ({ ...keep, panes: layoutSetting(l).panes })
    // the class defaults as RL7 wrote them: the tab joins the wide first and the extra-wide third
    const wide = normalizeLayout(store(defaultLayout(RUN, 'wide')), RUN8, 'wide')
    expect(tabsOf(wide)).toEqual(tabsOf(defaultLayout(RUN8, 'wide')))
    expect(selOf(wide)).toEqual(['probing', 'spindle'])
    expect([wide.state, wide.height]).toEqual(['collapsed', 19])
    const xwide = normalizeLayout(store(defaultLayout(RUN, 'xwide')), RUN8, 'xwide')
    expect(tabsOf(xwide)).toEqual(tabsOf(defaultLayout(RUN8, 'xwide')))
    expect(selOf(xwide)).toEqual(['probing', 'spindle', 'quickCuts'])
    // a user's own two panes in extra wide: the last pane, after its tabs; the selection kept
    const own = normalizeLayout(
      {
        ...keep,
        panes: [
          { tabs: ['probing', 'quickCuts', 'gcode'], selected: 'gcode', fraction: 0.6 },
          { tabs: ['simulation', 'calibration', 'spindle'], selected: 'spindle', fraction: 0.4 },
        ],
      },
      RUN8,
      'xwide',
    )
    expect(tabsOf(own)).toEqual([
      ['probing', 'quickCuts', 'gcode'],
      ['simulation', 'calibration', 'spindle', 'machineSettings'],
    ])
    expect(selOf(own)).toEqual(['gcode', 'spindle'])
    // a layout that already has it anywhere keeps it there
    const moved = normalizeLayout(
      {
        ...keep,
        panes: [
          { tabs: ['machineSettings', 'probing'], selected: 'machineSettings', fraction: 0.5 },
          {
            tabs: ['simulation', 'calibration', 'spindle', 'quickCuts', 'gcode'],
            selected: 'spindle',
            fraction: 0.5,
          },
        ],
      },
      RUN8,
      'wide',
    )
    expect(tabsOf(moved)[0]).toEqual(['machineSettings', 'probing'])
    expect(selOf(moved)).toEqual(['machineSettings', 'spindle'])
  })
})

describe('dock drag (DF228 RL7)', () => {
  const PROBE: DockTabSpec = { id: 'probing', minWidthRem: 18 }
  const CAL: DockTabSpec = { id: 'calibration', minWidthRem: 16 }
  const SPIN: DockTabSpec = { id: 'spindle', minWidthRem: 18, defaultPane: { wide: 1, xwide: 1 } }
  const QUICK: DockTabSpec = { id: 'quickCuts', minWidthRem: 24, defaultPane: { xwide: 2 } }
  const CODE: DockTabSpec = {
    id: 'gcode',
    minWidthRem: 28,
    notDefault: true,
    defaultPane: { wide: 1, xwide: 2 },
  }
  const RUN = [PROBE, CAL, SPIN, QUICK, CODE]
  const tabsOf = (l: DockLayout) => l.panes.map((p) => [...p.tabs])
  const selOf = (l: DockLayout) => l.panes.map((p) => p.selected)
  // wide: [probing, calibration, quickCuts] · [spindle, gcode]
  const wide = defaultLayout(RUN, 'wide')

  it('drops a tab into another strip before or after a tab, selected there', () => {
    const before = dropTab(wide, 'calibration', { kind: 'strip', at: 'gcode', after: false }, RUN)
    expect(tabsOf(before)).toEqual([
      ['probing', 'quickCuts'],
      ['spindle', 'calibration', 'gcode'],
    ])
    expect(selOf(before)).toEqual(['probing', 'calibration'])
    const after = dropTab(wide, 'probing', { kind: 'strip', at: 'gcode', after: true }, RUN)
    expect(tabsOf(after)[1]).toEqual(['spindle', 'gcode', 'probing'])
    // the source pane's selection moved out: its default
    expect(selOf(after)[0]).toBe('calibration')
    // a reorder within a pane; onto itself or its own place: unchanged
    expect(
      tabsOf(dropTab(wide, 'quickCuts', { kind: 'strip', at: 'probing', after: false }, RUN))[0],
    ).toEqual(['quickCuts', 'probing', 'calibration'])
    expect(dropTab(wide, 'probing', { kind: 'strip', at: 'probing', after: true }, RUN)).toBe(wide)
    expect(dropTab(wide, 'probing', { kind: 'strip', at: 'calibration', after: false }, RUN)).toBe(
      wide,
    )
  })

  it("drops a tab on a pane's body at its end; the last tab out removes its pane", () => {
    const one = dropTab(wide, 'probing', { kind: 'pane', at: 'gcode' }, RUN)
    expect(tabsOf(one)[1]).toEqual(['spindle', 'gcode', 'probing'])
    const solo = showBeside(wide, 'gcode', 'spindle', RUN)
    expect(tabsOf(solo)).toHaveLength(3)
    const back = dropTab(solo, 'gcode', { kind: 'pane', at: 'probing' }, RUN)
    expect(tabsOf(back)).toEqual([['probing', 'calibration', 'quickCuts', 'gcode'], ['spindle']])
    expect(back.panes.reduce((a, p) => a + p.fraction, 0)).toBeCloseTo(1)
    expect(dropTab(wide, 'probing', { kind: 'pane', at: 'quickCuts' }, RUN)).toBe(wide)
  })

  it('drops a tab on an edge: a new pane on that side, half the pane; a lone tab where it is: unchanged', () => {
    const left = dropTab(wide, 'gcode', { kind: 'edge', at: 'probing', side: 'left' }, RUN)
    expect(tabsOf(left)).toEqual([['gcode'], ['probing', 'calibration', 'quickCuts'], ['spindle']])
    expect(left.panes[0]!.fraction).toBeCloseTo(wide.panes[0]!.fraction / 2)
    const right = dropTab(wide, 'calibration', { kind: 'edge', at: 'probing', side: 'right' }, RUN)
    expect(tabsOf(right)).toEqual([['probing', 'quickCuts'], ['calibration'], ['spindle', 'gcode']])
    // out of its own pane to its own edge
    expect(
      tabsOf(dropTab(wide, 'gcode', { kind: 'edge', at: 'spindle', side: 'right' }, RUN)),
    ).toEqual([['probing', 'calibration', 'quickCuts'], ['spindle'], ['gcode']])
    // a lone tab beside itself or next to where it is: unchanged, and not refused
    const solo = showBeside(wide, 'gcode', 'spindle', RUN)
    for (const drop of [
      { kind: 'edge', at: 'gcode', side: 'left' },
      { kind: 'edge', at: 'spindle', side: 'right' },
    ] as const) {
      expect(dropTab(solo, 'gcode', drop, RUN)).toBe(solo)
      expect(dropRefusal(solo, 'gcode', drop, RUN, 200)).toBeUndefined()
    }
    // a lone tab moves to another edge, keeping the count
    expect(
      tabsOf(dropTab(solo, 'gcode', { kind: 'edge', at: 'probing', side: 'left' }, RUN)),
    ).toEqual([['gcode'], ['probing', 'calibration', 'quickCuts'], ['spindle']])
  })

  it('refuses a fifth pane and a drop that needs more width than the dock has', () => {
    let four = showBeside(wide, 'gcode', 'spindle', RUN)
    four = showBeside(four, 'quickCuts', 'probing', RUN)
    expect(four.panes).toHaveLength(DOCK_MAX_PANES)
    const edge = { kind: 'edge', at: 'probing', side: 'left' } as const
    expect(dropTab(four, 'calibration', edge, RUN)).toBe(four)
    expect(dropRefusal(four, 'calibration', edge, RUN, 0)).toBe('maxPanes')
    // a lone tab keeps the count: allowed
    expect(dropRefusal(four, 'gcode', edge, RUN, 0)).toBeUndefined()
    expect(tabsOf(dropTab(four, 'gcode', edge, RUN))[0]).toEqual(['gcode'])
    // 24 + 28 + gap = 52.1 rem; a third pane of 16 needs 68.2
    const split = { kind: 'edge', at: 'probing', side: 'right' } as const
    expect(dropRefusal(wide, 'calibration', split, RUN, 60)).toBe('noRoom')
    expect(dropRefusal(wide, 'calibration', split, RUN, 70)).toBeUndefined()
    expect(dropRefusal(wide, 'calibration', split, RUN, 0)).toBeUndefined()
    // a move that raises a pane's minimum beyond the width: refused; one that needs no more: not
    const into = { kind: 'strip', at: 'probing', after: true } as const
    expect(layoutNeedRem(dropTab(wide, 'gcode', into, RUN).panes, RUN)).toBeCloseTo(28 + 18 + 0.1)
    expect(dropRefusal(wide, 'gcode', into, RUN, 50)).toBeUndefined()
    const spin = { kind: 'pane', at: 'probing' } as const
    const narrowed = dropTab(wide, 'spindle', spin, RUN)
    expect(tabsOf(narrowed)).toEqual([
      ['probing', 'calibration', 'quickCuts', 'spindle'],
      ['gcode'],
    ])
    const crowded = showBeside(defaultLayout(RUN, 'narrow'), 'calibration', 'probing', RUN)
    // [probing, spindle, quickCuts, gcode] · [calibration]: 28 + 16; Spindle into the 16 pane
    // makes it 28 + 18 (fits 50 rem), Quick cuts 28 + 24 (does not)
    expect(
      dropRefusal(crowded, 'spindle', { kind: 'pane', at: 'calibration' }, RUN, 50),
    ).toBeUndefined()
    expect(dropRefusal(crowded, 'quickCuts', { kind: 'pane', at: 'calibration' }, RUN, 50)).toBe(
      'noRoom',
    )
    // a dock already too narrow (40 rem < 44.1): a drop that needs no more is allowed
    expect(
      dropRefusal(crowded, 'calibration', { kind: 'edge', at: 'probing', side: 'left' }, RUN, 40),
    ).toBeUndefined()
    expect(dropRefusal(crowded, 'spindle', { kind: 'pane', at: 'calibration' }, RUN, 40)).toBe(
      'noRoom',
    )
  })

  it('finds edge zones: the outer quarter, at least 4 rem, at most half', () => {
    expect([0, 9.9, 10, 30, 30.1, 39.9].map((x) => edgeAt(x, 40))).toEqual([
      'left',
      'left',
      undefined,
      'right',
      'right',
      'right',
    ])
    // a narrow pane: 4 rem zones
    expect([3.9, 4, 7.9, 8].map((x) => edgeAt(x, 12))).toEqual([
      'left',
      undefined,
      undefined,
      'right',
    ])
    // a pane narrower than 8 rem: two halves
    expect([2.9, 3].map((x) => edgeAt(x, 6))).toEqual(['left', 'right'])
    expect(edgeAt(1, 0)).toBeUndefined()
  })

  it('finds the drop under the pointer: strip insertion, edges, the body; the own pane only by its edges', () => {
    // two panes of 640 px (40 rem at 16 px), the strip 32 px tall
    const boxes: DockPaneBox[] = [
      {
        left: 0,
        right: 640,
        top: 0,
        stripBottom: 32,
        bottom: 240,
        tabs: [
          { id: 'probing', left: 0, right: 80 },
          { id: 'calibration', left: 80, right: 180 },
        ],
      },
      {
        left: 641,
        right: 1281,
        top: 0,
        stripBottom: 32,
        bottom: 240,
        tabs: [
          { id: 'spindle', left: 641, right: 721 },
          { id: 'gcode', left: 721, right: 801 },
        ],
      },
    ]
    const at = (x: number, y: number) => dropAt(boxes, 0, x, y, 16)?.drop
    expect(at(700, 10)).toEqual({ kind: 'strip', at: 'gcode', after: false })
    expect(at(650, 10)).toEqual({ kind: 'strip', at: 'spindle', after: false })
    expect(at(1000, 10)).toEqual({ kind: 'strip', at: 'gcode', after: true })
    expect(at(660, 100)).toEqual({ kind: 'edge', at: 'spindle', side: 'left' })
    expect(at(1270, 100)).toEqual({ kind: 'edge', at: 'gcode', side: 'right' })
    expect(at(960, 100)).toEqual({ kind: 'pane', at: 'spindle' })
    expect(dropAt(boxes, 0, 960, 100, 16)?.pane).toBe(1)
    // the source pane: its edges only
    expect(at(50, 10)).toBeUndefined()
    expect(at(320, 100)).toBeUndefined()
    expect(at(600, 100)).toEqual({ kind: 'edge', at: 'calibration', side: 'right' })
    // outside every pane
    expect(at(320, 300)).toBeUndefined()
  })
})

describe('hidden tabs left alone in a pane (DF1230)', () => {
  const LASER: DockTabSpec = { id: 'laser', minWidthRem: 18, notDefault: true }
  const specs = [PROBING, SPINDLE, LASER, GCODE]
  const pane = (tabs: string[], fraction: number) => ({ tabs, selected: tabs[0]!, fraction })
  const layout: DockLayout = {
    state: 'expanded',
    height: 15,
    panes: [pane(['probing'], 0.3), pane(['spindle', 'laser'], 0.3), pane(['gcode'], 0.4)],
  }
  const without = new Set(['probing', 'spindle', 'gcode'])

  it('join the pane beside it when the last shown tab leaves', () => {
    const moved = moveToPane(layout, 'spindle', 'gcode', specs)
    const next = absorbHidden(layout, moved, without)
    expect(next.panes.map((p) => p.tabs)).toEqual([
      ['probing', 'laser'],
      ['gcode', 'spindle'],
    ])
    expect(next.panes.map((p) => p.selected)).toEqual(['probing', 'spindle'])
    expect(next.panes.reduce((n, p) => n + p.fraction, 0)).toBeCloseTo(1)
    // the first pane's go to the right
    const first = { ...layout, panes: [layout.panes[1]!, layout.panes[0]!, layout.panes[2]!] }
    const toRight = absorbHidden(first, moveToPane(first, 'spindle', 'gcode', specs), without)
    expect(toRight.panes[0]!.tabs).toEqual(['probing', 'laser'])
  })

  it('stay where they are while they show, and in a pane that was theirs alone', () => {
    const moved = moveToPane(layout, 'spindle', 'gcode', specs)
    expect(absorbHidden(layout, moved, new Set([...without, 'laser']))).toBe(moved)
    const next = moveToPane(moved, 'probing', 'gcode', specs)
    expect(absorbHidden(moved, next, without)).toBe(next)
  })
})
