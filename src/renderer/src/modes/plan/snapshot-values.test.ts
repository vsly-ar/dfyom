// Typed reads of a plan's library copies (PW1): a copy's values only when it is of the asked kind,
// so a wrong or missing id never reads another kind's fields.
// Doc: docs/plans/proposal-plan-workbench.md#slices
import { describe, expect, it } from 'vitest'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { machineValues, stockValues, toolValues } from './snapshot-values'

const plan = {
  machine: 'm1',
  design: { part: { stock: 'st1' } },
  snapshots: [
    { id: 't1', kind: 'tool', values: { kind: 'tool', name: 'Flat 6', presets: [] } },
    { id: 'm1', kind: 'machine', values: { kind: 'machine', name: 'X3 router' } },
    {
      id: 'st1',
      kind: 'stock',
      values: { kind: 'stock', name: 'Maple', material: { class: 'hardwood' } },
    },
  ],
} as unknown as PlanDTO

describe('snapshot values (PW1)', () => {
  it('reads a copy of the asked kind', () => {
    expect(toolValues(plan, 't1')?.name).toBe('Flat 6')
    expect(machineValues(plan)?.name).toBe('X3 router')
    expect(stockValues(plan)?.material.class).toBe('hardwood')
  })

  it('reads nothing for a missing id, no id or a copy of another kind', () => {
    expect(toolValues(plan, undefined)).toBeUndefined()
    expect(toolValues(plan, 'nope')).toBeUndefined()
    expect(toolValues(plan, 'm1')).toBeUndefined()
    expect(machineValues({ ...plan, machine: 't1' })).toBeUndefined()
    expect(machineValues({ ...plan, machine: undefined })).toBeUndefined()
  })
})
