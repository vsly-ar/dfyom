import { describe, expect, it } from 'vitest'
import type { DrillMove, Move, Pass } from './model'
import { expandDrill, toolpathStats } from './stats'

const drill = (over: Partial<DrillMove>): DrillMove => ({
  kind: 'drill',
  at: [5, 5],
  top: 0,
  bottom: -10,
  cycle: 'simple',
  retract: 2,
  feed: 100,
  ...over,
})

const zs = (d: DrillMove) => expandDrill(d).map((m) => `${m.kind[0]}${m.to[2]}`)

describe('expandDrill (grbl.md drill expansion)', () => {
  it('simple: feed to the bottom, rapid out', () => {
    expect(zs(drill({}))).toEqual(['l-10', 'r2'])
  })

  it('peck: full retract, rapid back to 0.5 above the last depth', () => {
    expect(zs(drill({ cycle: 'peck', peck: 4 }))).toEqual([
      'l-4',
      'r2',
      'r-3.5',
      'l-8',
      'r2',
      'r-7.5',
      'l-10',
      'r2',
    ])
  })

  it('chipBreak: backs off by `back` only', () => {
    expect(zs(drill({ cycle: 'chipBreak', peck: 5, back: 0.5 }))).toEqual([
      'l-5',
      'r-4.5',
      'l-10',
      'r2',
    ])
  })
})

describe('toolpathStats', () => {
  it('sums feed and rapid lengths and times them (first move not counted)', () => {
    const passes: Pass[] = [
      {
        kind: 'rough',
        moves: [
          { kind: 'rapid', to: [0, 0, 10], role: 'traverse' },
          { kind: 'rapid', to: [0, 0, 2], role: 'approach' },
          { kind: 'line', to: [0, 0, -1], feed: 60, role: 'plunge' },
          { kind: 'arc', to: [20, 0, -1], center: [10, 0], cw: true, feed: 600, role: 'cut' },
          { kind: 'rapid', to: [20, 0, 10], role: 'retract' },
        ],
      },
    ]
    const s = toolpathStats(passes, [6000, 6000, 600])
    expect(s.cutLength).toBeCloseTo(3 + 10 * Math.PI, 9)
    expect(s.rapidLength).toBeCloseTo(8 + 11, 9)
    // 3 mm at 60 + 31.4 mm at 600 + 19 mm of Z rapids at 600 mm/min
    expect(s.estimatedSeconds).toBeCloseTo(3 + Math.PI + 1.9, 9)
    expect(toolpathStats(passes).estimatedSeconds).toBeCloseTo(3 + Math.PI, 9)
    // DF225 U2: per role class, adding up to the totals
    expect(s.byClass.cutting.length).toBeCloseTo(10 * Math.PI, 9)
    expect(s.byClass.cutting.seconds).toBeCloseTo(Math.PI, 9)
    expect(s.byClass.entry).toEqual({ length: 3, seconds: 3 })
    expect(s.byClass.nonCutting.length).toBeCloseTo(19, 9)
    expect(s.byClass.nonCutting.seconds).toBeCloseTo(1.9, 9)
    const sum = (k: 'length' | 'seconds') =>
      s.byClass.cutting[k] + s.byClass.entry[k] + s.byClass.nonCutting[k]
    expect(sum('length')).toBeCloseTo(s.cutLength + s.rapidLength, 9)
    expect(sum('seconds')).toBeCloseTo(s.estimatedSeconds, 9)
    // without rates the rapids are untimed, in their class too
    expect(toolpathStats(passes).byClass.nonCutting.seconds).toBe(0)
  })

  it('a dwell adds its seconds as an entry, no length (DF1359)', () => {
    const moves = (seconds: number): Move[] => [
      { kind: 'rapid', to: [0, 0, 1], role: 'approach' },
      { kind: 'line', to: [0, 0, -1], feed: 60, role: 'plunge' },
      ...(seconds > 0 ? [{ kind: 'dwell', to: [0, 0, -1], seconds, role: 'plunge' } as const] : []),
      { kind: 'line', to: [10, 0, -1], feed: 600, role: 'cut' },
    ]
    const [a, b] = [0, 2.5].map((s) => toolpathStats([{ kind: 'rough', moves: moves(s) }]))
    expect(b!.estimatedSeconds - a!.estimatedSeconds).toBeCloseTo(2.5, 3)
    expect(b!.cutLength).toBe(a!.cutLength)
  })

  it('counts a helix by its 3D length and a drill cycle as expanded', () => {
    const s = toolpathStats([
      {
        kind: 'rough',
        moves: [
          { kind: 'rapid', to: [5, 0, 0], role: 'approach' },
          { kind: 'arc', to: [-5, 0, -2], center: [0, 0], cw: false, feed: 100, role: 'cut' },
          { kind: 'rapid', to: [5, 5, 2], role: 'retract' },
          drill({}),
        ],
      },
    ])
    expect(s.cutLength).toBeCloseTo(Math.hypot(5 * Math.PI, 2) + 12, 9)
    // DF225 U2: a drill cycle's rapids are `drill`, so cutting (ROLE_CLASS)
    expect(s.byClass.cutting.length).toBeCloseTo(Math.hypot(5 * Math.PI, 2) + 12 + 12, 9)
    expect(s.byClass.nonCutting.length).toBeCloseTo(Math.hypot(10, 5, 4), 9)
  })
})
