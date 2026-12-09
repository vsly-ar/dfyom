// Spec: docs/modes/stock-placement.md (Model; Checks that use it; Agent API; slices SP1, SP3).
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, machineValues } from '../library/library.fixture'
import { Machine } from '../library/machine'
import { exportProgram, type ExportOperation } from '../post/export'
import { exportPlan } from '../post/plan-export'
import { exportInput, operation, OPTS, testMachine } from '../post/post.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { toolpathStats } from '../toolpath/stats'
import { endMill } from '../toolpath/testing/fixtures'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import {
  axisPlacementFindings,
  toolpathReachFindings,
  toolpathSpanFindings,
  touchOffSpots,
  type AxisPlacement,
} from './placement'
import { loadPlanDTO } from './plan'
import { expectUndoRedo, planSetup, type PlanSetup } from './plan.fixture'
import { BOX_STOCK, buildMirrorLayer } from './tiling-box.testing'
import { addMachine, setCutting } from './tiling-oracle.testing'

/** The DF198 case: 288 mm across X (the board turned 90°) on the 3020's 300 mm X travel. */
const df198 = (over: Partial<AxisPlacement> = {}): AxisPlacement => ({
  setupId: 's1',
  setupName: 'Top',
  axis: 'x',
  placement: 22.8,
  range: [0, 300],
  stock: 288,
  cut: [29.5, 258.5],
  zero: 0,
  ...over,
})

const rules = (list: readonly PlanWarning[]) => list.map((w) => [w.rule, w.severity])

describe('axisPlacementFindings', () => {
  it('DF198: placed at X 22.8 the stock right 10.8 mm is past the reach; the cut is inside', () => {
    const out = axisPlacementFindings(df198())
    expect(rules(out)).toEqual([['stockPastReach', 'info']])
    expect(out[0]).toMatchObject({
      code: 'plan.machine',
      field: 'placement.x',
      message:
        "Top: the stock's right 10.8 mm lies beyond the X reach (placed at X 22.8); nothing is cut there",
      params: {
        setupId: 's1',
        axis: 'x',
        placement: 22.8,
        reachMin: -22.8,
        reachMax: 277.2,
        side: 'right',
        beyond: 10.8,
      },
    })
  })

  it('a cut to X 290: outsideReach with the placement that fits it', () => {
    const out = axisPlacementFindings(df198({ stock: 300, cut: [0, 290] }))
    expect(rules(out)).toEqual([['outsideReach', 'warning']])
    expect(out[0]!.message).toBe(
      'Top cuts to X 290 mm; placed at X 22.8 the machine reaches X 277.2: move the stock 12.8 mm left',
    )
    expect(out[0]!.params).toMatchObject({ cutMin: 0, cutMax: 290, fixAt: 10 })
    // at the fix the cut is in reach; the stock's last 10 mm (uncut) is not
    expect(
      rules(axisPlacementFindings(df198({ stock: 300, cut: [0, 290], placement: 10 }))),
    ).toEqual([['stockPastReach', 'info']])
  })

  it('past the front end on Y: move it to the back; wider than the reach: no fixAt', () => {
    const y = df198({ axis: 'y', range: [0, 200], stock: 150, cut: [0, 150], placement: -10 })
    const out = axisPlacementFindings(y)
    expect(rules(out)).toEqual([
      ['outsideReach', 'warning'],
      ['zeroOutsideReach', 'warning'],
    ])
    expect(out[0]!.message).toBe(
      'Top cuts from Y 0 mm; placed at Y -10 the machine reaches from Y 10: move the stock 10 mm to the back',
    )
    expect(out[0]!.params['fixAt']).toBe(0)
    const wide = axisPlacementFindings(df198({ stock: 320, cut: [0, 320] }))
    expect(wide[0]!.rule).toBe('outsideReach')
    expect(wide[0]!.params['fixAt']).toBeUndefined()
    expect(wide[0]!.message).toMatch(/the cut \(320 mm\) is longer than the X reach \(300 mm\)$/)
  })

  it('zeroOutsideReach: the zero cannot be touched off; fixAt the nearest placement reaching it', () => {
    const out = axisPlacementFindings(df198({ zero: 285 }))
    const zero = out.find((w) => w.rule === 'zeroOutsideReach')!
    expect(zero.severity).toBe('warning')
    expect(zero.message).toBe(
      'the work zero of Top (X 285) lies outside the X reach (X -22.8–277.2 mm, placed at X 22.8): it cannot be touched off; move the stock to X 15, or the zero into the reach',
    )
    expect(zero.params).toMatchObject({ zero: 285, fixAt: 15 })
  })

  it('the work area narrows the reach (usableRange)', () => {
    const out = axisPlacementFindings(df198({ range: [12, 290] }))
    expect(out.map((w) => [w.rule, w.params['side'], w.params['beyond']])).toEqual([
      ['stockPastReach', 'right', 20.8],
    ])
    expect(out[0]!.params).toMatchObject({ reachMin: -10.8, reachMax: 267.2 })
  })
})

