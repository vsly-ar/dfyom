/**
 * Export: toolpaths → MachiningProgram, machine checks, program stats.
 * Spec: docs/architecture/grbl.md#input-boundary and #export-checks
 */
import { describe, expect, it } from 'vitest'
import { None } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { feed, len, rpm } from '../library/library.fixture'
import type { Move, Toolpath } from '../toolpath/model'
import { toolpathStats } from '../toolpath/stats'
import { generateFacing } from '../toolpath/facing'
import { cutting, drill, endMill, facingInput, RATES } from '../toolpath/testing/fixtures'
import { exportProgram, toMachiningProgram } from './export'
import { drillBlocks } from './program'
import { exportInput, operation, OPTS, testMachine, testPartExport } from './post.fixture'

function toolpath(id: string, tool: string, spindleSpeed: number, moves: Move[]): Toolpath {
  const passes = [{ kind: 'rough' as const, moves }]
  return { planOperationId: id, tool, spindleSpeed, passes, stats: toolpathStats(passes, RATES) }
}

/** A 10 mm square at Z −1 from (0, 0), with an arc corner; clearance 10. */
const square = (id: string, tool = 'em6', rpmValue = 12000, f = 1000): Toolpath =>
  toolpath(id, tool, rpmValue, [
    { kind: 'rapid', to: [0, 0, 10], role: 'traverse' },
    { kind: 'rapid', to: [0, 0, 2], role: 'approach' },
    { kind: 'line', to: [0, 0, -1], feed: 300, role: 'plunge' },
    { kind: 'line', to: [10, 0, -1], feed: f, role: 'cut' },
    { kind: 'arc', to: [10, 10, -1], center: [10, 5], cw: false, feed: f, role: 'cut' },
    { kind: 'line', to: [0, 10, -1], feed: f, role: 'cut' },
    { kind: 'rapid', to: [0, 10, 10], role: 'retract' },
  ])

const hole = (cycle: 'simple' | 'peck' | 'chipBreak'): Toolpath =>
  toolpath('hole', 'dr6', 3000, [
    { kind: 'rapid', to: [5, 5, 10], role: 'traverse' },
    { kind: 'rapid', to: [5, 5, 2], role: 'approach' },
    {
      kind: 'drill',
      at: [5, 5],
      top: 0,
      bottom: -10,
      cycle,
      peck: 4,
      back: 0.5,
      retract: 2,
      feed: 100,
    },
    { kind: 'rapid', to: [5, 5, 10], role: 'retract' },
  ])

