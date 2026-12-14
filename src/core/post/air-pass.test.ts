/**
 * The air pass transform and its post (docs/modes/run-air-pass.md#program): the streamed lines,
 * read by an independent reader, against the plan's normal export move by move; no spindle word; the
 * clamp never below the original; the refusals; the checks of the original kept.
 */
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { endMill } from '../toolpath/testing/fixtures'
import { NO_CLASS_STATS } from '../toolpath/stats'
import type { Move, Toolpath } from '../toolpath/model'
import { airPassGap, liftProgram, type AirPassOptions } from './air-pass'
import { readGcode, type ReadMove } from './air-pass.fixture'
import { exportProgram, type ExportInput } from './export'
import { exportInput, operation, OPTS, testMachine, testPartExport } from './post.fixture'
import type { PostOptions } from './grbl/post'
import type { ProgramZRef } from './program'

const close = (a: number | undefined, b: number | undefined, eps: number) =>
  a === undefined || b === undefined ? a === b : Math.abs(a - b) <= eps

/**
 * The lifted program's moves are the original's with `lift(z)` on every Z: same motion, XY, centre
 * and feed. A lowered retract may end where the tool is already: such moves are skipped.
 */
function expectLifted(
  cut: readonly string[],
  air: readonly string[],
  lift: (z: number) => number,
  eps = 1.5e-3,
) {
  const a = readGcode(cut)
  const b = readGcode(air)
  const want: ReadMove[] = []
  let at: readonly (number | undefined)[] = []
  let cutLine = 0
  for (const m of a.moves) {
    const z = m.to[2]
    const to = [m.to[0], m.to[1], z === undefined ? undefined : lift(z)]
    // a pause in between: the position is unknown again
    const paused = a.zeroed.some((l) => l > cutLine && l < m.line)
    if (paused || m.g >= 2 || to.some((v, k) => !close(v, at[k], 1e-6))) want.push({ ...m, to })
    at = to
    cutLine = m.line
  }
  expect(b.moves.length).toBe(want.length)
  expect(b.moves.length).toBeGreaterThan(5)
  b.moves.forEach((m, k) => {
    const w = want[k]!
    const ok =
      m.g === w.g &&
      m.to.every((v, i) => close(v, w.to[i], eps)) &&
      close(m.feed, w.feed, 1e-9) &&
      m.ij.every((v, i) => close(v, w.ij[i], 1e-9))
    if (!ok) expect({ k, ...m }).toEqual({ k, ...w })
  })
  // machine moves are the same lines, in the same order
  expect(b.machineMoves).toEqual(a.machineMoves)
  return { cut: a, air: b }
}

function pair(input: ExportInput, airPass: AirPassOptions = {}, opts: PostOptions = OPTS) {
  const cut = expectOk(exportProgram(input, opts))
  const air = expectOk(exportProgram({ ...input, airPass }, opts))
  return { cut, air, info: air.airPass! }
}

