// The words of a refused split and of a refused edit of a split part (docs/modes/split-parts.md
// #what-cannot-be-split-yet).
import { describe, expect, it } from 'vitest'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { PartDTO } from '../../../../core/design/part.dto'
import { refusalText } from './OperationFields'
import { refusalWords } from './split-refusal'

const error = (rule: string, params?: Record<string, unknown>): AppErrorData =>
  ({
    code: 'model.invariant',
    message: 'x',
    issues: [{ path: ['split'], rule, message: 'x', ...(params === undefined ? {} : { params }) }],
    frames: [],
  }) as AppErrorData

describe('a refused split in words', () => {
  it('names the reason and the way out of the split, or of the edit', () => {
    expect(refusalWords(error('splitFramed'))).toMatchObject({
      title: 'Part smaller than its stock',
      message: expect.stringContaining('set the part length and width') as string,
    })
    expect(refusalWords(error('splitSlope', { split: true }))?.message).toMatch(
      /Remove the split first/,
    )
    expect(refusalWords(error('range'))).toBeUndefined()
  })

  it('names the plans that would go to another piece (SP4)', () => {
    const e = error('piecesMove', { plans: ['Plan 2', 'Plan 3'], pieces: [] })
    expect(refusalWords(e)?.message).toMatch(/^Plan 2, Plan 3 would then be for another piece/)
    expect(refusalWords(error('piecesMove', { plans: [], pieces: ['Lid'] }))?.message).toMatch(
      /^Lid would then name another piece/,
    )
  })

  it('an inspector’s refused edit says it too', () => {
    expect(refusalText(error('splitSlope', { split: true }), {} as PartDTO)).toMatch(
      /Remove the split first/,
    )
  })
})
