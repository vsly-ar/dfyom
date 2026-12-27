// The plan scene while the Simulation view plays (DF1562): a frame moves the tool, and the pose and
// the fixture stay the same objects. The viewport frames and checks its view again for a new pose;
// one made at every frame ran into React's update limit (error 185).
import { act, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, expect, it } from 'vitest'
import { tiltedPlan } from '../../../../core/plan/tilted.fixture'
import { createShell, ShellProvider } from '../../shell/ShellContext'
import { createFakeBridge } from '../../test/bridge'
import { renderUi } from '../../test/render'
import type { RunScene } from '../../viewport'
import { usePlanScene } from './usePlanScene'
import { planSimStore, resetPlanSimStore } from './workbench/sim/plan-sim-store'

const probe: { scene: RunScene | null } = { scene: null }
function SceneProbe(): null {
  const scene = usePlanScene('plan')
  useEffect(() => {
    probe.scene = scene
  }, [scene])
  return null
}

afterEach(() => resetPlanSimStore())

it('a frame of play moves the tool and keeps the pose and the fixture of a tilted setup', async () => {
  const t = await tiltedPlan()
  const tilted = t.d.doc.plans[t.planId]!.setups.find((s) => s.plane !== undefined)!
  const bridge = createFakeBridge()
  bridge.bind(t.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  renderUi(
    <ShellProvider shell={shell}>
      <SceneProbe />
    </ShellProvider>,
  )
  act(() => shell.ui.getState().select('plan', tilted.id))
  await waitFor(() => expect(probe.scene?.pose).toBeDefined())
  const frame = (time: number) =>
    act(() =>
      planSimStore().setState({ active: true, stockId: 'sim', time, tip: [time, 0, 5] as const }),
    )
  frame(1)
  await waitFor(() => expect(probe.scene?.tool).toEqual([1, 0, 5]))
  const { pose, fixture } = probe.scene!
  expect(fixture).toBeDefined()
  frame(2)
  await waitFor(() => expect(probe.scene?.tool).toEqual([2, 0, 5]))
  expect(probe.scene!.pose).toBe(pose)
  expect(probe.scene!.fixture).toBe(fixture)
})
