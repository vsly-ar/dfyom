// AC4b: a pocket's Both ways shows with adaptive clearing only (docs/conventions/ui.md#plan-mode-task-37:
// only parameters that apply).
// Doc: docs/plans/proposal-adaptive-clearing.md#ac4b-implementation-notes
import { describe, expect, it } from 'vitest'
import { shownStrategyKeys } from './model'

describe('shownStrategyKeys: both ways (AC4b)', () => {
  it('shows Both ways on an adaptive pocket, not on an offset one', () => {
    const base = { entry: 'helix', finishAllowance: 0.2 }
    expect(shownStrategyKeys('pocket', { ...base, clearing: 'adaptive' }, false)).toContain(
      'bothWays',
    )
    expect(shownStrategyKeys('pocket', base, false)).not.toContain('bothWays')
    expect(shownStrategyKeys('pocket', { ...base, clearing: 'offset' }, false)).not.toContain(
      'bothWays',
    )
  })
})
