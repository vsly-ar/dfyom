// @module-tag heavy
/**
 * DF699: closed profiles stay down between their roughing levels. Both generators are checked
 * against independent oracles: the same profile cut level by level (one toolpath per level, each
 * entered from the retract plane) leaves the same stock; links between levels remove nothing; no
 * feed move meets more than a stepdown; no rapid comes near material. And the cases that keep the
 * lift: tabs at the level, rest levels, levels after adaptive clearing.
 * Doc: docs/modes/cleared-moves.md#profile-levels-stay-down-df699
 */
import { describe, expect, it } from 'vitest'
import type { Loop } from '../geometry/2d/model'
import { circle, dumbbell } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Toolpath, ToolpathTool } from './model'
import { generateProfile } from './profile'
import { SLOT_CLEARANCE } from './region-pocket'
import { generateRegionProfile, type RegionProfileInput } from './region-profile'
import { cutting, endMill, HEIGHTS, profileInput, RATES } from './testing/fixtures'
import { Heightmap, samples, steps } from './testing/oracles'
import { deepCuts, heightDifference, placeLoops, rapidClearance } from './testing/region-coverage'
import { bracket, random, randomRegion } from './testing/region-fixtures'
import { cuttingLevels, violations } from './testing/rules'

const port = nodeRegion2d()
const CELL = 0.1
const MARGIN = 25

interface Case {
  readonly chain: Loop
  readonly side?: 'outside' | 'inside' | 'on'
  readonly d?: number
  readonly slotWidth?: number
  readonly depth?: number
  readonly stepdown?: number
  readonly entry?: 'ramp' | 'plunge'
  readonly allowance?: number
  readonly tabs?: RegionProfileInput['operation']['tabs']
  readonly direction?: 'climb' | 'conventional'
}

/** A through profile of a stock as thick as it is deep, moved into the positive quadrant. */
function regionCase(o: Case): { inp: RegionProfileInput; size: { length: number; width: number } } {
  const placed = placeLoops([o.chain], MARGIN)
  const tool = endMill(o.d ?? 6)
  const depth = o.depth ?? 6
  return {
    size: placed.size,
    inp: {
      planOperationId: 'op-profile',
      tool,
      cutting: cutting(tool, { stepdown: o.stepdown ?? 2 }),
      heights: HEIGHTS,
      stock: { ...placed.size, thickness: depth },
      operation: {
        chain: placed.loops[0]!,
        closed: true,
        side: o.side ?? 'outside',
        slotWidth: o.slotWidth ?? tool.diameter,
        onZ: 0,
        depth,
        through: true,
        tabs: o.tabs ?? { positions: [], width: 6, thickness: 2 },
      },
      strategy: {
        entry: o.entry ?? 'ramp',
        rampAngle: 3,
        breakthrough: 0.5,
        finishAllowance: o.allowance ?? 0,
        direction: o.direction ?? 'climb',
        leadRadius: 3,
      },
      maxFeedRate: RATES,
    },
  }
}

const rough = (tp: Toolpath): Toolpath => ({
  ...tp,
  passes: tp.passes.filter((p) => p.kind === 'rough'),
})

/** The roughing levels each as their own toolpath, entered from the retract plane. */
const levelByLevel = (inp: RegionProfileInput, levels: readonly number[]): Toolpath[] =>
  levels.map((z, i) =>
    rough(
      generateRegionProfile(
        {
          ...inp,
          stock: { ...inp.stock, thickness: 100 },
          operation: { ...inp.operation, through: false, depth: -z },
          ...(i === 0 ? {} : { material: { top: levels[i - 1]! } }),
        },
        port,
      ).unwrap(),
    ),
  )

/** The roughing levels; the passes over the tabs at their top are none. */
const roughLevels = (tp: Toolpath, tabTop?: number): number[] =>
  cuttingLevels(tp, 'rough').filter((z) => tabTop === undefined || Math.abs(z - tabTop) > 1e-9)

