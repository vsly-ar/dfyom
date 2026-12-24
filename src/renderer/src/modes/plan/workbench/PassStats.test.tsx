// DF257: the Passes tab's toolpath numbers: the pass and the operation beside it, Not generated,
// Outdated, inch, the (i), the serial wait (DF1043); axe.
// Doc: docs/plans/proposal-plan-workbench.md#pass-stats-df257
import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { generateFacing } from '../../../../../core/toolpath/facing'
import type { Toolpath } from '../../../../../core/toolpath/model'
import { endMill, facingInput } from '../../../../../core/toolpath/testing/fixtures'
import { expectNoAxeViolations, renderUi } from '../../../test/render'
import { PassStats, passStatsSummary, statLength } from './PassStats'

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
    expect(within(region()).queryByRole('rowheader', { name: 'Serial wait' })).toBeNull()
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

  it('the serial wait (DF1043) shows when it rounds to a second or more', () => {
    const waits = (s: number): Toolpath => ({
      ...clear,
      stats: { ...clear.stats, starvedSeconds: s },
    })
    const { unmount } = renderUi(
      <PassStats toolpath={waits(12.4)} passType="clear" outdated={false} units="mm" />,
    )
    expect(row('Serial wait')).toHaveTextContent('Serial wait+12 s')
    unmount()
    renderUi(<PassStats toolpath={waits(0.2)} passType="clear" outdated={false} units="mm" />)
    expect(within(region()).queryByRole('rowheader', { name: 'Serial wait' })).toBeNull()
  })

  it('no toolpath: Not generated', () => {
    renderUi(<PassStats toolpath={undefined} passType="clear" outdated={false} units="mm" />)
    expect(within(stats()).getByText('Not generated')).toBeVisible()
    expect(within(stats()).queryByRole('table')).toBeNull()
  })

  // DF1402: docs/modes/plan-v0.3.md#a-pass-with-nothing-to-cut-df1402
  it('a pass the toolpath has no cut of: Nothing to cut, dashes beside the operation, why in the (i)', async () => {
    const { user } = renderUi(
      <PassStats toolpath={clear} passType="walls" outdated={false} units="mm" />,
    )
    expect(within(stats()).getByText('Nothing to cut')).toBeVisible()
    expect(within(stats()).queryByText('Not generated')).toBeNull()
    expect(row('Time')).toHaveTextContent(/^Time–\d/)
    await user.hover(within(stats()).getByRole('button', { name: 'About toolpath numbers' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/left nothing for it/)
    await expectNoAxeViolations()
  })

  it('a toolpath without a cut: Nothing to cut, no table; Outdated beside it', () => {
    const none: Toolpath = { ...clear, passes: [] }
    renderUi(<PassStats toolpath={none} passType={undefined} outdated units="mm" />)
    expect(within(stats()).getByText('Nothing to cut')).toBeVisible()
    expect(within(stats()).getByText('Outdated')).toBeVisible()
    expect(within(stats()).queryByRole('table')).toBeNull()
  })

  it('the closed group says the same', () => {
    expect(passStatsSummary(null, 'walls', false)).toBe('Not generated')
    expect(passStatsSummary(clear, 'walls', false)).toBe('Nothing to cut')
    expect(passStatsSummary(clear, 'walls', true)).toBe('Nothing to cut · Outdated')
    // a pass with a tool of its own: its toolpath is all its own, whatever its passes are named
    expect(passStatsSummary(clear, undefined, false)).toMatch(/^\d/)
    // one that names no passes is the shown pass's
    expect(passStatsSummary(tp, 'walls', false)).toBe(passStatsSummary(clear, 'clear', false))
  })

  it('statLength: 0.01 mm, 0.0001 in, a true minus', () => {
    expect(statLength(-3.165, 'mm')).toBe('−3.17 mm')
    expect(statLength(25.4, 'inch')).toBe('1 in')
    expect(statLength(-0.001, 'mm')).toBe('0 mm')
  })
})
