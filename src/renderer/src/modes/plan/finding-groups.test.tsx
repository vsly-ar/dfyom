// Hardening DF182: plan findings repeated for every design operation of a clone group (one plan
// operation since DF146) or for every position planned on its own collapse into one row of the
// plan's checks, and into one message at a field with the count.
// Doc: docs/modes/features.md#findings-of-clone-groups-hardening-df182
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PartDTO } from '../../../../core/design/part.dto'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { WarningList } from '../../ui'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { fieldMessages } from './fieldMessages'
import {
  findingCards,
  operationWarningViews,
  planWarningCount,
  planWarningLabels,
  planWarningView,
} from './plan-warnings'
import { findingNames } from './model'

const op = (id: string, name: string, featureId: string, featureRole: string) => ({
  id,
  name,
  featureId,
  featureRole,
})

/** A hex recess hole and two clones (only what the labels read). */
const part = {
  operations: [
    op('hole1_hex', 'Bolt hole 1 · hex recess', 'hole1', 'hex'),
    op('clones1_2_hole1_hex', 'Bolt hole 1 · hex recess · 2', 'clones1', '2_hole1_hex'),
    op('clones1_3_hole1_hex', 'Bolt hole 1 · hex recess · 3', 'clones1', '3_hole1_hex'),
    op('pocket1', 'Pocket 1', undefined as never, undefined as never),
  ],
  features: [{ id: 'clones1', kind: 'clones', name: 'Clones 1', source: { featureId: 'hole1' } }],
} as unknown as PartDTO

const ids = part.operations.slice(0, 3).map((o) => o.id)
const plan = {
  id: 'plan1',
  design: { part },
  snapshots: [],
  setups: [
    {
      id: 's1',
      name: 'Top',
      operations: [
        { id: 'op1', designOperationIds: ids },
        { id: 'op2', designOperationIds: ['pocket1'] },
      ],
    },
  ],
} as unknown as PlanDTO

/** The core's corner-radius finding of each design operation of the group (plan.check). */
const corner = (operation: string): PlanWarning => ({
  code: 'plan.check',
  severity: 'warning',
  rule: 'cornerRadius',
  field: 'tool',
  planOperationId: 'op1',
  message: `tool radius 3 mm is above the smallest inside corner of ${operation} (0.8 mm)`,
  params: { operation, radius: 3, cornerRadius: 0.8 },
})

describe('plan findings of a clone group (DF182)', () => {
  it('one row for the group with its instances; another finding keeps its row', async () => {
    const select = vi.fn()
    const findings = [...ids.map(corner), { ...corner('pocket1'), planOperationId: 'op2' }]
    const { user } = renderUi(
      <WarningList
        labels={planWarningLabels}
        items={findings.map((w, i) => planWarningView(w, plan, select, i))}
      />,
    )
    const list = screen.getByRole('list', { name: 'Plan checks' })
    expect(list.querySelectorAll(':scope > li')).toHaveLength(2)
    const row = within(list).getByRole('button', { name: 'Bolt hole 1 · hex recess — 3 instances' })
    // the text names the source, once
    expect(
      within(list).getAllByText(/smallest inside corner of Bolt hole 1 · hex recess \(/),
    ).toHaveLength(1)
    await user.click(row)
    expect(select).toHaveBeenCalledWith('op1')
    await user.click(within(list).getByRole('button', { name: 'Show the 3 instances' }))
    const instances = within(list).getByRole('list', {
      name: 'Instances of Bolt hole 1 · hex recess',
    })
    expect(
      within(instances)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Bolt hole 1 · hex recess',
      'Bolt hole 1 · hex recess · 2',
      'Bolt hole 1 · hex recess · 3',
    ])
    await expectNoAxeViolations()
  })

  it('at the field: one message with the count', () => {
    const messages = fieldMessages(ids.map(corner), 'tool', 'mm', findingNames(plan), part)
    expect(messages).toHaveLength(1)
    expect(messages[0]!.text).toBe(
      'Tool radius 3.00 mm is above the smallest inside corner of Bolt hole 1 · hex recess (0.80 mm): that corner keeps the tool radius. (3 instances)',
    )
    // without the part (other callers) nothing changes
    expect(fieldMessages(ids.map(corner), 'tool', 'mm', findingNames(plan))).toHaveLength(3)
  })
})

describe('one cause in several places of an operation (DF761)', () => {
  const rest = (operation: string, u: number): PlanWarning => ({
    code: 'plan.restMaterial',
    severity: 'warning',
    rule: 'restMaterial',
    field: 'tool',
    planOperationId: 'op1',
    message: `4 mm² of ${operation} near (${u}, 5) stays uncut`,
    params: { operation, area: 4, u, v: 5 },
  })

  it('at the field: one message with every place’s sentence (DF804)', () => {
    const places = Array.from({ length: 25 }, (_, i) => rest(ids[0]!, i))
    const messages = fieldMessages(places, 'tool', 'mm', findingNames(plan), part)
    expect(messages).toHaveLength(1)
    expect(messages[0]!.title).toBe('Material left uncut')
    const { container } = renderUi(<div>{messages[0]!.text}</div>)
    expect(container.querySelectorAll('li')).toHaveLength(25)
    // another tier and another design operation are other messages, as in the Checks block
    const more = [
      ...places,
      { ...rest(ids[0]!, 1), severity: 'error' as const },
      rest('pocket1', 1),
    ]
    expect(fieldMessages(more, 'tool', 'mm', findingNames(plan), part)).toHaveLength(
      findingCards(more, plan, 'mm'),
    )
  })

  it('the count beside a list is its number of cards, by tier (DF803)', () => {
    const places = Array.from({ length: 25 }, (_, i) => rest(ids[0]!, i))
    const note = { ...rest(ids[0]!, 1), severity: 'info' as const }
    expect(planWarningCount([...places, note], plan)).toEqual({ errors: 0, warnings: 1, notes: 1 })
    expect(planWarningCount([], plan)).toEqual({ errors: 0, warnings: 0, notes: 0 })
  })

  it('is one card, a clone with its source; another design operation, field or tier keeps its own', () => {
    const places = [rest(ids[0]!, 1), rest(ids[0]!, 2), rest(ids[1]!, 30)]
    expect(findingCards(places, plan, 'mm')).toBe(1)
    expect(findingCards([...places, rest('pocket1', 1)], plan, 'mm')).toBe(2)
    expect(findingCards([...places, { ...rest(ids[0]!, 1), field: 'depth' }], plan, 'mm')).toBe(2)
    expect(findingCards([...places, { ...rest(ids[0]!, 1), severity: 'error' }], plan, 'mm')).toBe(
      2,
    )
    expect(findingCards([], plan, 'mm')).toBe(0)
  })

  it('a repeat group of instances (DF182) keeps its row and list', () => {
    const views = operationWarningViews(ids.map(corner), plan, 'mm')
    expect(findingCards(ids.map(corner), plan, 'mm')).toBe(1)
    expect(views.every((v) => v.group?.operations === undefined)).toBe(true)
  })
})
