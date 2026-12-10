// The shared Shape Editor edits' pure parts (hardening DF488, DF489): a refusal's issues by field
// with the issue behind each, and a removal's issues mapped back to the rows shown.
// Doc: docs/conventions/ui.md#shape-editor
import { describe, expect, it } from 'vitest'
import type { AppErrorData, Issue } from '../../../../shared/errors/app-error'
import { issuesBeforeRemoval, placeShapeErrors } from './useShapeEdits'

const issue = (path: (string | number)[], rule = 'r'): Issue => ({ path, rule, message: 'bad' })
const error = (issues: Issue[]): AppErrorData => ({
  code: 'model.invariant',
  message: 'refused',
  issues,
  frames: [],
})

describe('placeShapeErrors', () => {
  it('keeps the issue behind each field (its rule and params)', () => {
    const arc = { ...issue(['items', 0, 'segments', 1, 'radius'], 'arcRadius'), params: { min: 5 } }
    const e = placeShapeErrors(error([arc]), 0)
    expect(e.byField.get('segments.1.radius')).toBe('Bad')
    expect(e.issueByField.get('segments.1.radius')).toBe(arc)
    expect(e.summary).toBeUndefined()
  })
})

describe('issuesBeforeRemoval', () => {
  it('maps the list after an item removal back to the items shown', () => {
    const out = issuesBeforeRemoval([issue(['items', 0]), issue(['items', 1, 'length'])], 1, null)
    expect(out.map((i) => i.path)).toEqual([
      ['items', 0],
      ['items', 2, 'length'],
    ])
  })

  it('maps the segments after a segment removal back to the rows shown', () => {
    const out = issuesBeforeRemoval(
      [
        issue(['items', 0, 'segments', 0, 'to', 0]),
        issue(['items', 0, 'segments', 2, 'radius']),
        issue(['items', 1, 'segments', 2]),
        issue(['items', 0, 'closed']),
      ],
      0,
      1,
    )
    expect(out.map((i) => i.path)).toEqual([
      ['items', 0, 'segments', 0, 'to', 0],
      ['items', 0, 'segments', 3, 'radius'],
      ['items', 1, 'segments', 2],
      ['items', 0, 'closed'],
    ])
  })
})
