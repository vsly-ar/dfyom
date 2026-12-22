// DF1188: the coordinate tool hovers the part's own edges and picks their points.
// Doc: docs/conventions/ui.md#points-of-an-edge-df1188
import type { RootState } from '@react-three/fiber'
import { BufferAttribute, BufferGeometry, Mesh, OrthographicCamera, Scene } from 'three'
import { beforeAll, describe, expect, it } from 'vitest'
import { evaluatePart } from '../../../core/geometry/evaluate'
import { loadManifold } from '../../../core/geometry/manifold'
import type { PartGeometryInput } from '../../../core/geometry/model'
import type { SolidKernel } from '../../../core/geometry/solid-port'
import { expectOk } from '../../../shared/testing/result'
import type { MeasureSolid } from './edge-hover'
import { expandMesh } from './mesh'
import { createSnapPicker } from './snap-pick'

const input: PartGeometryInput = {
  stock: { length: 100, width: 100, thickness: 20 },
  operations: [
    {
      kind: 'pocket',
      id: 'pocket1',
      onZ: 0,
      shape: {
        center: [50, 50],
        contour: { kind: 'rectangle', length: 60, width: 40, cornerRadius: 15 },
      },
      depth: 5,
      floorRadius: 0,
    },
    {
      kind: 'drilling',
      id: 'drill1',
      onZ: -5,
      center: [50, 50],
      diameter: 20,
      bottom: { kind: 'flat', depth: 5 },
    },
  ],
}

let kernel: SolidKernel
beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

/** A top view of the part, 10 px per mm. */
function picker() {
  const mesh = expectOk(kernel.withSolids((s) => evaluatePart(input, s)))
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(expandMesh(mesh).positions, 3))
  const m = new Mesh(g)
  m.userData['measure'] = 'part'
  m.userData['measureSolid'] = { mesh, geometry: () => input } satisfies MeasureSolid
  const scene = new Scene().add(m)
  const camera = new OrthographicCamera(-50, 50, 50, -50, 0.1, 1000)
  camera.position.set(50, 50, 500)
  camera.lookAt(50, 50, 0)
  camera.updateMatrixWorld()
  scene.updateMatrixWorld(true)
  const el = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 1000 }),
  } as unknown as HTMLElement
  const state = { camera, scene, size: { width: 1000, height: 1000 } } as unknown as RootState
  const p = createSnapPicker(el, () => state)
  return (x: number, y: number, more: { altKey?: boolean; edges?: boolean } = {}) =>
    p.pick(
      { clientX: 10 * x, clientY: 1000 - 10 * y, altKey: more.altKey ?? false, shiftKey: false },
      { stock: null, snap: true, edges: more.edges ?? true },
    )
}
const near = (at: readonly number[] | undefined, want: readonly number[]) =>
  want.forEach((v, i) => expect(at![i]).toBeCloseTo(v, 4))

describe('the edge under the pointer (DF1188)', () => {
  it('shows an edge with its points, away from them too', () => {
    const pick = picker()
    // the pocket's front side runs from x = 35 to 65
    const h = pick(42, 30.3)!
    expect(h.kind).toBeNull()
    expect(h.edge!.marks.map((m) => m.kind).sort()).toEqual(['end', 'end', 'midpoint'])
    const mid = pick(50.4, 30.3)!
    expect(mid.kind).toBe('midpoint')
    near(mid.at, [50, 30, 0])
    const end = pick(35.2, 30.2)!
    expect(end.kind).toBe('end')
    near(end.at, [35, 30, 0])
  })

  it('reaches the centre of an arc away from the edge, then lets it go', () => {
    const pick = picker()
    const onArc = pick(35 - 15 * Math.cos(0.5), 45 - 15 * Math.sin(0.5))!
    expect(onArc.edge!.marks.map((m) => m.kind).sort()).toEqual([
      'centre',
      'end',
      'end',
      'midpoint',
    ])
    // on the way over the floor the edge stays
    expect(pick(30, 40)!.edge).toBe(onArc.edge)
    const centre = pick(35.2, 45.2)!
    expect(centre.kind).toBe('centre')
    near(centre.at, [35, 45, 0])
    expect(pick(45, 60.5)!.edge).toBeUndefined()
  })

  it('offers the quadrants of a hole, and its centre without its rim', () => {
    const pick = picker()
    const centre = pick(50.1, 50.1)!
    expect(centre.kind).toBe('centre')
    near(centre.at, [50, 50, -5])
    const quadrant = pick(60.2, 50.3)!
    expect(quadrant.kind).toBe('quadrant')
    near(quadrant.at, [60, 50, -5])
    expect(quadrant.edge!.marks.filter((m) => m.kind === 'quadrant')).toHaveLength(4)
  })

  it('places freely with Alt, and leaves the measure tool as it was', () => {
    const pick = picker()
    expect(pick(50.4, 30.3, { altKey: true })).toMatchObject({ kind: null })
    expect(pick(50.4, 30.3, { altKey: true })!.edge).toBeUndefined()
    expect(pick(42, 30.3, { edges: false })!.edge).toBeUndefined()
  })
})
