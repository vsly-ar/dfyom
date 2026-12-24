/**
 * The exact volume of a mesh above planes parallel to a stock face, and its section area there:
 * what recognition checks its bands against, since a band's mid section says nothing about a slope,
 * a cone or a feature too small to be a level. Pure; the worker task `reference.slabs` runs it.
 * Doc: docs/modes/import.md#accounting
 *
 * Positions are the STL's as read (9 float32 per triangle, source units); `matrix` maps them to the
 * face frame (mm) with the face at w = 0 and the stock below it, depth = −w.
 */
import { z } from 'zod'
import { Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import { STEP_TRIANGLES } from './mesh-section'

export interface MeshSlab {
  /** Between the face and `depth` (mm³), whatever way round the triangles are. */
  readonly volume: number
  /** The section's area at `depth` (mm²). */
  readonly area: number
}
export const MeshSlabsSchema = z
  .array(z.object({ volume: z.number(), area: z.number() }).readonly())
  .readonly()

/**
 * Per depth the volume and area above it, from the divergence theorem: each triangle's part above
 * the plane adds its projected area (area) and the height over the plane integrated on it
 * (volume), signed by the way it faces.
 */
export function meshSlabs(
  positions: Float32Array,
  matrix: readonly number[],
  depths: readonly number[],
  steps: Steps = noSteps,
): AppResult<readonly MeshSlab[]> {
  const m = matrix
  const n = Math.floor(positions.length / 9)
  const volume = new Float64Array(depths.length)
  const area = new Float64Array(depths.length)
  const p = new Float64Array(9)
  // the part of the triangle above the plane: at most 4 corners (u, v, height)
  const q = new Float64Array(12)
  for (let t = 0; t < n; t++) {
    if (t % STEP_TRIANGLES === 0 && t > 0) {
      const s = steps.step({ done: t, total: n, label: 'Reference volume' })
      if (s.isErr()) return s
    }
    let high = -Infinity
    for (let k = 0; k < 3; k++) {
      const x = positions[9 * t + 3 * k]!
      const y = positions[9 * t + 3 * k + 1]!
      const z0 = positions[9 * t + 3 * k + 2]!
      p[3 * k] = m[0]! * x + m[4]! * y + m[8]! * z0 + m[12]!
      p[3 * k + 1] = m[1]! * x + m[5]! * y + m[9]! * z0 + m[13]!
      const w = m[2]! * x + m[6]! * y + m[10]! * z0 + m[14]!
      p[3 * k + 2] = w
      if (w > high) high = w
    }
    for (let d = 0; d < depths.length; d++) {
      const plane = -depths[d]!
      if (high <= plane) continue
      let c = 0
      for (let k = 0; k < 3; k++) {
        const i = 3 * k
        const j = 3 * ((k + 1) % 3)
        const hi = p[i + 2]! - plane
        const hj = p[j + 2]! - plane
        if (hi >= 0) {
          q[3 * c] = p[i]!
          q[3 * c + 1] = p[i + 1]!
          q[3 * c + 2] = hi
          c++
        }
        if (hi >= 0 !== hj >= 0) {
          const f = hi / (hi - hj)
          q[3 * c] = p[i]! + f * (p[j]! - p[i]!)
          q[3 * c + 1] = p[i + 1]! + f * (p[j + 1]! - p[i + 1]!)
          q[3 * c + 2] = 0
          c++
        }
      }
      for (let k = 2; k < c; k++) {
        const a =
          ((q[3 * k - 3]! - q[0]!) * (q[3 * k + 1]! - q[1]!) -
            (q[3 * k]! - q[0]!) * (q[3 * k - 2]! - q[1]!)) /
          2
        area[d]! += a
        volume[d]! += (a * (q[2]! + q[3 * k - 1]! + q[3 * k + 2]!)) / 3
      }
    }
  }
  // an inside-out export counts everything the other way
  const last = volume.reduce((x, v) => (Math.abs(v) > Math.abs(x) ? v : x), 0)
  const sign = last < 0 ? -1 : 1
  return Ok(depths.map((_, d) => ({ volume: sign * volume[d]! + 0, area: sign * area[d]! + 0 })))
}
