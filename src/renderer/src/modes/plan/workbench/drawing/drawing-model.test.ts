// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw9 – the drawing's dimension model:
// moves flattened by role, levels, the probe's stepover, the helix, the wall stock between two
// passes, the drill cycle's dimensions, edit targets, rule placement (on the feature, or
// beside it, stepped per side; never from the view's box), small dimensions (the value past the
// outer end), the section's own Z scale, stored offsets and their reset, the peck schedule.
import { describe, expect, it } from 'vitest'
import { mergeDrawing } from '../../../../../../core/plan/drawing'
import type { Move, Pass, Toolpath, Vec3 } from '../../../../../../core/toolpath/model'
import {
  bandTops,
  cutLevels,
  engagementBand,
  engagementShares,
  lineOf,
  movesOfPass,
  passDimensions,
  passMoves,
  placeDimensions,
  planBox,
  resetPosition,
  ruleOffsets,
  sectionBox,
  sectionScale,
  wallMoves,
  type Dimension,
  type DimensionInput,
} from './drawing-model'

const STATS = {
  cutLength: 0,
  rapidLength: 0,
  estimatedSeconds: 0,
  byClass: {
    cutting: { length: 0, seconds: 0 },
    entry: { length: 0, seconds: 0 },
    nonCutting: { length: 0, seconds: 0 },
  },
}

const tp = (passes: Pass[]): Toolpath => ({
  planOperationId: 'op',
  tool: 't',
  spindleSpeed: 18000,
  passes,
  stats: STATS,
})

const line = (to: Vec3, role: 'cut' | 'plunge' | 'link' = 'cut'): Move => ({
  kind: 'line',
  to,
  feed: 600,
  role,
})

/** A rectangular ring at Z `z`, centred on (0, 0), half sizes `hx`, `hy`. */
function ring(hx: number, hy: number, z: number): Move[] {
  return [
    line([-hx, -hy, z], 'link'),
    line([hx, -hy, z]),
    line([hx, hy, z]),
    line([-hx, hy, z]),
    line([-hx, -hy, z]),
  ]
}

/** A pocket's clearing (rings 2 mm apart at two levels, a helix entry) and its walls pass. */
function pocket(): Toolpath {
  const clear: Move[] = [
    { kind: 'rapid', to: [0, 0, 5], role: 'approach' },
    { kind: 'rapid', to: [2, 0, 1], role: 'approach' },
    { kind: 'arc', to: [2, 0, -1], center: [0, 0], cw: false, feed: 300, role: 'ramp' },
    ...ring(6, 4, -1),
    ...ring(8, 6, -1),
    ...ring(6, 4, -2),
    ...ring(8, 6, -2),
    { kind: 'rapid', to: [-8, -6, 5], role: 'retract' },
  ]
  const walls: Move[] = [
    { kind: 'rapid', to: [-8.5, -6.5, 5], role: 'approach' },
    line([-8.5, -6.5, -2], 'plunge'),
    ...ring(8.5, 6.5, -2),
    { kind: 'rapid', to: [-8.5, -6.5, 5], role: 'retract' },
  ]
  return tp([
    { kind: 'rough', moves: clear, passId: 'clear' },
    { kind: 'finish', moves: walls, passId: 'walls' },
  ])
}

/** The input of the pass of `type` (persisted id `op.<type>`; the toolpath tags the type). */
const input = (t: Toolpath, type: DimensionInput['type']): DimensionInput => ({
  passId: `op.${type}`,
  type,
  moves: movesOfPass(t, type),
  operation: movesOfPass(t, undefined),
  cutting: movesOfPass(t, 'clear'),
  radius: 3,
  operationRadius: 3,
})

const byDim = (ds: Dimension[]) => Object.fromEntries(ds.map((d) => [d.dim, d]))

