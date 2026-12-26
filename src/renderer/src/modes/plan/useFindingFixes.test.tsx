// DF1439: "Face Plane 1 first" sends the design facing and moves it before the Line, as one gesture.
// Doc: docs/conventions/ui.md#warnings-and-dfm
import { screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { renderUi } from '../../test/render'
import type { FindingEdit } from './finding-fixes'
import { useFindingFixes } from './useFindingFixes'

const call = vi.hoisted(() => vi.fn())
vi.mock('./plan-store', () => ({ usePlanCommand: () => call }))

const plan = {
  id: 'plan1',
  design: { partId: 'part1', part: { operations: [{ id: 'pocket1' }, { id: 'line1' }] } },
  setups: [],
} as unknown as PlanDTO

const EDITS: readonly FindingEdit[] = [{ facePlane: 'plane1', before: 'line1' }]
function Host(): React.JSX.Element {
  const apply = useFindingFixes(plan)
  return <button onClick={() => apply?.(EDITS)}>Fix</button>
}
const fix = async () => {
  const { user } = renderUi(<Host />)
  await user.click(screen.getByRole('button', { name: 'Fix' }))
}

it('adds the facing and moves it before the operation, in one gesture', async () => {
  call.mockReset().mockResolvedValue({ ok: true, value: { operationId: 'facing1' } })
  await fix()
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2))
  const gesture = { gesture: expect.stringMatching(/^finding-fix-/) as unknown }
  expect(call.mock.calls).toEqual([
    ['design.facing.add', { partId: 'part1', on: 'plane1', depth: '0 mm' }, gesture],
    ['design.operation.move', { partId: 'part1', operationId: 'facing1', toIndex: 1 }, gesture],
  ])
  expect(call.mock.calls[0]![2]).toEqual(call.mock.calls[1]![2])
})

it('a refused facing moves nothing', async () => {
  call.mockReset().mockResolvedValue({ ok: false, error: {} })
  await fix()
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1))
})
