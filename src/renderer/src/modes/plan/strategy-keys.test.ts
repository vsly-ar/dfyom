// AC4b: a pocket's Both ways shows with adaptive clearing only (docs/conventions/ui.md#plan-mode-task-37:
// only parameters that apply).
// Doc: docs/plans/proposal-adaptive-clearing.md#ac4b-implementation-notes
import { describe, expect, it } from 'vitest'
import { DECOR_TYPES } from '../../../../core/plan/passes/model'
import { ownPassKeys, shownStrategyKeys } from './model'
import { passKeys } from './workbench/workbench-model'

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

describe('a pass with params of its own', () => {
  // the finish patterns' `angle` and centre hid those of the slope finish and the decorative passes
  it.each(
    (['pocket', 'facing', 'surfaceFinish'] as const).flatMap((kind) =>
      [...DECOR_TYPES, 'slope' as const]
        .filter((type) => passKeys(type, kind).length > 0)
        .map((type) => [kind, type] as const),
    ),
  )('%s, %s: every key of the pass is shown', (kind, type) => {
    const own = passKeys(type, kind)
    expect(ownPassKeys(kind, own).toSorted()).toEqual(own.toSorted())
  })

  it.each(['pocket', 'facing'] as const)('%s: without a pattern no angle or centre', (kind) => {
    const shown = shownStrategyKeys(kind, { floorAllowance: 0.2 }, false)
    for (const k of ['angle', 'angle2', 'centreX', 'centreY', 'morph'] as const)
      expect(shown).not.toContain(k)
  })
})
