// Run's stock corner line (hardening DF198 SP4): the corner and the planned placement, the info
// notice when a placed axis is off by more than 0.5 mm, Save while editable, the comparison only
// for a finalized plan or a tile copy, "matches" once saved, axe. DF198 BH5: the drift names the
// bed bolts it brings closer to the cut.
// Doc: docs/modes/stock-placement.md#ui-sketch
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { placementDrift } from '../../../../core/run/stock-corner'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { StockCornerView } from './StockCorner'
import type { RunStockCorner } from './useStockCorner'

const setup = (extra: object = {}): SetupDTO =>
  ({
    id: 'setup-1',
    name: 'Top',
    workOffset: 'G54',
    operations: [],
    ...extra,
  }) as unknown as SetupDTO

function value(
  s: SetupDTO,
  corner = { x: 22.8, y: 41 },
  editable = true,
  bolts: readonly string[] = [],
): RunStockCorner {
  return {
    plan: { id: 'plan-1' } as PlanDTO,
    setup: s,
    corner,
    drift: placementDrift(corner, s.placement).map((d) => ({ ...d, bolts })),
    jumps: [],
    editable,
    copy: (s.tile?.index ?? 0) > 0,
  }
}

describe('StockCornerView', () => {
  it('shows the corner and the plan, and saves it as the placement', async () => {
    const onSave = vi.fn(async () => undefined)
    const { user } = renderUi(
      <StockCornerView
        value={value(setup({ placement: { x: 22.8 } }))}
        units="mm"
        onSave={onSave}
      />,
    )
    const region = screen.getByRole('region', { name: 'Stock on the machine' })
    expect(region.textContent).toContain('Stock corner X 22.800 Y 41.000 mm')
    expect(region.textContent).toContain('Planned X 22.800 mm · Y anywhere')
    // within 0.5 mm: no notice
    expect(screen.queryByRole('status')).toBeNull()
    await user.click(screen.getByRole('button', { name: "Save as the setup's placement" }))
    expect(onSave).toHaveBeenCalledOnce()
    await expectNoAxeViolations()
  })

  it('turns into an info notice when the stock sits off the plan', async () => {
    renderUi(
      <StockCornerView
        value={value(setup({ placement: { x: 22.8 } }), { x: 28.8, y: 41 })}
        units="mm"
        onSave={vi.fn(async () => undefined)}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain(
      'The stock sits 6.000 mm further right than planned: cuts near the X reach may be out of reach.',
    )
    await expectNoAxeViolations()
  })

  it('names the bed bolts the drift brings closer to the cut (DF198 BH5)', async () => {
    renderUi(
      <StockCornerView
        value={value(setup({ placement: { x: 22.8 } }), { x: 28.8, y: 41 }, true, ['O2', 'O10'])}
        units="mm"
        onSave={vi.fn(async () => undefined)}
      />,
    )
    expect(screen.getByText('Bolts O2, O10')).toBeVisible()
    expect(screen.getByRole('status').textContent).toContain(
      'The bolts in O2 and O10 are 6.000 mm closer to the cut than in the plan',
    )
    await expectNoAxeViolations()
  })

  it('compares only on a finalized plan or a tile copy; says when it matches', () => {
    const { unmount } = renderUi(
      <StockCornerView
        value={value(setup({ placement: { x: 20 } }), undefined, false)}
        units="mm"
        onSave={vi.fn(async () => undefined)}
      />,
    )
    expect(screen.queryByRole('button', { name: "Save as the setup's placement" })).toBeNull()
    expect(screen.getByText('Comparison only')).toBeVisible()
    // DF228 RL4: the sentence is the (i)'s
    expect(
      screen.getByRole('button', {
        name: /^About /,
        description: 'The plan is not editable: the comparison only.',
      }),
    ).toBeTruthy()
    unmount()
    renderUi(
      <StockCornerView
        value={value(setup({ placement: { x: 22.8, y: 41 } }))}
        units="mm"
        onSave={vi.fn(async () => undefined)}
      />,
    )
    expect(screen.queryByRole('button', { name: "Save as the setup's placement" })).toBeNull()
    expect(screen.getByText('Placement matches')).toBeTruthy()
  })
})
