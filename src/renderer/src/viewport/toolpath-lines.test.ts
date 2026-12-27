import { NO_CLASS_STATS } from '../../../core/toolpath/stats'
import { describe, expect, it } from 'vitest'
import type { Toolpath } from '../../../core/toolpath/model'
import { mix, toLinear, type Rgb } from './colours'
import { setupFrame } from '../../../core/toolpath/wcs'
import { DONE_DIM, FOCUS_DIM, frameMatrix, repainted, segmentColours } from './RunLayer'
import {
  advancePlayback,
  keptToolpathLines,
  keptLevels,
  LINE_OPACITY,
  lineOpacity,
  linesBounds,
  nearestSegment,
  placeBox,
  ROLE_GROUPS,
  runningEnd,
  SEGMENT,
  segmentGroup,
  segmentGroups,
  segmentRole,
  stackedLevels,
  toolpathLines,
  type ToolpathLines,
} from './toolpath-lines'

const tp = (moves: Toolpath['passes'][number]['moves']): Toolpath => ({
  planOperationId: 'op1',
  tool: 't1',
  spindleSpeed: 10000,
  passes: [{ kind: 'rough', moves }],
  stats: { cutLength: 0, rapidLength: 0, estimatedSeconds: 0, byClass: NO_CLASS_STATS },
})

const seg = (l: ReturnType<typeof toolpathLines>, i: number) =>
  Array.from(l.positions.subarray(6 * i, 6 * i + 6))

describe('toolpathLines', () => {
  it('draws moves from the previous position; the first move only places the tool', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [0, 0, 5], role: 'traverse' },
        { kind: 'line', to: [0, 0, -1], feed: 100, role: 'plunge' },
        { kind: 'line', to: [10, 0, -1], feed: 500, role: 'cut' },
      ]),
    ])
    expect(l.segments).toBe(2)
    expect(seg(l, 0)).toEqual([0, 0, 5, 0, 0, -1])
    expect(Array.from(l.kind)).toEqual([SEGMENT.plunge, SEGMENT.feed])
    expect(linesBounds(l)).toEqual({ min: [0, 0, -1], max: [10, 0, 5] })
  })

  it('tessellates arcs on their circle, in the given direction, with helical Z', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [10, 0, 0], role: 'retract' },
        { kind: 'arc', to: [-10, 0, -2], center: [0, 0], cw: false, feed: 100, role: 'cut' },
      ]),
    ])
    expect(l.segments).toBe(60) // 180° in 3° chords
    for (let i = 0; i < l.segments; i++) {
      const [x, y] = seg(l, i).slice(3)
      expect(Math.hypot(x!, y!)).toBeCloseTo(10, 4)
      expect(y!).toBeGreaterThanOrEqual(-1e-6) // counter-clockwise: through +Y
    }
    expect(seg(l, 29)[5]).toBeCloseTo(-1, 4)
  })

  it('draws a drill cycle down at feed and back up as a rapid', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [5, 5, 2], role: 'retract' },
        { kind: 'drill', at: [5, 5], top: 0, bottom: -8, cycle: 'simple', retract: 2, feed: 150 },
      ]),
    ])
    expect(l.segments).toBe(3)
    expect(seg(l, 1)).toEqual([5, 5, 2, 5, 5, -8])
    expect(Array.from(l.kind)).toEqual([SEGMENT.rapid, SEGMENT.plunge, SEGMENT.rapid])
  })
})

