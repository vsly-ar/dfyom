// Hardening DF228 RL10 (findings): Plan's finding cards (setup checks, an operation's Checks, the
// status-bar warnings popover) show a short title with the sentence behind an (i); the export
// dialog keeps the sentence under the title.
// Doc: docs/modes/run-layout.md#implementation-rl10-findings
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { Popover, WarningList } from '../../ui'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { planWarningLabels, planWarningView } from './plan-warnings'

const plan = {
  id: 'plan1',
  design: { part: { operations: [{ id: 'pocket1', name: 'Pocket 1' }], features: [] } },
  snapshots: [],
  setups: [
    {
      id: 's1',
      name: 'Top',
      operations: [{ id: 'op1', name: 'Pocket 1', designOperationIds: ['pocket1'] }],
    },
  ],
} as unknown as PlanDTO

const insert: PlanWarning = {
  code: 'plan.workholding.bedInsert',
  severity: 'warning',
  rule: 'bedInsert',
  field: 'strategy.breakthrough',
  planOperationId: 'op1',
  message: 'Pocket 1 breaks through over bed hole C3 (flush inserts)',
  params: { setupId: 's1', holes: 'C3', lowestZ: -20.3, x: 10, y: 20 },
}

const power: PlanWarning = {
  code: 'feeds.powerSkipped',
  severity: 'info',
  rule: 'feeds.powerSkipped',
  message: 'Machine spindle power is not set, so the power check is skipped.',
  params: {},
}

describe('Plan finding cards (DF228 RL10)', () => {
  it('in the status-bar popover: titles, the sentence in the (i) and the card description', async () => {
    const select = vi.fn()
    const { user } = renderUi(
      <Popover
        label="Plan checks"
        title="Plan checks"
        open
        content={
          <WarningList
            labels={planWarningLabels}
            items={[insert, power].map((w, i) => planWarningView(w, plan, select, i))}
          />
        }
      >
        <button type="button">Checks</button>
      </Popover>,
    )
    const list = screen.getByRole('list', { name: 'Plan checks' })
    const [first, second] = within(list).getAllByRole('listitem')
    expect(within(first!).getByText('Breakthrough over C3')).toBeVisible()
    expect(first).toHaveAccessibleDescription(/breaks through to Z -20\.30 mm over bed hole C3/)
    expect(within(second!).getByText('Spindle power not set')).toBeVisible()
    expect(
      within(second!).getByRole('button', { name: 'About Spindle power not set' }),
    ).toBeInTheDocument()
    expect(second).toHaveAccessibleDescription(
      'Machine spindle power is not set, so the power check is skipped.',
    )
    // the operation link stays
    await user.click(within(first!).getByRole('button', { name: 'Pocket 1' }))
    expect(select).toHaveBeenCalledWith('op1')
    await expectNoAxeViolations()
  })
  it('names the setup of a setup finding when the plan has several', () => {
    const two = {
      ...plan,
      setups: [...plan.setups, { id: 's2', name: 'Bottom', operations: [] }],
    } as unknown as PlanDTO
    const none = (setupId: string): PlanWarning => ({
      code: 'plan.workholding.none',
      severity: 'info',
      rule: 'none',
      message: 'No workholding',
      params: { setupId },
    })
    const views = [none('s1'), none('s2')].map((w, i) => planWarningView(w, two, undefined, i))
    expect(views.map((v) => [v.title, v.subject])).toEqual([
      ['No workholding', 'Top'],
      ['No workholding', 'Bottom'],
    ])
    // one setup: the title is enough
    expect(planWarningView(none('s1'), plan).subject).toBeUndefined()
  })
})
