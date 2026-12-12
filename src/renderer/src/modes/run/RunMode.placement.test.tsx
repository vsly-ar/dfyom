// @module-tag heavy
// Hardening DF620/DF621: X/Y zero in Run moves the setup's stock placement in the plan (one undo
// step), the toolpaths are generated again and the setup's reach findings show under "Stock on
// the machine" before Start; Undo restores the placement. Against the fake bridge with a real
// plan and the scripted virtual machine (run-mode.fixture.tsx).
// Doc: docs/modes/stock-placement.md#the-stock-follows-the-zero-df620
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { PLACE_FROM_ZERO } from '../../../../core/run/place-from-zero'
import { expectNoAxeViolations } from '../../test/render'
import { connectAndHome, renderRun } from './run-mode.fixture'

const ENVELOPE = { travel: [800, 800, 100], homingMask: 0, pullOff: 1, softLimits: true } as const

describe('Run mode: the stock follows the zero (DF620, DF621)', () => {
  it('zero X/Y far right: the placement follows, toolpaths regenerate, the reach finding shows', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    // 10 mm before the right end of the X travel, 10 mm from the front end
    t.machine.push({ envelope: ENVELOPE, mpos: [-10, -790, -50] })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    // Hardening DF627: X, its move landed, then Y: two moves (as two zeros further apart than the
    // debounce, which a loaded machine made of the e2e's quick X-then-Y), one chip, one Undo
    await t.user.click(screen.getByRole('button', { name: 'Set X zero' }))
    await waitFor(() => expect(t.plan().setups[0]!.placement).toEqual({ x: 790 }))
    const stock = await screen.findByRole('region', { name: 'Stock on the machine' })
    await within(stock).findByText('Stock moved')
    await t.user.click(screen.getByRole('button', { name: 'Set Y zero' }))
    await waitFor(() => expect(t.plan().setups[0]!.placement).toEqual({ x: 790, y: 10 }))
    expect(t.callsOf(PLACE_FROM_ZERO)).toEqual([
      expect.objectContaining({ axes: ['x'], workZero: [-10, -790], travelMin: [-800, -800] }),
      expect.objectContaining({ axes: ['y'], workZero: [-10, -790], travelMin: [-800, -800] }),
    ])
    await waitFor(() => expect(t.callsOf('plan.toolpath.generate')).toHaveLength(2))
    expect(within(stock).getAllByText('Stock moved')).toHaveLength(1)
    // the cut runs past the X reach there: listed before Start (no Start run? opened)
    const checks = await waitFor(() => {
      const el = stock.querySelector('[data-stock-reach-checks]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(checks.textContent).toMatch(/Cut past the X reach/)
    expect(t.callsOf('run.job.check')).toEqual([])
    await expectNoAxeViolations(stock)
    // Undo: the setup is unplaced again (it was before both moves), the toolpaths regenerate
    const generated = t.callsOf('plan.toolpath.generate').length
    await t.user.click(within(stock).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(t.plan().setups[0]!.placement).toBeUndefined())
    await waitFor(() =>
      expect(t.callsOf('plan.toolpath.generate').length).toBeGreaterThan(generated),
    )
    expect(within(stock).queryByText('Stock moved')).toBeNull()
  })

  it('a Z zero moves nothing; a finalized plan keeps its placement (comparison only)', async () => {
    const t = await renderRun({ plate: '10' })
    await connectAndHome(t)
    t.machine.push({ envelope: ENVELOPE, mpos: [-10, -790, -50] })
    await t.user.click(screen.getByRole('button', { name: 'Inspector' }))
    await t.user.click(screen.getByRole('button', { name: 'Set Z zero' }))
    await new Promise((r) => setTimeout(r, 500))
    expect(t.callsOf(PLACE_FROM_ZERO)).toEqual([])
    const planId = t.plan().id
    await t.s.toStatus(planId, 'finalized')
    await t.user.click(screen.getByRole('button', { name: 'Set X zero' }))
    await new Promise((r) => setTimeout(r, 500))
    expect(t.callsOf(PLACE_FROM_ZERO)).toEqual([])
    expect(t.plan().setups[0]!.placement).toBeUndefined()
  })
})
