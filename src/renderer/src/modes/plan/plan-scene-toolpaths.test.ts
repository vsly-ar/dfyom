// The plan scene's toolpaths (PW1 split of usePlanScene): the window's setup's toolpaths in
// machining order, operations without one left out, outdated ones (stale, or waiting for Apply)
// flagged. Cut operations hidden: run-scene-cut.test.tsx; linked moves: safe-links tests.
// Doc: docs/conventions/ui.md#plan-mode-task-37
import { describe, expect, it } from 'vitest'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import type { Toolpath } from '../../../../core/toolpath/model'
import type { ToolpathEntry } from './model'
import { sceneToolpaths } from './plan-scene-toolpaths'

const path = (x: number): Toolpath =>
  ({ passes: [{ kind: 'rough', moves: [{ kind: 'line', to: [x, 0, -1], feed: 100 }] }] }) as never

const setup = {
  id: 's1',
  operations: ['a', 'b', 'c'].map((id) => ({ id, designOperationIds: [id] })),
} as unknown as SetupDTO
const plan = { design: { part: { operations: [] } }, setups: [setup] } as unknown as PlanDTO

const entry = (toolpath: Toolpath | null, stale = false): ToolpathEntry =>
  ({ toolpath, stale }) as unknown as ToolpathEntry

describe('sceneToolpaths (PW1)', () => {
  it('draws the setup’s toolpaths in order and leaves out operations without one', () => {
    const a = path(1)
    const c = path(3)
    const out = sceneToolpaths(
      plan,
      setup,
      {
        toolpaths: { a: entry(a), b: entry(null), c: entry(c, true) },
        links: [],
        pendingApply: false,
      },
      false,
    )
    expect(out.toolpaths).toEqual([a, c])
    expect(out.outdated).toEqual([false, true])
  })

  it('flags every toolpath outdated while the plan waits for Apply', () => {
    const out = sceneToolpaths(
      plan,
      setup,
      { toolpaths: { a: entry(path(1)), c: entry(path(3)) }, links: [], pendingApply: true },
      false,
    )
    expect(out.outdated).toEqual([true, true])
  })
})