describe('advancePlayback', () => {
  const l = toolpathLines([
    tp([
      { kind: 'rapid', to: [0, 0, 5], role: 'retract' },
      { kind: 'line', to: [0, 0, 0], feed: 100, role: 'plunge' },
      { kind: 'line', to: [10, 0, 0], feed: 100, role: 'cut' },
      { kind: 'rapid', to: [10, 0, 5], role: 'retract' },
      { kind: 'rapid', to: [0, 0, 5], role: 'traverse' },
      { kind: 'line', to: [0, 0, 0], feed: 100, role: 'plunge' },
    ]),
  ])

  it('finds the segment the tool is on, only forward', () => {
    expect(advancePlayback(l, 0, [5, 0, 0])).toBe(1)
    // the same point is on segment 4 too: from 1 it stays at the first match
    expect(advancePlayback(l, 1, [0, 0, 5])).toBe(3)
    expect(advancePlayback(l, 3, [0, 0, 2])).toBe(4)
    // never back: an earlier position keeps the cursor
    expect(advancePlayback(l, 4, [5, 0, 0])).toBe(4)
  })

  it('keeps the cursor for a position off the path (a tool change)', () => {
    expect(advancePlayback(l, 2, [50, 50, 50])).toBe(2)
  })

  // alpha PF4: 20 000 segments, rows of 0.5 mm steps at falling depths
  const long = () => {
    const moves: Toolpath['passes'][number]['moves'][number][] = []
    for (let i = 0; i < 20_000; i++)
      moves.push({
        kind: 'line',
        to: [(i % 200) * 0.5, Math.floor(i / 200) % 50, -Math.floor(i / 10_000)],
        feed: 100,
        role: 'cut',
      })
    return toolpathLines([tp(moves)])
  }

  it('finds the first segment on a long path, wherever the search starts (PF4)', () => {
    const l = long()
    const p = l.positions
    for (const at of [0, 63, 64, 65, 4_321, 12_864, l.segments - 1]) {
      const o = 6 * at
      const mid = [0, 1, 2].map((k) => (p[o + k]! + p[o + 3 + k]!) / 2)
      for (const from of [0, at - 1, at])
        if (from >= 0) expect(advancePlayback(l, from, mid), `${at} from ${from}`).toBe(at)
    }
  })

  it('a position off a long path reads little of it, on every status (PF4)', () => {
    const l = long()
    let reads = 0
    const positions = new Proxy(l.positions, {
      get: (p, k) => {
        reads++
        return Reflect.get(p, k) as unknown
      },
    })
    const counted = { ...l, positions }
    expect(advancePlayback(counted, 5, [500, 500, 40])).toBe(5) // builds the boxes
    reads = 0
    expect(advancePlayback(counted, 5, [500, 500, 40])).toBe(5)
    expect(advancePlayback(counted, 5, [50, 25, 12])).toBe(5)
    expect(reads).toBeLessThan(1000)
  })
})

describe('segmentColours', () => {
  const palette = {
    feed: [0.2, 0.2, 0.2] as Rgb,
    rapid: [0.5, 0.5, 0.5] as Rgb,
    plunge: [0.1, 0.3, 0.6] as Rgb,
    leadLink: [0.35, 0.35, 0.35] as Rgb,
    background: [1, 1, 1] as Rgb,
  }
  it('dims done segments towards the background; rapids, plunges and feeds apart', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [0, 0, 5], role: 'retract' },
        { kind: 'rapid', to: [0, 0, 1], role: 'approach' },
        { kind: 'line', to: [0, 0, 0], feed: 100, role: 'plunge' },
        { kind: 'line', to: [1, 0, 0], feed: 100, role: 'cut' },
        { kind: 'line', to: [1, 0, -1], feed: 100, role: 'plunge' },
      ]),
    ])
    const c = segmentColours(l, 2, palette)
    const at = (i: number) => Array.from(c.subarray(8 * i, 8 * i + 3))
    const close = (a: number[], b: readonly number[]) =>
      a.forEach((v, k) => expect(v).toBeCloseTo(b[k]!, 5))
    close(at(0), toLinear(mix(palette.rapid, palette.background, DONE_DIM)))
    close(at(1), toLinear(mix(palette.plunge, palette.background, DONE_DIM)))
    close(at(2), toLinear(palette.feed))
    close(at(3), toLinear(palette.plunge))
  })

  it('DF225 U1: leads and links take their own colour, ramps the entry colour', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [0, 0, 1], role: 'approach' },
        { kind: 'line', to: [2, 0, 0], feed: 100, role: 'ramp' },
        { kind: 'line', to: [3, 0, 0], feed: 100, role: 'leadIn' },
        { kind: 'line', to: [4, 0, 0], feed: 100, role: 'link' },
      ]),
    ])
    const c = segmentColours(l, 0, palette)
    const at = (i: number) => Array.from(c.subarray(8 * i, 8 * i + 3))
    const close = (a: number[], b: readonly number[]) =>
      a.forEach((v, k) => expect(v).toBeCloseTo(b[k]!, 5))
    close(at(0), toLinear(palette.plunge))
    close(at(1), toLinear(palette.leadLink))
    close(at(2), toLinear(palette.leadLink))
  })

  it('DF226 RO2: a focused toolpath keeps its colours, the others fade', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [0, 0, 0], role: 'approach' },
        { kind: 'line', to: [1, 0, 0], feed: 100, role: 'cut' },
      ]),
      tp([
        { kind: 'rapid', to: [1, 0, 0], role: 'approach' },
        { kind: 'line', to: [2, 0, 0], feed: 100, role: 'cut' },
      ]),
    ])
    const c = segmentColours(l, 0, palette, undefined, undefined, undefined, 1)
    const at = (i: number) => Array.from(c.subarray(8 * i, 8 * i + 3))
    const close = (a: number[], b: readonly number[]) =>
      a.forEach((v, k) => expect(v).toBeCloseTo(b[k]!, 5))
    const first = l.starts[1]!
    close(at(first - 1), toLinear(mix(palette.feed, palette.background, FOCUS_DIM)))
    close(at(l.segments - 1), toLinear(palette.feed))
  })

  it('DF1501: another focus paints only the toolpaths it changes, as a whole paint would', () => {
    const cut = (x: number) =>
      tp([
        { kind: 'rapid', to: [x, 0, 0], role: 'approach' },
        { kind: 'line', to: [x + 1, 0, 0], feed: 100, role: 'cut' },
        { kind: 'line', to: [x + 1, 0, -1], feed: 100, role: 'plunge' },
      ])
    const l = toolpathLines([cut(0), cut(2), cut(4), cut(6)])
    const all = palette as unknown as Parameters<typeof repainted>[2]['palette']
    const looks: Parameters<typeof repainted>[2][] = [
      { done: 0, palette: all, outdated: undefined, focused: undefined },
      { done: 0, palette: all, outdated: undefined, focused: 1 },
      { done: 0, palette: all, outdated: undefined, focused: 3 },
      { done: 0, palette: all, outdated: [true, false, false, true], focused: [0, 3] },
      { done: 0, palette: all, outdated: [false, false, false, true], focused: 3 },
      { done: 3, palette: all, outdated: [false, false, false, true], focused: 3 },
      { done: 5, palette: all, outdated: undefined, focused: undefined },
    ]
    const whole = (by: (typeof looks)[number]) =>
      segmentColours(l, by.done, palette, undefined, by.outdated, undefined, by.focused)
    for (const was of looks)
      for (const now of looks) {
        const only = repainted(l, was, now)
        const out = whole(was)
        segmentColours(l, now.done, palette, out, now.outdated, undefined, now.focused, only)
        expect(out).toEqual(whole(now))
      }
    expect(repainted(l, looks[1], looks[2]!)).toEqual(new Set([1, 3]))
    expect(repainted(l, looks[2], { ...looks[2]! })).toEqual(new Set())
    expect(repainted(l, looks[4], looks[5]!)).toBeUndefined()
  })
})