/** How the levels below the first are entered: in place, over a link, low, from the retract plane. */
function entries(tp: Toolpath, tabTop?: number) {
  const out = { place: 0, link: 0, low: 0, above: 0 }
  const all = steps(rough(tp))
  const levels = roughLevels(tp, tabTop)
  let level = 0
  all.forEach((s, i) => {
    if (s.move.kind === 'rapid' || s.move.to[2] >= s.from[2] - 1e-9) return
    const first = s.move.role === 'ramp' || s.move.role === 'plunge' || s.move.role === 'approach'
    if (!first || s.move.to[2] >= (levels[level] ?? -Infinity) - 1e-9) return
    // the first descent below the level above
    level++
    const before = all[i - 1]!.move
    if (before.role === 'link') out.link++
    else if (before.kind !== 'rapid' && before.role === 'cut') out.place++
    else {
      const down = all.slice(0, i).findLast((x) => x.move.kind === 'rapid')!
      if (down.move.role === 'approach' && down.move.to[2] < 2 - 1e-9) out.low++
      else out.above++
    }
  })
  return out
}

/** Every oracle of the doc on one toolpath; returns the failures. */
function failures(
  tp: Toolpath,
  tool: ToolpathTool,
  size: { length: number; width: number },
  o: {
    readonly stepdown: number
    readonly rampAngle: number
    readonly bottom: number
    readonly plungeRate: number
    readonly feedRate: number
    readonly reference: readonly Toolpath[]
  },
): string[] {
  const r = rough(tp)
  const out = violations(tp, {
    feedRate: o.feedRate,
    plungeRate: o.plungeRate,
    rampAngle: o.rampAngle,
    retractZ: HEIGHTS.retractHeight,
    lowRapids: true,
    clearanceZ: HEIGHTS.clearanceHeight,
    targetZ: o.bottom,
    contains: () => true,
  })
  out.push(
    ...rapidClearance(
      r,
      tool,
      size,
      {
        retractZ: HEIGHTS.retractHeight,
        vertical: SLOT_CLEARANCE,
        horizontal: HEIGHTS.retractHeight,
        radial: 0,
      },
      { cell: CELL },
    ),
    ...deepCuts(r, tool, size, { stepdown: o.stepdown, finishRadial: 0 }, { cell: CELL }),
  )
  // links between two levels remove nothing
  const hm = new Heightmap(size.length, size.width, CELL)
  const slim = { ...tool, diameter: tool.diameter - 0.04 }
  const all = steps(r)
  all.forEach((s, i) => {
    if (s.move.kind === 'rapid') return
    const pts = samples(s, CELL)
    const next = all[i + 1]?.move.role
    if (s.move.role === 'link' && (next === 'ramp' || next === 'plunge'))
      for (const p of pts)
        if (hm.probe(slim, p) > 1e-6) {
          out.push(`a link between levels cuts at ${p.map((n) => n.toFixed(2))}`)
          break
        }
    for (const p of pts) hm.stamp(tool, p)
  })
  const area = heightDifference(
    size,
    [{ tool, tp: r }],
    o.reference.map((x) => ({ tool, tp: x })),
  )
  if (area > 0.5) out.push(`the stock differs over ${area.toFixed(2)} mm²`)
  return out
}

function checkRegion(o: Case) {
  const { inp, size } = regionCase(o)
  const tp = generateRegionProfile(inp, port).unwrap()
  expect(
    failures(tp, inp.tool, size, {
      stepdown: inp.cutting.stepdown,
      rampAngle: 3,
      bottom: -inp.operation.depth - 0.5,
      plungeRate: inp.cutting.plungeRate,
      feedRate: inp.cutting.feedRate,
      reference: levelByLevel(inp, cuttingLevels(tp, 'rough')),
    }),
  ).toEqual([])
  return tp
}