const region2d = nodeRegion2d()
const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
const placementRules = (s: PlanSetup, planId: string) =>
  warnings(s, planId)
    .filter((w) => ['outsideReach', 'stockPastReach', 'zeroOutsideReach'].includes(w.rule))
    .map((w) => [w.params['setupId'], w.rule, w.params['fixAt'] ?? w.params['beyond']])

/** The box board turned 90° (288 across X) on a 3020-like travel (300 × 200). */
async function board(mirror: boolean, services: object = {}) {
  const s = await planSetup({ part: false, stock: BOX_STOCK, services: { region2d, ...services } })
  if (mirror) await buildMirrorLayer(s)
  else await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
  await s.run('project.apply', {})
  const planId = await s.create({
    machineLibraryItemId: await addMachine(s, { x: '300', y: '200' }),
  })
  for (const setup of s.plan(planId).setups)
    await s.run('plan.setup.update', { planId, setupId: setup.id, rotation: 90 })
  return { s, planId, setupId: s.plan(planId).setups.at(-1)!.id }
}

describe('placement in a plan (SP1)', () => {
  it('the DF198 tray: stockPastReach on the placed setup only; plan.get shows the reach', async () => {
    const { s, planId, setupId } = await board(true)
    const before = warnings(s, planId)
    expect(placementRules(s, planId)).toEqual([])
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '22.8' } })
    expect(s.plan(planId).setups.at(-1)!.placement).toEqual({ x: 22.8 })
    expect(placementRules(s, planId)).toEqual([[setupId, 'stockPastReach', 10.8]])
    // nothing else changes
    expect(warnings(s, planId).filter((w) => w.rule !== 'stockPastReach')).toEqual(before)
    const got = s.query('plan.get', { planId }) as { reach: unknown[] }
    expect(got.reach).toEqual([{ setupId, x: [-22.8, 277.2] }])
  })

  it('a cut over the whole board: outsideReach with fixAt; placing it there clears it', async () => {
    const { s, planId, setupId } = await board(false)
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '22.8' } })
    expect(placementRules(s, planId)).toEqual([[setupId, 'outsideReach', 12]])
    const w = warnings(s, planId).find((x) => x.rule === 'outsideReach')!
    expect(w.message).toMatch(
      /cuts to X 288 mm; placed at X 22\.8 the machine reaches X 277\.2: move the stock 10\.8 mm left$/,
    )
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '12' } })
    expect(placementRules(s, planId)).toEqual([])
  })

  it('a zero the placed stock cannot reach: zeroOutsideReach', async () => {
    const { s, planId, setupId } = await board(false)
    // the stock overhangs the left end by 30 mm: the corner (the zero) is out of reach
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '-30' } })
    expect(placementRules(s, planId)).toEqual([
      [setupId, 'outsideReach', 0],
      [setupId, 'zeroOutsideReach', 0],
    ])
  })
})