describe('line opacity (DF1201)', () => {
  /** A 20 × 10 ring at each Z. */
  const rings = (zs: readonly number[]) =>
    tp(
      zs.flatMap((z) => [
        { kind: 'rapid', to: [0, 0, 5], role: 'approach' } as const,
        { kind: 'line', to: [0, 0, z], feed: 100, role: 'plunge' } as const,
        { kind: 'line', to: [20, 0, z], feed: 100, role: 'cut' } as const,
        { kind: 'line', to: [20, 10, z], feed: 100, role: 'cut' } as const,
        { kind: 'line', to: [0, 10, z], feed: 100, role: 'cut' } as const,
        { kind: 'line', to: [0, 0, z], feed: 100, role: 'cut' } as const,
      ]),
    )
  const down = (n: number) => Array.from({ length: n }, (_, i) => -1 - i)

  it('counts levels over each other, not the rows of a slope or a drilling', () => {
    const rows = tp(
      Array.from({ length: 40 }, (_, i) => i).flatMap((i) => [
        { kind: 'line', to: [0, i, -0.2 * i], feed: 100, role: 'link' } as const,
        { kind: 'line', to: [50, i, -0.2 * i], feed: 100, role: 'cut' } as const,
        { kind: 'line', to: [0, i, -0.2 * i], feed: 100, role: 'cut' } as const,
      ]),
    )
    const drill = tp([
      { kind: 'drill', at: [5, 5], retract: 2, bottom: -8, feed: 100 } as never,
      { kind: 'drill', at: [15, 5], retract: 2, bottom: -8, feed: 100 } as never,
    ])
    const [one, six, slope, holes] = stackedLevels(
      toolpathLines([rings([-1]), rings(down(6)), rows, drill]),
    )
    expect(one).toBe(1)
    expect(six).toBeCloseTo(6, 5)
    expect(slope).toBe(1)
    expect(holes).toBe(1)
  })

  it('falls with the levels down to the least', () => {
    const { any, focused } = LINE_OPACITY
    expect(lineOpacity(1)).toBe(any.one)
    expect(lineOpacity(3)).toBeCloseTo(any.one - 2 * any.perLevel, 6)
    expect(lineOpacity(100)).toBe(any.least)
    expect(lineOpacity(1, 'focused')).toBe(1)
    expect(lineOpacity(100, 'focused')).toBe(focused.least)
    // the focused toolpath is always the clearer one
    for (let n = 1; n < 30; n++) expect(lineOpacity(n, 'focused')).toBeGreaterThan(lineOpacity(n))
    const l = toolpathLines([rings([-1]), rings(down(3))])
    expect(keptLevels(l)).toBe(keptLevels(l))
  })

  it('the focused toolpath is clearer, the level being cut opaque', () => {
    const palette = {
      feed: [0.2, 0.2, 0.2] as Rgb,
      rapid: [0.5, 0.5, 0.5] as Rgb,
      plunge: [0.1, 0.3, 0.6] as Rgb,
      leadLink: [0.35, 0.35, 0.35] as Rgb,
      background: [1, 1, 1] as Rgb,
    }
    const l = toolpathLines([rings(down(3)), rings([-1])])
    const alpha = (c: Float32Array) => Array.from({ length: l.segments }, (_, i) => c[8 * i + 3]!)
    const second = l.starts[1]!
    const still = alpha(segmentColours(l, 0, palette))
    expect(still.slice(0, second).every((a) => Math.abs(a - lineOpacity(3)) < 1e-6)).toBe(true)
    expect(still.slice(second).every((a) => a === LINE_OPACITY.any.one)).toBe(true)
    const focused = alpha(segmentColours(l, 0, palette, undefined, undefined, undefined, 0))
    expect(focused[0]).toBeCloseTo(lineOpacity(3, 'focused'), 6)
    expect(focused.slice(second).every((a) => a === LINE_OPACITY.any.one)).toBe(true)

    // on the second level's plunge: it and the ring it goes to
    const done = 7
    expect(runningEnd(l, done)).toBe(11)
    const run = alpha(segmentColours(l, done, palette))
    expect(run.map((a) => a === 1)).toEqual(run.map((_, i) => i >= 7 && i < 11))
    expect(runningEnd(l, 0)).toBe(0)
    expect(runningEnd(l, l.segments)).toBe(l.segments)
  })
})