describe('region profiles stay down between levels (DF699)', () => {
  it.each(['ramp', 'plunge'] as const)(
    'one ring, %s: each level starts where the last ended',
    (entry) => {
      for (const side of ['outside', 'inside', 'on'] as const) {
        const tp = checkRegion({ chain: bracket(), side, entry })
        // 4 levels of 1.625 mm
        expect(entries(tp)).toEqual({ place: 3, link: 0, low: 0, above: 0 })
        // the only lift is the last one (to the retract plane, then to the clearance height)
        expect(steps(rough(tp)).filter((s) => s.move.role === 'retract').length).toBe(2)
      }
    },
  )

  it('several rings: a link at the level above, inside what it cleared', () => {
    for (const side of ['outside', 'inside'] as const)
      for (const entry of ['ramp', 'plunge'] as const)
        // the fourth level is cut after the walls (DF1213, walls-before-through.test.ts)
        expect(
          entries(checkRegion({ chain: bracket(), side, entry, slotWidth: 14, allowance: 0.2 })),
        ).toEqual({ place: 0, link: 2, low: 0, above: 0 })
  })

  it('rings in two pieces: no straight way back, so a low entry in the ring cut above', () => {
    const tp = checkRegion({ chain: dumbbell(5), side: 'inside', slotWidth: 14 })
    expect(entries(tp).low).toBeGreaterThan(0)
    // the part under the stock may be loose: no low entry below it
    const { inp } = regionCase({ chain: dumbbell(5), side: 'inside', slotWidth: 14, depth: 4 })
    const deep = generateRegionProfile(
      { ...inp, strategy: { ...inp.strategy, breakthrough: 4 } },
      port,
    ).unwrap()
    for (const s of steps(rough(deep)))
      if (s.move.kind === 'rapid') expect(s.move.to[2]).toBeGreaterThan(-4)
  })

  it('an opening hardly wider than the tool is bored: the lift stays, as a peck', () => {
    // a ring of radius 0.5 mm, shorter than the tool is wide; one of 3 mm is a lap
    const bored = entries(checkRegion({ chain: circle(0, 0, 3.5), side: 'inside' }))
    expect(bored).toMatchObject({ place: 0, link: 0 })
    expect(bored.low + bored.above).toBe(3)
    expect(entries(checkRegion({ chain: circle(0, 0, 6), side: 'inside' })).place).toBe(3)
  })

  it('tabs: only the levels above them stay down', () => {
    const { inp } = regionCase({
      chain: bracket(),
      tabs: { positions: [30, 90], width: 6, thickness: 2 },
    })
    const tp = generateRegionProfile(inp, port).unwrap()
    const levels = roughLevels(tp, -4)
    const under = levels.filter((z) => z < -4 - 1e-9).length
    expect(under).toBeGreaterThan(0)
    expect(entries(tp, -4)).toEqual({
      place: levels.length - 1 - under,
      link: 0,
      low: 0,
      above: under,
    })
  })

  it('12 random profiles of the region corpus keep every oracle', { timeout: 120_000 }, () => {
    const seen = { place: 0, link: 0, low: 0, above: 0 }
    let checked = 0
    for (let seed = 0; seed < 12; seed++) {
      const rnd = random(seed * 104729 + 3)
      const d = rnd() < 0.5 ? 4 : 6
      const o: Case = {
        chain: randomRegion(seed).loops[0]!,
        side: (['outside', 'inside', 'on'] as const)[Math.floor(rnd() * 3)]!,
        d,
        slotWidth: d * (rnd() < 0.4 ? 1 : 1.4 + 1.2 * rnd()),
        stepdown: 1.5 + rnd(),
        entry: rnd() < 0.5 ? 'ramp' : 'plunge',
        allowance: rnd() < 0.5 ? 0 : 0.2,
        direction: rnd() < 0.5 ? 'climb' : 'conventional',
      }
      // the tool may not fit into the opening
      if (generateRegionProfile(regionCase(o).inp, port).isErr()) continue
      checked++
      const e = entries(checkRegion(o))
      for (const k of ['place', 'link', 'low', 'above'] as const) seen[k] += e[k]
    }
    expect(checked).toBeGreaterThan(7)
    expect(seen.place).toBeGreaterThan(0)
    expect(seen.link).toBeGreaterThan(0)
    // without tabs no level is entered from the retract plane but those under the stock
    expect(seen.above).toBeLessThanOrEqual(seen.low)
  })
})

