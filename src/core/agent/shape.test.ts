// Result shaping at the agent boundary: compact quantities and numbers, DFM warnings as changes,
// the plan.get and plan.toolpath.get summaries and move ranges, the reserved detail args.
// Spec: docs/architecture/llm-api.md#result-size
import { findingKey } from '../plan/finding-key'
import { NO_CLASS_STATS } from '../toolpath/stats'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { fail, Ok, type AppResult } from '../../shared/result'
import { Warnings } from '../design/commands'
import { addRoughPass, planSetup } from '../plan/plan.fixture'
import { CLONES_QUERIES } from '../design/clones/commands'
import { compact, ResultShaper, splitDetail, type ShaperSession, type View } from './shape'
import type { SessionCallResult } from './session'

const q = (source: string, num: string, den = '1', kind = 'length', defaultUnit = 'mm') => ({
  kind,
  source,
  defaultUnit,
  exact: { num, den },
})

describe('compact values', () => {
  it('a literal in the canonical unit is the plain number, anything else { source, value }', () => {
    expect(compact(q('249.748', '62437', '250'))).toBe(249.748)
    expect(compact(q('6 mm', '6'))).toBe(6)
    expect(compact(q('118°', '118', '1', 'angle', 'deg'))).toBe(118)
    expect(compact(q('1/4"', '127', '20'))).toEqual({ source: '1/4"', value: 6.35 })
    expect(compact(q('D/2', '3'))).toEqual({ source: 'D/2', value: 3 })
    expect(compact(q('50%', '1', '2', 'scalar', '%'))).toEqual({ source: '50%', value: 0.5 })
    expect(compact(q('4', '4', '1', 'scalar', '1'))).toBe(4)
    expect(
      compact({
        ...q('10 ±0.05', '10'),
        tolerance: {
          notation: 'symmetric',
          upper: { num: '1', den: '20' },
          lower: { num: '-1', den: '20' },
        },
      }),
    ).toEqual({ source: '10 ±0.05', value: 10, tolerance: { upper: 0.05, lower: -0.05 } })
  })

  it('rounds float noise to 10 significant digits, recursively, without changing the input', () => {
    const input = { a: [2.4000000000000004, { b: 4.800000000000001, c: 3 }], d: 'x' }
    expect(compact(input)).toEqual({ a: [2.4, { b: 4.8, c: 3 }], d: 'x' })
    expect(input.a[0]).toBe(2.4000000000000004)
  })

  it('leaves objects that only look like quantities', () => {
    const notQ = {
      kind: 'length',
      source: '1',
      defaultUnit: 'mm',
      exact: { num: '1', den: '1' },
      x: 1,
    }
    expect(compact(notQ)).toEqual(notQ)
  })
})

describe('reserved detail args', () => {
  it('are removed for the summarized reads, with defaults', () => {
    expect(expectOk(splitDetail('plan.get', { planId: 'p' }))).toEqual({
      args: { planId: 'p' },
      view: { detail: 'summary', from: 0, count: 500 },
    })
    expect(
      expectOk(
        splitDetail('plan.toolpath.get', { planId: 'p', detail: 'full', from: 10, count: 20 }),
      ),
    ).toEqual({
      args: { planId: 'p' },
      view: { detail: 'full', from: 10, count: 20 },
    })
  })

  it('stay in the args of other tools (refused there as unknown) and are checked', () => {
    expect(expectOk(splitDetail('design.part.get', { partId: 'x', detail: 'full' })).args).toEqual({
      partId: 'x',
      detail: 'full',
    })
    // `from` is not reserved on plan.get
    expect(expectOk(splitDetail('plan.get', { planId: 'p', from: 1 })).args).toEqual({
      planId: 'p',
      from: 1,
    })
    expect(
      expectErrCode(splitDetail('plan.get', { planId: 'p', detail: 'all' }), 'input.malformed')
        .issues,
    ).toEqual([expect.objectContaining({ path: ['detail'], rule: 'enum' })])
    expect(
      expectErrCode(
        splitDetail('plan.toolpath.get', { planId: 'p', count: 9999 }),
        'input.malformed',
      ).issues,
    ).toEqual([expect.objectContaining({ path: ['count'], rule: 'integer' })])
  })
})

function fakeSession(peeks: Record<string, unknown> = {}): ShaperSession & { boundKey: string } {
  return {
    boundKey: 'k1',
    peek(name: string, args: object): AppResult<unknown> {
      const key = `${name} ${JSON.stringify(args)}`
      return key in peeks ? Ok(peeks[key]) : fail('input.malformed', `no ${key}`)
    },
    resultSchema(name: string) {
      return name.startsWith('design.pocket.')
        ? z.object({ operationId: z.string(), warnings: Warnings })
        : undefined
    },
  }
}

const SUMMARY: View = { detail: 'summary', from: 0, count: 500 }
const call = (name: string, value: unknown, applied?: unknown): SessionCallResult => ({
  name,
  kind: name.endsWith('.get') || name.endsWith('.list') ? 'query' : 'command',
  result: Ok({ value, revision: 3, ...(applied === undefined ? {} : { applied }) } as never),
})
const valueOf = (c: SessionCallResult) => expectOk(c.result).value as Record<string, unknown>

const warn = (code: string, operation: string, message = code, parameter?: string) => ({
  code,
  severity: 'warning',
  message,
  operation,
  ...(parameter === undefined ? {} : { parameter }),
  params: {},
})

