// DF637 (UX audit 2026-12-12 H5): the coordinate tool in Run on the simulated machine picks the
// simulated stock and the bed through invisible stand-ins.
import type { RootState } from '@react-three/fiber'
import { OrthographicCamera, Scene } from 'three'
import { describe, expect, it } from 'vitest'
import { coordTargetMesh, runCoordTargets } from './coord-targets'
import { createSnapPicker } from './snap-pick'

const envelope = {
  min: [-300, -300, -80] as const,
  max: [0, 0, 0] as const,
  home: [0, 0, 0] as const,
}
const simBox = { min: [-200, -150, -12] as const, max: [-100, -90, 0] as const }

/** A top view over the travel, 300 × 300 px for 300 × 300 mm (1 px per mm). */
function topPicker(scene: Scene) {
  const camera = new OrthographicCamera(-150, 150, 150, -150, 0.1, 1000)
  camera.position.set(-150, -150, 500)
  camera.lookAt(-150, -150, 0)
  camera.updateMatrixWorld()
  scene.updateMatrixWorld(true)
  const el = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 300 }),
  } as unknown as HTMLElement
  const state = { camera, scene, size: { width: 300, height: 300 } } as unknown as RootState
  return createSnapPicker(el, () => state)
}
/** Screen point (px) over work X, Y of the top view. */
const at = (x: number, y: number) => ({
  clientX: x + 300,
  clientY: -y,
  altKey: false,
  shiftKey: false,
})

describe('run coordinate targets (DF637)', () => {
  it('the simulated stock box, then the bed at the spoilboard top over the travel', () => {
    expect(runCoordTargets({ simBox, envelope, bedZ: -12 })).toEqual([
      { kind: 'simStock', box: simBox },
      { kind: 'bed', box: { min: [-300, -300, -12], max: [0, 0, -12] } },
    ])
    // no bed: the travel's floor; not connected: nothing
    expect(runCoordTargets({ envelope })[0]!.box.min[2]).toBe(-80)
    expect(runCoordTargets({})).toEqual([])
  })

  it('the picker reads the simulated stock top and the bed beside it (nothing without them)', () => {
    const empty = topPicker(new Scene())
    expect(empty.pick(at(-150, -120), { stock: null, snap: false })).toBeNull()

    const scene = new Scene()
    for (const t of runCoordTargets({ simBox, envelope, bedZ: -12 })) scene.add(coordTargetMesh(t))
    const picker = topPicker(scene)
    const onStock = picker.pick(at(-150, -120), { stock: null, snap: false })
    expect(onStock?.at[0]).toBeCloseTo(-150, 3)
    expect(onStock?.at[1]).toBeCloseTo(-120, 3)
    expect(onStock?.at[2]).toBeCloseTo(0, 6)
    const onBed = picker.pick(at(-50, -250), { stock: null, snap: false })
    expect(onBed?.at[2]).toBeCloseTo(-12, 6)
  })

  it('a stand-in is never drawn and takes no R3F pointer events', () => {
    const m = coordTargetMesh({ kind: 'bed', box: { min: [0, 0, 0], max: [1, 1, 0] } })
    expect((m.material as { visible: boolean }).visible).toBe(false)
    expect(m.userData['measure']).toBe('bed')
    const hits: unknown[] = []
    m.raycast({} as never, hits as never)
    expect(hits).toEqual([])
  })
})
