// Whose the work zero is (hardening DF1484). Doc: docs/modes/run.md#the-work-zero-of-another-setup-df1484
import { describe, expect, it } from 'vitest'
import type { OperationRecord } from '../../../../core/run/operation-record'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { foreignZero, NO_ZERO_OWNERS, ownZero, zeroOwnership } from './zero-owner'

const s1 = { planId: 'p', setupId: 's1' }
const s2 = { planId: 'p', setupId: 's2' }
const at = (
  workZero: RunStatus['workZero'],
  target: 'serial' | 'virtual' = 'serial',
  operationRecord?: OperationRecord,
): RunStatus => ({
  ...closedStatus(),
  connection: { state: 'open', target, timeScale: 1 },
  workZero,
  ...(operationRecord === undefined ? {} : { operationRecord }),
})
const ran = (over: object = {}): OperationRecord => ({
  key: 'plan:p:s1:h',
  jobId: 'run-1',
  operations: [],
  plan: s1,
  workZero: [-10, -20, -30],
  real: true,
  ...over,
})

describe('whose the work zero is (DF1484)', () => {
  it('an axis is of the setup it was set for, while its value stands', () => {
    const now = at([-10, -20, -30])
    const all = ownZero(NO_ZERO_OWNERS, now, ['x', 'y', 'z'], s1)
    expect(foreignZero(all, now, s1)).toEqual({ axes: [], known: false })
    expect(foreignZero(all, now, s2)).toEqual({ axes: ['x', 'y', 'z'], known: true })
    // X set again for setup 2: only it is
    const moved = at([-11, -20, -30])
    const some = ownZero(all, moved, ['x'], s2)
    expect(foreignZero(some, moved, s2).axes).toEqual(['y', 'z'])
    expect(foreignZero(some, moved, s1).axes).toEqual(['x'])
    // the controller has another zero than the one set (another program changed it)
    expect(zeroOwnership(all, at([-10, -20, -31]), s1)).toEqual(['own', 'own', 'unknown'])
    // a plan with the same setup id is another plan
    expect(foreignZero(all, now, { planId: 'q', setupId: 's1' }).axes).toHaveLength(3)
  })

  it('after a restart the last run’s record says it, for its own zero and machine', () => {
    const of = (st: RunStatus, x = s1) => foreignZero(NO_ZERO_OWNERS, st, x)
    expect(of(at([-10, -20, -30], 'serial', ran()))).toEqual({ axes: [], known: false })
    expect(of(at([-10, -20, -30], 'serial', ran()), s2).known).toBe(true)
    // another G54 since, a simulation's record, no record: not known, asked
    for (const st of [
      at([-1, -2, -3], 'serial', ran()),
      at([-10, -20, -30], 'serial', ran({ real: undefined })),
      at([-10, -20, -30]),
    ])
      expect(of(st)).toEqual({ axes: ['x', 'y', 'z'], known: false })
    // a gCode file's run at it: no setup's
    expect(of(at([-10, -20, -30], 'serial', ran({ plan: undefined })))).toMatchObject({
      known: true,
    })
    // a simulation starts without a zero: an unknown one is an agent's
    expect(of(at([-10, -20, -30], 'virtual')).axes).toEqual([])
  })
})
