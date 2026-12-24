// The plan scene's toolpaths (PW1 split of usePlanScene): the window's setup's toolpaths in
// machining order, operations without one left out, outdated ones (stale, or waiting for Apply)
// flagged. Cut operations hidden: run-scene-cut.test.tsx; linked moves: safe-links tests; the
// travel pass's raised runs (hardening DF225): below.
// Doc: docs/conventions/ui.md#plan-mode-task-37
import { describe, expect, it } from 'vitest'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { linksSummaryDTO } from '../../../../core/plan/setup-links'
import { planLinks, type LinkOperation, type LinkSettings } from '../../../../core/toolpath/links'
import type { FeedRole, Move, RapidRole, Toolpath, Vec3 } from '../../../../core/toolpath/model'
import { NO_CLASS_STATS } from '../../../../core/toolpath/stats'
import { endMill } from '../../../../core/toolpath/testing/fixtures'
import { segmentGroup, toolpathLines } from '../../viewport/toolpath-lines'
import { setupOverreach, toolpathState, type ToolpathEntry } from './model'
import {
  decoratedFloors,
  sceneToolpaths,
  simCut,
  slopedFloors,
  withoutFloorLines,
} from './plan-scene-toolpaths'
import type { SetupLinksView } from './plan-store'

const path = (x: number): Toolpath =>
  ({ passes: [{ kind: 'rough', moves: [{ kind: 'line', to: [x, 0, -1], feed: 100 }] }] }) as never

const setup = {
  id: 's1',
  operations: ['a', 'b', 'c'].map((id) => ({ id, designOperationIds: [id] })),
  passes: [],
} as unknown as SetupDTO
const plan = { design: { part: { operations: [] } }, setups: [setup] } as unknown as PlanDTO

const entry = (toolpath: Toolpath | null, stale = false): ToolpathEntry =>
  ({ toolpath, stale }) as unknown as ToolpathEntry

describe('sceneToolpaths (PW1)', () => {
  it('draws the setup’s toolpaths in order and leaves out operations without one', () => {
    const a = path(1)
    const c = path(3)
    const out = sceneToolpaths(
      plan,
      setup,
      {
        toolpaths: { a: entry(a), b: entry(null), c: entry(c, true) },
        links: [],
        pendingApply: false,
      },
      false,
    )
    expect(out.toolpaths).toEqual([a, c])
    expect(out.outdated).toEqual([false, true])
    // PW5: each drawn toolpath's operation (focus and click-to-select)
    expect(out.ids).toEqual(['a', 'c'])
  })

  it('a chamfer the plan does not cut (RE4) has no toolpath and is not waited for', () => {
    expect(toolpathState(entry(null), undefined)).toBe('notCut')
    expect(toolpathState(entry(null, true), undefined)).toBe('none')
    expect(toolpathState(undefined, undefined)).toBe('none')
    const e = { ...entry(path(1)), overreach: { walls: 0, floor: 0 } } as unknown as ToolpathEntry
    const s = { ...setup, operations: setup.operations.slice(0, 2) }
    expect(
      setupOverreach({ ...plan, setups: [s] } as PlanDTO, s, { a: e, b: entry(null) }),
    ).toBeDefined()
    expect(
      setupOverreach({ ...plan, setups: [s] } as PlanDTO, s, { a: e, b: entry(null, true) }),
    ).toBeUndefined()
  })

  it('flags every toolpath outdated while the plan waits for Apply', () => {
    const out = sceneToolpaths(
      plan,
      setup,
      { toolpaths: { a: entry(path(1)), c: entry(path(3)) }, links: [], pendingApply: true },
      false,
    )
    expect(out.outdated).toEqual([true, true])
  })
})

// ── DF225: the raised travel the machine makes ────────────────────────────────────────────────

