// Hardening DF228 RL1: the dock's pure layout model (states, the default tab rule, the defaults
// per size class, the settings parse and reset, missing tabs appended, the height bounds, the
// reveal) and its settings field; RL2: tabs added in the registry's order, RL1's gCode-only pane
// gaining the default, the seed, and a tab shown only at times. Doc: docs/modes/run-layout.md#33-states, #36-persistence
import { describe, expect, it } from 'vitest'
import { AppSettingsSchema, DEFAULT_SETTINGS, mergeSettings } from '../../../shared/settings'
import {
  clampHeight,
  defaultLayout,
  defaultTab,
  dockInsetRem,
  dockKey,
  dockMaxRem,
  isTabVisible,
  layoutSetting,
  normalizeLayout,
  revealTab,
  selectTab,
  shownLayout,
  sizeClassOf,
  toggleCollapsed,
  toggleMaximised,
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
