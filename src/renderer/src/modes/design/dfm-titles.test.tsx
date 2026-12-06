// Hardening DF228 RL10 (DFM cards): Design's DFM warning cards (the part's Warnings, the feature
// and Clones lists, the status-bar warnings popover) show a short title with the sentence behind
// an (i), as Plan's findings do; the subject link and the fix button stay.
// Doc: docs/modes/run-layout.md#implementation-rl10-dfm-cards
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { DfmWarning } from '../../../../core/geometry/model'
import { Popover, WarningList } from '../../ui'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { warningLabels, warningView } from './DesignInspector'
import type { DesignPart } from './model'

const part = {
  units: 'mm',
  dto: {
    id: 'part1',
    name: 'Part',
    operations: [{ id: 'pocket1', name: 'Pocket 1', kind: 'pocket' }],
    features: [],
  },
} as unknown as DesignPart

const corner: DfmWarning = {
  code: 'dfm.cornerTooSmall',
  severity: 'warning',
  message: 'core text',
  operation: 'pocket1',
  parameter: 'shape.cornerRadius',
  params: { cornerRadius: 1, toolRadius: 3.175 },
  suggestion: { relation: 'atLeast', value: 3.175 },
}

describe('Design DFM cards (DF228 RL10)', () => {
  it('in the status-bar popover: the title, the sentence in the (i) and the card description', async () => {
    const select = vi.fn()
    const apply = vi.fn()
    const { user } = renderUi(
      <Popover
        label="Warnings"
        title="Warnings"
        open
        initialFocus="panel"
        content={
          <WarningList labels={warningLabels} items={[warningView(corner, part, apply, select)]} />
        }
      >
        <button type="button">0 warnings</button>
      </Popover>,
    )
    const card = within(screen.getByRole('list', { name: 'Warnings' })).getByRole('listitem')
    expect(within(card).getByText('Corner tighter than any tool')).toBeVisible()
    expect(
      within(card).getByRole('button', { name: 'About Corner tighter than any tool' }),
    ).toBeInTheDocument()
    expect(card).toHaveAccessibleDescription(/^No tool can make this corner: the smallest end mill/)
    // the sentence is not on screen
    expect(
      within(card).queryByText(/^No tool can make this corner: the smallest end mill/),
    ).not.toBeVisible()
    // the subject link and the fix stay
    await user.click(within(card).getByRole('button', { name: 'Pocket 1' }))
    expect(select).toHaveBeenCalledWith('pocket1')
    await user.click(within(card).getByRole('button', { name: /^Use ≥/ }))
    expect(apply).toHaveBeenCalled()
    await expectNoAxeViolations()
  })
})
