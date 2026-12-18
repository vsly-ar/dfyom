// DF891 PM3: the slope pass's Margin row in the Passes tab: the margin (a length, default 0) and
// four toggles by part side; each writes its own param of the pass (one update), the toggles show
// what the pass stores (remembered per pass); axe.
// Doc: docs/modes/sloped-floor.md#pass-margin-df891
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { fieldContext } from '../../../../core/design/operation'
import { Quantity } from '../../../../core/quantity/quantity'
import type { FlatOperation } from '../../../../core/plan/passes/persisted'
import type { PlanDTO, StrategyDTO } from '../../../../core/plan/plan.dto'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import type { PlanOperationView } from './model'
import { StrategyGroup } from './StrategyGroup'

const plan = {
  id: 'plan1',
  design: { part: { operations: [{ id: 'pocket1', kind: 'pocket' }], features: [] } },
  snapshots: [],
  setups: [],
} as unknown as PlanDTO

function group(stored: Partial<StrategyDTO>, onUpdate = vi.fn()) {
  const view = {
    id: 'op1_slope',
    kind: 'pocket',
    designOperationIds: ['pocket1'],
    // the row's resolved params (`decorStrategyView`: the sides joined)
    strategy: {
      scallop: 0.05,
      stockAxial: 0,
      ...(stored.margin === undefined ? {} : { margin: 2.5 }),
      ...(stored.marginSides === undefined ? {} : { marginSides: stored.marginSides.join(',') }),
    },
    throughDepth: null,
  } as unknown as PlanOperationView
  const op = { id: 'op1', strategy: stored } as unknown as FlatOperation
  const r = renderUi(
    <StrategyGroup
      plan={plan}
      op={op}
      view={view}
      units="mm"
      readOnly={false}
      findings={[]}
      passKeys={['scallop', 'angle', 'stockAxial', 'margin', 'marginSides']}
      slope
      title="Slope finish"
      onUpdate={onUpdate}
      onCancelGesture={() => Promise.resolve(false)}
    />,
  )
  return { ...r, onUpdate }
}

describe('the slope pass Margin row (DF891 PM3)', () => {
  it('default 0 mm and no side; a side toggle writes the sides, the margin its length', async () => {
    const { user, container, onUpdate } = group({})
    const margin = screen.getByLabelText('Margin', { selector: 'input' })
    expect(margin).toHaveValue('0 mm')
    const sides = screen.getByRole('group', { name: 'Margin sides' })
    for (const name of ['Left', 'Right', 'Front', 'Back'])
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false')
    expect(sides).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Front' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ strategy: { marginSides: 'vMin' } }, undefined)
    await user.clear(margin)
    await user.type(margin, '2.5{Enter}')
    expect(onUpdate).toHaveBeenLastCalledWith({ strategy: { margin: '2.5' } }, undefined)
    await expectNoAxeViolations(container)
  })

  it('shows what the pass stores; toggles add in side order, the last off clears', async () => {
    const { user, onUpdate, unmount } = group({
      margin: Quantity.parse('2.5 mm', fieldContext('length', 'mm')).unwrap().toDTO() as never,
      marginSides: ['vMax'],
    })
    expect(screen.getByLabelText('Margin', { selector: 'input' })).toHaveValue('2.5 mm')
    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Left' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ strategy: { marginSides: 'uMin,vMax' } }, undefined)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ strategy: { marginSides: null } }, undefined)
    unmount()
    // another pass: its own sides
    group({ marginSides: ['uMin', 'uMax'] })
    expect(screen.getByRole('button', { name: 'Left' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Right' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Back' })).toHaveAttribute('aria-pressed', 'false')
  })
})