describe('role groups (DF225 U1)', () => {
  it('each segment keeps its move role; the groups follow MQ9', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [0, 0, 5], role: 'traverse' },
        { kind: 'rapid', to: [0, 0, 1], role: 'approach' },
        { kind: 'line', to: [0, 0, -1], feed: 100, role: 'plunge' },
        { kind: 'line', to: [1, 0, -1.5], feed: 100, role: 'ramp' },
        { kind: 'line', to: [2, 0, -1.5], feed: 100, role: 'leadIn' },
        { kind: 'arc', to: [4, 0, -1.5], center: [3, 0], cw: true, feed: 100, role: 'cut' },
        { kind: 'line', to: [5, 0, -1.5], feed: 100, role: 'leadOut' },
        { kind: 'line', to: [5, 1, -1.5], feed: 100, role: 'link' },
        { kind: 'line', to: [5, 1, 5], feed: 100, role: 'retract' },
      ]),
    ])
    const roles = Array.from({ length: l.segments }, (_, i) => segmentRole(l, i))
    const groups = Array.from({ length: l.segments }, (_, i) => segmentGroup(l, i))
    // the arc's chords all keep `cut`
    const arc = roles.indexOf('cut')
    expect(roles.lastIndexOf('cut') - arc).toBe(59)
    expect(roles.filter((r) => r !== 'cut')).toEqual([
      'approach',
      'plunge',
      'ramp',
      'leadIn',
      'leadOut',
      'link',
      'retract',
    ])
    expect(groups.filter((_, i) => roles[i] !== 'cut')).toEqual([
      'nonCutting',
      'entry',
      'entry',
      'leadLink',
      'leadLink',
      'leadLink',
      'nonCutting',
    ])
    expect(groups[arc]).toBe('cut')
    expect(Array.from(segmentGroups(l)).map((g) => ROLE_GROUPS[g])).toEqual(groups)
  })

  it('a drill cycle is drill throughout: its feed cuts, its rapids are non-cutting', () => {
    const l = toolpathLines([
      tp([
        { kind: 'rapid', to: [5, 5, 2], role: 'retract' },
        { kind: 'drill', at: [5, 5], top: 0, bottom: -8, cycle: 'simple', retract: 2, feed: 150 },
      ]),
    ])
    expect([0, 1, 2].map((i) => segmentRole(l, i))).toEqual(['drill', 'drill', 'drill'])
    expect([0, 1, 2].map((i) => segmentGroup(l, i))).toEqual(['nonCutting', 'cut', 'nonCutting'])
  })

  it('without roles (an external file) the group follows the kind', () => {
    const l: ToolpathLines = {
      positions: new Float32Array(18),
      kind: Uint8Array.from([SEGMENT.rapid, SEGMENT.plunge, SEGMENT.feed]),
      segments: 3,
      starts: new Uint32Array([0]),
    }
    expect([0, 1, 2].map((i) => segmentRole(l, i))).toEqual([undefined, undefined, undefined])
    expect([0, 1, 2].map((i) => segmentGroup(l, i))).toEqual(['nonCutting', 'entry', 'cut'])
  })
})

