// @module-tag heavy
// DF1359: Design draws the selected surface finish's area: it has no solid to colour, and the live
// outline is for pending edits only. Doc: docs/modes/surface-finish.md#ui
import { act, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { planSetup } from '../../../core/plan/plan.fixture'
import { App } from '../App'
import { createShell, ShellProvider } from '../shell/ShellContext'
import { createFakeBridge } from '../test/bridge'
import { renderUi } from '../test/render'
import type { OutlineLoop } from './mesh'

const drawn = vi.hoisted(() => ({ props: {} as { finishOutline?: unknown } }))
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']}>{children}</div>
  ),
}))
vi.mock('./ViewCube', () => ({ ViewCube: () => null }))
vi.mock('./Scene', () => ({
  Scene: (props: object) => {
    drawn.props = props
    return null
  },
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

it('the selected surface finish shows its shape on the face, another item none', async () => {
  const s = await planSetup()
  await s.run('design.surfaceFinish.add', {
    partId: s.partId,
    shape: { kind: 'circle', center: ['50', '30'], diameter: '20' },
  })
  const bridge = createFakeBridge()
  bridge.bind(s.d)
  const shell = createShell(bridge)
  shell.ui.getState().setMode('design')
  renderUi(
    <ShellProvider shell={shell}>
      <App />
    </ShellProvider>,
  )
  act(() => shell.ui.getState().select('design', 'finish1'))
  const loops = () => drawn.props.finishOutline as readonly OutlineLoop[] | null
  await waitFor(() => expect(loops()).toHaveLength(1))
  const far = loops()![0]!.map((p) => Math.hypot(p[0] - 50, p[1] - 30))
  expect(Math.min(...far)).toBeGreaterThan(9.9)
  expect(Math.max(...far)).toBeCloseTo(10, 6)
  act(() => shell.ui.getState().select('design', 'pocket1'))
  await waitFor(() => expect(loops()).toBeNull())
})