const D6 = endMill(6)
const rapid = (to: Vec3, role: RapidRole = 'traverse'): Move => ({ kind: 'rapid', to, role })
const line = (to: Vec3, role: FeedRole = 'cut'): Move => ({ kind: 'line', to, feed: 1000, role })
const twoPasses = (id: string, first: Move[], second: Move[]): Toolpath => ({
  planOperationId: id,
  tool: D6.id,
  spindleSpeed: 18000,
  passes: [
    { kind: 'rough', moves: first },
    { kind: 'rough', moves: second },
  ],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})
const LINK_SETTINGS: LinkSettings = {
  retraction: 'minimum',
  clearance: 10,
  margin: 2,
  stock: [100, 60, 20],
  rates: [5000, 5000, 1000],
  // nothing above the stock top: the link between the two operations is lowered
  clampHeight: 0,
}

describe('sceneToolpaths: raised travel (hardening DF225)', () => {
  it('draws the travel pass’s raised run over an island, the moves the post gets', () => {
    // a slot at Z −2, then the generator's traverse 0.5 mm over the uncut island between X 30
    // and 60 (its run spans the two passes) into a second slot; the next operation (same tool,
    // no pause) is linked to it
    const a = twoPasses(
      'a',
      [
        rapid([20, 30, 10]),
        rapid([20, 30, 1], 'approach'),
        line([20, 30, -2], 'plunge'),
        line([30, 30, -2]),
        rapid([30, 30, 0.5], 'retract'),
      ],
      [
        rapid([60, 30, 0.5]),
        line([60, 30, -2], 'plunge'),
        line([70, 30, -2]),
        rapid([70, 30, 10], 'retract'),
      ],
    )
    const b = twoPasses(
      'b',
      [rapid([65, 30, 10]), rapid([65, 30, 1], 'approach'), line([65, 30, -2], 'plunge')],
      [line([68, 30, -2]), rapid([68, 30, 10], 'retract')],
    )
    const ops: LinkOperation[] = [
      { toolpath: a, tool: D6, pauseBefore: true },
      { toolpath: b, tool: D6, pauseBefore: false },
    ]
    const program = planLinks(ops, LINK_SETTINGS)
    expect(program.collisions).toEqual([])
    expect(program.raised.map((r) => r.level)).toEqual([1])
    expect(program.summary.low).toBe(1)
    // as `plan.warning.list` returns it (over IPC)
    const view = JSON.parse(
      JSON.stringify(linksSummaryDTO(program, true, ['a', 'b'])),
    ) as SetupLinksView['links']
    const two = {
      id: 's1',
      operations: ['a', 'b'].map((id) => ({ id, designOperationIds: [id] })),
      passes: [],
    } as unknown as SetupDTO
    const out = sceneToolpaths(
      { design: { part: { operations: [] } }, setups: [two] } as unknown as PlanDTO,
      two,
      {
        toolpaths: { a: entry(a), b: entry(b) },
        links: [{ setupId: 's1', links: view }],
        pendingApply: false,
      },
      false,
    )
    // exactly the post's input: the lowered link and the raised run
    expect(out.toolpaths).toEqual(program.toolpaths)
    const lines = toolpathLines(out.toolpaths)
    const segment = (from: Vec3, to: Vec3) =>
      Array.from({ length: lines.segments }, (_, i) => i).find((i) =>
        [...from, ...to].every((v, k) => Math.abs(lines.positions[6 * i + k]! - v) < 1e-9),
      )
    // across the island at Z 1, not at Z 0.5, in the non-cutting group
    const across = segment([30, 30, 1], [60, 30, 1])
    expect(across).toBeDefined()
    expect(segmentGroup(lines, across!)).toBe('nonCutting')
    expect(segment([30, 30, 0.5], [60, 30, 0.5])).toBeUndefined()
    expect(segmentGroup(lines, segment([30, 30, -2], [30, 30, 1])!)).toBe('nonCutting')
    expect(segmentGroup(lines, segment([60, 30, 1], [60, 30, 0.5])!)).toBe('nonCutting')
  })
})