describe('analytic profiles stay down between levels (DF699)', () => {
  const tool = endMill(6)
  const size = { length: 90, width: 80 }
  const make = (
    side: 'outside' | 'inside',
    slotWidth: number,
    over: {
      entry?: 'ramp' | 'plunge'
      tabs?: number
      circle?: boolean
      radius?: number
      T?: number
      top?: number
      lift?: number
    } = {},
  ) => {
    const T = over.T ?? 6
    const base = profileInput(
      { ...size, thickness: T },
      {
        kind: 'profile',
        id: 'profile1',
        shape: {
          center: [45, 40],
          contour:
            over.circle === true
              ? { kind: 'circle', radius: over.radius ?? 20 }
              : { kind: 'rectangle', length: 40, width: 30, cornerRadius: 5 },
        },
        side,
        slotWidth,
        tabs: {
          count: over.tabs ?? 0,
          width: 5,
          thickness: 2,
          ...(over.lift === undefined ? {} : { lift: over.lift }),
        },
      } as never,
      tool,
    )
    return {
      ...base,
      cutting: { ...base.cutting, stepdown: 2 },
      strategy: { ...base.strategy, entry: over.entry ?? ('ramp' as const), finishAllowance: 0.2 },
      ...(over.top === undefined ? {} : { material: { top: over.top } }),
    }
  }

  it('one ring and several, outside and inside, both entries: every oracle holds', () => {
    for (const side of ['outside', 'inside'] as const)
      for (const slotWidth of [6.2, 14])
        for (const entry of ['ramp', 'plunge'] as const)
          for (const round of [false, true]) {
            const inp = make(side, slotWidth, { entry, circle: round })
            const tp = generateProfile(inp).unwrap()
            const levels = cuttingLevels(tp, 'rough')
            const reference = levels.map((z, i) => {
              const one = make(side, slotWidth, {
                entry,
                circle: round,
                T: -z,
                // nothing left to hold: rough to the bottom, no floor (DF1213)
                lift: -z,
                ...(i === 0 ? {} : { top: levels[i - 1]! }),
              })
              return rough(
                generateProfile({
                  ...one,
                  strategy: { ...one.strategy, breakthrough: 0 },
                }).unwrap(),
              )
            })
            expect(
              failures(tp, tool, size, {
                stepdown: 2,
                rampAngle: 3,
                bottom: -6.5,
                plungeRate: inp.cutting.plungeRate,
                feedRate: inp.cutting.feedRate,
                reference,
              }),
              `${side} ${slotWidth} ${entry} ${round}`,
            ).toEqual([])
            const n = levels.length - 1
            expect(entries(tp)).toEqual(
              slotWidth === 14
                ? { place: 0, link: n, low: 0, above: 0 }
                : { place: n, link: 0, low: 0, above: 0 },
            )
          }
  })

  it('an opening hardly wider than the tool is bored: the lift stays, as a peck', () => {
    for (const radius of [3, 3.5]) {
      const inp = make('inside', 6, { circle: true, radius })
      const tp = generateProfile({
        ...inp,
        strategy: { ...inp.strategy, finishAllowance: 0 },
      }).unwrap()
      // 4 levels: up to the retract plane after each, then to the clearance height
      const lifts = steps(rough(tp)).filter((s) => s.move.role === 'retract' && s.from[2] < -1e-9)
      expect(lifts.length, `radius ${radius}`).toBe(4)
    }
  })

  it('tabs: only the levels above them stay down', () => {
    const tp = generateProfile(make('outside', 6.2, { tabs: 3 })).unwrap()
    const levels = roughLevels(tp, -4)
    const under = levels.filter((z) => z < -4 - 1e-9).length
    expect(under).toBeGreaterThan(0)
    expect(entries(tp, -4)).toEqual({
      place: levels.length - 1 - under,
      link: 0,
      low: 0,
      above: under,
    })
  })
})