describe('toolpathReachFindings (SP3)', () => {
  const m = expectOk(
    Machine.fromDTO({ ...machineValues(), travel: { x: len('300'), y: len('200'), z: len('80') } }),
  )
  const op = (lo: number[], hi: number[]) => ({ planOperationId: 'op1', label: 'Facing', lo, hi })

  it('an operation past the reach: outsideReach on it with fixAt; inside it, nothing', () => {
    // the work zero 10 mm in from the corner: the WCS is the setup frame less it
    const out = toolpathReachFindings(
      m,
      { id: 's1', placement: { x: 22.8 } },
      [10, 0],
      [op([-14, -5], [280, 405])],
    )
    expect(out).toEqual([
      {
        code: 'plan.machine',
        // DF255: past the travel itself (no marked work area): an error
        severity: 'error',
        planOperationId: 'op1',
        field: 'placement.x',
        rule: 'outsideReach',
        message:
          'Facing runs to X 290 mm on the stock, 12.8 mm past the X travel; placed at X 22.8 the machine reaches X 277.2: move the stock 12.8 mm left',
        params: {
          setupId: 's1',
          axis: 'x',
          placement: 22.8,
          reachMin: -22.8,
          reachMax: 277.2,
          operation: 'Facing',
          min: -4,
          max: 290,
          pastTravel: 12.8,
          fixAt: 10,
        },
      },
    ])
    // Y is not placed: anywhere; at the fix the toolpath is in reach
    expect(
      toolpathReachFindings(
        m,
        { id: 's1', placement: { x: 10 } },
        [10, 0],
        [op([-14, -5], [280, 405])],
      ),
    ).toEqual([])
    // longer than the reach: no fix; an empty toolpath (a tile with nothing in it) is not checked
    const long = toolpathReachFindings(
      m,
      { id: 's1', placement: { y: 0 } },
      [0, 0],
      [op([0, -1], [10, 201]), op([Infinity, Infinity], [-Infinity, -Infinity])],
    )
    expect(long.map((w) => [w.field, w.params['fixAt']])).toEqual([['placement.y', undefined]])
    expect(long[0]!.message).toMatch(
      /its toolpath \(202 mm\) is longer than the Y reach \(200 mm\)$/,
    )
    // unplaced: nothing
    expect(toolpathReachFindings(m, { id: 's1' }, [0, 0], [op([-50, -50], [500, 500])])).toEqual([])
  })

  it('one fixAt for the setup: the placement that holds every operation', () => {
    const two = (b: number) =>
      toolpathReachFindings(
        m,
        { id: 's1', placement: { x: 22.8 } },
        [0, 0],
        [
          op([10, 0], [280, 10]),
          { ...op([b, 0], [10, 10]), planOperationId: 'op2', label: 'Drill' },
        ],
      )
    // alone the facing would move to X 20; the drill from X −15 needs at least 15: 20 holds both
    expect(two(-15).map((w) => [w.planOperationId, w.params['fixAt']])).toEqual([['op1', 20]])
    // from X −25 (past the reach too) no placement holds both (305 mm): no fix, said so
    const none = two(-25)
    expect(none.map((w) => [w.planOperationId, w.params['fixAt']])).toEqual([
      ['op1', undefined],
      ['op2', undefined],
    ])
    expect(none[0]!.message).toMatch(
      /: the setup's toolpaths \(305 mm\) are longer than the X reach \(300 mm\)$/,
    )
  })

  it('the touch-off spot of a tool run is in the reach check (DF69 zRef.at)', () => {
    const spot = (at: [number, number]) =>
      toolpathReachFindings(
        m,
        { id: 's1', placement: { x: 22.8 } },
        [0, 0],
        [{ ...op([0, 0], [100, 10]), touchOff: at }],
      )
    const out = spot([280, 5])
    expect(out.map((w) => [w.params['touchOff'], w.params['max'], w.params['fixAt']])).toEqual([
      [280, 280, 20],
    ])
    expect(out[0]!.message).toBe(
      "the touch-off spot of Facing's tool run is at X 280 mm on the stock, 2.8 mm past the X travel; placed at X 22.8 the machine reaches X 277.2: move the stock 2.8 mm left",
    )
    expect(spot([50, 5])).toEqual([])
  })
})

