/**
 * The coordinate tool's hover on a part of many edges (DF1188): 30 filleted pockets with 120 drills.
 * Doc: docs/conventions/ui.md#points-of-an-edge-df1188. Run: `npm run perf`.
 */
import type { RootState } from '@react-three/fiber'
import {
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
} from 'three'
import { expect, it } from 'vitest'
import { evaluatePart } from '../../../core/geometry/evaluate'
import { loadManifold } from '../../../core/geometry/manifold'
import { pocketGrid } from '../../../core/geometry/testing/stress-part'
import { hoveredEdge, worldEdges, type WorldEdge } from './edge-hover'
import { expandMesh } from './mesh'
import { createSnapPicker } from './snap-pick'

it('finds the hovered edge within a frame', async () => {
  const input = pocketGrid()
  const kernel = (await loadManifold()).unwrap()
  const mesh = kernel.withSolids((s) => evaluatePart(input, s)).unwrap()
  const t0 = performance.now()
  const edges = worldEdges({ mesh, geometry: () => input }, new Matrix4())
  const first = performance.now() - t0

  const size = { width: 1600, height: 1000 }
  const camera = new PerspectiveCamera(35, 1.6, 1, 2000)
  camera.position.set(150, -150, 350)
  camera.up.set(0, 0, 1)
  camera.lookAt(150, 100, 0)
  camera.updateMatrixWorld()
  const raycaster = new Raycaster()
  const times: number[] = []
  let held: WorldEdge | null = null
  let hovered = 0
  for (let i = 0; i < 2000; i++) {
    const px = [100 + ((i * 37) % 1400), 100 + ((i * 53) % 800)] as const
    const ndc = new Vector2((px[0] / size.width) * 2 - 1, 1 - (px[1] / size.height) * 2)
    raycaster.setFromCamera(ndc, camera)
    const t = performance.now()
    const h = hoveredEdge(edges, held, { camera, size, ray: raycaster.ray, px, maxDepth: Infinity })
    times.push(performance.now() - t)
    held = h?.edge ?? null
    if (h !== null) hovered++
  }
  times.sort((a, b) => a - b)

  // the whole pick, the ray through every triangle included
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(expandMesh(mesh).positions, 3))
  const m = new Mesh(g)
  m.userData = { measure: 'part', measureSolid: { mesh, geometry: () => input } }
  const scene = new Scene().add(m)
  scene.updateMatrixWorld(true)
  const el = { getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLElement
  const { pick } = createSnapPicker(el, () => ({ camera, scene, size }) as unknown as RootState)
  const picks: number[] = []
  for (let i = 0; i < 200; i++) {
    const e = { clientX: 100 + ((i * 37) % 1400), clientY: 100 + ((i * 53) % 800) }
    const t = performance.now()
    pick({ ...e, altKey: false, shiftKey: false }, { stock: null, snap: true, edges: true })
    picks.push(performance.now() - t)
  }
  picks.sort((a, b) => a - b)
  console.log(
    `${mesh.triangleSurface.length} triangles, ${edges.length} edges: first hover ${first.toFixed(1)} ms; ` +
      `then median ${times[1000]!.toFixed(3)} ms, p95 ${times[1900]!.toFixed(3)} ms; ` +
      `${hovered} of 2000 on an edge; ` +
      `whole pick median ${picks[100]!.toFixed(2)} ms, p95 ${picks[190]!.toFixed(2)} ms`,
  )
  expect(first).toBeLessThanOrEqual(400)
  expect(times[1900]!).toBeLessThanOrEqual(4)
})
