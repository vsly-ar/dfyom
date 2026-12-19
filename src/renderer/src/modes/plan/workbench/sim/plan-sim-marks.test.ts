// The scrubber's pass ticks (U9 batch 2): once per pass of the scope, not once per unit (a pass
// of one section), so a setup's drillings, clones and layers do not tick every few pixels.
// Doc: docs/plans/proposal-plan-simulation.md#scope-and-tool-change-marks
import { describe, expect, it } from 'vitest'
import type { PlanSimUnit } from '../../../../../../core/plan/sim/job'
import { passMarks } from './plan-sim-store'

const unit = (
  planOperationId: string,
  passId: string | undefined,
  start: number,
  inScope = true,
): PlanSimUnit => ({
  setupId: 's1',
  planOperationId,
  ...(passId === undefined ? {} : { passId }),
  toolId: 't1',
  toolNumber: 1,
  inScope,
  from: 0,
  to: 0,
  start,
  end: start + 1,
})

describe('passMarks', () => {
  it('ticks where a pass starts, once per pass, never at 0', () => {
    expect(
      passMarks([
        unit('a', 'a.clear', 0),
        unit('a', 'a.clear', 5),
        unit('a', 'a.walls', 10),
        unit('b', undefined, 20),
        unit('b', undefined, 25),
        unit('b', undefined, 30),
        unit('c', 'c.clear', 40),
      ]),
    ).toEqual([10, 20, 40])
  })

  it('leaves out the units outside the scope', () => {
    expect(
      passMarks([unit('a', 'a.clear', 0, false), unit('b', 'b.clear', 5), unit('b', 'b.walls', 9)]),
    ).toEqual([5, 9])
  })
})