describe('toolpathSpanFindings (DF255)', () => {
  const m = () =>
    expectOk(
      Machine.fromDTO({
        ...machineValues(),
        travel: { x: len('300'), y: len('200'), z: len('80') },
      }),
    )
  const op = (id: string, lo: number[], hi: number[], extra = {}) => ({
    planOperationId: id,
    label: id,
    lo,
    hi,
    ...extra,
  })
  const setup = { id: 's1', name: 'Setup 1' }

  it('longer than the travel: an error on the operation; as long as it, nothing', () => {
    const out = toolpathSpanFindings(m(), setup, [op('A', [-5, 0], [301, 10])])
    expect(
      out.map((w) => [w.severity, w.rule, w.planOperationId, w.field, w.params['excess']]),
    ).toEqual([['error', 'travel', 'A', 'machine', 6]])
    expect(out[0]!.message).toBe('A spans X 306 mm, 6 mm more than the 300 mm X travel')
    expect(toolpathSpanFindings(m(), setup, [op('A', [0, 0], [300, 200])])).toEqual([])
  })

  it('a facing: on its overshoot, with the overshoot that fits and the axis to clip', () => {
    const rows = { overshoot: 999, flatRadius: 3.165, step: 4.7 }
    const out = toolpathSpanFindings(m(), setup, [
      op('F', [-990, -999], [1090, 1279], { facing: rows, along: 0 }),
    ])
    expect(out.map((w) => [w.field, w.params['axis'], w.params['clip']])).toEqual([
      ['strategy.overshoot', 'x', 'x'],
      ['strategy.overshoot', 'y', 'y'],
    ])
    expect(out[0]!.message).toMatch(/, or clip it to the work area$|: clip it to the work area/)
  })

  it('none alone, together too long: one setup finding naming the operations at both ends', () => {
    const out = toolpathSpanFindings(m(), setup, [
      op('A', [-10, 0], [100, 10]),
      op('B', [150, 0], [295, 10]),
    ])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ severity: 'error', field: 'machine', rule: 'travel' })
    expect(out[0]!.planOperationId).toBeUndefined()
    expect(out[0]!.message).toBe(
      'the toolpaths of Setup 1 span X 305 mm (A from X -10, B to X 295), 5 mm more than the 300 mm X travel: one work zero cannot hold them; move an operation to another setup',
    )
  })

  it('a placed axis is left to toolpathReachFindings', () => {
    expect(
      toolpathSpanFindings(m(), { ...setup, placement: { x: 0 } }, [op('A', [-5, 0], [301, 10])]),
    ).toEqual([])
  })
})

describe('touchOffSpots (Plan: the spots the program rapids to)', () => {
  const ref = (x: number, top: boolean) => ({ zRef: { at: [x, 5] as const, top } })
  const spots = (
    refs: Record<string, { zRef: { at: readonly [number, number]; top: boolean } }>,
    kept: [string, string][],
  ) => [
    ...touchOffSpots(
      new Map(Object.entries(refs)),
      kept.map(([id, tool]) => ({ id, tool })),
    ),
  ]

  it('every run but the first one on the up face (the first tool loaded)', () => {
    expect(
      spots({ a: ref(10, true), b: ref(20, true) }, [
        ['a', 't1'],
        ['b', 't2'],
      ]),
    ).toEqual([['b', [20, 5]]])
    // the first run's reference is not the up face: its tool change pauses too
    expect(spots({ a: ref(10, false) }, [['a', 't1']])).toEqual([['a', [10, 5]]])
  })

  it('runs as the program has them: a cut run start carries none, a same tool joins the run', () => {
    // the run started on a cut operation: its next operation has no reference of its own
    expect(
      spots({ a: ref(10, true) }, [
        ['a', 't1'],
        ['c', 't2'],
      ]),
    ).toEqual([])
    // the operation between two runs of one tool is cut: one run, the second reference unused
    expect(
      spots({ a: ref(10, false), c: ref(30, true) }, [
        ['a', 't1'],
        ['c', 't1'],
      ]),
    ).toEqual([['a', [10, 5]]])
  })
})