describe('drawing model (PW9)', () => {
  it('flattens a pass by role: levels, helix, entry, boxes', () => {
    const m = movesOfPass(pocket(), 'clear')
    expect(cutLevels(m)).toEqual([-1, -2])
    expect(m.helix).toEqual({ centre: [0, 0], radius: 2 })
    expect(m.entry).toEqual([2, 0])
    expect(m.segments.some((s) => s.group === 'nonCutting' && s.rapid)).toBe(true)
    // the arc becomes chords of at most 8°: a full turn is 45 of them
    expect(m.segments.filter((s) => s.role === 'ramp')).toHaveLength(45)
    expect(planBox(m)).toEqual({ min: [-8, -6], max: [8, 6] })
    expect(sectionBox(m)!.max[1]).toBe(1)
    // the walls pass alone
    expect(cutLevels(movesOfPass(pocket(), 'walls'))).toEqual([-2])
  })

  it('DF1320: the boxes of a path of 200,000 moves (spread into Math.min they blanked the app)', () => {
    const moves = Array.from({ length: 200_000 }, (_, i) => line([i % 100, i % 50, -(i % 7)]))
    const m = movesOfPass(tp([{ kind: 'rough', moves }]), undefined)
    expect(planBox(m)).toEqual({ min: [0, 0], max: [99, 49] })
    expect(sectionBox(m)).toEqual({ min: [0, -6], max: [99, 0] })
  })

  it("measures a clearing's stepover, helix, stepdown and depth; edit targets", () => {
    const d = byDim(passDimensions(input(pocket(), 'clear')))
    expect(d['stepover']).toMatchObject({ key: 'op.clear.stepover', view: 'plan', value: 2 })
    expect(d['stepover']!.edit).toEqual({ kind: 'feed', field: 'stepover' })
    expect(d['helixD']).toMatchObject({ value: 4, edit: { kind: 'param', key: 'helixDiameter' } })
    expect(d['stepdown']).toMatchObject({ view: 'section', value: 1, a: [-8, -1], b: [-8, -2] })
    expect(d['depth']).toMatchObject({ value: 2 })
    expect(d['depth']!.edit).toBeUndefined()
  })

  it('leaves the levels a walls pass cuts through out of its dimensions (DF1213)', () => {
    const t = pocket()
    const through: Move[] = [
      ...ring(8.5, 6.5, -4),
      ...ring(12, 10, -4),
      { kind: 'rapid', to: [-12, -10, 5], role: 'retract' },
    ]
    const cut = {
      ...t,
      passes: [...t.passes, { kind: 'through' as const, moves: through, passId: 'walls' }],
    }
    // drawn as part of the pass, not measured
    expect(cutLevels(movesOfPass(cut, 'walls'))).toEqual([-2, -4])
    expect(cutLevels(wallMoves(cut))).toEqual([-2])
    const d = byDim(passDimensions({ ...input(cut, 'walls'), moves: wallMoves(cut) }))
    expect(d['allowance']!.value).toBeCloseTo(0.5)
    expect(d['finishStepdown']).toBeUndefined()
  })

  it("measures a walls pass's allowance between the clearing's cut wall and the finished wall", () => {
    const d = byDim(passDimensions(input(pocket(), 'walls')))
    // finished wall at −8.5 − 3, the clearing's at −8 − 3
    expect(d['allowance']!.value).toBeCloseTo(0.5)
    expect(d['allowance']!.a[0]).toBeCloseTo(-11.5)
    expect(d['allowance']!.edit).toEqual({ kind: 'param', key: 'finishAllowance' })
    expect(d['finishStepdown']).toBeUndefined() // one level: no anchor
  })

  it("measures a roughing pass's stock to leave against the operation's finished wall and floor", () => {
    const rough = tp([
      {
        kind: 'rough',
        moves: [
          { kind: 'rapid', to: [-5, -3, 5], role: 'approach' },
          line([-5, -3, -1.5], 'plunge'),
          ...ring(5, 3, -1.5),
        ],
      },
    ])
    const t = pocket()
    const d = byDim(
      passDimensions({
        passId: 'r',
        type: 'rough',
        moves: passMoves(rough, () => true),
        operation: movesOfPass(t, undefined),
        cutting: movesOfPass(t, 'clear'),
        radius: 4,
        operationRadius: 3,
      }),
    )
    // its wall at −5 − 4 = −9, the finished wall at −8.5 − 3 = −11.5
    expect(d['stockRadial']!.value).toBeCloseTo(2.5)
    expect(d['stockAxial']).toMatchObject({
      value: 0.5,
      edit: { kind: 'param', key: 'stockAxial' },
    })
  })

  it("draws a drill cycle's pecks and dimensions its first peck, retract and depth", () => {
    const t = tp([
      {
        kind: 'drill',
        passId: 'drill',
        moves: [
          { kind: 'rapid', to: [10, 5, 5], role: 'approach' },
          {
            kind: 'drill',
            at: [10, 5],
            top: 0,
            bottom: -12,
            cycle: 'peck',
            peck: 5,
            retract: 2,
            feed: 150,
          },
        ],
      },
    ])
    const m = movesOfPass(t, 'drill')
    expect(m.drills[0]!.pecks).toEqual([-5, -10, -12])
    const d = byDim(passDimensions({ ...input(t, 'drill'), moves: m, cutting: undefined }))
    expect(d['firstPeck']).toMatchObject({ value: 5, edit: { kind: 'param', key: 'peckDepth' } })
    expect(d['retract']).toMatchObject({ value: 2 })
    expect(d['depth']).toMatchObject({ value: 12, a: [10, 0], b: [10, -12] })
  })

  it('places dimensions near their feature: on the rings or walls measured, or just beside them', () => {
    const t = pocket()
    const dims = passDimensions(input(t, 'clear'))
    const scales = { plan: [10, 10], section: [10, 10] } as const // 10 px per mm
    const rule = ruleOffsets(dims, scales)
    // the stepover and the helix lie on what they measure: no extension lines at all
    expect(rule.get('op.clear.stepover')).toEqual([0, 0])
    expect(rule.get('op.clear.helixD')).toEqual([0, 0])
    // the section's left dimensions: the rule gap (24 px = 2.4 mm) from their anchor, then a step
    const sd = rule.get('op.clear.stepdown')!
    const dp = rule.get('op.clear.depth')!
    expect(sd[0]).toBeCloseTo(-2.4)
    expect(dp[0] - sd[0]).toBeCloseTo(-2.2)
    // a stored offset wins; the line moves across by it, the value along and across with it
    // (at 20 px per mm, the 2 mm stepover is 40 px: room for its value between the heads)
    const opts = {
      scales: { plan: [20, 20], section: [20, 20] } as const,
      boxes: { plan: planBox(movesOfPass(t, 'clear')), section: undefined },
      textPx: () => 10,
    }
    const placed = placeDimensions(dims, { 'op.clear.stepover': [3, -10] }, rule, opts)
    const so = placed.find((p) => p.dimension.dim === 'stepover')!
    expect(so.stored).toBe(true)
    expect(so.line).toEqual([
      [-8, -10],
      [-6, -10],
    ])
    expect(so.fit).toBe('inside')
    expect(so.text).toEqual([-4, -10])
    expect(placed.find((p) => p.dimension.dim === 'depth')!.stored).toBe(false)
  })

  it("keeps a drill's dimensions on its hole, its radius clear of the axis, whatever the box", () => {
    const t = tp([
      {
        kind: 'drill',
        passId: 'drill',
        moves: [
          { kind: 'rapid', to: [60, 5, 5], role: 'approach' },
          {
            kind: 'drill',
            at: [60, 5],
            top: 0,
            bottom: -12,
            cycle: 'peck',
            peck: 5,
            retract: 2,
            feed: 150,
          },
        ],
      },
    ])
    const m = movesOfPass(t, 'drill')
    const dims = passDimensions({ ...input(t, 'drill'), moves: m, cutting: undefined, radius: 2.5 })
    const rule = ruleOffsets(dims, { plan: [10, 10], section: [10, 10] })
    // the peck schedule on the right, retract and depth on the left: 2.5 + 2.4 mm from the axis
    expect(rule.get('op.drill.firstPeck')![0]).toBeCloseTo(4.9)
    expect(rule.get('op.drill.retract')![0]).toBeCloseTo(-4.9)
    expect(rule.get('op.drill.depth')![0]).toBeCloseTo(-7.1)
  })

  it('draws a small dimension the drafting way: the value beside it, past the outer end', () => {
    const t = pocket()
    const dims = passDimensions(input(t, 'walls'))
    const allowance = dims.find((d) => d.dim === 'allowance')!
    const boxes = { plan: planBox(movesOfPass(t, undefined)), section: undefined }
    const textPx = () => 30
    // 0.5 mm at 10 px per mm: 5 px, too short for the value and the heads
    const small = lineOf(allowance, [0, 0], {
      scales: { plan: [10, 10], section: [10, 10] },
      boxes,
      textPx,
    })
    expect(small.fit).toBe('outside')
    // on the wall (the probe line), past the finished wall (outer end): heads' tails 9 px, air
    // 4 px, half the value 15 px = 2.8 mm
    expect(small.line[0]).toEqual(allowance.a)
    expect(small.text[1]).toBeCloseTo(allowance.a[1])
    expect(small.text[0]).toBeCloseTo(allowance.a[0] - 2.8)
    // zoomed in far enough, the value goes between the arrowheads
    const big = lineOf(allowance, [0, 0], {
      scales: { plan: [200, 200], section: [10, 10] },
      boxes,
      textPx,
    })
    expect(big.fit).toBe('inside')
    expect(big.text[0]).toBeCloseTo((allowance.a[0] + allowance.b[0]) / 2)
    // an upright one (a 1 mm stepdown at 10 px per mm): the value beside its middle, on its side
    const stepdown = passDimensions(input(t, 'clear')).find((d) => d.dim === 'stepdown')!
    const up = lineOf(stepdown, [0, 0], {
      scales: { plan: [10, 10], section: [10, 10] },
      boxes,
      textPx,
    })
    expect(up.fit).toBe('outside')
    expect(up.text[1]).toBeCloseTo(-1.5)
    expect(up.text[0]).toBeCloseTo(stepdown.a[0] - 1.9) // air 4 px, half the value 15 px
  })

  it('fits the section: its own Z scale, so a deep target fits and a shallow one is readable', () => {
    // 40 mm deep in a 200 px strip with 28 px pads: 144 / 40 = 3.6 px per mm, plan 10
    const deep = sectionScale(10, 40, 200, 28)
    expect(deep.scale).toBeCloseTo(3.6)
    expect(deep.ratio).toBeCloseTo(0.36)
    expect(40 * deep.scale).toBeLessThanOrEqual(200 - 2 * 28)
    // 12 mm at plan 12 px per mm: the strip's 12 px per mm, the same scale (no label)
    expect(sectionScale(12, 12, 200, 28)).toEqual({ scale: 12, ratio: 1 })
    // shallow: stretched to fit, at most 4× the plan's scale
    expect(sectionScale(2, 10, 200, 28)).toEqual({ scale: 8, ratio: 4 })
    expect(sectionScale(5, 0, 200, 28)).toEqual({ scale: 5, ratio: 1 })
  })

  it('a reset puts a dragged dimension back at its rule position (the map loses its key)', () => {
    const t = pocket()
    const dims = passDimensions(input(t, 'clear'))
    const scales = { plan: [10, 10], section: [10, 10] } as const
    const rule = ruleOffsets(dims, scales)
    const opts = { scales, boxes: { plan: undefined, section: undefined }, textPx: () => 10 }
    const key = 'op.clear.depth'
    const dragged = { [key]: [-20, 1] as [number, number] }
    expect(
      placeDimensions(dims, dragged, rule, opts).find((p) => p.dimension.key === key)!.stored,
    ).toBe(true)
    const after = mergeDrawing(dragged, resetPosition(key)).unwrap()
    expect(after).toBeUndefined()
    const back = placeDimensions(dims, after, rule, opts).find((p) => p.dimension.key === key)!
    expect(back.stored).toBe(false)
    expect(back.offset).toEqual(rule.get(key))
  })

  it("dimensions a decrementing peck cycle's decrement and least peck", () => {
    const t = tp([
      {
        kind: 'drill',
        passId: 'drill',
        moves: [
          { kind: 'rapid', to: [10, 5, 5], role: 'approach' },
          {
            kind: 'drill',
            at: [10, 5],
            top: 0,
            bottom: -18,
            cycle: 'peck',
            peck: 4,
            decrement: 1,
            minPeck: 1.5,
            retract: 2,
            feed: 150,
          },
        ],
      },
    ])
    const m = movesOfPass(t, 'drill')
    expect(m.drills[0]!.pecks.slice(0, 5)).toEqual([-4, -7, -9, -10.5, -12])
    const d = byDim(passDimensions({ ...input(t, 'drill'), moves: m, cutting: undefined }))
    expect(d['firstPeck']).toMatchObject({ value: 4, side: [1, 0] })
    // a full second peck would end at −8, the drawn one ends at −7
    expect(d['decrement']).toMatchObject({
      value: 1,
      a: [10, -7],
      b: [10, -8],
      edit: { kind: 'param', key: 'peckDecrement' },
    })
    // the fourth peck is the first held at the least peck
    expect(d['minPeck']).toMatchObject({
      value: 1.5,
      a: [10, -9],
      b: [10, -10.5],
      edit: { kind: 'param', key: 'minPeck' },
    })
  })

  it('a lost anchor draws nothing, and its stored offset stays harmless', () => {
    const dims = passDimensions(input(pocket(), 'walls'))
    const opts = {
      scales: { plan: [10, 10], section: [10, 10] },
      boxes: { plan: undefined, section: undefined },
      textPx: () => 10,
    } as const
    const placed = placeDimensions(dims, { 'op.walls.finishStepdown': [1, 1] }, new Map(), opts)
    expect(placed.map((p) => p.dimension.dim)).toEqual(['allowance'])
    expect(lineOf(dims[0]!, [0, 0], opts).line[0]).toEqual(dims[0]!.a)
  })
})