describe('toMachiningProgram', () => {
  it('PW6: writes a finishing pass’s own spindle speed before it, and the next speed after', () => {
    const m = testMachine()
    const a = square('a')
    const finishing: Toolpath = {
      ...a,
      passes: [...a.passes, { ...a.passes[0]!, kind: 'finish', spindleSpeed: 15000 }],
    }
    const p = expectOk(
      toMachiningProgram(
        exportInput([
          operation(finishing, endMill(6), 'Op A'),
          operation(square('b'), endMill(6), 'Op B'),
        ]),
        m,
      ),
    )
    expect(p.blocks.filter((b) => b.kind === 'spindle')).toEqual([
      { kind: 'spindle', rpm: 12000, op: 0 },
      { kind: 'spindle', rpm: 15000, op: 0 },
      { kind: 'spindle', rpm: 12000, op: 1 },
    ])
    // the speed changes where the finishing pass starts (above the material)
    const at = p.blocks.findIndex((b) => b.kind === 'spindle' && b.rpm === 15000)
    expect(p.blocks.slice(at + 1).find((b) => b.kind !== 'comment')).toMatchObject({
      kind: 'rapid',
    })
  })

  it("DF860: holds every feed at its tool's max feed and plunges at its max plunge rate", () => {
    const capped = operation(square('a'), endMill(6), 'Op A')
    const p = expectOk(
      toMachiningProgram(
        exportInput([
          { ...capped, tool: { ...capped.tool, maxFeed: 500, maxPlunge: 150 } },
          operation(square('b'), endMill(6), 'Op B'),
        ]),
        testMachine(),
      ),
    )
    const feeds = (op: number) =>
      p.blocks.flatMap((b) =>
        b.op === op && (b.kind === 'feed' || b.kind === 'arc') ? [b.feed] : [],
      )
    expect(feeds(0)).toEqual([150, 500, 500, 500])
    // another operation's tool keeps its feeds
    expect(feeds(1)).toEqual([300, 1000, 1000, 1000])
  })

  it('numbers tools by first use, changes tools and speeds only when they change', () => {
    const m = testMachine()
    const p = expectOk(
      toMachiningProgram(
        exportInput([
          operation(square('a'), endMill(6), 'Op A'),
          operation(square('b', 'em6', 15000), endMill(6), 'Op B'),
          operation(square('c', 'dr6', 3000), drill(6), 'Op C'),
          operation(square('d'), endMill(6), 'Op D'),
        ]),
        m,
      ),
    )
    const head = p.blocks.filter((b) => b.kind !== 'rapid' && b.kind !== 'feed' && b.kind !== 'arc')
    expect(head).toEqual([
      { kind: 'comment', text: 'Op A', op: 0 },
      {
        kind: 'toolChange',
        number: 1,
        tool: { name: '6 mm flat end mill', diameter: 6, type: 'flatEndMill' },
        op: 0,
      },
      { kind: 'spindle', rpm: 12000, op: 0 },
      { kind: 'comment', text: 'Op B', op: 1 },
      { kind: 'spindle', rpm: 15000, op: 1 },
      { kind: 'comment', text: 'Op C', op: 2 },
      {
        kind: 'toolChange',
        number: 2,
        tool: { name: '6 mm drill', diameter: 6, type: 'drill' },
        op: 2,
      },
      { kind: 'spindle', rpm: 3000, op: 2 },
      { kind: 'comment', text: 'Op D', op: 3 },
      {
        kind: 'toolChange',
        number: 1,
        tool: { name: '6 mm flat end mill', diameter: 6, type: 'flatEndMill' },
        op: 3,
      },
      { kind: 'spindle', rpm: 12000, op: 3 },
    ])
    expect(p).toMatchObject({ units: 'mm', spindleControl: 'gcode', clearanceZ: 10 })
  })

  it('converts arc centers to I/J offsets from the start', () => {
    const p = expectOk(
      toMachiningProgram(exportInput([operation(square('a'), endMill(6))]), testMachine()),
    )
    expect(p.blocks.find((b) => b.kind === 'arc')).toEqual({
      kind: 'arc',
      to: [10, 10, -1],
      i: 0,
      j: 5,
      cw: false,
      feed: 1000,
      role: 'cut',
      op: 0,
    })
  })

  describe('an arc whose ends are one point (never a full circle)', () => {
    const withArc = (arc: { to: [number, number, number]; center: [number, number] }): Toolpath =>
      toolpath('a', 'em6', 12000, [
        { kind: 'rapid', to: [10, 0, 10], role: 'traverse' },
        { kind: 'line', to: [10, 0, -1], feed: 300, role: 'plunge' },
        { kind: 'arc', ...arc, cw: true, feed: 1000, role: 'cut' },
        { kind: 'line', to: [0, 0, -1], feed: 1000, role: 'cut' },
        { kind: 'rapid', to: [0, 0, 10], role: 'retract' },
      ])
    const run = (tp: Toolpath) => exportProgram(exportInput([operation(tp, endMill(6))]), OPTS)
    const arcs = (lines: readonly string[]) => lines.filter((l) => / I-?[\d.]+ J/.test(l))

    it('is dropped, and keeps its Z as a line', () => {
      const flat = expectOk(run(withArc({ to: [10, 0, -1], center: [-90, 0] })))
      expect(arcs(flat.lines)).toEqual([])
      const down = expectOk(run(withArc({ to: [10, 0, -1.5], center: [-90, 0] })))
      expect(arcs(down.lines)).toEqual([])
      expect(down.lines).toContain('Z-1.5 F1000')
      // the end a rounding step on the wrong side of the start
      const back = expectOk(run(withArc({ to: [10, 1e-9, -1], center: [-90, 0] })))
      expect(back.program.blocks.some((b) => b.kind === 'arc')).toBe(false)
    })

    it('refuses any other arc over 180°', () => {
      const e = expectErrCode(run(withArc({ to: [0, 10, -1], center: [0, 0] })), 'model.invariant')
      expect(e.issues[0]).toMatchObject({ rule: 'arcSweep' })
    })
  })

  it('keeps drill cycles as drill blocks; the post expands them (never G81–G83); inch programs peck back to 0.02″', () => {
    const zs = (units: 'mm' | 'in') => {
      const p = expectOk(
        toMachiningProgram(
          exportInput([operation(hole('peck'), drill(6))]),
          testMachine({ programUnits: units }),
        ),
      )
      // DF225 P1: one semantic block per cycle, expanded by the shared `drillBlocks`
      expect(p.blocks.filter((b) => b.kind === 'drill')).toHaveLength(1)
      return p.blocks
        .flatMap((b) => (b.kind === 'drill' ? drillBlocks(b, units) : [b]))
        .flatMap((b) => ('to' in b ? [`${b.kind} ${+b.to[2].toFixed(3)}`] : []))
    }
    expect(zs('mm')).toEqual([
      'rapid 10',
      'rapid 2',
      'feed -4',
      'rapid 2',
      'rapid -3.5',
      'feed -8',
      'rapid 2',
      'rapid -7.5',
      'feed -10',
      'rapid 2',
      'rapid 10',
    ])
    expect(zs('in')).toContain('rapid -3.492')
    const text = expectOk(
      exportProgram(exportInput([operation(hole('chipBreak'), drill(6))]), OPTS),
    ).text
    expect(text).not.toMatch(/G8\d/)
    expect(text).toContain('G0 Z-3.5\nG1 Z-8\n')
  })

  it('fails without toolpaths', () => {
    expectErrCode(toMachiningProgram(exportInput([]), testMachine()), 'model.invariant')
  })

  it('requires a clearance above Z0 and above every toolpath', () => {
    const op = [operation(square('a'), endMill(6))]
    const rules = (clearanceHeight: number) =>
      expectErrCode(
        toMachiningProgram(
          exportInput(op, testMachine(), { setup: { name: 'S', clearanceHeight } }),
          testMachine(),
        ),
        'model.invariant',
      ).issues.map((i) => i.rule)
    expect(rules(0)).toContain('clearance')
    expect(rules(-5)).toContain('clearance')
    // the toolpath rapids at Z 10: a clearance of 5 lies below it
    expect(rules(5)).toEqual(['clearance'])
  })
})

