// @module-tag heavy
// Dismissed findings on the plan (hardening DF893 PR2, user TG #1055) against the fake bridge
// bound to a real project runtime: a hard warning's × stores its key on the plan
// (`plan.update { dismissed }`), it leaves the list and the status bar's count, shows behind
// "1 dismissed · Show" with Restore, and Restore brings it back. Errors have no ×.
// Doc: docs/conventions/ui.md#warnings-and-dfm, docs/plans/proposal-plan-ui-revamp.md
import { screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { opsOf, planSetup } from '../../../../core/plan/plan.fixture'
import { App } from '../../App'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { renderUi } from '../../test/render'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

describe('dismissed findings (DF893 PR2)', () => {
  it('a dismissed warning leaves the list and the count; Show lists it with Restore', async () => {
    const s = await planSetup()
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    // the drill over the machine's spindle range and feed: hard warnings (plan.machine)
    const drill1 = opsOf(s.plan(planId)).find((o) => o.designOperationIds[0] === 'drill1')!.id
    await s.run('plan.operation.update', {
      planId,
      planOperationId: drill1,
      passes: [
        { feeds: { overrides: { spindleSpeed: '40000', feedRate: '100', plungeRate: '9000' } } },
      ],
    })
    const bridge = createFakeBridge()
    bridge.bind(s.d)
    const shell = createShell(bridge)
    shell.ui.getState().setMode('plan')
    const r = renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    )
    await r.user.click(screen.getByRole('button', { name: 'Inspector' }))
    const inspector = () => screen.getByRole('complementary', { name: 'Inspector' })
    const list = () => within(inspector()).getByRole('list', { name: 'Plan checks' })
    const cards = () => [...list().querySelectorAll<HTMLElement>(':scope > li')]
    const hard = () => cards().filter((c) => c.dataset['tier'] === 'hard')
    await waitFor(() => expect(hard().length).toBeGreaterThan(0))
    const before = cards().length
    const hardBefore = hard().length
    // errors have no ×
    for (const c of cards().filter((x) => x.dataset['tier'] === 'error'))
      expect(within(c).queryByRole('button', { name: 'Dismiss' })).toBeNull()

    await r.user.click(within(hard()[0]!).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(cards().length).toBe(before - 1))
    expect(hard().length).toBe(hardBefore - 1)
    expect(s.plan(planId).dismissed?.length).toBeGreaterThan(0)
    const collapsed = within(inspector()).getByText(
      (_, el) => el?.tagName === 'P' && /^1 dismissed · Show$/.test(el.textContent ?? ''),
    )
    await r.user.click(within(collapsed).getByRole('button', { name: 'Show' }))
    const shown = cards().filter((c) => c.dataset['dismissed'] !== undefined)
    expect(shown).toHaveLength(1)
    await r.user.click(within(shown[0]!).getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(s.plan(planId).dismissed).toBeUndefined())
    await waitFor(() => expect(hard().length).toBe(hardBefore))
    expect(within(inspector()).queryByText(/dismissed ·/)).toBeNull()
  })
})
