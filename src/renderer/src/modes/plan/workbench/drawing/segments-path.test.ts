import { describe, expect, it } from 'vitest'
import type { Toolpath, Vec3 } from '../../../../../../core/toolpath/model'
import {
  cutLevels,
  movesOfPass,
  passMoves,
  planBox,
  type DrawSegment,
  type DrawingView,
} from './drawing-model'
import { timesUnit } from '../../../../../../shared/testing/speed'
import { segmentsPath } from './segments-path'

const seg = (a: Vec3, b: Vec3, group: DrawSegment['group'] = 'cut'): DrawSegment => ({
  a,
  b,
  role: 'cut',
  group,
  rapid: false,
})
const all = () => true

/** The lines of a path, each either way round, in tenths of a px. */
function lines(d: string): Set<string> {
  const out = new Set<string>()
  let at = ''
  for (const [, cmd, p] of d.matchAll(/([ML])([^ML]+)/g)) {
    if (cmd === 'L') out.add([at, p!].sort().join(' – '))
    at = p!
  }
  return out
}

/** The path as it was written before: each segment, at a tenth of a px. */
function plain(segments: readonly DrawSegment[], view: DrawingView, sx: number, sy: number) {
  const n = (v: number) => (Math.round(v * 10) / 10).toString()
  const p = (v: Vec3) => `${n(v[0] * sx)} ${n(-v[view === 'plan' ? 1 : 2] * sy)}`
  return segments.map((s) => `M${p(s.a)}L${p(s.b)}`).join('')
}

describe('segmentsPath', () => {
  it('writes a line three times at most, whatever its level and way round', () => {
    const square = (z: number): DrawSegment[] => {
      const p: Vec3[] = [
        [0, 0, z],
        [10, 0, z],
        [10, 10, z],
        [0, 10, z],
      ]
      return p.map((a, i) => seg(a, p[(i + 1) % 4]!))
    }
    const back = (z: number) => square(z).map((s) => seg(s.b, s.a))
    const levels = [square(-1), square(-2), back(-3), square(-4), back(-5)].flat()
    const scale = { x: 2, y: 2 }
    const plan = segmentsPath(levels, all, 'plan', scale)
    expect(plan.startsWith('M0 0L20 0L20 -20L0 -20L0 0L20 0')).toBe(true)
    expect([...plan.matchAll(/L/g)]).toHaveLength(3 * 4)
    // from the side the levels are lines of their own
    expect(lines(segmentsPath(levels, all, 'section', scale)).size).toBe(5 * 3)
    // a dashed line runs on: every one
    const dashed = segmentsPath(levels, all, 'plan', scale, true)
    expect([...dashed.matchAll(/L/g)]).toHaveLength(5 * 4)
    // a plunge is a point of the plan view: the round tool's place
    expect(segmentsPath([seg([5, 5, 0], [5, 5, -3])], all, 'plan', scale)).toBe('M10 -10L10 -10')
  })

  it('draws the same lines as all segments do (random paths, any scale)', () => {
    let r = 7
    const random = () => (r = (r * 16807) % 2147483647) / 2147483647
    for (const [sx, sy] of [
      [0.3, 0.3],
      [1.7, 4],
      [120, 900],
    ] as const) {
      const segments: DrawSegment[] = []
      let at: Vec3 = [0, 0, 0]
      for (let i = 0; i < 6000; i++) {
        // short steps on a grid, so many lines meet again; now and then a jump
        const far = random() < 0.05
        const step = (k: number) =>
          far ? Math.round(random() * 40) : k + Math.round(random() * 2) - 1
        const to: Vec3 = [step(at[0]), step(at[1]), step(at[2])]
        if (!far) segments.push(seg(at, to))
        at = to
      }
      for (const view of ['plan', 'section'] as const) {
        const d = segmentsPath(segments, all, view, { x: sx, y: sy })
        expect(lines(d)).toEqual(lines(plain(segments, view, sx, sy)))
        const times = new Map<string, number>()
        for (const s of segments) {
          const [line] = lines(plain([s], view, sx, sy))
          times.set(line!, (times.get(line!) ?? 0) + 1)
        }
        const strokes = [...times.values()].reduce((n, t) => n + Math.min(3, t), 0)
        expect([...d.matchAll(/L/g)]).toHaveLength(strokes)
      }
    }
  })
})

// docs/conventions/testing.md#quick-speed-tests
it('160 000 chords of 40 helices make a short text, fast', { timeout: 120_000 }, async () => {
  const at = (hole: number, i: number): Vec3 => {
    const a = (i * 2 * Math.PI) / 45
    return [20 * hole + 2 * Math.cos(a), 3 * Math.sin(a), -i / 400]
  }
  const segments = Array.from({ length: 160_000 }, (_, i) =>
    seg(at(i % 40, Math.floor(i / 40)), at(i % 40, Math.floor(i / 40) + 1), 'entry'),
  )
  const path = () => segmentsPath(segments, all, 'plan', { x: 2, y: 2 })
  expect([...path().matchAll(/L/g)].length).toBeLessThanOrEqual(3 * 40 * 45)
  const units = await timesUnit(path, 3)
  console.log(`speed: drawing path ${units.toFixed(2)}`)
  expect(units).toBeLessThan(10) // 2.8
})

describe('the moves of a toolpath', () => {
  const toolpath = (n: number): Toolpath =>
    ({
      passes: [
        {
          passId: 'clear',
          moves: Array.from({ length: n + 1 }, (_, i) => ({
            kind: 'line',
            role: 'cut',
            to: [i, 0, -1],
          })),
        },
      ],
    }) as unknown as Toolpath

  it('are made once per toolpath and pass, and what is read of them too', () => {
    const tp = toolpath(3)
    const moves = movesOfPass(tp, 'clear')
    expect(movesOfPass(tp, 'clear')).toBe(moves)
    expect(moves).toEqual(passMoves(tp, () => true))
    expect(movesOfPass(tp, 'walls').segments).toHaveLength(0)
    expect(planBox(moves)).toBe(planBox(moves))
    expect(cutLevels(moves)).toBe(cutLevels(moves))
    // the same moves in another toolpath are another toolpath's
    expect(movesOfPass(toolpath(3), 'clear')).not.toBe(moves)
  })

  it('are kept for the toolpaths drawn last only', () => {
    const [a, b, c] = [toolpath(400_000), toolpath(400_000), toolpath(400_000)]
    const first = movesOfPass(a, undefined)
    const second = movesOfPass(b, undefined)
    movesOfPass(c, undefined)
    expect(movesOfPass(b, undefined)).toBe(second)
    expect(movesOfPass(a, undefined)).not.toBe(first)
  })
})
