// The tool marker's meshes (hardening DF614): each part of a core `ToolShape` (flutes, shank, nut)
// revolved about Z with its origin at the tool tip, smooth along the profile and creased where it
// turns sharply, cached by the shape's key so a move never rebuilds them.
// Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { BufferAttribute, BufferGeometry } from 'three'
import type { ProfilePoint, ToolShape } from '../../../core/library/tool-shape'

/** Segments around the axis. */
export const TOOL_SEGMENTS = 48
/** A turn of the profile sharper than this (radians) is a crease (its own normals each side). */
const CREASE = (30 * Math.PI) / 180

/** The profile split into runs that share their normals (split at creases and zero lengths). */
export function smoothRuns(points: readonly ProfilePoint[]): ProfilePoint[][] {
  const runs: ProfilePoint[][] = []
  let run: ProfilePoint[] = []
  let prev: number | undefined
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!
    const b = points[i + 1]!
    const dr = b[0] - a[0]
    const dz = b[1] - a[1]
    if (Math.hypot(dr, dz) < 1e-9) continue
    const dir = Math.atan2(dz, dr)
    let turn = prev === undefined ? 0 : Math.abs(dir - prev)
    if (turn > Math.PI) turn = 2 * Math.PI - turn
    if (run.length > 0 && turn > CREASE) {
      runs.push(run)
      run = []
    }
    if (run.length === 0) run.push(a)
    run.push(b)
    prev = dir
  }
  if (run.length > 1) runs.push(run)
  return runs
}

/**
 * A profile revolved about Z (x = r cos a, y = r sin a, z): one indexed geometry, normals outward
 * for a profile that runs from the axis at the bottom up the outside (the `ToolShape` order).
 */
export function revolve(points: readonly ProfilePoint[], segments = TOOL_SEGMENTS): BufferGeometry {
  const runs = smoothRuns(points)
  const count = runs.reduce((n, r) => n + r.length * (segments + 1), 0)
  const pos = new Float32Array(count * 3)
  const nor = new Float32Array(count * 3)
  const idx: number[] = []
  let v = 0
  for (const run of runs) {
    // per point the 2D normal (dz, −dr) of its segments, averaged inside the run
    const normals = run.map((_, j) => {
      let nr = 0
      let nz = 0
      for (const k of [j - 1, j]) {
        const a = run[k]
        const b = run[k + 1]
        if (a === undefined || b === undefined) continue
        const len = Math.hypot(b[0] - a[0], b[1] - a[1])
        nr += (b[1] - a[1]) / len
        nz += -(b[0] - a[0]) / len
      }
      const l = Math.hypot(nr, nz) || 1
      return [nr / l, nz / l] as const
    })
    const first = v
    for (let i = 0; i <= segments; i++) {
      const ang = (2 * Math.PI * i) / segments
      const c = Math.cos(ang)
      const s = Math.sin(ang)
      for (let j = 0; j < run.length; j++) {
        const [r, z] = run[j]!
        const [nr, nz] = normals[j]!
        pos.set([r * c, r * s, z], v * 3)
        nor.set([nr * c, nr * s, nz], v * 3)
        v++
      }
    }
    const n = run.length
    for (let i = 0; i < segments; i++)
      for (let j = 0; j + 1 < n; j++) {
        const a = first + i * n + j
        const b = first + (i + 1) * n + j
        // counter-clockwise seen from outside
        idx.push(a, b, a + 1, b, b + 1, a + 1)
      }
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('normal', new BufferAttribute(nor, 3))
  g.setIndex(idx)
  g.computeBoundingSphere()
  return g
}

export interface ToolMeshes {
  readonly flutes: BufferGeometry
  readonly shank: BufferGeometry | null
  readonly nut: BufferGeometry | null
}

/** Shapes kept (a run shows one tool, Plan's simulation a few in turn). */
const CACHE_SIZE = 8
const cache = new Map<string, ToolMeshes>()

const dispose = (m: ToolMeshes): void => {
  m.flutes.dispose()
  m.shank?.dispose()
  m.nut?.dispose()
}

/**
 * The meshes of a shape, built once per key: the least recently used dropped (and disposed) past
 * `CACHE_SIZE`, never one in use (a scene shows at most two tool markers).
 */
export function toolMeshes(shape: ToolShape): ToolMeshes {
  const hit = cache.get(shape.key)
  if (hit !== undefined) {
    cache.delete(shape.key)
    cache.set(shape.key, hit)
    return hit
  }
  const built: ToolMeshes = {
    flutes: revolve(shape.flutes),
    shank: shape.shank.length > 1 ? revolve(shape.shank) : null,
    nut: shape.nut === undefined ? null : revolve(shape.nut),
  }
  cache.set(shape.key, built)
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value as string
    dispose(cache.get(oldest)!)
    cache.delete(oldest)
  }
  return built
}

/** Tests: empty the cache. */
export function clearToolMeshes(): void {
  for (const m of cache.values()) dispose(m)
  cache.clear()
}