describe('nearestSegment (DF225 U1 hover)', () => {
  // two horizontal segments at y = 0 and y = 20 (mm); an identity "camera" maps x, y ∈ [−1, 1]
  // to the screen, so the scale below maps mm to the 200 px screen
  const l: ToolpathLines = {
    positions: Float32Array.from([-50, 0, 0, 50, 0, 0, -50, 20, 0, 50, 20, 0]),
    kind: Uint8Array.from([SEGMENT.feed, SEGMENT.rapid]),
    segments: 2,
    starts: new Uint32Array([0]),
  }
  const groups = segmentGroups(l)
  // column-major scale by 1/100 (mm → NDC): 100 mm = the whole 200 px screen
  const mvp = [0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const size = { width: 200, height: 200 }
  const all = () => true

  it('finds the segment within the radius, none beyond it', () => {
    // NDC y = 0 is the screen middle (100 px); y = 20 mm is 20 px above it
    expect(nearestSegment(l, groups, mvp, size, 120, 103, 6, all)).toBe(0)
    expect(nearestSegment(l, groups, mvp, size, 120, 82, 6, all)).toBe(1)
    expect(nearestSegment(l, groups, mvp, size, 120, 90, 6, all)).toBeUndefined()
  })

  it('skips groups the legend hides', () => {
    const cutOnly = (g: number) => ROLE_GROUPS[g] === 'cut'
    expect(nearestSegment(l, groups, mvp, size, 120, 82, 6, cutOnly)).toBeUndefined()
    expect(nearestSegment(l, groups, mvp, size, 120, 101, 6, cutOnly)).toBe(0)
  })
})

describe('setup frame (E2)', () => {
  const stock = { length: 100, width: 60, thickness: 20 }
  const box = { min: [0, 0, -20], max: [100, 60, 0] } as const

  it('placeBox: no frame keeps the box; the bottom setup lands on the stock', () => {
    expect(placeBox(box, undefined)).toBe(box)
    // the bottom setup's WCS: the stock seen from below lies on the stock again
    const placed = placeBox(box, setupFrame('-z', 0, stock))!
    expect(placed.min.map((c) => Math.round(c))).toEqual([0, 0, -20])
    expect(placed.max.map((c) => Math.round(c))).toEqual([100, 60, 0])
  })

  it('frameMatrix maps WCS points like the placement', () => {
    const frame = setupFrame('+x', 90, stock)
    const m = frameMatrix(frame).elements
    const at = (p: readonly number[]) =>
      [0, 1, 2].map((i) => m[i]! * p[0]! + m[4 + i]! * p[1]! + m[8 + i]! * p[2]! + m[12 + i]!)
    // the work zero is the frame origin; WCS X runs along u
    expect(at([0, 0, 0])).toEqual([...frame.origin])
    expect(at([1, 0, 0]).map((c, i) => c - frame.origin[i]!)).toEqual([...frame.u])
  })
})

describe('keptToolpathLines (hardening DF1212)', () => {
  it('makes the lines again only for other toolpaths', () => {
    const a = tp([{ kind: 'rapid', to: [0, 0, 5], role: 'traverse' }])
    const b = tp([{ kind: 'rapid', to: [1, 0, 5], role: 'traverse' }])
    const linesOf = keptToolpathLines()
    const first = linesOf([a, b])
    expect(linesOf([a, b])).toBe(first)
    expect(linesOf([a])).not.toBe(first)
    expect(linesOf([b, a])).toEqual(toolpathLines([b, a]))
  })
})
