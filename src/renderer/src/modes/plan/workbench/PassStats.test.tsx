// DF257: the Passes tab's toolpath numbers: the pass and the operation beside it, Not generated,
// Outdated, inch, the (i); axe.
// Doc: docs/plans/proposal-plan-workbench.md#pass-stats-df257
import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { generateFacing } from '../../../../../core/toolpath/facing'
import type { Toolpath } from '../../../../../core/toolpath/model'
import { endMill, facingInput } from '../../../../../core/toolpath/testing/fixtures'
import { expectNoAxeViolations, renderUi } from '../../../test/render'
import { PassStats, statLength } from './PassStats'

const tp = generateFacing(
  facingInput({ length: 30, width: 20, thickness: 10 }, endMill(10), {
    strategy: { pattern: 'oneWay', axis: 'x', overshoot: 1, direction: 'climb' },
    operation: { kind: 'facing', id: 'facing1', depth: 1 },
  }),
).unwrap()
const clear: Toolpath = { ...tp, passes: tp.passes.map((p) => ({ ...p, passId: 'clear' })) }

const stats = () => document.querySelector<HTMLElement>('[data-pass-stats]')!
const region = () => screen.getByRole('table', { name: 'toolpath numbers' })
const row = (name: string) =>
  within(region()).getByRole('rowheader', { name }).closest('tr') as HTMLElement

describe('PassStats (DF257)', () => {
  it('a one-pass operation: one column of its numbers; the (i) explains them', async () => {
    renderUi(<PassStats toolpath={clear} passType="clear" outdated={false} units="mm" />)
    expect(within(region()).queryByRole('columnheader')).toBeNull()
    expect(row('Levels')).toHaveTextContent('Levels2')
    expect(row('Z')).toHaveTextContent('Z−1 … 10 mm')
    expect(row('Time')).toHaveTextContent(/Time\d/)
    expect(within(region()).queryByRole('rowheader', { name: 'Holes' })).toBeNull()
    expect(within(stats()).getByRole('button', { name: 'About toolpath numbers' })).toBeVisible()
    await expectNoAxeViolations()
  })

  it('a pass of several: Pass and Operation columns', async () => {
    const [first, ...rest] = clear.passes
    const two: Toolpath = {
      ...clear,
      passes: [first!, ...rest.map((p) => ({ ...p, passId: 'floor' }))],
    }
    renderUi(<PassStats toolpath={two} passType="clear" outdated units="mm" />)
    expect(
      within(region())
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual(['Pass', 'Operation'])
    expect(within(stats()).getByText('Outdated')).toBeVisible()
    await expectNoAxeViolations()
  })

  it('no toolpath: Not generated', () => {
    renderUi(<PassStats toolpath={undefined} passType="clear" outdated={false} units="mm" />)
    expect(within(stats()).getByText('Not generated')).toBeVisible()
    expect(within(stats()).queryByRole('table')).toBeNull()
  })

  it('statLength: 0.01 mm, 0.0001 in, a true minus', () => {
    expect(statLength(-3.165, 'mm')).toBe('−3.17 mm')
    expect(statLength(25.4, 'inch')).toBe('1 in')
    expect(statLength(-0.001, 'mm')).toBe('0 mm')
  })
})
