// @module-tag heavy
// Hardening DF938: Run's 3D view of a plan of several parts draws each part the plan cuts (named,
// `planned`) and the part on the shared stock it leaves out (dashed, `neighbours`), as Plan's does
// since DF919; a plan of one part keeps Design's frame (PF4).
// Doc: docs/plans/proposal-stock-and-part.md#plan-draws-every-parts-frame-df919
import { act, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { useModeScene } from '../ModePanels'
import { runStoreOf } from './run-store'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))

describe("Run's 3D view of a plan of several parts (DF938)", () => {
  it("draws each planned part's frame and the part left out", async () => {
    const s = await planSetup()
    await s.run('design.part.update', {
      partId: s.partId,
      name: 'Bracket',
      frame: { size: ['40', '40'], at: ['5', '10'] },
    })
    const added = async (name: string, at: string) => {
      const { partId } = (await s.run('design.part.add', {
        name,
        onStockOf: s.partId,
        frame: { size: ['20', '20'], at: [at, '10'] },
      })) as { partId: string }
      await s.run('design.facing.add', { partId, depth: '0.5' })
      return partId
    }
    const lid = await added('Lid', '50')
    const tag = await added('Tag', '75')
    await s.run('project.apply', {})
    const both = await s.create({ machineLibraryItemId: s.machineId, parts: [s.partId, lid] })
    const one = await s.create({ machineLibraryItemId: s.machineId, parts: [s.partId] })
    const bridge = createFakeBridge()
    bridge.bind(s.d)
    const shell = createShell(bridge)
    let scene: ReturnType<typeof useModeScene> | undefined
    function Probe(): null {
      scene = useModeScene('run')
      return null
    }
    render(
      <ShellProvider shell={shell}>
        <Probe />
      </ShellProvider>,
    )
    await waitFor(() => expect(shell.replica.getState().status).toBe('open'))
    act(() => runStoreOf(bridge).getState().setPlan(both))
    await waitFor(() => expect(scene?.partFrame?.planned).toBeDefined())
    const named = (rs: readonly { id: string; name: string; rect: unknown }[] | undefined) =>
      rs?.map((r) => [r.id, r.name, r.rect])
    expect(named(scene?.partFrame?.planned)).toEqual([
      [s.partId, 'Bracket', { x: 5, y: 10, length: 40, width: 40 }],
      [lid, 'Lid', { x: 50, y: 10, length: 20, width: 20 }],
    ])
    expect(named(scene?.partFrame?.neighbours)).toEqual([
      [tag, 'Tag', { x: 75, y: 10, length: 20, width: 20 }],
    ])
    expect(scene?.partFrame?.editable).toBe(false)
    // a plan of one part: Design's frame, as PF4 drew it
    act(() => runStoreOf(bridge).getState().setPlan(one))
    await waitFor(() => expect(scene?.partFrame?.planned).toBeUndefined())
  }, 60_000)
})
