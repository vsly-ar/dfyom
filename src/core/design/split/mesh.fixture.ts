// Test-only: what an evaluated part is at a point, read from its mesh alone (the reassembly oracle
// of docs/modes/split-parts.md#model). Not app code.
import type { PartEvaluation } from '../../geometry/evaluate'

type Mesh = Pick<PartEvaluation, 'positions' | 'indices'>

/** Inside the closed mesh: parity of crossings of a slightly skewed ray (Möller–Trumbore). */
export function inside(e: Mesh, p: readonly [number, number, number]): boolean {
  const d = [1, 0.000_123_7, 0.000_071_3] as const
  const P = e.positions
  let n = 0
  for (let t = 0; t < e.indices.length; t += 3) {
    const a = 3 * e.indices[t]!
    const b = 3 * e.indices[t + 1]!
    const c = 3 * e.indices[t + 2]!
    const e1 = [P[b]! - P[a]!, P[b + 1]! - P[a + 1]!, P[b + 2]! - P[a + 2]!]
    const e2 = [P[c]! - P[a]!, P[c + 1]! - P[a + 1]!, P[c + 2]! - P[a + 2]!]
    const h = [
      d[1] * e2[2]! - d[2] * e2[1]!,
      d[2] * e2[0]! - d[0] * e2[2]!,
      d[0] * e2[1]! - d[1] * e2[0]!,
    ]
    const det = e1[0]! * h[0]! + e1[1]! * h[1]! + e1[2]! * h[2]!
    if (Math.abs(det) < 1e-12) continue
    const f = 1 / det
    const sv = [p[0] - P[a]!, p[1] - P[a + 1]!, p[2] - P[a + 2]!]
    const u = f * (sv[0]! * h[0]! + sv[1]! * h[1]! + sv[2]! * h[2]!)
    if (u < 0 || u > 1) continue
    const q = [
      sv[1]! * e1[2]! - sv[2]! * e1[1]!,
      sv[2]! * e1[0]! - sv[0]! * e1[2]!,
      sv[0]! * e1[1]! - sv[1]! * e1[0]!,
    ]
    const v = f * (d[0] * q[0]! + d[1] * q[1]! + d[2] * q[2]!)
    if (v < 0 || u + v > 1) continue
    if (f * (e2[0]! * q[0]! + e2[1]! * q[1]! + e2[2]! * q[2]!) > 0) n++
  }
  return n % 2 === 1
}

/** A small deterministic generator (the oracle must not flake). */
export function lcg(seed: number): () => number {
  let x = seed
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648
    return x / 2_147_483_648
  }
}

/** The highest Z of the mesh at (x, y); undefined where nothing is (a hole through it). */
export function topAt(e: Mesh, x: number, y: number): number | undefined {
  const P = e.positions
  let top: number | undefined
  for (let t = 0; t < e.indices.length; t += 3) {
    const [a, b, c] = [3 * e.indices[t]!, 3 * e.indices[t + 1]!, 3 * e.indices[t + 2]!]
    const [ax, ay, bx, by, cx, cy] = [P[a]!, P[a + 1]!, P[b]!, P[b + 1]!, P[c]!, P[c + 1]!]
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (Math.abs(det) < 1e-12) continue
    const u = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det
    const v = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det
    if (u < 0 || v < 0 || u + v > 1) continue
    const z = P[a + 2]! + u * (P[b + 2]! - P[a + 2]!) + v * (P[c + 2]! - P[a + 2]!)
    if (top === undefined || z > top) top = z
  }
  return top
}