// AC6 (docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes): the overlay's data
describe('engagement overlay (AC6)', () => {
  const measured = (to: Vec3, engagement: number): Move => ({
    kind: 'line',
    to,
    feed: 600,
    role: 'cut',
    engagement,
  })
  const adaptive: Pass = {
    kind: 'rough',
    passId: 'clear',
    engagement: { limit: 40, max: 44, p95: 39 },
    moves: [
      { kind: 'rapid', to: [0, 0, 5], role: 'approach' },
      line([0, 0, -2], 'plunge'),
      measured([10, 0, -2], 10), // light: 10 mm
      measured([10, 20, -2], 30), // under: 20 mm
      measured([40, 20, -2], 40.5), // at limit (within 1°): 30 mm
      measured([40, 25, -2], 44), // over: 5 mm
      line([0, 25, -2], 'link'),
    ],
  }

  it('passMoves keeps each move’s engagement and the pass’s limit', () => {
    const m = passMoves(tp([adaptive]), () => true)
    expect(m.engagementLimit).toBe(40)
    expect(m.segments.filter((s) => s.engagement !== undefined).map((s) => s.engagement)).toEqual([
      10, 30, 40.5, 44,
    ])
    expect(m.segments.find((s) => s.role === 'link')?.engagement).toBeUndefined()
    // an offset pass has none
    expect(
      passMoves(tp([{ kind: 'rough', moves: ring(5, 5, -1) }]), () => true).engagementLimit,
    ).toBeUndefined()
  })

  it('bands: ≤ ½ limit light, ≤ 0.85 under, ≤ limit + 1° at limit, else over', () => {
    expect(engagementBand(0, 40)).toBe('light')
    expect(engagementBand(20, 40)).toBe('light')
    expect(engagementBand(20.1, 40)).toBe('under')
    expect(engagementBand(34, 40)).toBe('under')
    expect(engagementBand(34.1, 40)).toBe('atLimit')
    expect(engagementBand(41, 40)).toBe('atLimit')
    expect(engagementBand(41.1, 40)).toBe('over')
    expect(engagementBand(10, 0)).toBe('over')
    expect(bandTops(40)).toEqual({ light: 20, under: 34, atLimit: 41 })
  })

  it('shares: the cut length (XY) per band', () => {
    const m = passMoves(tp([adaptive]), () => true)
    expect(engagementShares(m)).toEqual({ light: 10, under: 20, atLimit: 30, over: 5 })
    expect(
      engagementShares(passMoves(tp([{ kind: 'rough', moves: ring(5, 5, -1) }]), () => true)),
    ).toBeUndefined()
  })
})
