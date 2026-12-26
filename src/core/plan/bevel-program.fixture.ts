/**
 * The exported program of a bevel against the evaluated part: what it leaves sharp along the edge,
 * whether it goes into the part, and whether a rapid meets material (DF1342, DF1344).
 */
import { chamferMill } from '../toolpath/testing/fixtures'
import { cuttingHeight } from '../toolpath/material-check'
import { samples, steps, type Heightmap } from '../toolpath/testing/oracles'
import { programCuts, replay, sweptStock, type Sweep } from '../toolpath/testing/stock-oracle'
import { expectOk } from '../../shared/testing/result'
import type { planOf } from './left-out.fixture'
import { zeroOf } from './tiling-oracle.testing'

export const SIZE = { length: 100, width: 60 }
export const CELL = 0.1

/** The top of the evaluated part at every cell of the replay's heightmap (−∞: nothing there). */
export function partTops({
  positions,
  indices,
}: {
  positions: Float32Array
  indices: Uint32Array
}): Float64Array {
  const [nx, ny] = [Math.round(SIZE.length / CELL), Math.round(SIZE.width / CELL)]
  const tops = new Float64Array(nx * ny).fill(-Infinity)
  const cell = (v: number) => v / CELL - 0.5
  for (let t = 0; t < indices.length; t += 3) {
    const corner = (k: number) => {
      const i = indices[t + k]! * 3
      return [positions[i]!, positions[i + 1]!, positions[i + 2]!] as const
    }
    const [a, b, c] = [corner(0), corner(1), corner(2)]
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    if (Math.abs(area) < 1e-7) continue
    const range = (k: 0 | 1, n: number) => {
      const v = [a[k], b[k], c[k]]
      return [
        Math.max(0, Math.ceil(cell(Math.min(...v)))),
        Math.min(n - 1, Math.floor(cell(Math.max(...v)))),
      ] as const
    }
    const [[i0, i1], [j0, j1]] = [range(0, nx), range(1, ny)]
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const [x, y] = [(i + 0.5) * CELL - a[0], (j + 0.5) * CELL - a[1]]
        const u = (x * (c[1] - a[1]) - y * (c[0] - a[0])) / area
        const v = ((b[0] - a[0]) * y - (b[1] - a[1]) * x) / area
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
        const z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2])
        if (z > tops[j * nx + i]!) tops[j * nx + i] = z
      }
  }
  return tops
}

const cone = {
  'V-bit 3': chamferMill(3, 90, 0),
  'V-bit 4': chamferMill(4, 90, 0),
  'V-bit 5': chamferMill(5, 90, 0),
  'V-bit 6': chamferMill(6, 90, 0),
  'V-bit 3x60': chamferMill(3, 60, 0),
  'V-bit 4x60': chamferMill(4, 60, 0),
}
export const cuts = (text: string): Sweep[] =>
  programCuts(text, {
    ...cone,
    'V-bit 12': chamferMill(12, 90, 0),
    'Chamfer 12': chamferMill(12, 90, 0),
  })

/** The stretches of an edge, every 0.1 mm: the place and the way into the material. */
export type Place = {
  readonly at: readonly [number, number]
  readonly into: readonly [number, number]
}
const side = (
  a: readonly [number, number],
  b: readonly [number, number],
  into: Place['into'],
): Place[] => {
  const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1)
  return Array.from({ length: n }, (_, i) => {
    const u = (i + 0.5) / n
    return { at: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], into }
  })
}
/** A rounded corner; `out`: 1 into the material away from its centre, −1 towards it. */
const corner = (c: readonly [number, number], r: number, from: number, out: 1 | -1): Place[] => {
  const n = Math.round((r * Math.PI) / 2 / 0.1)
  return Array.from({ length: n }, (_, i) => {
    const w = from + (Math.PI / 2) * ((i + 0.5) / n)
    const v = [Math.cos(w), Math.sin(w)] as const
    return { at: [c[0] + r * v[0], c[1] + r * v[1]], into: [out * v[0], out * v[1]] }
  })
}
/** The rectangle round (50, 30) with rounded corners. */
export const around = (length: number, width: number, r: number, out: 1 | -1): Place[] => {
  const [x0, x1, y0, y1] = [50 - length / 2, 50 + length / 2, 30 - width / 2, 30 + width / 2]
  return [
    ...side([x0 + r, y0], [x1 - r, y0], [0, -out]),
    ...side([x0 + r, y1], [x1 - r, y1], [0, out]),
    ...side([x0, y0 + r], [x0, y1 - r], [-out, 0]),
    ...side([x1, y0 + r], [x1, y1 - r], [out, 0]),
    ...corner([x0 + r, y0 + r], r, Math.PI, out),
    ...corner([x1 - r, y0 + r], r, 1.5 * Math.PI, out),
    ...corner([x1 - r, y1 - r], r, 0, out),
    ...corner([x0 + r, y1 - r], r, Math.PI / 2, out),
  ]
}

