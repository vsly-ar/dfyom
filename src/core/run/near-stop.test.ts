// @module-tag heavy
/**
 * Resuming near where a run stopped (hardening DF1222): the program of a plan is walked over a
 * height grid up to many stop lines, then resumed at the line `nearStop` gives. The lead-in's way
 * down removes nothing, no fast move enters material, and the stock ends as the whole run's. With
 * the work zero moved by 1 mm the way down is fed and still no fast move enters material.
 * Doc: docs/modes/run-recovery.md#near-where-it-stopped-hardening-df1222
 */
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { block, built, rectangle, type Built } from '../plan/feed-oracle.testing'
import { NO_ROLE, roleCode } from '../post/program'
import type { MoveRole } from '../toolpath/model'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { opsOf } from '../plan/plan.fixture'
import { exportPlan } from '../post/plan-export'
import { senderProgram } from './job'
import { NEAR_STOP_SECONDS, nearStop } from './near-stop'
import { initialModal, resumePoints, resumeProgram, scanProgram, stepModal } from './recovery'

const CELL = 0.25
const SIZE = [100, 60] as const
const [NX, NY] = [SIZE[0] / CELL + 1, SIZE[1] / CELL + 1]
/** The fixture machine's X/Y maximum: the links' feed. */
const FAST = 4999
type V3 = readonly [number, number, number]

/** The tool's profile: the height over its tip at radius r (Infinity: outside). */
type Profile = (r: number) => number
const flat =
  (radius: number): Profile =>
  (r) =>
    r <= radius ? 0 : Infinity
const vee =
  (radius: number): Profile =>
  (r) =>
    r <= radius ? r : Infinity

class Grid {
  readonly top: Float64Array
  constructor(top?: Float64Array) {
    this.top = top?.slice() ?? new Float64Array(NX * NY)
  }
  /** The tool at `p`: how deep it is in the material a cell inside its edge; cut when `cuts`. */
  at(p: V3, tool: Profile, cuts: boolean): number {
    let deep = 0
    const R = 6
    for (let j = Math.max(0, Math.ceil((p[1] - R) / CELL)); j < NY && j * CELL <= p[1] + R; j++)
      for (let i = Math.max(0, Math.ceil((p[0] - R) / CELL)); i < NX && i * CELL <= p[0] + R; i++) {
        const r = Math.hypot(i * CELL - p[0], j * CELL - p[1])
        const h = tool(r)
        if (h === Infinity) continue
        const k = j * NX + i
        const over = this.top[k]! - (p[2] + h)
        if (over <= 0) continue
        if (tool(r + CELL) < Infinity) deep = Math.max(deep, over)
        if (cuts) this.top[k] = p[2] + h
      }
    return deep
  }
}

/** The tool of each line of a program. */
type ToolAt = (line: number) => Profile

/**
 * Walks lines over the grid, `each` before every line: the rapids and the moves at the links' feed
 * that entered material (over 0.05 mm).
 */
function walk(
  lines: readonly string[],
  grid: Grid,
  toolAt: ToolAt,
  each?: (line: number) => void,
): string[] {
  const hits: string[] = []
  let state = initialModal()
  let pos: V3 = [0, 0, 50]
  // after a G53 rise the parser's Z is the machine's until the program states one
  let lifted = false
  lines.forEach((raw, n) => {
    each?.(n + 1)
    const tool = toolAt(n + 1)
    const step = stepModal(state, raw, 0.01)
    state = step.state
    if (/G53/.test(raw)) {
      pos = [pos[0], pos[1], 50]
      lifted = true
      return
    }
    if (step.parsed?.isOk() !== true) return
    for (const a of step.parsed.unwrap().actions) {
      if (a.kind !== 'move') continue
      const from = pos
      if (/Z/.test(raw)) lifted = false
      const to: V3 = [a.target[0], a.target[1], lifted ? 50 : a.target[2]]
      const count = Math.max(1, Math.ceil(Math.hypot(...to.map((v, k) => v - from[k]!)) / 0.2))
      const fast = a.rapid || state.parser.feed > FAST
      let deep = 0
      for (let k = 1; k <= count; k++)
        deep = Math.max(
          deep,
          grid.at(
            [0, 1, 2].map((x) => from[x]! + ((to[x]! - from[x]!) * k) / count) as never,
            tool,
            !fast,
          ),
        )
      if (fast && deep > 0.05 && hits.length < 5) hits.push(`${n + 1} ${raw}: ${deep.toFixed(2)}`)
      pos = to
    }
  })
  return hits
}

