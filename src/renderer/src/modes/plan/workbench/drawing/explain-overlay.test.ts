// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw16 – the drawing's explain
// overlay: entries named once each and counted (a turning ramp is a helix, a zigzag ramp is not),
// feed arrows spread over the cut length along the cut, every stepover along the probe line.
import { describe, expect, it } from 'vitest'
import type { FeedRole, Move, Toolpath, Vec3 } from '../../../../../../core/toolpath/model'
import { movesOfPass } from './drawing-model'
import { explainMarks } from './explain-overlay'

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
const line = (to: Vec3, role: FeedRole = 'cut'): Move => ({ kind: 'line', to, feed: 600, role })
const tp = (moves: Move[]): Toolpath => ({
  planOperationId: 'op',
  tool: 't',
  spindleSpeed: 18000,
  passes: [{ kind: 'rough', moves, passId: 'clear' }],
  stats: STATS,
})

/** Three rows 2 mm apart along X at Z −1, a helix into the first, a zigzag ramp into the last. */
function rows(): Toolpath {
  return tp([
    { kind: 'rapid', to: [2, 0, 1], role: 'approach' },
    { kind: 'arc', to: [2, 0, -1], center: [0, 0], cw: false, feed: 300, role: 'ramp' },
    line([0, 0, -1], 'link'),
    line([10, 0, -1]),
    line([10, 2, -1], 'link'),
    line([0, 2, -1]),
    { kind: 'rapid', to: [0, 4, 1], role: 'retract' },
    line([3, 4, 0], 'ramp'),
    line([0, 4, -1], 'ramp'),
    line([10, 4, -1]),
    { kind: 'rapid', to: [10, 4, 5], role: 'retract' },
    { kind: 'rapid', to: [12, 0, 5], role: 'approach' },
    line([12, 0, -1], 'plunge'),
  ])
}

describe('explain overlay (PW16)', () => {
  it('names each entry once where it first starts and counts them', () => {
    const m = explainMarks(movesOfPass(rows(), 'clear'))
    expect(m.callouts.map((c) => c.kind)).toEqual(['helix', 'ramp', 'plunge'])
    expect(m.callouts[0]!.at).toEqual([2, 0])
    expect(m.callouts[1]!.at).toEqual([0, 4])
    expect(m.counts).toEqual({ helix: 1, ramp: 1, plunge: 1, leadIn: 0, leadOut: 0 })
  })

  it('spreads the feed arrows evenly over the cuts, pointing along them', () => {
    const m = explainMarks(movesOfPass(rows(), 'clear'), 6)
    // 30 mm of cut, an arrow every 5 mm from 2.5 mm in
    expect(m.arrows).toHaveLength(6)
    expect(m.arrows[0]!.at).toEqual([2.5, 0])
    expect(m.arrows[0]!.angle).toBeCloseTo(0)
    expect(m.arrows[2]!.at[1]).toBe(2)
    expect(Math.abs(m.arrows[2]!.angle)).toBeCloseTo(Math.PI)
  })

  it('chains every stepover across the rows at the lowest level', () => {
    const m = explainMarks(movesOfPass(rows(), 'clear'))
    expect(m.chain).toEqual({ axis: 1, at: expect.any(Number), hits: [0, 2, 4] })
  })

  it('a single contour has no stepover: its two sides are not one', () => {
    const contour = tp([
      line([0, 0, -1], 'plunge'),
      line([10, 0, -1]),
      line([10, 6, -1]),
      line([0, 6, -1]),
      line([0, 0, -1]),
    ])
    expect(explainMarks(movesOfPass(contour, 'clear')).chain).toBeUndefined()
  })

  it('marks nothing for a pass without cuts', () => {
    const m = explainMarks(
      movesOfPass(tp([{ kind: 'rapid', to: [0, 0, 5], role: 'approach' }]), 'clear'),
    )
    expect(m).toMatchObject({ callouts: [], arrows: [], chain: undefined })
  })
})