describe('DFM warnings as changes', () => {
  it('lists what changed since the session last received the part’s warnings', () => {
    const shaper = new ResultShaper(fakeSession())
    const a = warn('dfm.cornerSharp', 'pocket1')
    const b = warn('dfm.depthExceedsStock', 'pocket2', 'too deep', 'depth')
    const args = { partId: 'P' }
    // the first time: all added
    const first = shaper.shape(
      call('design.pocket.add', { operationId: 'pocket2', warnings: [a, b] }),
      args,
      SUMMARY,
    )
    expect(valueOf(first)['warnings']).toEqual({ count: 2, added: [a, b] })
    // b changes, a goes, c comes
    const b2 = { ...b, message: 'much too deep' }
    const c = warn('dfm.toolUnfit', 'pocket2', 'unfit', 'tool')
    const next = shaper.shape(
      call('design.pocket.update', { operationId: 'pocket2', warnings: [b2, c] }),
      args,
      SUMMARY,
    )
    expect(valueOf(next)['warnings']).toEqual({
      count: 2,
      added: [c],
      changed: [b2],
      removed: [{ code: 'dfm.cornerSharp', operation: 'pocket1' }],
    })
    // nothing changed: just the count
    const same = shaper.shape(
      call('design.pocket.update', { operationId: 'pocket2', warnings: [b2, c] }),
      args,
      SUMMARY,
    )
    expect(valueOf(same)['warnings']).toEqual({ count: 2 })
  })

  it('design.warning.list stays complete and is the new baseline; applied warnings are changes too', () => {
    const shaper = new ResultShaper(fakeSession())
    const a = warn('dfm.cornerSharp', 'pocket1')
    const b = warn('dfm.toolUnfit', 'pocket1', 'unfit', 'tool')
    const listed = shaper.shape(
      call('design.warning.list', { warnings: [a] }),
      { partId: 'P' },
      SUMMARY,
    )
    expect(valueOf(listed)['warnings']).toEqual([a])
    const edited = shaper.shape(
      call(
        'design.pocket.update',
        { operationId: 'pocket1', warnings: [a, b] },
        { changes: 1, warnings: [{ partId: 'P', warnings: [a] }] },
      ),
      { partId: 'P' },
      SUMMARY,
    )
    expect(valueOf(edited)['warnings']).toEqual({ count: 2, added: [b] })
    // Apply chose another tool: the unfit warning is gone again
    expect(expectOk(edited.result).applied).toEqual({
      changes: 1,
      warnings: [
        {
          partId: 'P',
          count: 1,
          removed: [{ code: 'dfm.toolUnfit', operation: 'pocket1', parameter: 'tool' }],
        },
      ],
    })
  })

  it('starts over when the session is bound to another project', () => {
    const session = fakeSession()
    const shaper = new ResultShaper(session)
    const a = warn('dfm.cornerSharp', 'pocket1')
    shaper.shape(call('design.warning.list', { warnings: [a] }), { partId: 'P' }, SUMMARY)
    session.boundKey = 'k2'
    const r = shaper.shape(
      call('design.pocket.update', { operationId: 'pocket1', warnings: [a] }),
      { partId: 'P' },
      SUMMARY,
    )
    expect(valueOf(r)['warnings']).toEqual({ count: 1, added: [a] })
  })

  // X1 found the preview's own Clones warnings shaped as changes of the part's: every part
  // warning came back `removed`, and the next edit listed them all as `added` again
  it("leaves a query's own warnings (design.clones.preview) as they are and keeps the baseline", () => {
    const preview = CLONES_QUERIES.find((d) => d.name === 'design.clones.preview')!
    const session = fakeSession()
    const shaper = new ResultShaper({
      ...session,
      resultSchema: (name) =>
        name === preview.name ? (preview.result as z.ZodType) : session.resultSchema(name),
    })
    const a = warn('dfm.tabsRelocated', 'profile1')
    shaper.shape(call('design.warning.list', { warnings: [a] }), { partId: 'P' }, SUMMARY)
    const r = shaper.shape(
      call(preview.name, { instances: [], rows: [], warnings: [] }),
      { partId: 'P' },
      SUMMARY,
    )
    expect(valueOf(r)['warnings']).toEqual([])
    const next = shaper.shape(
      call('design.pocket.add', { operationId: 'pocket1', warnings: [a] }),
      { partId: 'P' },
      SUMMARY,
    )
    expect(valueOf(next)['warnings']).toEqual({ count: 1 })
  })

  it('passes errors unchanged', () => {
    const shaper = new ResultShaper(fakeSession())
    const err: SessionCallResult = {
      name: 'plan.get',
      kind: 'query',
      result: fail('input.malformed', 'x'),
    }
    expect(shaper.shape(err, {}, SUMMARY)).toBe(err)
  })
})

const toolpath = {
  planOperationId: 'op1',
  tool: 'snap-1',
  spindleSpeed: 18000,
  stats: {
    cutLength: 100.123456789012,
    rapidLength: 20,
    estimatedSeconds: 60,
    byClass: NO_CLASS_STATS,
  },
  passes: [
    {
      kind: 'rough',
      moves: [
        { kind: 'rapid', to: [0, 0, 5] },
        { kind: 'line', to: [10, 0, -1], feed: 500 },
        { kind: 'arc', to: [10, 10, -1], center: [10, 5], cw: false, feed: 500 },
      ],
    },
    {
      kind: 'drill',
      moves: [
        { kind: 'drill', at: [-2, 3], top: 0, bottom: -6, cycle: 'simple', retract: 2, feed: 100 },
      ],
    },
  ],
}