const moves = (list: Move[], planOperationId = 'op1', tool = endMill(6)): Toolpath => ({
  planOperationId,
  tool: tool.id,
  spindleSpeed: 12000,
  passes: [{ kind: 'finish', moves: list }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})

/** Down to −`depth`, a helix, a link 1 mm over the stock, up to 10. */
const slot = (depth = 5): Move[] => [
  { kind: 'rapid', to: [10, 10, 10], role: 'traverse' },
  { kind: 'rapid', to: [10, 10, 1], role: 'approach' },
  { kind: 'arc', to: [10, 10, -depth], center: [15, 10], cw: false, feed: 400, role: 'ramp' },
  { kind: 'line', to: [40, 10, -depth], feed: 900, role: 'cut' },
  { kind: 'rapid', to: [40, 10, 1], role: 'retract' },
  { kind: 'rapid', to: [10, 30, 1], role: 'traverse' },
  { kind: 'line', to: [10, 30, -depth], feed: 400, role: 'plunge' },
  { kind: 'line', to: [40, 30, -depth], feed: 900, role: 'cut' },
  { kind: 'rapid', to: [40, 30, 10], role: 'retract' },
]
const one = (over: Partial<ExportInput> = {}, depth = 5, machine = testMachine()) =>
  exportInput([operation(moves(slot(depth)), endMill(6), 'Slot')], machine, over)

describe('the lifted program, read independently', () => {
  it.each([
    ['mm, gCode spindle', testMachine()],
    ['inch', testMachine({ programUnits: 'in' })],
    [
      'a hand-switched spindle',
      testMachine({ spindle: { ...testMachine().toDTO().spindle, control: 'manual' } }),
    ],
  ])('test part (5 tools, drills, arcs, helices), %s: the same moves, Z + lift', (_n, machine) => {
    const { cut, air, info } = pair(testPartExport(machine))
    const r = expectLifted(cut.lines, air.lines, (z) => z + info.lift)
    // nothing below the stock top plus the gap (2 mm, 0.08″), and the gap is used
    const lowest = Math.min(...r.air.moves.flatMap((m) => m.to[2] ?? []))
    const gap = airPassGap(air.program.units)
    expect(lowest).toBeGreaterThanOrEqual(gap - 1e-9)
    expect(lowest).toBeLessThan(gap + 0.01)
    expect(info).toMatchObject({ lowered: 0, low: false, lift: info.defaultLift })
    expect(r.cut.moves.some((m) => m.g >= 2)).toBe(true)
    // the reverse: the cut has its spindle commands (its lines are those without an air pass)
    expect(r.cut.words.some((w) => w.word === 'M3')).toBe(true)
    expect(info.cutLines).toEqual(cut.lines)
    // no spindle start, dwell, coolant; the only pauses are tool changes
    const codes = new Set(r.air.words.map((w) => w.word))
    expect([...codes].sort()).toEqual(['M0', 'M30', 'M5'])
    const pauses = air.lines.filter((l) => l.startsWith('M0'))
    expect(pauses.length).toBe(cut.lines.filter((l) => /^M0 ;.*then zero Z/.test(l)).length)
    for (const l of pauses) expect(l).toMatch(/^M0 ;Install T/)
    expect(air.lines.join('\n')).not.toMatch(/Stop (the )?spindle|Set spindle/)
    // M5 before any move, at the start and after every wait
    for (const from of [0, ...r.air.words.filter((w) => w.word === 'M0').map((w) => w.line)]) {
      const off = r.air.words.find((w) => w.word === 'M5' && w.line > from)!.line
      expect(r.air.moves.find((m) => m.line > from)!.line).toBeGreaterThan(off)
    }
    expect(air.lines.some((l) => l.startsWith('(AIR PASS: spindle off, Z raised '))).toBe(true)
    expect(cut.lines.some((l) => l.includes('AIR PASS'))).toBe(false)
  })

  it('follows a surface map first, then lifts; the gap holds over its highest spot', () => {
    // higher than Z0 under every cut: the stock there is nearer than Z0 says
    const surf = (x: number, y: number) => 0.01 * x + 0.005 * y
    const z = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => surf(c * 30, r * 30)))
    const heightMap = {
      map: { origin: [0, 0], spacing: [30, 30], cols: 3, rows: 3, z, workZero: [0, 0] } as const,
    }
    const { cut, air, info } = pair(one({ heightMap }))
    expect(cut.surface!.maxDz).toBeGreaterThan(0.1)
    expectLifted(cut.lines, air.lines, (v) => v + info.lift)
    for (const m of readGcode(air.lines).moves)
      if (m.to[2] !== undefined && m.to[0] !== undefined && m.to[1] !== undefined)
        expect(m.to[2]).toBeGreaterThanOrEqual(surf(m.to[0], m.to[1]) + 2 - 1e-3)
  })

  it('counts from the highest point of a tilted stock', () => {
    const header = {
      number: 1,
      count: 1,
      up: 'top',
      front: 'front',
      right: 'right',
      corner: 'front left',
      stock: [100, 60, 18] as const,
      tilt: {
        plane: 'P',
        angle: 20,
        hinge: 'front edge',
        fixture: 'wedge',
        top: 6,
        side: 'front' as const,
      },
    }
    const { cut, air, info } = pair(one({ setup: { name: 'S', clearanceHeight: 10, header } }))
    expect(info.lift).toBeCloseTo(6 + 5 + 2, 9)
    expectLifted(cut.lines, air.lines, (z) => z + info.lift)
  })

  it('keeps the level and spot of a Z reference off the top face', () => {
    const floor: ProgramZRef = { label: 'Facing 1 floor', level: -1.5, at: [20, 20], top: false }
    const input = exportInput([
      operation(moves(slot(3)), endMill(6), 'A'),
      { ...operation(moves(slot(5), 'op2', endMill(3)), endMill(3), 'B'), zRef: floor },
    ])
    const { cut, air, info } = pair(input)
    expectLifted(cut.lines, air.lines, (z) => z + info.lift)
    expect(air.lines.filter((l) => l.includes('Z0 for tool 2'))).toHaveLength(1)
    // the highest Z after that change is above that tool's zero, as written
    const at = air.lines.findIndex((l) => l.startsWith('(DFYOM TOOL CHANGE 2'))
    expect(info.waits.map((w) => w.line)).toEqual([at + 1])
    const after = readGcode(air.lines).moves.filter((m) => m.line > at + 2)
    expect(info.waits[0]!.top).toBeCloseTo(Math.max(...after.flatMap((m) => m.to[2] ?? [])), 3)
  })
})