describe('touch-off spots in the export reach check', () => {
  const m = testMachine({ travel: { x: len('300'), y: len('200'), z: len('80') } })
  const at = (tool: string, x0: number): Toolpath => {
    const passes = [
      {
        kind: 'rough' as const,
        moves: [
          { kind: 'rapid' as const, to: [x0, 0, 10] as Vec3, role: 'traverse' as const },
          { kind: 'line' as const, to: [x0, 0, -1] as Vec3, feed: 300, role: 'plunge' as const },
          { kind: 'line' as const, to: [x0 + 10, 0, -1] as Vec3, feed: 300, role: 'cut' as const },
          { kind: 'rapid' as const, to: [x0 + 10, 0, 10] as Vec3, role: 'retract' as const },
        ],
      },
    ]
    return {
      planOperationId: tool,
      tool,
      spindleSpeed: 12000,
      passes,
      stats: toolpathStats(passes),
    }
  }
  const zRef = (top: boolean) => ({ label: 'Top face', level: 0, at: [280, 5] as const, top })
  const reach = (ops: ExportOperation[], firstToolLoaded?: boolean) =>
    expectOk(
      exportProgram(
        exportInput(ops, m, {
          setup: {
            name: 'Setup 1',
            clearanceHeight: 10,
            id: 's1',
            placement: { at: { x: 22.8 }, zero: [0, 0] },
          },
        }),
        { ...OPTS, ...(firstToolLoaded === undefined ? {} : { firstToolLoaded }) },
      ),
    )
      .warnings.filter((w) => w.rule === 'outsideReach')
      .map((w) => [w.planOperationId, w.params['touchOff'], w.params['fixAt']])

  it('a spot the program rapids to counts; the first tool loaded on the up face has none', () => {
    const first = { ...operation(at('em6', 0), endMill(6), 'Op A'), zRef: zRef(true) }
    expect(reach([first])).toEqual([])
    // not loaded: its tool change pauses and the program rapids to the spot
    expect(reach([first], false)).toEqual([['em6', 280, 20]])
    // the second tool's run always pauses
    const second = { ...operation(at('em3', 20), endMill(3), 'Op B'), zRef: zRef(true) }
    expect(reach([first, second])).toEqual([['em3', 280, 20]])
  })
})

describe('toolpaths against the reach in Plan and plan.export (SP3)', () => {
  /** The board faced whole, exported without a connection (no work zero). */
  async function faced() {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const b = await board(false, svc)
    await setCutting(b.s, [b.planId])
    // DF255: past the travel the export refuses (plan.check), its issues the findings
    const exported = async () => {
      const r = await exportPlan(b.s.d.doc, b.planId, svc as never, { setupId: b.setupId })
      if (r.isErr()) {
        const e = r.unwrapErr()
        expect(e.code).toBe('plan.check')
        return e.issues
          .filter((i) => i.rule === 'outsideReach')
          .map((i) => ({
            code: 'plan.machine',
            severity: 'error',
            message: i.message,
            planOperationId: String(i.path[0]),
            field: i.path.slice(1).join('.'),
            rule: i.rule,
            params: i.params ?? {},
          }))
      }
      const e = r.unwrap()
      expect(e.softLimitChecked).toBe(false)
      return e.warnings.filter((w) => w.rule === 'outsideReach')
    }
    // the per-operation findings of plan.warning.list (the setup's cut extent has none)
    const listed = () =>
      warnings(b.s, b.planId).filter(
        (w) => w.rule === 'outsideReach' && w.planOperationId !== undefined,
      )
    return { ...b, exported, listed }
  }

  it('placed so the facing leaves the reach: flagged in the export and in Plan; inside it, none', async () => {
    const { s, planId, setupId, exported, listed } = await faced()
    // unplaced: no reach, nothing to flag
    expect(await exported()).toEqual([])
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '22.8' } })
    const out = await exported()
    const facing = s.plan(planId).setups.at(-1)!.operations[0]!.id
    expect(out.map((w) => [w.planOperationId, w.field, w.params['setupId']])).toEqual([
      [facing, 'placement.x', setupId],
    ])
    const w = out[0]!
    expect(w.params['max']).toBeGreaterThan(277.2)
    expect(w.message).toMatch(
      /^Facing.* runs to X [\d.]+ mm on the stock, [\d.]+ mm past the X travel; placed at X 22\.8 the machine reaches X 277\.2: move the stock [\d.]+ mm left$/,
    )
    // Plan says the same once the toolpaths are current (the export generated them), the
    // operation named with its id as every plan finding (namedPlanMessages)
    const label = w.params['operation'] as string
    expect(listed()).toEqual([{ ...w, message: w.message.replace(label, `${label} (${facing})`) }])
    // placed where the toolpath fits: no finding, neither in the export nor in Plan
    const fixAt = w.params['fixAt'] as number
    expect(fixAt).toBeLessThan(22.8)
    await s.run('plan.setup.update', { planId, setupId, placement: { x: String(fixAt) } })
    expect(await exported()).toEqual([])
    expect(listed()).toEqual([])
  })

  it('DF198 board: the current toolpaths decide over the cut extent (one fixAt, no 2 mm left)', async () => {
    const { s, planId, setupId, exported } = await faced()
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '22.8' } })
    // toolpaths not generated yet: the cut extent (outline + 5 mm, clamped to X 288) stands in
    expect(placementRules(s, planId)).toEqual([[setupId, 'outsideReach', 12]])
    // current (the export generated them): only the operation's finding, with its fixAt
    const fixAt = (await exported())[0]!.params['fixAt'] as number
    expect(fixAt).toBe(14)
    expect(placementRules(s, planId)).toEqual([[setupId, 'outsideReach', 14]])
    expect(
      warnings(s, planId).find((w) => w.rule === 'outsideReach')!.planOperationId,
    ).toBeDefined()
    // placed at it and generated: nothing; the cut extent past X 286 no longer asks for 2 mm
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '14' } })
    expect(await exported()).toEqual([])
    expect(placementRules(s, planId)).toEqual([])
  })
})

