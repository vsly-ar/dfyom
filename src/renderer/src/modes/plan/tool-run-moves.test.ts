// DF979: which tool runs of a setup's program move as a block, and where to
// (docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66).
import { describe, expect, it } from 'vitest'
import type { ProgramStep } from '../../../../core/plan/program-tools'
import { toolRuns } from '../../../../core/plan/tool-runs'
import {
  movesAsBlock,
  moveIndex,
  ownerIds,
  runToolIds,
  storedIds,
  suggestedFor,
} from './tool-run-moves'

const step = (id: string, tool: string, whole = true) =>
  ({
    id,
    tool,
    designOperationIds: [id],
    section: { planOperationId: id, passes: [], whole },
  }) as unknown as ProgramStep

describe('tool run moves (DF979)', () => {
  // the user's Bottom setup: 1/4", the V-bit of a pocket's slope pass, 1/4" again, 1/8"
  const order = ['facing', 'a', 'b', 'c', 'd']
  const runs = toolRuns([
    step('facing', 'quarter'),
    step('a', 'quarter'),
    step('a_slope', 'vbit'),
    step('b', 'quarter'),
    step('c', 'eighth'),
    step('d', 'eighth'),
  ])
  const index = (from: number, to: number) => moveIndex(runs, from, to, order)

  it('a pass’s own tool is a run that follows its operation', () => {
    expect(runs.map((r) => movesAsBlock(r, order))).toEqual([true, false, true, true])
    expect(storedIds(runs[1]!)).toEqual([])
    expect(ownerIds(runs[1]!)).toEqual(['a'])
    expect([0, 2, 3].map((to) => index(1, to))).toEqual([undefined, undefined, undefined])
  })

  it('a move that only passes such a run changes nothing and is not offered', () => {
    // the first run past the slope pass of its own pocket, the third before it
    expect(index(0, 1)).toBeUndefined()
    expect(index(2, 1)).toBeUndefined()
    // past the next operations: the slope pass comes along
    expect(index(0, 2)).toBe(1)
    expect(index(0, 3)).toBe(3)
    expect(index(2, 0)).toBe(0)
    expect(index(3, 2)).toBe(2)
    expect(index(3, 1)).toBe(2)
    expect(index(2, 3)).toBe(4)
  })

  it('before a run that roughs its operation: before the operation', () => {
    const rough = toolRuns([step('a_rough', 'quarter'), step('a', 'ball'), step('b', 'eighth')])
    expect(moveIndex(rough, 2, 1, ['a', 'b'])).toBe(0)
    expect(moveIndex(rough, 2, 0, ['a', 'b'])).toBe(0)
    expect(moveIndex(rough, 1, 0, ['a', 'b'])).toBeUndefined()
  })

  it('a run with part of an operation, or with a pass of another one, does not move', () => {
    const split = toolRuns([step('a', 'q', false), step('b', 'e'), step('a', 'q', false)])
    expect(split.map((r) => movesAsBlock(r, ['a', 'b']))).toEqual([false, true, false])
    const mixed = toolRuns([step('a', 'q'), step('b_rough', 'q'), step('b', 'v')])
    expect(mixed.map((r) => movesAsBlock(r, ['a', 'b']))).toEqual([false, true])
  })

  it('counts already-cut operations before it, which are in no run', () => {
    const cut = toolRuns([step('a', 'q'), step('b', 'e')])
    expect(moveIndex(cut, 1, 0, ['done', 'a', 'b'])).toBe(1)
  })

  it('DF1133: Replace tool changes operations and passes, each once; the first operation and every pass say which tools', () => {
    const [run] = toolRuns([
      step('a', 'q', false),
      step('b_rough', 'q'),
      step('a', 'q', false),
      step('c', 'q'),
    ])
    expect(runToolIds(run!)).toEqual(['a', 'b_rough', 'c'])
    expect(suggestedFor(runToolIds(run!))).toEqual(['a', 'b_rough'])
    expect(suggestedFor(['a_slope'])).toEqual(['a_slope'])
  })
})