describe('plan.toolpath.get', () => {
  it('summarizes by default: moves per pass, bounds of the end points, stats', () => {
    const shaper = new ResultShaper(fakeSession())
    const r = shaper.shape(
      call('plan.toolpath.get', { toolpath, stale: false, pendingApply: false }),
      {},
      SUMMARY,
    )
    expect(valueOf(r)).toEqual({
      toolpath: {
        planOperationId: 'op1',
        tool: 'snap-1',
        spindleSpeed: 18000,
        stats: {
          cutLength: 100.1234568,
          rapidLength: 20,
          estimatedSeconds: 60,
          byClass: NO_CLASS_STATS,
        },
        moves: 4,
        passes: [
          { kind: 'rough', moves: 3 },
          { kind: 'drill', moves: 1 },
        ],
        bounds: { min: [-2, 0, -6], max: [10, 10, 5] },
      },
      stale: false,
      pendingApply: false,
      detail: expect.stringContaining('detail: "full"'),
    })
  })

  it('detail "full" returns a range of the moves across passes', () => {
    const shaper = new ResultShaper(fakeSession())
    const r = shaper.shape(
      call('plan.toolpath.get', { toolpath, stale: false, pendingApply: false }),
      {},
      { detail: 'full', from: 2, count: 1 },
    )
    const v = valueOf(r) as { toolpath: { passes: unknown[] }; moves: unknown }
    expect(v.toolpath.passes).toEqual([
      { kind: 'rough', first: 2, moves: [toolpath.passes[0]!.moves[2]] },
    ])
    expect(v.moves).toEqual({ from: 2, count: 1, total: 4, next: 3 })
    const last = valueOf(
      shaper.shape(
        call('plan.toolpath.get', { toolpath, stale: false, pendingApply: false }),
        {},
        {
          detail: 'full',
          from: 2,
          count: 500,
        },
      ),
    ) as { toolpath: { passes: { first: number }[] }; moves: unknown }
    expect(last.toolpath.passes.map((p) => p.first)).toEqual([2, 3])
    expect(last.moves).toEqual({ from: 2, count: 2, total: 4, next: null })
  })

  it('keeps a null toolpath', () => {
    const shaper = new ResultShaper(fakeSession())
    const v = { toolpath: null, stale: true, pendingApply: false }
    expect(valueOf(shaper.shape(call('plan.toolpath.get', v), {}, SUMMARY))).toEqual(v)
  })
})