describe('exportProgram', () => {
  it('requires a machine', () => {
    const input = exportInput([operation(square('a'), endMill(6))])
    expectErrCode(exportProgram({ ...input, machine: None }, OPTS), 'post.noMachine')
  })

  it('returns lines and text with a final newline', () => {
    const e = expectOk(exportProgram(exportInput([operation(square('a'), endMill(6))]), OPTS))
    expect(e.text).toBe(`${e.lines.join('\n')}\n`)
    expect(e.warnings).toEqual([])
  })

  describe('machine checks (plan.machine warnings)', () => {
    const rules = (warnings: readonly { rule: string; params: Record<string, unknown> }[]) =>
      warnings.map((w) => `${w.rule} ${String(w.params['axis'] ?? '')}`.trim())

    it('feed rates against each axis they move (as GRBL limits them)', () => {
      const m = testMachine({ maxFeedRate: { x: feed('5000'), y: feed('800'), z: feed('200') } })
      const e = expectOk(exportProgram(exportInput([operation(square('a'), endMill(6))], m), OPTS))
      // the plunge at 300 > Z 200; the arc and the Y-free lines at 1000 > Y 800
      expect(e.warnings.map((w) => [w.planOperationId, w.field, w.rule, w.params])).toEqual([
        ['a', 'plungeRate', 'maxFeedRate', { feed: 300, axis: 'z', speed: 300, max: 200 }],
      ])
      const fast = testMachine({
        maxFeedRate: { x: feed('5000'), y: feed('800'), z: feed('1000') },
      })
      const f = expectOk(
        exportProgram(exportInput([operation(square('a'), endMill(6))], fast), OPTS),
      )
      expect(f.warnings.map((w) => [w.field, w.params['axis'], w.params['max']])).toEqual([
        ['feedRate', 'y', 800],
      ])
    })

    it('spindle speed within the range (GRBL clamps silently)', () => {
      const m = testMachine({
        spindle: { control: 'gcode', maxSpeed: rpm('24000'), minSpeed: rpm('8000') },
      })
      const e = expectOk(exportProgram(exportInput([operation(hole('simple'), drill(6))], m), OPTS))
      expect(e.warnings.map((w) => [w.planOperationId, w.rule, w.params])).toEqual([
        ['hole', 'spindleRange', { spindleSpeed: 3000, min: 8000, max: 24000 }],
      ])
    })

    it('never emits S outside minSpeed..maxSpeed, also with a wider controller PWM range', () => {
      // $31 = 2930 on the controller would not clamp a 3000 rpm S to the usable 6200 rpm
      const m = testMachine({
        spindle: {
          control: 'gcode',
          maxSpeed: rpm('24000'),
          minSpeed: rpm('6200'),
          controllerMinSpeed: rpm('2930'),
        },
      })
      const ops = [
        operation(hole('simple'), drill(6)),
        operation(square('a', 'em6', 30000), endMill(6)),
      ]
      const e = expectOk(exportProgram(exportInput(ops, m), OPTS))
      const s = e.lines.filter((l) => l.startsWith('M3 S')).map((l) => Number(l.split('S')[1]))
      expect(s).toEqual([6200, 24000])
      expect(e.warnings.map((w) => w.rule)).toContain('spindleRange')
    })

    it('program extent against the travel; soft limits once the work zero is known', () => {
      const m = testMachine({ travel: { x: len('90'), y: len('45'), z: len('40') } })
      const tp = testPartExport(m)
      // the test part spans 94.06 mm in X (the Ø12 facing's rows end 2.97 mm inside the stock,
      // DF176), 50 mm in Y (tool centers), 34 mm in Z
      const e = expectOk(exportProgram(tp, OPTS))
      expect(rules(e.warnings.filter((w) => w.rule !== 'maxFeedRate'))).toEqual([
        'travel x',
        'travel y',
      ])
      const z = expectOk(exportProgram({ ...tp, workZero: [-90, -5, -5] }, OPTS))
      expect(rules(z.warnings.filter((w) => w.rule !== 'maxFeedRate'))).toEqual([
        'travel x',
        'softLimit x',
        'travel y',
        'softLimit y',
        'softLimit z',
        // DF169: the tool-change height (top of the travel) is below this clearance (MPos +5)
        'toolChangeLow z',
      ])
      const sl = z.warnings.find((w) => w.rule === 'softLimit' && w.params['axis'] === 'z')!
      expect(sl.params['max']).toBe(5) // clearance 10 above a work zero 5 below the top
    })

    it("DF176: the developer's full-plate facing, its X span against a 300 mm travel and the overshoot that fits", () => {
      // distilled from "100mm fixture plate.dfyom" (Plan 2): a 302.3 × 100 × 10.1 aluminium plate
      // faced 0.4 mm on its bottom, Ø6.22 flat, stepover 0.75 D, stepdown 0.3, one way, climb,
      // along X, the default 1 mm overshoot. Before DF176 each row ran the whole tool 1 mm past
      // the stock: tool centre X −4.11…306.41 (310.52 mm)
      const stock = { length: 302.3, width: 100, thickness: 10.1 }
      const tool = endMill(6.22)
      const facing = (overshoot: number) =>
        generateFacing(
          facingInput(stock, tool, {
            cutting: cutting(tool, { stepover: 0.75 * 6.22, stepdown: 0.3 }),
            operation: { kind: 'facing', id: 'facing1', depth: 0.4 },
            // DF1003: a plan with this 300 mm machine has no room for the rows to start beside
            // the stock (its reach), so they keep their ends
            strategy: {
              pattern: 'oneWay',
              axis: 'x',
              overshoot,
              direction: 'climb',
              reach: { u: [0, 300] },
            },
          }),
        ).unwrap()
      const xSpan = (tp: Toolpath) => {
        const xs = tp.passes.flatMap((p) =>
          p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to[0]])),
        )
        return [Math.min(...xs), Math.max(...xs)] as const
      }
      const e = Math.sqrt(3.11 ** 2 - (0.75 * 3.11) ** 2) - 1
      const [lo, hi] = xSpan(facing(1))
      expect(lo).toBeCloseTo(e, 9)
      expect(hi).toBeCloseTo(302.3 - e, 9)
      expect(hi - lo).toBeCloseTo(300.186, 3)
      const rows = { overshoot: 1, flatRadius: 3.11, step: 0.75 * 6.22 }
      const m = testMachine({ travel: { x: len('300'), y: len('200'), z: len('80') } })
      const out = expectOk(
        exportProgram(
          exportInput([{ ...operation(facing(1), tool, 'Facing 1'), facing: rows }], m),
          OPTS,
        ),
      )
      const travel = out.warnings.find((w) => w.rule === 'travel')!
      expect(travel.message).toBe(
        'the program spans more than the X travel: Facing 1 alone spans X 300.19 mm, 0.19 mm more than the 300 mm travel; an overshoot of 0.9 mm (now 1 mm) fits it, or clip it to the work area',
      )
      expect(travel.params).toMatchObject({
        operation: 'Facing 1',
        overshoot: 1,
        overshootFits: 0.9,
      })
      // the overshoot named fits; a zero overshoot does not (the tool centre runs to the edges)
      const [lo9, hi9] = xSpan(facing(0.9))
      expect(hi9 - lo9).toBeLessThanOrEqual(300)
      const [lo0, hi0] = xSpan(facing(0))
      expect(hi0 - lo0).toBeCloseTo(302.3, 9)
      // a soft-limit finding at a work zero says the same: no work zero fits it
      const sl = expectOk(
        exportProgram(
          {
            ...exportInput([{ ...operation(facing(1), tool, 'Facing 1'), facing: rows }], m),
            workZero: [-300, -150, -20],
          },
          OPTS,
        ),
      ).warnings.find((w) => w.rule === 'softLimit' && w.params['axis'] === 'x')!
      expect(sl.params['overshootFits']).toBe(0.9)
      // a narrower travel: no overshoot fits, a larger tool does
      const narrow = testMachine({ travel: { x: len('297'), y: len('200'), z: len('80') } })
      const none = expectOk(
        exportProgram(
          exportInput([{ ...operation(facing(1), tool, 'Facing 1'), facing: rows }], narrow),
          OPTS,
        ),
      ).warnings.find((w) => w.rule === 'travel')!
      expect(none.message).toContain(
        'no overshoot fits it (now 1 mm): clip it to the work area or face with a larger tool',
      )
    })

    it('Z soft limits only for the first tool (later tools re-zero Z)', () => {
      const m = testMachine({ travel: { x: len('800'), y: len('800'), z: len('25') } })
      // facing (first tool) spans -11.5..-1 in MPos; the drills reach about -33 after re-zeroing
      const e = expectOk(exportProgram({ ...testPartExport(m), workZero: [-200, -200, -11] }, OPTS))
      const found = rules(e.warnings.filter((w) => w.rule !== 'maxFeedRate'))
      expect(found).toEqual(['travel z'])
      const high = expectOk(
        exportProgram({ ...testPartExport(m), workZero: [-200, -200, -5] }, OPTS),
      )
      expect(rules(high.warnings)).toContain('softLimit z')
    })

    it("DF1587: the later tools' Z by their stickouts, in the findings and the work-zero window", () => {
      const m = testMachine({ travel: { x: len('800'), y: len('800'), z: len('45') } })
      const sunk = (id: string, tool: string, z: number) =>
        toolpath(id, tool, 12000, [
          { kind: 'rapid', to: [0, 0, 10], role: 'traverse' },
          { kind: 'line', to: [0, 0, z], feed: 300, role: 'plunge' },
          { kind: 'rapid', to: [0, 0, 10], role: 'retract' },
        ])
      const input = exportInput(
        [
          { ...operation(sunk('a', 'em6', -5), endMill(6)), stickout: 24 },
          { ...operation(sunk('b', 'em3', -13), endMill(3)), stickout: 19 },
        ],
        m,
      )
      const at = (z: number) =>
        expectOk(exportProgram({ ...input, workZero: [-400, -400, z] }, OPTS)).warnings.filter(
          (w) => w.params['axis'] === 'z',
        )
      expect(at(-38)).toMatchObject([
        { rule: 'laterToolTravel', planOperationId: 'b', params: { end: 'low', by: 11 } },
      ])
      expect(at(-27)).toEqual([])
      const fit = expectOk(exportProgram(input, OPTS)).travelFit[2]!
      expect(fit).toMatchObject({ min: -13, max: 10, from: -27, to: -10 })
      expect(fit.tools).toMatchObject([
        { n: 1, stickout: 24, min: -5, from: -40, to: -10 },
        { n: 2, stickout: 19, min: -13, from: -32, to: -10 },
      ])
    })

    it('arc bulges count for the extent', () => {
      const m = testMachine({ travel: { x: len('800'), y: len('800'), z: len('100') } })
      const e = expectOk(
        exportProgram(
          { ...exportInput([operation(square('a'), endMill(6))], m), workZero: [-15, -500, -50] },
          OPTS,
        ),
      )
      // the arc around (10, 5) with R5 reaches X 15 → MPos 0: inside; one more mm is not
      expect(e.warnings).toEqual([])
      const out = expectOk(
        exportProgram(
          { ...exportInput([operation(square('a'), endMill(6))], m), workZero: [-14.9, -500, -50] },
          OPTS,
        ),
      )
      expect(rules(out.warnings)).toEqual(['softLimit x'])
    })
  })

  describe('stats', () => {
    it('count tool changes, dwells and moves from known positions only', () => {
      const e = expectOk(
        exportProgram(
          exportInput([operation(square('a'), endMill(6)), operation(hole('simple'), drill(6))]),
          OPTS,
        ),
      )
      expect(e.stats.toolChanges).toBe(1)
      expect(e.stats.dwellSeconds).toBe(6)
      // feed: square 3 + 10 + 5π + 10, hole 12
      expect(e.stats.cutLength).toBeCloseTo(3 + 20 + 5 * Math.PI + 12, 9)
      const firstLoaded = expectOk(
        exportProgram(exportInput([operation(square('a'), endMill(6))]), {
          ...OPTS,
          firstToolLoaded: false,
        }),
      )
      expect(firstLoaded.stats.toolChanges).toBe(1)
    })

    it('agree with the toolpath estimates plus the moves between them and the dwells', () => {
      const input = testPartExport()
      const e = expectOk(exportProgram(input, OPTS))
      const sum = input.operations.reduce((t, o) => t + o.toolpath.stats.estimatedSeconds, 0)
      const cut = input.operations.reduce((t, o) => t + o.toolpath.stats.cutLength, 0)
      expect(e.stats.cutLength).toBeCloseTo(cut, 6)
      expect(e.stats.estimatedSeconds - e.stats.dwellSeconds).toBeGreaterThanOrEqual(sum - 1e-6)
      expect(e.stats.estimatedSeconds - e.stats.dwellSeconds).toBeLessThan(sum * 1.05)
    })
  })
})
