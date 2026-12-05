// The Go to work zero (i)'s path (hardening DF228 RL5, docs/conventions/info-tips.md#adoption).
import { describe, expect, it } from 'vitest'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { workZeroPath } from './work-zero-path'

function status(over: Partial<RunStatus> = {}): RunStatus {
  return {
    ...closedStatus(),
    connection: { state: 'open', target: 'virtual', timeScale: 1 },
    state: 'Idle',
    homed: true,
    envelope: { travel: [800, 800, 100], homingMask: 0, pullOff: 1, softLimits: true },
    workZero: [-400, -300, -60],
    mpos: [-100, -100, -50],
    wpos: [300, 200, 10],
    ...over,
  }
}

describe('workZeroPath', () => {
  it('starts at the tool and ends over work zero X/Y', () => {
    const path = workZeroPath(status(), { clearance: 5, liftTop: false })!
    expect(path[0]).toEqual([-100, -100, -50])
    const end = path.at(-1)!
    expect(end[0]).toBeCloseTo(-400)
    expect(end[1]).toBeCloseTo(-300)
  })

  it('lifts to the top first when the dialog would', () => {
    const lifted = workZeroPath(status(), { clearance: 5, liftTop: true })!
    const flat = workZeroPath(status(), { clearance: 5, liftTop: false })!
    expect(lifted.length).toBeGreaterThan(flat.length)
    expect(Math.max(...lifted.map((p) => p[2]))).toBeGreaterThan(Math.max(...flat.map((p) => p[2])))
  })

  it('is none when the tool is there already', () => {
    expect(
      workZeroPath(status({ mpos: [-400, -300, -50], wpos: [0, 0, 10] }), {
        clearance: 5,
        liftTop: false,
      }),
    ).toBeUndefined()
  })
})
