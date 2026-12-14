// @module-tag heavy
// DF234 LZ4: the laser's marks in the Plan and the Run scene: the strokes of the plan check, on the
// stock only, from the setup's work zero; a drag moves them; a V-bit's mark has none.
// Doc: docs/modes/alignment.md#laser-witness-marks
import { act, waitFor } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { laserPlan } from '../../../core/plan/laser-marks.fixture'
import { App } from '../App'
import { usePlanScene } from '../modes/plan/usePlanScene'
import { useRunScene } from '../modes/run/useRunScene'
import { createShell, ShellProvider } from '../shell/ShellContext'
import { createFakeBridge } from '../test/bridge'
import { renderUi } from '../test/render'
import type { RunScene } from '.'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('./Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

const probe: { plan: RunScene | null; run: RunScene | null } = { plan: null, run: null }
function SceneProbe(): null {
  const plan = usePlanScene('plan')
  const run = useRunScene('run')
  useEffect(() => {
    probe.plan = plan
    probe.run = run
  }, [plan, run])
  return null
}

it('Plan and Run draw what the beam burns, from the work zero', async () => {
  const p = await laserPlan()
  const { planId, setupId } = p
  // a V-bit's mark beside the laser's: no strokes
  await p.s.run('plan.aid.set', {
    planId,
    setupId,
    aid: { kind: 'witnessMark', at: ['30', '10'] },
  })
  await p.s.run('plan.setup.update', { planId, setupId, zero: { at: ['20', '10'] } })
  const bridge = createFakeBridge()
  bridge.bind(p.s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('plan')
  renderUi(
    <ShellProvider shell={shell}>
      <App />
      <SceneProbe />
    </ShellProvider>,
  )
  act(() => shell.ui.getState().select('plan', setupId))
  const handles = () => probe.plan?.aids?.handles ?? []
  await waitFor(() => expect(handles()).toHaveLength(3))
  // the golden program burns X10 Y0..4 and X90 Y56..60 with the zero in the corner
  const strokes = [
    [
      [
        [-10, -6],
        [-10, -10],
      ],
    ],
    [
      [
        [70, 46],
        [70, 50],
      ],
    ],
  ]
  expect(
    handles()
      .filter((h) => h.strokes !== undefined)
      .map((h) => h.strokes),
  ).toEqual(strokes)

  const [id] = p.marks
  act(() => probe.plan!.aids!.onDrag('start', id!, [-10, -6]))
  act(() => probe.plan!.aids!.onDrag('move', id!, [0, -6]))
  await waitFor(() =>
    expect(handles().find((h) => h.id === id)?.strokes).toEqual([
      [
        [0, -6],
        [0, -10],
      ],
    ]),
  )
  act(() => probe.plan!.aids!.onDrag('cancel', id!, [0, -6]))

  act(() => shell.ui.getState().setMode('run'))
  // on the faced surface, 0.5 mm below the zero
  await waitFor(() =>
    expect(probe.run?.laserMarks).toEqual(strokes.map((s) => ({ z: -0.5, strokes: s }))),
  )
})
