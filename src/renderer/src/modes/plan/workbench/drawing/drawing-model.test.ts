// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw9 – the drawing's dimension model:
// moves flattened by role, levels, the probe's stepover, the helix, the wall stock between two
// passes, the drill cycle's dimensions, edit targets, rule placement (outside the box, stepped per
// side) and stored offsets (model mm from the anchor, the value moved with the whole offset).
import { describe, expect, it } from 'vitest'
import type { Move, Pass, Toolpath, Vec3 } from '../../../../../../core/toolpath/model'
import {
  cutLevels,
  lineOf,
  movesOfPass,
  passDimensions,
  passMoves,
  placeDimensions,
  planBox,
  ruleOffsets,
  sectionBox,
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

  it("measures a clearing's stepover, helix, stepdown and depth; edit targets", () => {
    const d = byDim(passDimensions(input(pocket(), 'clear')))
    expect(d['stepover']).toMatchObject({ key: 'op.clear.stepover', view: 'plan', value: 2 })
    expect(d['stepover']!.edit).toEqual({ kind: 'feed', field: 'stepover' })
    expect(d['helixD']).toMatchObject({ value: 4, edit: { kind: 'param', key: 'helixDiameter' } })
    expect(d['stepdown']).toMatchObject({ view: 'section', value: 1, a: [-8, -1], b: [-8, -2] })
    expect(d['depth']).toMatchObject({ value: 2 })
    expect(d['depth']!.edit).toBeUndefined()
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

  it('places dimensions at the rule offset outside the box, stepped per side, or at the stored one', () => {
    const t = pocket()
    const dims = passDimensions(input(t, 'clear'))
    const m = movesOfPass(t, 'clear')
    const boxes = { plan: planBox(m), section: sectionBox(m) }
    const rule = ruleOffsets(dims, boxes, 0.1) // 0.1 mm per px
    // the stepover sits below the box (side down): its anchor at y 0, the box at −6, 2.4 mm gap
    expect(rule.get('op.clear.stepover')![0]).toBeCloseTo(0)
    expect(rule.get('op.clear.stepover')![1]).toBeCloseTo(-(6 + 2.4))
    // the section's two left dimensions: the second steps out by 2.2 mm more
    const sd = rule.get('op.clear.stepdown')!
    const dp = rule.get('op.clear.depth')!
    expect(dp[0] - sd[0]).toBeCloseTo(-2.2)
    // a stored offset wins; the value moves with the whole offset, the line only across
    const placed = placeDimensions(dims, { 'op.clear.stepover': [3, -10] }, rule)
    const so = placed.find((p) => p.dimension.dim === 'stepover')!
    expect(so.stored).toBe(true)
    expect(so.line).toEqual([
      [-8, -10],
      [-6, -10],
    ])
    expect(so.text).toEqual([-4, -10])
    expect(placed.find((p) => p.dimension.dim === 'depth')!.stored).toBe(false)
  })

  it('a lost anchor draws nothing, and its stored offset stays harmless', () => {
    const dims = passDimensions(input(pocket(), 'walls'))
    const placed = placeDimensions(dims, { 'op.walls.finishStepdown': [1, 1] }, new Map())
    expect(placed.map((p) => p.dimension.dim)).toEqual(['allowance'])
    expect(lineOf(dims[0]!, [0, 0]).line[0]).toEqual(dims[0]!.a)
  })
})