describe('the Z top', () => {
  /** Machine Z of the work zero so that the lifted moves have `room` mm over Z0. */
  const at = (room: number, airPass: AirPassOptions = {}) => ({
    workZero: [-400, -300, -1 - room] as const,
    airPass: { ceiling: -1, ...airPass },
  })

  it('lowers retracts to the top, never below the original, and keeps the gap', () => {
    // lift 7: clearance and retracts 10 → 17, links 1 → 8; 7.5 mm of room
    const { workZero, airPass } = at(7.5)
    const { cut, air, info } = pair(one({ workZero }), airPass)
    expect(info.lift).toBeCloseTo(7, 9)
    const top = (z: number) => Math.max(z, Math.min(z + 7, 7.5))
    expectLifted(cut.lines, air.lines, top)
    // the clearance (10) is over the room already in the original: it stays there
    expect(air.program.clearanceZ).toBe(10)
    expect(info.lowered).toBe(3)
    for (const m of readGcode(air.lines).moves)
      if (m.to[2] !== undefined) expect(m.to[2]).toBeGreaterThanOrEqual(2 - 1e-9)
    // 12 mm: retracts between the original and the full lift
    const b = at(12)
    const mid = pair(one({ workZero: b.workZero }), b.airPass)
    expectLifted(mid.cut.lines, mid.air.lines, (z) => Math.min(z + 7, 12))
    expect(mid.air.program.clearanceZ).toBe(12)
    expect(mid.air.warnings.filter((w) => w.rule === 'softLimit')).toEqual([])
  })

  it('refuses a lift the stock top does not fit under, with the largest that fits', () => {
    const short = at(6.5)
    const e = expectErrCode(
      exportProgram({ ...one({ workZero: short.workZero }), airPass: short.airPass }, OPTS),
      'run.airPass',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'airPassNoRoom', params: { fits: 6.5 } })
    expect(e.issues[0]!.message).toContain('6.5 mm is the largest')
    // that lift runs (confirmed: it is lower than the default)
    const fits = at(6.5, { lift: 6.5, lowLift: true })
    const ok = pair(one({ workZero: fits.workZero }), fits.airPass)
    expect(ok.info.gap).toBeCloseTo(1.5, 9)
    // no lift fits at all
    const none = at(2)
    const no = expectErrCode(
      exportProgram({ ...one({ workZero: none.workZero }), airPass: none.airPass }, OPTS),
      'run.airPass',
    )
    expect(no.issues[0]!.message).toContain('not enough Z travel')
  })

  it('leaves room for a longer later tool and for a surface the operator may touch higher', () => {
    const two = (stickout: number, level = 0): ExportInput =>
      exportInput(
        [
          { ...operation(moves(slot(3)), endMill(6), 'A'), stickout: 20 },
          {
            ...operation(moves(slot(3), 'op2', endMill(3)), endMill(3), 'B'),
            stickout,
            zRef: { label: 'x', level, at: [0, 0], top: level === 0 },
          },
        ],
        testMachine(),
        { workZero: at(12).workZero },
      )
    // highest written Z after the change, above the second tool's zero
    const top = (i: ExportInput) => pair(i, at(12).airPass).info.waits[0]!.top
    expect(top(two(20))).toBeCloseTo(12, 9)
    expect(top(two(15))).toBeCloseTo(12, 9)
    // 4 mm longer: its zero is 4 mm higher; the clearance (10) is never lowered
    expect(top(two(21))).toBeCloseTo(11, 9)
    expect(top(two(24))).toBeCloseTo(10, 9)
    expect(
      expectErrCode(exportProgram({ ...two(28), airPass: at(12).airPass }, OPTS), 'run.airPass')
        .issues[0],
    ).toMatchObject({ rule: 'airPassNoRoom', params: { fits: 4 } })
    // zeroed on a floor 1 mm down that is not cut yet: 1 mm less room
    expect(top(two(20, -1))).toBeCloseTo(11 + 1, 9)
  })

  it('does not raise the clearance over the tool-change height', () => {
    const machine = testMachine()
    const z = machine.toolChangeAt().z
    const input = exportInput(
      [
        operation(moves(slot(3)), endMill(6), 'A'),
        operation(moves(slot(3), 'op2', endMill(3)), endMill(3), 'B'),
      ],
      machine,
      { workZero: [-400, -300, z - 11] },
    )
    const { air } = pair(input, { ceiling: 0 })
    expect(air.program.clearanceZ).toBeCloseTo(11, 9)
    expect(air.warnings.some((w) => w.rule === 'toolChangeLow')).toBe(false)
  })
})

