// Spec: docs/conventions/ui.md#selecting-in-a-large-plan-df1501
import { BufferAttribute, BufferGeometry, EdgesGeometry } from 'three'
import { describe, expect, it } from 'vitest'
import { creaseEdges } from './feature-edges'
import { CREASE_ANGLE_DEG, expandMesh, type ViewportMesh } from './mesh'

/** Deterministic numbers in 0…1. */
function numbers(seed: number): () => number {
  let s = seed
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

/** Boxes, bumpy sheets, doubled vertices, slivers and triangles on each other. */
function someMesh(seed: number): ViewportMesh {
  const r = numbers(seed)
  const p: number[] = []
  const ix: number[] = []
  const surface: number[] = []
  const steps = 3 + Math.floor(r() * 8)
  const rough = r() < 0.5 ? 0 : r()
  for (let y = 0; y <= steps; y++)
    for (let x = 0; x <= steps; x++) p.push(x - steps / 2, y / 3, Math.round(r() * 2) * rough)
  const at = (x: number, y: number) => y * (steps + 1) + x
  for (let y = 0; y < steps; y++)
    for (let x = 0; x < steps; x++) {
      if (r() < 0.1) continue
      ix.push(at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y), at(x + 1, y + 1), at(x, y + 1))
      surface.push(x % 3, y % 2)
    }
  // the same places again as vertices of their own, a hair beside, and faces there twice
  const n = p.length / 3
  for (let i = 0; i < 20; i++) {
    const tri = [0, 1, 2].map(() => {
      const v = Math.floor(r() * n)
      p.push(p[3 * v]! + (r() - 0.5) * 2e-4, p[3 * v + 1]!, p[3 * v + 2]!)
      return p.length / 3 - 1
    })
    ix.push(...tri)
    surface.push(2)
    if (r() < 0.3) {
      ix.push(...(r() < 0.5 ? tri : tri.reverse()))
      surface.push(1)
    }
  }
  return {
    positions: Float32Array.from(p),
    indices: Uint32Array.from(ix),
    triangleSurface: Uint32Array.from(surface),
    surfaces: ['a.floor', 'b.wall', 'stock.top'],
  }
}

function threes(mesh: ViewportMesh, keep?: ReadonlySet<number>): Float32Array {
  const all = expandMesh(mesh).positions
  const kept = [...mesh.triangleSurface].flatMap((s, t) =>
    keep === undefined || keep.has(s) ? [...all.subarray(9 * t, 9 * t + 9)] : [],
  )
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(Float32Array.from(kept), 3))
  return new EdgesGeometry(g, CREASE_ANGLE_DEG).getAttribute('position').array as Float32Array
}

describe('creaseEdges (DF1501)', () => {
  it("gives the segments of three's EdgesGeometry, in its order", () => {
    let segments = 0
    for (let seed = 1; seed <= 60; seed++) {
      const mesh = someMesh(seed)
      const want = threes(mesh)
      segments += want.length / 6
      expect(creaseEdges(mesh, CREASE_ANGLE_DEG), `mesh ${seed}`).toEqual(want)
      const some = new Set([1, 2])
      expect(creaseEdges(mesh, CREASE_ANGLE_DEG, some), `mesh ${seed}`).toEqual(threes(mesh, some))
    }
    expect(segments).toBeGreaterThan(1000)
  })
})