describe('decorated floors (PW15b)', () => {
  const passes = {
    passes: [
      { id: 'clear', type: 'rough', enabled: true, targets: [{ op: 'a' }] },
      { id: 'sp', type: 'spiral', enabled: true, targets: [{ op: 'a' }] },
      { id: 'pe', type: 'perlee', enabled: false, targets: [{ op: 'b' }] },
    ],
  } as unknown as Pick<SetupDTO, 'passes'>
  const none = () => false

  it('the targets of the decorative pass shown in the dock, or cut by the playhead', () => {
    // DF280 slice 3: with its roughing operation (a `rough` pass of its own tool)
    expect([...decoratedFloors(passes, 'a', { a: 'sp' }, none)]).toEqual(['a', 'a_rough'])
    // another pass shown, or nothing selected: none
    expect([...decoratedFloors(passes, 'a', { a: 'clear' }, none)]).toEqual([])
    expect([...decoratedFloors(passes, null, { a: 'sp' }, none)]).toEqual([])
    // the playhead past `a_spiral`; a pass that is off never counts
    const cut = (id: string) => id === 'a_spiral' || id === 'b_perlee'
    expect([...decoratedFloors(passes, null, {}, cut)]).toEqual(['a', 'a_rough'])
  })

  it('DF280 slice 3: a finished sloped floor: its walls too, a decorated one keeps them', () => {
    const sloped = {
      passes: [
        ...passes.passes,
        { id: 'sl', type: 'slope', enabled: true, targets: [{ op: 'c' }] },
      ],
    } as unknown as Pick<SetupDTO, 'passes'>
    const cut = (id: string) => id === 'a_spiral' || id === 'c_slope'
    expect([...slopedFloors(sloped, null, {}, cut)]).toEqual(['c', 'c_rough'])
    expect([...slopedFloors(sloped, 'c', { c: 'sl' }, none)]).toEqual(['c', 'c_rough'])
    const tp = {
      passes: [
        { kind: 'rough', moves: [] },
        { kind: 'finish', moves: [] },
      ],
    } as unknown as Toolpath
    const st = {
      toolpaths: [tp, tp],
      outdated: [false, false],
      ids: ['a', 'c'],
      owners: ['a', 'c'],
    }
    const out = withoutFloorLines(
      st,
      decoratedFloors(sloped, null, {}, cut),
      slopedFloors(sloped, null, {}, cut),
    )
    expect(out.toolpaths.map((t) => t.passes.map((p) => p.kind))).toEqual([['finish'], []])
  })

  it('leaves out the floor’s clearing and floor passes of those operations, keeps the walls', () => {
    const tp = {
      passes: [
        { kind: 'rough', moves: [] },
        { kind: 'finish', moves: [] },
        { kind: 'floor', moves: [] },
      ],
    } as unknown as Toolpath
    const st = {
      toolpaths: [tp, tp],
      outdated: [false, false],
      ids: ['a', 'b'],
      owners: ['a', 'b'],
    }
    const out = withoutFloorLines(st, new Set(['a']))
    expect(out.toolpaths[0]!.passes.map((p) => p.kind)).toEqual(['finish'])
    expect(out.toolpaths[1]).toBe(tp)
    expect(out.ids).toEqual(['a', 'b'])
    expect(withoutFloorLines(st, new Set())).toBe(st)
  })
})

describe('simCut (DF280 slice 3)', () => {
  const setup = { operations: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } as unknown as Pick<
    SetupDTO,
    'operations'
  >
  it('an operation the job plays: all its units ended; one before the scope: cut', () => {
    const units = [
      { planOperationId: 'b', end: 10 },
      { planOperationId: 'b_slope', end: 20 },
      { planOperationId: 'b_slope', end: 30 },
    ]
    expect(simCut(units, setup, 10)('b')).toBe(true)
    expect(simCut(units, setup, 25)('b_slope')).toBe(false)
    expect(simCut(units, setup, 30)('b_slope')).toBe(true)
    // `a` comes before the scope's first operation: its stock is the start
    expect(simCut(units, setup, 0)('a_slope')).toBe(true)
    expect(simCut(units, setup, 30)('c')).toBe(false)
    expect(simCut([], setup, 30)('a')).toBe(false)
  })
})
