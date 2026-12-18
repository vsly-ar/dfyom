// The Simulation view's toolpath (SV4, proposal § Show and hide): the scope's moves as the
// simulation plays them (the job's segments of its scope units, in the setup's WCS through the
// job's pose), so the playhead splits them into the moves already cut and those ahead (Run's
// `advancePlayback` split; Plan's other views pass `done: 0`). Pure.
// Doc: docs/plans/proposal-plan-simulation.md#show-and-hide
import type { PlanSimJob } from '../../../../../../core/plan/sim/job'
import { SEGMENT, type ToolpathLines } from '../../../../viewport/toolpath-lines'

/** The scope's lines, and per line segment its end time (s) on the job's clock. */
export interface SimLines {
  readonly lines: ToolpathLines
  readonly ends: Float64Array
}

/** A feed with no XY motion (after the pose's rounding) is a plunge, as `toolpathLines`. */
const FLAT = 1e-6

/** The scope units' segments of `job` as lines (one toolpath per unit); null when none. */
export function simLines(
  job: Pick<PlanSimJob, 'segments' | 'rapid' | 'role' | 'ends' | 'units' | 'pose'>,
): SimLines | null {
  const scope = job.units.filter((u) => u.inScope && u.to > u.from)
  const n = scope.reduce((s, u) => s + u.to - u.from, 0)
  if (n === 0) return null
  const positions = new Float32Array(6 * n)
  const kind = new Uint8Array(n)
  const role = new Uint8Array(n)
  const ends = new Float64Array(n)
  const starts = new Uint32Array(scope.length)
  const p = job.pose
  let k = 0
  scope.forEach((u, i) => {
    starts[i] = k
    for (let s = u.from; s < u.to; s++, k++) {
      for (let e = 0; e < 2; e++) {
        const o = 6 * s + 3 * e
        const x = job.segments[o]!
        const y = job.segments[o + 1]!
        const z = job.segments[o + 2]!
        positions[6 * k + 3 * e] = p[0]! * x + p[1]! * y + p[2]! * z + p[3]!
        positions[6 * k + 3 * e + 1] = p[4]! * x + p[5]! * y + p[6]! * z + p[7]!
        positions[6 * k + 3 * e + 2] = p[8]! * x + p[9]! * y + p[10]! * z + p[11]!
      }
      const q = 6 * k
      const down =
        positions[q + 5]! < positions[q + 2]! - FLAT &&
        Math.abs(positions[q + 3]! - positions[q]!) < FLAT &&
        Math.abs(positions[q + 4]! - positions[q + 1]!) < FLAT
      kind[k] = job.rapid[s] === 1 ? SEGMENT.rapid : down ? SEGMENT.plunge : SEGMENT.feed
      role[k] = job.role[s] ?? 0
      ends[k] = job.ends[s]!
    }
  })
  return { lines: { positions, kind, role, segments: n, starts }, ends }
}

/** The line segments done at `time` (those ending at or before it). */
export function simDone(ends: Float64Array, time: number): number {
  let lo = 0
  let hi = ends.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ends[mid]! <= time + 1e-9) lo = mid + 1
    else hi = mid
  }
  return lo
}