describe('toolpaths against the travel, unplaced (DF255) and clipped to it (DF256)', () => {
  /** The board turned 90° (288 × 400 on X × Y) on the 300 × 200 travel, unplaced. */
  async function faced() {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const b = await board(false, svc)
    await setCutting(b.s, [b.planId])
    const facing = b.s.plan(b.planId).setups.at(-1)!.operations[0]!.id
    const params = (p: Record<string, string>) =>
      b.s.run('plan.operation.update', {
        planId: b.planId,
        planOperationId: facing,
        passes: [{ params: p }],
      })
    const exported = () => exportPlan(b.s.d.doc, b.planId, svc as never, { setupId: b.setupId })
    const travel = () =>
      warnings(b.s, b.planId)
        // the operations' (the stock's own size against the travel is the setup's)
        .filter((w) => w.planOperationId !== undefined)
        .filter((w) => ['travel', 'workArea', 'workAreaClip'].includes(w.rule))
        .map((w) => [w.severity, w.rule, w.field, w.params['axis']])
    return { ...b, facing, params, exported, travel }
  }

  it('an overshoot of 99 mm: an error on the overshoot per axis, the export refused', async () => {
    const { params, exported, travel, setupId } = await faced()
    // 99 mm, not the user's 999 (DF255): the same refusal, a facing a tenth the size (2.2 s →
    // 0.2 s; 999 timed out under load, hardening DF430)
    await params({ overshoot: '99' })
    const e = (await exported()).unwrapErr()
    expect(e.code).toBe('plan.check')
    const issues = e.issues.filter((i) => i.rule === 'travel')
    // the export's program check (the setup's), naming the facing and the clip
    expect(issues.map((i) => [i.path.join('.'), i.params?.['axis']])).toEqual([
      [`${setupId}.machine`, 'x'],
      [`${setupId}.machine`, 'y'],
    ])
    expect(issues[0]!.message).toMatch(
      /^the program spans more than the X travel: Facing.* alone spans X [\d.]+ mm, [\d.]+ mm more than the 300 mm travel; an overshoot of 9 mm \(now 99 mm\) fits it, or clip it to the work area$/,
    )
    // Plan says so once the toolpath is current, before any export is tried
    expect(travel()).toEqual([
      ['error', 'travel', 'strategy.overshoot', 'x'],
      ['error', 'travel', 'strategy.overshoot', 'y'],
    ])
  })

  it('clipped on X and Y: (a) X fits, only the overshoot clipped; (b) Y wider, the rest named', async () => {
    const { s, planId, params, exported, travel } = await faced()
    await params({ overshoot: '999', workAreaClip: 'xy' })
    const e = expectOk(await exported())
    expect(e.warnings.filter((w) => w.severity === 'error')).toEqual([])
    // (a) X: 288 mm of stock on 300 mm: nothing left; (b) Y: 400 mm on 200 mm
    expect(travel()).toEqual([['warning', 'workAreaClip', 'strategy.workAreaClip', 'y']])
    const w = warnings(s, planId).find((x) => x.rule === 'workAreaClip')!
    expect(w.message).toMatch(
      /^Facing.*: Y [\d.]+ mm of the stock is outside the work area \(back [\d.]+ mm\)/,
    )
    // DF259: the work zero (the stock's front edge) where the tool reaches: the rest at the back
    expect(w.params['lo']).toBe(0)
    // the program: within 299 × 199 mm of tool-centre travel
    const span = (axis: 0 | 1) => {
      const v = e.lines
        .map((l) => l.replace(/\(.*?\)|;.*$/g, ''))
        .flatMap((l) => [...l.matchAll(new RegExp(`${axis === 0 ? 'X' : 'Y'}(-?[\\d.]+)`, 'g'))])
        .map((m) => Number(m[1]))
      return Math.max(...v) - Math.min(...v)
    }
    expect(span(0)).toBeLessThanOrEqual(299 + 1e-3)
    expect(span(1)).toBeLessThanOrEqual(199 + 1e-3)
  })

  it('clipped on X only: Y still past the travel, still refused', async () => {
    const { params, exported, travel } = await faced()
    await params({ workAreaClip: 'x' })
    const e = (await exported()).unwrapErr()
    expect(e.issues.map((i) => [i.rule, i.params?.['axis']])).toEqual([['travel', 'y']])
    expect(travel()).toEqual([['error', 'travel', 'strategy.overshoot', 'y']])
  })
})