/** `sweep` with its work zero put back into the setup's frame. */
const shifted = (sweep: Sweep, [x, y]: readonly [number, number]): Sweep => ({
  ...sweep,
  tp: {
    ...sweep.tp,
    passes: sweep.tp.passes.map((p) => ({
      ...p,
      moves: p.moves.map((m) =>
        m.kind === 'drill'
          ? { ...m, at: [m.at[0] + x, m.at[1] + y] as const }
          : {
              ...m,
              to: [m.to[0] + x, m.to[1] + y, m.to[2]] as const,
              ...(m.kind === 'arc' ? { center: [m.center[0] + x, m.center[1] + y] as const } : {}),
            },
      ),
    })),
  },
})

/** The body is read this far inside its radius (mm): a sliver at its rim is the sampling's. */
const RIM = 0.03
/** How deep a V-bit's body, all above its cone, stands in stock (mm), and in how many passes. */
export interface Contact {
  readonly body: number
  readonly passes: number
}

/**
 * The deepest a V-bit's body stands in the stock it is fed through: in the passes at a wall (their
 * tip runs in the hole, off the edge), and in all others. From one rapid to the next is one pass.
 */
export function bodyIn(
  before: Heightmap,
  { tool, tp }: Sweep,
  cell: number,
  places: readonly Place[],
): { readonly rings: Contact; readonly atWall: Contact } {
  const none = { body: 0, passes: 0 }
  if (tool.type !== 'chamferMill') return { rings: none, atWall: none }
  const stock = Object.assign(Object.create(Object.getPrototypeOf(before) as object), before, {
    z: before.z.slice(),
  }) as Heightmap
  const [R, h] = [tool.diameter / 2 - RIM, cuttingHeight(tool)]
  const inHole = ([x, y]: readonly [number, number]): boolean => {
    const off = (q: Place) => Math.hypot(x - q.at[0], y - q.at[1])
    const q = places.reduce((a, b) => (off(b) < off(a) ? b : a))
    return (x - q.at[0]) * q.into[0] + (y - q.at[1]) * q.into[1] < -0.05
  }
  const out = { rings: { ...none }, atWall: { ...none } }
  let [most, longest, middle] = [0, 0, [0, 0] as readonly [number, number]]
  const ends = () => {
    if (longest > 0) {
      const at = inHole(middle) ? out.atWall : out.rings
      at.passes++
      at.body = Math.max(at.body, most)
    }
    ;[most, longest] = [0, 0]
  }
  for (const s of steps(tp)) {
    if (s.move.kind === 'rapid') {
      ends()
      continue
    }
    const all = samples(s, cell)
    const [a, b] = [all[0]!, all.at(-1)!]
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (l > longest) [longest, middle] = [l, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]]
    for (const q of all) {
      most = Math.max(most, stock.probeFlat(R, [q[0], q[1], q[2] + h]))
      stock.stamp(tool, q)
    }
  }
  ends()
  return out
}
const deeper = (a: Contact, b: Contact): Contact => ({
  body: Math.max(a.body, b.body),
  passes: a.passes + b.passes,
})

/**
 * The programs of `p`'s setups run one after the other: the length (mm) of `places` whose bevel, `width`
 * wide, is not made, the rapids in material, how deep it goes into the evaluated part (mm), and
 * how deep the V-bit's body stands in stock (mm; a cell's 0.1 mm across is what it can tell).
 */
export async function checked(
  p: Awaited<ReturnType<typeof planOf>>,
  places: readonly Place[],
  width: number,
) {
  const o = { size: SIZE, cell: CELL, tolerance: 0.03 }
  const stock = sweptStock([], o)
  const plan = p.d.doc.plans[p.planId]!
  let rapidsInMaterial = 0
  let rings: Contact = { body: 0, passes: 0 }
  let atWall = rings
  for (const setup of plan.setups) {
    const { text } = expectOk(await p.exportedSetup(setup.id))
    const own = cuts(text).map((s) => shifted(s, zeroOf(plan, setup)))
    for (const sweep of own) {
      const own = bodyIn(stock, sweep, CELL, places)
      rings = deeper(rings, own.rings)
      atWall = deeper(atWall, own.atWall)
      rapidsInMaterial += replay(stock, [sweep], o).rapidsInMaterial
    }
  }
  const tops = partTops(p.evaluations.planState!(p.d.doc, p.planId).evaluation!)
  let deepest = 0
  tops.forEach((top, k) => {
    const near = [k - 1, k + 1, k - stock.nx, k + stock.nx].map((n) => tops[n] ?? -Infinity)
    if (near.every((z) => Math.abs(z - top) < 0.3)) deepest = Math.max(deepest, top - stock.z[k]!)
  })
  const zAt = (all: ArrayLike<number>, x: number, y: number) =>
    all[Math.floor(y / CELL) * stock.nx + Math.floor(x / CELL)]!
  // a place is bevelled when nothing is left on the part across it, but beside the wall itself
  const sharp = places.filter(({ at, into }) => {
    for (let d = 0.15; d < width - 0.15; d += 0.1) {
      const [x, y] = [at[0] + into[0] * d, at[1] + into[1] * d]
      const top = zAt(tops, x, y)
      if (zAt(tops, x + into[0] * 0.15, y + into[1] * 0.15) > top + 0.5) return false
      if (zAt(stock.z, x, y) > top + 0.15) return true
    }
    return false
  })
  return {
    sharp: sharp.length * 0.1,
    at: sharp.map((q) => q.at),
    rapidsInMaterial,
    deepest,
    rings,
    atWall,
  }
}
