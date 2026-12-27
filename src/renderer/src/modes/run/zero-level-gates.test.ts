// DF1558: while the surface of the Z zero is not known, what counts from the stock top waits for a
// new Z zero, and moves go at the machine top.
// Doc: docs/modes/z-reference.md#the-zero-level-over-connections-df1558
import { describe, expect, it } from 'vitest'
import { machineTopZ } from '../../../../core/run/goto'
import { closedStatus, type RunStatus } from '../../../../core/run/service'
import { fail } from '../../../../shared/result'
import { runMessages } from '../../messages/run'
import { actionText, actionTitle, shortReason, touchOffMoves } from './machine-state'
import { traceGate } from './OutlineTraceDialog'
import { guardActive } from './run-guard'
import { workZStale } from './run-store'

const status = (patch: Partial<RunStatus> = {}): RunStatus => ({
  ...closedStatus(),
  connection: { state: 'open', target: 'virtual', timeScale: 10 },
  ...{ state: 'Idle', homed: true, workZero: [-300, -200, -53], mpos: [-10, -10, -58] },
  ...patch,
})
const unknown = { zeroLevelUnknown: true } as const
const { why } = runMessages

describe('the surface of the Z zero is not known (DF1558)', () => {
  it('Trace outline waits for a Z zero', () => {
    expect(traceGate(status())).toBeNull()
    expect(traceGate(status(unknown))).toBe(why.zeroLevelUnknown)
    expect(shortReason(why.zeroLevelUnknown)).toMatchObject({ label: 'Set Z zero' })
  })

  it('Go to and the move to the touch-off spot do not count from it', () => {
    const state = { zUnset: false, setupChange: undefined, zeroSinceChange: [] }
    expect(workZStale({ ...state, status: status() })).toBe(false)
    expect(workZStale({ ...state, status: status(unknown) })).toBe(true)
    const heights = (s: RunStatus) => touchOffMoves(s, [50, 30], 10).map((p) => p[2])
    expect(heights(status())).toEqual([-43, -43])
    const top = machineTopZ(undefined)
    expect(heights(status(unknown))).toEqual([top, top])
  })

  it('the workholding is not checked at a height nobody knows', () => {
    const setup = {} as Parameters<typeof guardActive>[1]
    expect(guardActive(status(), setup, false)).toBe(true)
    expect(guardActive(status(unknown), setup, false)).toBe(false)
  })

  it.each([
    ['zeroLevelUnknown', why.zeroLevelUnknown],
    ['zeroLevelOther', why.zeroLevelOther('Pocket 1 floor', 'the stock top')],
  ])('a refusal %s says what to do', (rule, text) => {
    const e = fail('run.state', 'x', {
      where: 'test',
      issues: [
        {
          ...{ path: [], rule, message: 'x' },
          params: { on: 'Pocket 1 floor', needed: 'the stock top' },
        },
      ],
    }).unwrapErr()
    expect(actionText(e.toJSON(), 'mm')).toBe(text)
    expect(actionTitle(e.toJSON())).toBe('Set Z zero')
  })
})
