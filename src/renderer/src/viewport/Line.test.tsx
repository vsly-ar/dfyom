// The viewport's fat line (hardening DF908): a re-render with a new points array of the same
// values keeps the geometry and the material (drei's `Line` rebuilt the geometry and disposed the
// material, so three dropped its shader program and the next frame compiled it again); new
// values rebuild the geometry only; the material goes with the line.
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import { act, createRoot, type ReconcilerRoot } from '@react-three/fiber'
import { Vector2, Vector3 } from 'three'
import { LineMaterial, LineSegmentsGeometry } from 'three-stdlib'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Line, linePositions } from './Line'

// R3F's own reconciler: its updates are awaited in `act`
beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

/** A stand-in for the WebGL renderer: the root only sizes it (no frame is drawn). */
function fakeGl(): never {
  return {
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {},
    dispose: () => {},
    forceContextLoss: () => {},
    domElement: document.createElement('canvas'),
    shadowMap: {},
    xr: { enabled: false, addEventListener: () => {}, removeEventListener: () => {} },
    info: {},
  } as never
}

let root: ReconcilerRoot<HTMLCanvasElement> | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.restoreAllMocks()
})

async function draw(points: [number, number, number][]): Promise<void> {
  if (root === undefined) {
    root = createRoot(document.createElement('canvas'))
    await root.configure({
      gl: fakeGl,
      frameloop: 'never',
      size: { width: 100, height: 100, top: 0, left: 0 },
    })
  }
  await act(async () => {
    root!.render(<Line points={points} dashed color="red" />)
  })
}

it('keeps its geometry and material while the points hold the same values', async () => {
  const disposeMaterial = vi.spyOn(LineMaterial.prototype, 'dispose')
  const disposeGeometry = vi.spyOn(LineSegmentsGeometry.prototype, 'dispose')
  const square = (): [number, number, number][] => [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ]
  await draw(square())
  await draw(square())
  await draw(square())
  expect(disposeGeometry).not.toHaveBeenCalled()
  expect(disposeMaterial).not.toHaveBeenCalled()
  // moved: a new geometry, the old one disposed, the material (and its program) kept
  await draw([
    [0, 0, 0],
    [2, 0, 0],
  ])
  expect(disposeGeometry).toHaveBeenCalledTimes(1)
  expect(disposeMaterial).not.toHaveBeenCalled()
  await act(async () => root!.unmount())
  root = undefined
  expect(disposeMaterial).toHaveBeenCalledTimes(1)
})

it('flattens points as drei does', () => {
  expect(linePositions([new Vector3(1, 2, 3), new Vector2(4, 5), [6, 7], [8, 9, 10]])).toEqual([
    1, 2, 3, 4, 5, 0, 6, 7, 0, 8, 9, 10,
  ])
})