describe('the lift', () => {
  const rule = (airPass: AirPassOptions) =>
    expectErrCode(exportProgram({ ...one(), airPass }, OPTS), 'run.airPass').issues[0]!.rule

  it('a low lift needs the confirmation; more than 1 mm into the stock is refused', () => {
    expect(rule({ lift: 6 })).toBe('airPassLow')
    expect(pair(one(), { lift: 6, lowLift: true }).info).toMatchObject({ gap: 1, low: true })
    expect(pair(one(), { lift: 4, lowLift: true }).info.gap).toBeCloseTo(-1, 9)
    expect(rule({ lift: 3.9, lowLift: true })).toBe('airPassTooLow')
    expect(rule({ lift: 0, lowLift: true })).toBe('airPassTooLow')
    expect(rule({ lift: -1, lowLift: true })).toBe('airPassLift')
    expect(rule({ lift: Number.NaN })).toBe('airPassLift')
    const high = pair(one(), { lift: 30 })
    expectLifted(high.cut.lines, high.air.lines, (z) => z + 30)
  })

  it('no drill cycle is missed: its pecks count and are lifted', () => {
    const drill: Move[] = [
      { kind: 'rapid', to: [5, 5, 10], role: 'traverse' },
      {
        kind: 'drill',
        at: [5, 5],
        top: 0,
        bottom: -12,
        retract: 2,
        cycle: 'peck',
        peck: 4,
        feed: 100,
      },
    ]
    const { cut, air, info } = pair(exportInput([operation(moves(drill), endMill(6), 'D')]))
    expect(info.lift).toBeCloseTo(14, 9)
    expectLifted(cut.lines, air.lines, (z) => z + 14)
    expect(air.program.blocks.some((b) => b.kind === 'drill')).toBe(false)
  })
})

describe('the original program is still checked', () => {
  it("returns the cut's own soft limits beside the lifted program's", () => {
    // Z0 30 mm over the bottom of a 100 mm travel: 35 mm deep leaves it, lifted it does not
    const { cut, info, air } = pair(one({ workZero: [-400, -300, -70] }, 35), { ceiling: -1 })
    const soft = (list: readonly { rule: string }[]) => list.filter((w) => w.rule === 'softLimit')
    expect(soft(cut.warnings)).toHaveLength(1)
    expect(soft(air.warnings)).toEqual([])
    expect(soft(info.cut)).toEqual(soft(cut.warnings))
  })

  it("keeps the original's other findings (feeds, spindle range, travel)", () => {
    const fast = moves([
      ...slot(5).slice(0, -1),
      { kind: 'line', to: [60, 30, -5], feed: 99_000, role: 'cut' },
      { kind: 'line', to: [5000, 30, -5], feed: 900, role: 'cut' },
      { kind: 'rapid', to: [5000, 30, 10], role: 'retract' },
    ])
    const { cut, air } = pair(exportInput([operation(fast, endMill(6), 'X')]))
    expect(cut.warnings.map((w) => w.rule).sort()).toEqual(['maxFeedRate', 'travel'])
    expect(air.warnings).toEqual(cut.warnings)
  })

  it('a program the post refuses is refused as an air pass too', () => {
    const bad = moves([...slot(5), { kind: 'line', to: [1, 1, 5], feed: 0, role: 'cut' }])
    const input = exportInput([operation(bad, endMill(6), 'X')])
    expectErrCode(exportProgram(input, OPTS), 'model.invariant')
    expectErrCode(exportProgram({ ...input, airPass: {} }, OPTS), 'model.invariant')
  })
})

it('a lifted segment is never below the original, point by point (random programs)', () => {
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let n = 0; n < 200; n++) {
    const z = () => Math.round((rnd() * 24 - 12) * 1000) / 1000
    const blocks = Array.from({ length: 20 }, () => ({
      kind: 'rapid' as const,
      to: [rnd() * 100, rnd() * 100, z()] as const,
      role: 'traverse' as const,
      op: 0,
    }))
    const r = liftProgram(
      { name: 'r', setupName: 's', units: 'mm', spindleControl: 'gcode', clearanceZ: 12, blocks },
      { ceiling: 0 },
      {
        stockTop: 0,
        workZeroZ: -(14 + rnd() * 14),
        stickout: () => undefined,
        pauses: () => false,
      },
    )
    if (r.isErr()) continue
    const l = r.unwrap()
    l.program.blocks.forEach((b, k) => {
      if (b.kind !== 'rapid') throw new Error('kind')
      expect(b.to[2]).toBeGreaterThanOrEqual(blocks[k]!.to[2])
      expect(b.to[2]).toBeGreaterThanOrEqual(2 - 1e-9)
      expect(b.to.slice(0, 2)).toEqual(blocks[k]!.to.slice(0, 2))
    })
  }
})