describe('plan.setup.update { placement }', () => {
  it('sets, clears an axis or all, in project units; undoable', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setupId = s.plan(planId).setups[0]!.id
    const placement = () => s.plan(planId).setups[0]!.placement
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '22.8', y: '1 in' } })
    expect(placement()).toEqual({ x: 22.8, y: 25.4 })
    await s.run('plan.setup.update', { planId, setupId, placement: { y: null } })
    expect(placement()).toEqual({ x: 22.8 })
    // an absent axis is kept
    await s.run('plan.setup.update', { planId, setupId, placement: { y: '-5' } })
    expect(placement()).toEqual({ x: 22.8, y: -5 })
    await s.run('plan.setup.update', { planId, setupId, placement: null })
    expect(placement()).toBeUndefined()
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '3' } })
    await expectUndoRedo(s, 'plan.setup.update', { planId, setupId, placement: { x: null } })
    expect('placement' in s.plan(planId).setups[0]!).toBe(false)
  })

  it('refuses a value past the limit (model.invariant) and a finalized plan', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setupId = s.plan(planId).setups[0]!.id
    const e = await s.failWith(
      'plan.setup.update',
      { planId, setupId, placement: { x: '20000' } },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({ path: ['placement', 'x'], rule: 'range' })
    await s.failWith(
      'plan.setup.update',
      { planId, setupId, placement: { x: 'abc' } },
      'quantity.syntax',
    )
    await s.toStatus(planId, 'finalized')
    await s.failWith('plan.setup.update', { planId, setupId, placement: { x: '1' } }, 'plan.status')
  })

  it('a stored placement must be finite (model.invariant at setups.<id>.placement.x)', async () => {
    const s = await planSetup()
    const planId = await s.create()
    const dto = structuredClone(s.plan(planId))
    dto.setups[0]!.placement = { x: Number.NaN }
    const e = expectErrCode(loadPlanDTO(dto, 'mm', 'test'), 'model.invariant')
    expect(e.issues[0]!.path).toEqual(['setups', dto.setups[0]!.id, 'placement', 'x'])
  })

  it('enters the inputHash (tiling marks depend on it); cleared, the hash is as before', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    for (const op of s
      .plan(planId)
      .setups[0]!.operations.filter((o) => o.designOperationIds[0]!.startsWith('drill')))
      await s.run('plan.operation.update', {
        planId,
        planOperationId: op.id,
        passes: [
          { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
        ],
      })
    const hash = () => expectOk(planOperationInputs(s.d.doc, planId))[0]!.inputHash
    const before = hash()
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.setup.update', { planId, setupId, placement: { x: '10' } })
    expect(hash()).not.toBe(before)
    await s.run('plan.setup.update', { planId, setupId, placement: null })
    expect(hash()).toBe(before)
  })
})