const VBIT = {
  name: 'V 90',
  type: 'chamferMill' as const,
  diameter: len('12'),
  angle: deg('90'),
  fluteLength: len('8'),
  overallLength: len('50'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
}

const LEAD = { topZ: -5, spinUpSeconds: 0, spindleControl: 'gcode' } as const

async function program(b: Built) {
  await b.generate()
  const e = expectOk(await exportPlan(b.s.d.doc, b.planId, b.services as never))
  const p = senderProgram(e)
  const scan = scanProgram(p.lines, p)
  const starts = e.operationLines.map((o) => o.fromLine)
  return { p, scan, starts, points: resumePoints(scan, { operationStarts: starts }) }
}
type Program = Awaited<ReturnType<typeof program>>

const nearOf = (x: Program, stop: number) =>
  nearStop(x.scan, x.points, stop, x.starts.filter((l) => l <= stop).at(-1))

/** The seconds lines `from` to before `to` take at their programmed feeds. */
const secondsOf = (x: Program, from: number, to: number): number =>
  x.scan.slice(from - 1, to - 1).reduce((s, l, k) => {
    if (l.motion !== 'feed') return s
    const d = Math.hypot(...l.end.map((v, a) => v! - l.start[a]!))
    return s + (d / x.scan[from + k]!.before.parser.feed) * 60
  }, 0)

/** The resumed lines move as the program's own; no feed is higher, a rapid may be fed. */
function sameMoves(x: Program, rest: readonly string[], from: number) {
  const a = x.scan[from - 1]!
  const lead = [`G90 G0 X${a.start[0]} Y${a.start[1]} Z${a.start[2]}`, `F${a.before.parser.feed}`]
  const got = scanProgram([...lead, ...rest]).slice(lead.length)
  const wrong = got.filter((l, k) => {
    const o = x.scan[from - 1 + k]!
    if (l.motion === 'none' && o.motion === 'none') return false
    const feed = (g: typeof got, i: number) => (g[i + 1] ?? g[i])!.before.parser.feed
    const end = l.end.every((v, i) => v === undefined || Math.abs(v - o.end[i]!) < 1e-6)
    return (
      !end ||
      (o.motion === 'feed' && l.motion !== 'feed') ||
      (o.motion === 'feed' && feed(got, k) > feed(x.scan as never, from - 1 + k) + 1)
    )
  })
  expect(wrong.map((l) => l.line)).toEqual([])
}

/** The grid moved with the work zero: `d` is how far the new zero lies from the old one. */
function moved(g: Grid, d: V3): Grid {
  const out = new Grid()
  const [dx, dy] = [d[0] / CELL, d[1] / CELL]
  for (let j = 0; j < NY; j++)
    for (let i = 0; i < NX; i++) {
      const [a, b] = [i + dx, j + dy]
      out.top[j * NX + i] = (a < 0 || b < 0 || a >= NX || b >= NY ? 0 : g.top[b * NX + a]!) - d[2]
    }
  return out
}

/** Every stop of `stops`: resumed near, checked against the whole run; each with one moved zero. */
function prove(x: Program, tool: ToolAt, stops: readonly number[]) {
  const left = new Map<number, Grid>()
  const whole = new Grid()
  expect(
    walk(x.p.lines, whole, tool, (l) => {
      if (stops.includes(l)) left.set(l, new Grid(whole.top))
    }),
  ).toEqual([])
  let near = 0
  let back = 0
  let eased = 0
  for (const stop of stops) {
    const at = nearOf(x, stop)
    if (at === undefined) continue
    near++
    back = Math.max(back, stop - at)
    expect(at).toBeLessThan(stop)
    expect(at).toBeGreaterThanOrEqual(x.points.filter((p) => p.line <= stop).at(-1)!.line)
    // a cut, at the lowest Z its pass had cut: on no tab, step, ramp or link
    const pass = x.points.filter((p) => p.line <= stop).at(-1)!.line
    expect(x.scan[at - 1]).toMatchObject({ role: 'cut', motion: 'feed' })
    const cuts = x.scan.slice(pass - 1, at).filter((l) => l.role === 'cut')
    expect(x.scan[at - 1]!.start[2]).toBeCloseTo(Math.min(...cuts.map((l) => l.end[2]!)), 6)
    expect(secondsOf(x, at, stop)).toBeGreaterThanOrEqual(NEAR_STOP_SECONDS)
    const r = expectOk(resumeProgram(x.p, at, LEAD, x.scan))
    // the tool of a line of the resumed program: the lead-in's is the start's
    const own: ToolAt = (l) => tool(Math.max(at, l - r.offset))
    sameMoves(x, r.program.lines.slice(r.leadIn.length), at)
    expect(r.program.lines.length - r.leadIn.length).toBe(x.p.lines.length - at + 1)
    eased += r.program.lines
      .slice(r.leadIn.length)
      .filter((l, i) => l !== x.p.lines[at - 1 + i]).length
    // the way down removes nothing
    const down = new Grid(left.get(stop)!.top)
    expect(walk(r.leadIn, down, own)).toEqual([])
    const removed = down.top.reduce((m, z, k) => Math.max(m, left.get(stop)!.top[k]! - z), 0)
    expect(removed, `stop ${stop}, from ${at}`).toBeLessThan(1e-6)
    // the rest ends in the whole run's stock
    const rest = new Grid(left.get(stop)!.top)
    expect(walk(r.program.lines, rest, own), `stop ${stop}, from ${at}`).toEqual([])
    const off = rest.top.reduce((m, z, k) => Math.max(m, Math.abs(z - whole.top[k]!)), 0)
    expect(off, `stop ${stop}, from ${at}`).toBeLessThan(1e-6)
    const d = SHIFTS[near % SHIFTS.length]!
    expect(
      walk(r.program.lines, moved(left.get(stop)!, d), own),
      `stop ${stop}, from ${at}, zero moved ${d.join(',')}`,
    ).toEqual([])
  }
  return { near, back, eased, stops: stops.length }
}

/** `n` stop lines spread over the program from `from` on. */
const spread = (from: number, to: number, n: number): number[] =>
  Array.from({ length: n }, (_, k) => Math.round(from + ((to - from) * (k + 0.5)) / n))

const DOWN: V3 = [0, 0, -1]
const SHIFTS: readonly V3[] = [DOWN, [0, 0, 1], [1, 0, -1], [0, -1, 0]]

const adaptive = async (s: Built['s'], planId: string) => {
  for (const o of opsOf(s.plan(planId)).filter((x) =>
    x.designOperationIds.some((d) => d.startsWith('pocket')),
  ))
    await s.run('plan.operation.update', {
      planId,
      planOperationId: o.id,
      passes: [{ id: `${o.id}.clear`, params: { clearing: 'adaptive' } }],
    })
}

describe('nearStop and the slowed lines on a small program (DF1222)', () => {
  // two rows of a level in inches, a link over it, and a rapid back over it
  const rows: readonly (readonly [string, MoveRole | undefined])[] = [
    ['G20 G90', undefined],
    ['T1 M6', undefined],
    ['S12000 M3', undefined],
    ['G0 X0 Y0 Z0.6', 'traverse'],
    ['G1 Z-0.1 F10', 'plunge'],
    ['X1 F36', 'cut'],
    ['X2', 'cut'],
    ['X3', 'cut'],
    ['Z-0.09 F200', 'link'],
    ['X0', 'link'],
    ['Z-0.1 F36', 'plunge'],
    ['Y0.2', 'cut'],
    ['G0 Z0.02', 'retract'],
    ['X2', 'traverse'],
    ['G1 Z-0.1 F10', 'plunge'],
    ['X3 F36', 'cut'],
  ]
  const p = {
    lines: rows.map(([l]) => l),
    sections: [],
    lineRoles: Uint8Array.from(rows.map(([, r]) => (r === undefined ? NO_ROLE : roleCode(r)))),
  }
  const scan = scanProgram(p.lines, p)
  const points = resumePoints(scan)

  it('the line lies 3 s and 10 mm back, after the first cut of the level', () => {
    // 1 in at 36 in/min: 1.7 s
    expect(nearStop(scan, points, 9)).toBe(7)
    // the cut after the plunge starts where no cut ended
    expect(nearStop(scan, points, 8)).toBeUndefined()
    // after the link: back past it, into the row before
    expect(nearStop(scan, points, 12)).toBe(7)
    // before the operation's start: none
    expect(nearStop(scan, points, 9, 8)).toBeUndefined()
  })

  it('slows links and rapids over the level, one line each, and restates the words', () => {
    const r = expectOk(resumeProgram(p, 7, LEAD))
    expect(r.leadIn.slice(-3)).toEqual([
      expect.stringMatching(/^G0 Z0\.6$/),
      expect.stringMatching(/^G1 Z-0\.1 F10$/),
      expect.stringMatching(/F36$/),
    ])
    expect(r.program.lines.slice(r.leadIn.length)).toEqual([
      'G1 X2',
      'X3',
      'Z-0.09 F200',
      'G1 X0 F36',
      'G1 Z-0.1 F36',
      'Y0.2',
      'G0 Z0.02',
      'G1 X2 F36',
      'G1 Z-0.1 F10',
      'X3 F36',
    ])
  })
})

const SLOW = { timeout: 600_000 }

describe('near where it stopped (DF1222)', () => {
  it('a clone group of adaptive pockets whose levels stay down', SLOW, async () => {
    const x = await program(
      await built(
        block(),
        async (run, partId) => {
          await run('design.pocket.add', {
            partId,
            shape: rectangle('26', '30', '34', '30'),
            depth: '8',
          })
          await run('design.clones.add', {
            partId,
            source: { operationIds: ['pocket1'] },
            rows: [{ kind: 'offset', count: 2, du: '46', dv: '0' }],
          })
        },
        adaptive,
      ),
    )
    // the user's case: in the first of the two copies, three quarters through it
    const second = x.p.lines.findIndex((l) => /^\(.*#2\)$/.test(l)) + 1
    expect(second).toBeGreaterThan(0)
    const stop = Math.round(second * 0.76)
    const got = prove(x, () => flat(3), [...spread(20, x.p.lines.length, 12), stop])
    expect(got.near).toBeGreaterThanOrEqual(10)
    // fast moves over the cut were slowed
    expect(got.eased).toBeGreaterThan(0)
    const near = nearOf(x, stop)!
    expect(secondsOf(x, near, stop)).toBeLessThan(15)
    expect(secondsOf(x, x.starts[0]!, stop)).toBeGreaterThan(20)
  })

  it('an offset pocket and its walls', SLOW, async () => {
    const x = await program(
      await built(block(), async (run, partId) => {
        await run('design.pocket.add', {
          partId,
          shape: rectangle('50', '30', '70', '40'),
          depth: '8',
        })
      }),
    )
    const got = prove(x, () => flat(3), spread(20, x.p.lines.length, 12))
    expect(got.near).toBeGreaterThanOrEqual(7)
  })

  it('a profile with tabs: never on a tab', SLOW, async () => {
    const x = await program(
      await built(block('100', '60', '8'), async (run, partId) => {
        await run('design.profile.add', {
          partId,
          shape: rectangle('50', '30', '80', '40'),
          side: 'outside',
        })
      }),
    )
    const stops = spread(20, x.p.lines.length, 14)
    const got = prove(x, () => flat(3), stops)
    expect(got.near).toBeGreaterThanOrEqual(6)
  })

  it('facing', SLOW, async () => {
    const x = await program(
      await built(block(), async (run, partId) => {
        await run('design.facing.add', { partId, on: 'stock.top', depth: '2' })
      }),
    )
    const got = prove(x, () => flat(3), spread(12, x.p.lines.length, 8))
    expect(got.near).toBeGreaterThanOrEqual(4)
  })

  it('a sloped pocket', SLOW, async () => {
    const x = await program(
      await built(block(), async (run, partId) => {
        await run('design.plane.set', { partId, hinge: 'vMin', angle: '8°' })
        await run('design.pocket.add', {
          partId,
          shape: rectangle('50', '30', '50', '34'),
          depth: '3',
          slope: 'plane1',
        })
      }),
    )
    // DF1636's last level at the low end adds lines without a near point: more stops to try
    const got = prove(x, () => flat(3), spread(20, x.p.lines.length, 18))
    expect(got.near).toBeGreaterThanOrEqual(7)
  })

  it('a chamfer with a V-bit', SLOW, async () => {
    const x = await program(
      await built(block(), async (run, partId) => {
        await run('library.tool.add', { values: libraryInput(VBIT) })
        await run('design.pocket.add', {
          partId,
          shape: rectangle('50', '30', '70', '40'),
          depth: '3',
        })
        await run('design.chamfer.add', { partId, edgeOf: 'pocket1', width: '2' })
      }),
    )
    const change = x.scan.findLast((l) => l.tool?.line === l.line)!.line
    const tool: ToolAt = (l) => (l >= change ? vee(6) : flat(3))
    const got = prove(x, tool, spread(change, x.p.lines.length, x.p.lines.length - change))
    expect(got.near).toBeGreaterThanOrEqual(2)
    // just after the tool change nothing is near: neither before it nor in the first entry
    const first = x.scan.find((l) => l.line > change && l.role === 'cut')!.line
    for (let l = change; l <= first; l++) expect(nearOf(x, l)).toBeUndefined()
    // without the roles (a file) there is no near point
    const plain = scanProgram(x.p.lines)
    for (const l of spread(20, x.p.lines.length, 20))
      expect(nearStop(plain, resumePoints(plain), l)).toBeUndefined()
  })
})