describe('plan.get', () => {
  const part = { id: 'P', stock: 'snap-stock', operations: [{ id: 'pocket1' }, { id: 'drill1' }] }
  const plan = {
    id: 'plan-1',
    name: 'Plan',
    status: 'draft',
    design: { partId: 'P', takenAt: '2026-01-01T00:00:00Z', hash: 'h', taken: part, part },
    snapshots: [
      { id: 'snap-stock', kind: 'stock', values: { name: 'Beech' } },
      { id: 'snap-tool', kind: 'tool', values: { name: '6 mm end mill' } },
      { id: 'snap-m', kind: 'machine', values: { name: 'Router' } },
    ],
    machine: 'snap-m',
    setups: [
      {
        id: 's1',
        name: 'Top',
        workOffset: 'G54',
        clearanceHeight: q('10 mm', '10'),
        retractHeight: q('2 mm', '2'),
        operations: [
          {
            id: 'op1',
            designOperationIds: ['pocket1'],
            tool: 'snap-tool',
            overrides: {},
            strategy: {},
          },
          { id: 'op2', designOperationIds: ['drill1'], overrides: {}, strategy: {} },
        ],
      },
    ],
  }
  const peeks = {
    'plan.operation.list {"planId":"plan-1"}': {
      operations: [
        {
          id: 'op1',
          kind: 'pocket',
          stickout: 23,
          stickoutSource: 'recommended',
          stickoutNeeded: 12.34,
          feeds: {
            spindleSpeed: { value: 18000, unit: 'rpm' },
            stepover: { value: 2.4000000000000004 },
            // DF139: a recommended preset adapted down to the plan machine
            stepdown: { value: 1.6, source: 'preset', adapted: { from: 1.8, reason: 'power' } },
          },
        },
        { id: 'op2', kind: 'drilling', feeds: { spindleSpeed: null } },
      ],
    },
    'plan.warning.list {"planId":"plan-1"}': {
      warnings: [
        { severity: 'error', planOperationId: 'op2', code: 'plan.toolMissing' },
        { severity: 'warning', code: 'plan.machine' },
      ],
    },
    'plan.toolpath.get {"planId":"plan-1","planOperationId":"op1"}': {
      toolpath: { stats: { estimatedSeconds: 30 } },
      stale: false,
      overreach: { xMin: 4.2426, xMax: 0, yMin: 1, yMax: 0 },
    },
    'plan.toolpath.get {"planId":"plan-1","planOperationId":"op2"}': {
      toolpath: null,
      stale: true,
    },
  }

  it('summarizes by default: setups, operations with tool, feeds, time and findings', () => {
    const shaper = new ResultShaper(fakeSession(peeks))
    const r = shaper.shape(call('plan.get', { plan }), { planId: 'plan-1' }, SUMMARY)
    expect(valueOf(r)).toEqual({
      plan: {
        id: 'plan-1',
        name: 'Plan',
        status: 'draft',
        design: {
          partId: 'P',
          takenAt: '2026-01-01T00:00:00Z',
          hash: 'h',
          operations: 2,
          planEdits: false,
        },
        machine: 'Router',
        stock: 'Beech',
        setups: [
          {
            id: 's1',
            name: 'Top',
            direction: '+z',
            rotation: 0,
            clearanceHeight: 10,
            retractHeight: 2,
            retraction: 'minimum',
            clampHeight: null,
            links: null,
            overreach: null,
            passes: [],
            operations: [
              {
                id: 'op1',
                kind: 'pocket',
                designOperationIds: ['pocket1'],
                tool: '6 mm end mill',
                feeds: { spindleSpeed: 18000, stepover: 2.4, stepdown: 1.6 },
                adapted: { stepdown: { from: 1.8, reason: 'power' } },
                seconds: 30,
                toolpath: 'current',
              },
              {
                id: 'op2',
                kind: 'drilling',
                designOperationIds: ['drill1'],
                tool: null,
                feeds: { spindleSpeed: null },
                seconds: null,
                toolpath: 'none',
                findings: { error: 1 },
              },
            ],
            seconds: null,
            byClass: null,
            // DF66: an operation without a tool is a run of its own
            toolChanges: 2,
            toolRuns: [
              // DF130: rounded up to 0.1 mm
              {
                tool: '6 mm end mill',
                operations: ['op1'],
                seconds: 30,
                byClass: null,
                stickout: 23,
                stickoutSource: 'recommended',
                stickoutNeeded: 12.4,
              },
              {
                tool: null,
                operations: ['op2'],
                seconds: null,
                byClass: null,
                stickout: null,
                stickoutSource: null,
                stickoutNeeded: null,
              },
            ],
          },
        ],
        seconds: null,
        findings: { error: 1, warning: 1 },
      },
      detail: expect.stringContaining('detail: "full"'),
    })
  })

  // DF132 H3: docs/modes/tool-holder.md#agent-api
  it('gives a tool run its stickout and what decides it', () => {
    const key = 'plan.operation.list {"planId":"plan-1"}'
    const rows = (reason: object) => ({
      ...peeks,
      [key]: {
        operations: [
          { ...peeks[key].operations[0], stickoutNeeded: 36, stickoutReason: reason },
          peeks[key].operations[1],
        ],
      },
    })
    const runOf = (reason: object) => {
      const shaper = new ResultShaper(fakeSession(rows(reason)))
      const r = shaper.shape(call('plan.get', { plan }), { planId: 'plan-1' }, SUMMARY)
      const setups = (valueOf(r) as { plan: { setups: { toolRuns: Record<string, unknown>[] }[] } })
        .plan.setups
      return setups[0]!.toolRuns[0]!
    }
    const clamp = {
      kind: 'workholding',
      planOperationId: 'op1',
      clamps: 'checked',
      itemId: 'wh1',
      itemName: 'Toe clamp 1',
      part: 'nut',
      x: 20,
      y: 66.5,
    }
    expect(runOf(clamp)).toEqual({
      tool: '6 mm end mill',
      operations: ['op1'],
      seconds: 30,
      byClass: null,
      stickout: 23,
      stickoutSource: 'recommended',
      stickoutNeeded: 36,
      stickoutReason: {
        kind: 'workholding',
        operationId: 'op1',
        itemId: 'wh1',
        item: 'Toe clamp 1',
        part: 'nut',
        at: [20, 66.5],
      },
    })
    // DF945: the tool itself decides: said also with nothing to check
    for (const kind of ['min', 'max', 'stop'])
      expect(runOf({ kind, planOperationId: 'op1', clamps: 'none' })).toMatchObject({
        stickoutReason: { kind, operationId: 'op1' },
      })
    // the deepest cut decides and nothing to check (no holder or no items): the number alone
    expect(runOf({ kind: 'cut', planOperationId: 'op1', clamps: 'none' })).not.toHaveProperty(
      'stickoutReason',
    )
  })

  // DF90: the stored setting stays; the height the workholding raised it to is beside it
  it('gives the effective clearance when the workholding raised it', () => {
    const shaper = new ResultShaper(fakeSession(peeks))
    const effectiveClearance = [
      { setupId: 's1', clearanceHeight: 14, reason: 'workholding', item: 'Toe clamp 1', margin: 2 },
    ]
    const r = shaper.shape(
      call('plan.get', { plan, effectiveClearance }),
      { planId: 'plan-1' },
      SUMMARY,
    )
    const setup = (valueOf(r) as { plan: { setups: Record<string, unknown>[] } }).plan.setups[0]!
    expect(setup['clearanceHeight']).toBe(10)
    expect(setup['effectiveClearance']).toEqual({ value: 14, reason: 'Toe clamp 1 + 2' })
  })

  // DF198: docs/modes/stock-placement.md#agent-api
  it('gives a placed setup its placement and reach in the project units; unplaced, neither', () => {
    const placed = { ...plan, setups: [{ ...plan.setups[0]!, placement: { x: 25.4 } }] }
    const reach = [{ setupId: 's1', x: [-25.4, 274.6] }]
    const setupOf = (p: object, unitSystem: 'mm' | 'inch') => {
      const shaper = new ResultShaper({ ...fakeSession(peeks), unitSystem: () => unitSystem })
      const r = shaper.shape(call('plan.get', { plan: p, reach }), { planId: 'plan-1' }, SUMMARY)
      return (valueOf(r) as { plan: { setups: Record<string, unknown>[] } }).plan.setups[0]!
    }
    expect(setupOf(placed, 'mm')).toMatchObject({
      placement: { x: 25.4 },
      reach: { x: [-25.4, 274.6] },
    })
    expect(setupOf(placed, 'inch')).toMatchObject({
      placement: { x: { source: '1 in', value: 25.4 } },
      reach: { x: [-1, 10.811] },
    })
    const plain = setupOf(plan, 'mm')
    expect(plain).not.toHaveProperty('placement')
    expect(plain).not.toHaveProperty('reach')
  })

  // DF59: docs/modes/plan-v0.2.md#tool-reach-past-the-stock-and-clamps-hardening-df59-interim
  it('gives the setup reach past the stock in the project units once every toolpath is current', () => {
    const current = {
      ...peeks,
      'plan.toolpath.get {"planId":"plan-1","planOperationId":"op2"}': {
        toolpath: { stats: { estimatedSeconds: 5 } },
        stale: false,
        overreach: { xMin: 1, xMax: 0, yMin: 2.54, yMax: 0 },
      },
    }
    const reach = (unitSystem: 'mm' | 'inch') => {
      const shaper = new ResultShaper({ ...fakeSession(current), unitSystem: () => unitSystem })
      const r = shaper.shape(call('plan.get', { plan }), { planId: 'plan-1' }, SUMMARY)
      return (valueOf(r) as { plan: { setups: { overreach: unknown }[] } }).plan.setups[0]!
        .overreach
    }
    // the per-side maximum, rounded up to 0.1 mm / 0.01 in
    expect(reach('mm')).toEqual({ xMin: 4.3, xMax: 0, yMin: 2.6, yMax: 0 })
    expect(reach('inch')).toEqual({ xMin: 0.17, xMax: 0, yMin: 0.1, yMax: 0 })
  })

  // DF234 LZ6: docs/modes/laser-passes.md#in-the-views
  it('counts the laser’s time, and what it draws instead of a cut is in no tool run', () => {
    const pass = (type: string, op: string) => ({
      id: `${op}-${type}`,
      type,
      enabled: true,
      targets: [{ op }],
      params: {},
    })
    const passes = [pass('clear', 'op1'), pass('laserFill', 'op1'), pass('laserLine', 'op2')]
    const drawn = { ...plan, setups: [{ ...plan.setups[0]!, passes }] }
    const list = 'plan.operation.list {"planId":"plan-1"}'
    const at = (op: string) => `plan.toolpath.get {"planId":"plan-1","planOperationId":"${op}"}`
    const path = (estimatedSeconds: number) => ({
      toolpath: { stats: { estimatedSeconds } },
      stale: false,
    })
    const shaper = new ResultShaper(
      fakeSession({
        ...peeks,
        [list]: {
          operations: [
            { ...peeks[list].operations[0], laserFill: 'op1_laserFill' },
            peeks[list].operations[1],
          ],
        },
        [at('op2')]: path(5),
        [at('op1_laserFill')]: path(100),
      }),
    )
    const r = shaper.shape(call('plan.get', { plan: drawn }), { planId: 'plan-1' }, SUMMARY)
    const s = (valueOf(r) as { plan: { setups: Record<string, unknown>[] } }).plan.setups[0]!
    expect(s['seconds']).toBe(135)
    expect(s['toolChanges']).toBe(1)
    expect((s['toolRuns'] as { operations: string[] }[]).map((x) => x.operations)).toEqual([
      ['op1'],
    ])
  })

  // DF66: docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66
  it('gives each setup its tool runs; a tool kept in the spindle is no change', () => {
    const tool = (id: string) => ({ id, tool: 'snap-tool', overrides: {}, strategy: {} })
    const two = {
      ...plan,
      setups: [
        { ...plan.setups[0]!, operations: [{ ...tool('op1'), designOperationIds: ['pocket1'] }] },
        {
          ...plan.setups[0]!,
          id: 's2',
          name: 'Bottom',
          operations: [{ ...tool('op2'), designOperationIds: ['drill1'] }],
        },
      ],
    }
    const shaper = new ResultShaper(fakeSession(peeks))
    const r = shaper.shape(call('plan.get', { plan: two }), { planId: 'plan-1' }, SUMMARY)
    const setups = (valueOf(r) as { plan: { setups: Record<string, unknown>[] } }).plan.setups
    expect(setups.map((x) => [x['toolChanges'], x['toolRuns']])).toEqual([
      [
        1,
        [
          {
            tool: '6 mm end mill',
            operations: ['op1'],
            seconds: 30,
            byClass: null,
            stickout: 23,
            stickoutSource: 'recommended',
            stickoutNeeded: 12.4,
          },
        ],
      ],
      [
        0,
        [
          {
            tool: '6 mm end mill',
            operations: ['op2'],
            seconds: null,
            byClass: null,
            stickout: null,
            stickoutSource: null,
            stickoutNeeded: null,
          },
        ],
      ],
    ])
  })

  // DF69: docs/modes/z-reference.md#agent-api-compact
  it("gives each tool run its Z reference from plan.warning.list's zRefs, in project units", () => {
    const zRefs = [
      {
        setupId: 's1',
        planOperationId: 'op1',
        toolNumber: 1,
        zRef: {
          surface: 'facing1.floor',
          label: 'Facing 1 floor',
          level: -0.5,
          at: [50.8, 25.4],
          area: 6000,
          small: false,
          top: false,
          chosen: false,
          rule: 'facing',
        },
        // DF195: the run's surfaces by id
        candidates: [{ surface: 'facing1.floor' }, { surface: 'pocket1.floor' }],
      },
    ]
    const key = 'plan.warning.list {"planId":"plan-1"}'
    const withZ = { ...peeks, [key]: { ...peeks[key], zRefs } }
    const run = (unitSystem: 'mm' | 'inch') => {
      const shaper = new ResultShaper({ ...fakeSession(withZ), unitSystem: () => unitSystem })
      const r = shaper.shape(call('plan.get', { plan }), { planId: 'plan-1' }, SUMMARY)
      const setups = (valueOf(r) as { plan: { setups: { toolRuns: Record<string, unknown>[] }[] } })
        .plan.setups
      return setups[0]!.toolRuns.map((t) => t['zRef'])
    }
    const z = {
      surface: 'facing1.floor',
      label: 'Facing 1 floor',
      chosen: false,
      candidates: ['facing1.floor', 'pocket1.floor'],
    }
    expect(run('mm')).toEqual([{ ...z, level: -0.5, at: [50.8, 25.4] }, undefined])
    expect(run('inch')).toEqual([{ ...z, level: -0.0197, at: [2, 1] }, undefined])
  })

  // DF78: docs/modes/alignment.md#agent-api
  it("gives a setup its work zero and alignment points from plan.warning.list's view", () => {
    const alignment = [
      {
        setupId: 's1',
        zero: [-25.4, 50.8],
        zeroPoint: 'al1',
        points: [{ id: 'al1', name: 'Hole 1', kind: 'hole', wcs: [0, 0] }],
      },
    ]
    const key = 'plan.warning.list {"planId":"plan-1"}'
    const withA = { ...peeks, [key]: { ...peeks[key], alignment } }
    const run = (unitSystem: 'mm' | 'inch') => {
      const shaper = new ResultShaper({ ...fakeSession(withA), unitSystem: () => unitSystem })
      const r = shaper.shape(call('plan.get', { plan }), { planId: 'plan-1' }, SUMMARY)
      return (valueOf(r) as { plan: { setups: Record<string, unknown>[] } }).plan.setups[0]!
    }
    expect(run('mm')).toMatchObject({
      zero: [-25.4, 50.8],
      zeroPoint: 'al1',
      alignment: [{ id: 'al1', name: 'Hole 1', wcs: [0, 0] }],
    })
    expect(run('inch')).toMatchObject({ zero: [-1, 2] })
  })

  // DF184, TG #546: docs/modes/tiling.md#agent-api
  it('gives a tile setup its tile (index, count, axis, step, window, overlap) and copies tileOf', () => {
    const tile = {
      group: 'g1',
      index: 1,
      count: 2,
      axis: 'y',
      window: 190,
      start: 40,
      overlap: 50.8,
      margin: 5,
      seam: 0.3,
    }
    const op = { id: 'op2', designOperationIds: ['pocket1'], tool: 'snap-tool', overrides: {} }
    const tiled = {
      ...plan,
      setups: [{ ...plan.setups[0]!, tile, operations: [{ ...op, strategy: {}, tileOf: 'op1' }] }],
    }
    const run = (unitSystem: 'mm' | 'inch') => {
      const shaper = new ResultShaper({ ...fakeSession(peeks), unitSystem: () => unitSystem })
      const r = shaper.shape(call('plan.get', { plan: tiled }), { planId: 'plan-1' }, SUMMARY)
      return (valueOf(r) as { plan: { setups: Record<string, unknown>[] } }).plan.setups[0]!
    }
    const s = run('mm')
    expect(s['tile']).toEqual({
      index: 1,
      count: 2,
      axis: 'y',
      step: 139.2,
      window: [179.2, 369.2],
      overlap: 50.8,
    })
    expect((s['operations'] as Record<string, unknown>[])[0]).toMatchObject({ tileOf: 'op1' })
    expect(run('inch')['tile']).toMatchObject({ overlap: 2 })
    expect(run('mm')).not.toHaveProperty('tile.group')
  })

  // DF64 L3: docs/modes/safe-links.md#where-it-runs; DF225 U2: plan-v0.1.md#time-and-length-by-class
  it('DF979: a pass with its own tool is a run, in the times and the tool changes', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const pocket = s
      .plan(planId)
      .setups[0]!.operations.find((o) => o.designOperationIds[0] === 'pocket1')!
    const summary = () => {
      const plan = s.plan(planId)
      const stats = { estimatedSeconds: 10, byClass: NO_CLASS_STATS }
      const ids = plan.setups[0]!.operations.flatMap((o) => [o.id, `${o.id}_rough`])
      const peeks = Object.fromEntries(
        ids.map((id) => [
          `plan.toolpath.get ${JSON.stringify({ planId, planOperationId: id })}`,
          { toolpath: { stats }, stale: false },
        ]),
      )
      const r = new ResultShaper(fakeSession(peeks)).shape(
        call('plan.get', { plan }),
        { planId },
        SUMMARY,
      )
      return (
        valueOf(r) as {
          plan: {
            setups: {
              seconds: number
              operations: { id: string; seconds: number | null; passSeconds?: object }[]
              toolChanges: number
              toolRuns: { operations: string[]; seconds: number }[]
            }[]
          }
        }
      ).plan.setups[0]!
    }
    const before = summary()
    const pass = await addRoughPass(s, planId, [pocket.id])
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ id: pass, tool: s.tools.flat6 }],
    })
    const after = summary()
    expect(after.toolRuns).toContainEqual(
      expect.objectContaining({ operations: [`${pocket.id}_rough`], seconds: 10 }),
    )
    expect(after.toolRuns).toHaveLength(before.toolRuns.length + 1)
    expect(after.toolChanges).toBe(before.toolChanges + 1)
    expect(after.seconds).toBe(before.seconds + 10)
    // AI3: the roughing is in the operation's own time, and named
    const row = (s: ReturnType<typeof summary>) => s.operations.find((o) => o.id === pocket.id)
    expect(row(before)).toMatchObject({ seconds: 10 })
    expect(row(before)).not.toHaveProperty('passSeconds')
    expect(row(after)).toMatchObject({ seconds: 20, passSeconds: { rough: 10 } })
  })

  it('times setups and tool runs with the links and keeps the lowered moves out', () => {
    const tool = (id: string, d: string) => ({
      id,
      designOperationIds: [d],
      tool: 'snap-tool',
      overrides: {},
      strategy: {},
    })
    const one = {
      ...plan,
      setups: [{ ...plan.setups[0]!, operations: [tool('op1', 'pocket1'), tool('op2', 'drill1')] }],
    }
    const lowered = [
      {
        from: 'op1',
        into: 'op2',
        trim: 2,
        tail: [[0, 0, 2]],
        head: [[5, 5, 0]],
        savedSeconds: 4,
        savedLength: 16,
      },
    ]
    // DF225 U2: a raised run in op1 adds 2 s and 6 mm of non-cutting travel
    const raisedRuns = [{ planOperationId: 'op1', seconds: 2, length: 6 }]
    const links = {
      count: 1,
      low: 1,
      atClearance: 0,
      seconds: 1,
      savedSeconds: 4,
      raised: 1,
      raisedSeconds: 2,
      lowered,
      raisedRuns,
    }
    const classes = (cut: number, entry: number, travel: number) => ({
      cutting: { seconds: cut, length: cut * 10 },
      entry: { seconds: entry, length: entry * 10 },
      nonCutting: { seconds: travel, length: travel * 10 },
    })
    const key = 'plan.warning.list {"planId":"plan-1"}'
    const withLinks = {
      ...peeks,
      [key]: { ...peeks[key], links: [{ setupId: 's1', links }] },
      'plan.toolpath.get {"planId":"plan-1","planOperationId":"op1"}': {
        toolpath: { stats: { estimatedSeconds: 30, byClass: classes(20, 4, 6) } },
        stale: false,
        overreach: null,
      },
      'plan.toolpath.get {"planId":"plan-1","planOperationId":"op2"}': {
        toolpath: { stats: { estimatedSeconds: 10, byClass: classes(5, 0, 5) } },
        stale: false,
        overreach: null,
      },
    }
    const shaper = new ResultShaper(fakeSession(withLinks))
    const r = shaper.shape(call('plan.get', { plan: one }), { planId: 'plan-1' }, SUMMARY)
    const setup = (valueOf(r) as { plan: { setups: Record<string, unknown>[] } }).plan.setups[0]!
    const { lowered: _l, raisedRuns: _r, ...summary } = links
    expect(setup['links']).toEqual(summary)
    // 30 + 10 − 4 saved + 2 raised; the classes add up to it, the links on the non-cutting class
    expect(setup['seconds']).toBe(38)
    const byClass = {
      cutting: { seconds: 25, length: 250 },
      entry: { seconds: 4, length: 40 },
      nonCutting: { seconds: 9, length: 100 },
    }
    expect(setup['byClass']).toEqual(byClass)
    expect(setup['toolRuns']).toEqual([
      {
        tool: '6 mm end mill',
        operations: ['op1', 'op2'],
        seconds: 38,
        byClass,
        stickout: 23,
        stickoutSource: 'recommended',
        stickoutNeeded: 12.4,
      },
    ])
    const full = shaper.shape(
      call('plan.warning.list', { warnings: [], links: [{ setupId: 's1', links }] }),
      { planId: 'plan-1' },
      { ...SUMMARY, detail: 'full' },
    )
    expect(valueOf(full)).toMatchObject({ links: [{ setupId: 's1', links: summary }] })
    expect(JSON.stringify(valueOf(full))).not.toContain('lowered')
    expect(JSON.stringify(valueOf(full))).not.toContain('raisedRuns')
  })

  // SF3: docs/conventions/ui.md#warnings-and-dfm
  it('plan.warning.list gives the scope of the dismissal key, also where it has the values', () => {
    const w = {
      code: 'plan.machine',
      severity: 'warning',
      rule: 'spindleRange',
      message: 'too fast',
      planOperationId: 'op1',
      params: { value: 40000, max: 24000 },
    } as const
    const seen = (detail: 'summary' | 'full') => {
      const shaper = new ResultShaper(fakeSession({}))
      const r = shaper.shape(
        call('plan.warning.list', { warnings: [w], dismissed: [] }),
        { planId: 'plan-1' },
        { ...SUMMARY, detail },
      )
      const v = valueOf(r) as { warnings?: { params: object }[]; groups?: { params: object }[] }
      return (v.warnings ?? v.groups)![0]!.params as { scope: string }
    }
    for (const detail of ['summary', 'full'] as const)
      expect(findingKey(w)).toBe(`plan.machine|spindleRange|op1|||${seen(detail).scope}`)
  })

  it('plan.warning.list detail "full" leaves the viewport outline out of the Z references', () => {
    const outline = { patch: [], spotArea: [], clearance: 4, grid: 1 }
    const value = {
      warnings: [],
      pendingApply: false,
      zRefs: [{ setupId: 's1', planOperationId: 'op1', toolNumber: 1, zRef: null, outline }],
    }
    const shaper = new ResultShaper(fakeSession(peeks))
    const r = shaper.shape(
      call('plan.warning.list', value),
      { planId: 'plan-1' },
      { ...SUMMARY, detail: 'full' },
    )
    expect((valueOf(r) as { zRefs: object[] }).zRefs).toEqual([
      { setupId: 's1', planOperationId: 'op1', toolNumber: 1, zRef: null },
    ])
  })

  it('detail "full" returns the record with compact quantities', () => {
    const shaper = new ResultShaper(fakeSession(peeks))
    const r = shaper.shape(
      call('plan.get', { plan }),
      { planId: 'plan-1' },
      { ...SUMMARY, detail: 'full' },
    )
    const v = valueOf(r) as { plan: typeof plan }
    expect(v.plan.snapshots).toEqual(plan.snapshots)
    expect(v.plan.setups[0]!.clearanceHeight).toBe(10)
  })
})

