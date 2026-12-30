// DF1665: one status beside Start, never none. Doc: docs/modes/run.md#the-status-beside-start-df1665
import { describe, expect, it } from 'vitest'
import { runMessages } from '../../messages/run'
import { shortReason } from './machine-state'
import { firstQuestion, startStatus } from './start-status'

const REFUSAL = { label: 'Not homed', tone: 'warning' } as const
const QUESTION = { ask: 'piece', text: 'Say it' } as const

describe('startStatus', () => {
  it('is exactly one for every mix of facts; what is none of the others is busy', () => {
    for (const starting of [false, true])
      for (const refusal of [null, REFUSAL])
        for (const question of [null, QUESTION])
          for (const passed of [false, true]) {
            const s = startStatus({ starting, refusal, question, passed, checking: 'Program' })
            const expected = starting
              ? 'starting'
              : refusal !== null
                ? 'refusal'
                : question !== null
                  ? 'question'
                  : passed
                    ? 'ready'
                    : 'busy'
            expect(s.kind).toBe(expected)
          }
  })

  it('asks the first open question, in the window’s order', () => {
    expect(
      firstQuestion([
        ['align', null],
        ['zero', 'Set it'],
        ['laser', 'Tick'],
      ]),
    ).toEqual({ ask: 'zero', text: 'Set it' })
    expect(firstQuestion([['align', null]])).toBeNull()
  })

  it('limits off after a calibration has words of its own', () => {
    expect(shortReason(runMessages.preflight.limitsRestore).label).toBe('Limits off')
  })
})