// Spec: docs/architecture/llm-api.md#a1-compact-results
describe('design.shape.get detail and no stacks (A1)', () => {
  const shapeValue = {
    shape: {
      id: 'shape-1',
      name: 'Outline',
      items: [
        {
          kind: 'path',
          op: 'add',
          closed: true,
          points: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
        { kind: 'circle', op: 'subtract', center: [0.5, 0.5], diameter: q('0.2', '1', '5') },
      ],
    },
    usedBy: ['pocket1'],
    resolved: {
      kind: 'region',
      pieces: [{ outer: [{}, {}, {}], holes: [[{}], [{}]] }],
      elements: 5,
      area: 0.4685840735,
      bounds: { min: [0, 0], max: [1, 1] },
      length: 3.2,
    },
  }

  it('takes detail, default full; "summary" drops the item lists and resolved loops', () => {
    expect(expectOk(splitDetail('design.shape.get', { partId: 'P', shapeId: 's' }))).toEqual({
      args: { partId: 'P', shapeId: 's' },
      view: { detail: 'full', from: 0, count: 500 },
    })
    expect(
      expectOk(splitDetail('design.shape.get', { partId: 'P', shapeId: 's', detail: 'summary' }))
        .view.detail,
    ).toBe('summary')
    // plan reads accept "summary" too
    expect(expectOk(splitDetail('plan.get', { planId: 'p', detail: 'summary' })).view.detail).toBe(
      'summary',
    )
    const shaper = new ResultShaper(fakeSession())
    const full = shaper.shape(
      call('design.shape.get', shapeValue),
      {},
      { ...SUMMARY, detail: 'full' },
    )
    expect((valueOf(full)['resolved'] as Record<string, unknown>)['pieces']).toHaveLength(1)
    const r = shaper.shape(call('design.shape.get', shapeValue), {}, SUMMARY)
    expect(valueOf(r)).toEqual({
      shape: {
        id: 'shape-1',
        name: 'Outline',
        items: [
          { kind: 'path', op: 'add', closed: true, points: 3 },
          { kind: 'circle', op: 'subtract', center: 2, diameter: 0.2 },
        ],
      },
      usedBy: ['pocket1'],
      resolved: {
        kind: 'region',
        pieces: 1,
        holes: 2,
        elements: 5,
        area: 0.4685840735,
        bounds: { min: [0, 0], max: [1, 1] },
        length: 3.2,
      },
      detail: expect.stringContaining('detail: "full"'),
    })
  })

  it('drops string stack keys at any depth of a value and of applied', () => {
    const shaper = new ResultShaper(fakeSession())
    const err = {
      code: 'geometry.evaluation',
      message: 'open loop',
      stack: 'Error\n at x (app.asar)',
    }
    const r = shaper.shape(
      call(
        'job.get',
        { jobId: 'j', outcome: { ok: false, error: { ...err, cause: err } } },
        {
          error: err,
        },
      ),
      {},
      SUMMARY,
    )
    expect(JSON.stringify(expectOk(r.result))).not.toContain('stack')
    expect(valueOf(r)).toEqual({
      jobId: 'j',
      outcome: {
        ok: false,
        error: {
          code: 'geometry.evaluation',
          message: 'open loop',
          cause: { code: 'geometry.evaluation', message: 'open loop' },
        },
      },
    })
  })
})

describe('evaluate jobs and tool names (llm-api.md, DF41 F5, F8)', () => {
  it('a finished design.part.evaluate outcome lists its warnings as changes', () => {
    const shaper = new ResultShaper(fakeSession())
    const a = warn('dfm.cornerSharp', 'pocket1')
    const b = warn('dfm.toolUnfit', 'pocket1', 'unfit', 'tool')
    shaper.shape(call('design.warning.list', { warnings: [a] }), { partId: 'P' }, SUMMARY)
    shaper.shape(call('design.part.evaluate', { jobId: 'job-1' }), { partId: 'P' }, SUMMARY)
    const job = (warnings: unknown[]) => ({
      jobId: 'job-1',
      name: 'design.part.evaluate',
      state: 'finished',
      outcome: { ok: true, value: { evaluation: 'done', warnings } },
    })
    const waited = valueOf(shaper.shape(call('job.wait', job([a, b])), { jobId: 'job-1' }, SUMMARY))
    expect(waited['outcome']).toEqual({
      ok: true,
      value: { evaluation: 'done', warnings: { count: 2, added: [b] } },
    })
    // other jobs pass as they are
    const other = { ...job([a]), jobId: 'job-2' }
    expect(valueOf(shaper.shape(call('job.get', other), { jobId: 'job-2' }, SUMMARY))).toEqual(
      other,
    )
  })

  it('a script has the note that nothing cuts the part free once (DF1591)', () => {
    const shaper = new ResultShaper(fakeSession(), { fullWarnings: true })
    const note = warn('dfm.notCutFree', 'part')
    const other = warn('dfm.minWallThickness', 'pocket1')
    const edit = (warnings: unknown[], partId = 'P') =>
      valueOf(
        shaper.shape(
          call('design.pocket.add', { operationId: 'pocket1', warnings }),
          { partId },
          SUMMARY,
        ),
      )['warnings']
    expect(edit([note, other])).toEqual([note, other])
    // the other warnings stay complete
    expect(edit([note, other])).toEqual([other])
    expect(edit([note], 'Q')).toEqual([note])
    // cut free and not again: said again
    expect(edit([other])).toEqual([other])
    expect(edit([note])).toEqual([note])
    // each script anew
    shaper.startScript()
    expect(edit([note])).toEqual([note])
  })

  it('names specific tools by their snapshot, in the value and in applied', () => {
    const snapshots: Record<string, unknown> = {
      's-1': { id: 's-1', values: { name: 'Flat 3', diameter: q('3 mm', '3') } },
    }
    const shaper = new ResultShaper({ ...fakeSession(), snapshot: (id) => snapshots[id] })
    const tool = { kind: 'specific', snapshotId: 's-1' }
    const shapedCall = shaper.shape(
      call(
        'design.operation.list',
        { operations: [{ id: 'pocket1', tool }] },
        { toolChanges: [{ operationId: 'pocket1', to: tool }] },
      ),
      { partId: 'P' },
      SUMMARY,
    )
    const named = { ...tool, name: 'Flat 3', diameter: 3 }
    expect(valueOf(shapedCall)['operations']).toEqual([{ id: 'pocket1', tool: named }])
    const applied = (expectOk(shapedCall.result) as { applied?: { toolChanges: unknown[] } })
      .applied
    expect(applied?.toolChanges).toEqual([{ operationId: 'pocket1', to: named }])
  })
})
