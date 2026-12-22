/**
 * An edge break's edge on a sloped face (hardening DF714): what the finished part looks like beside
 * it, as rays from the edge into the material: the round's (or bevel's) top where the ray starts and
 * the face over it. `fillet-tool.ts` reads them: how far a level tool must be lifted to cut nothing
 * but the round; `bevel-slope.ts` (DF1129): how far a chamfer mill cuts too deep.
 * Doc: docs/modes/edge-chamfers.md#a-fillet-on-a-slope-df714
 *
 * Pure, headless.
 */
import { elementPointAt, regionContains } from './2d/measure'
import { elementLength, type Region } from './2d/model'
import { runOutOf, type FilletRay } from './chamfer-recess'
import { airsOf, edgeOfRun, type Air, type EdgePart } from './chamfer-walls'
import { EdgeTopIndex } from './edge-top'
import { localStock, type StockSize } from './face'
import { loopSideEnds, SIDE_RAMP } from './loop-sides'
import {
  isLoopChamfer,
  loopChamferDepth,
  type LoopChamferGeometry,
  type OperationGeometry,
  type Shape,
  type Vec2,
} from './model'
import { loopChamferEdgeLoops, loopChamferRegion } from './outline'
import { slopeZ } from './slope'

/** The largest distance between two rays along the edge (mm), and the most rays of an edge. */
export const RAY_STEP = 0.25
const MAX_RAYS = 8000
/** Between two sides that turn away from each other the rays fan out by at most this (rad). */
const FAN = Math.PI / 18
/** How far a ray goes: no fillet tool reaches farther beyond the edge (mm). */
const RAY_FAR = 16
/** A ray is read this often (mm). */
const READ_STEP = 1
/** A face this much off the edge's height is another face, not the one the edge lies on (mm). */
const SAME_FACE = 0.05
/** Where one face of a ray ends is found within this (mm). */
const NEAR = 0.02

/** A place on the edge with its way into the material. */
interface Base {
  readonly at: Vec2
  readonly into: Vec2
  readonly up: number
}

/**
 * How far a ray from `b` (`sign` −1: into the air) stays nearer to its base than to every other
 * place `along` the edge: d from the base, the place c is as near at |d|² / (2 d · way).
 */
function room(b: Base, along: readonly Base[], sign: 1 | -1): number {
  const [u, v] = [b.into[0] * sign, b.into[1] * sign]
  let far = RAY_FAR
  for (const c of along) {
    const [x, y] = [c.at[0] - b.at[0], c.at[1] - b.at[1]]
    const ahead = x * u + y * v
    if (ahead > 1e-6) far = Math.min(far, (x * x + y * y) / (2 * ahead))
  }
  return far
}

const unit = (v: Vec2): Vec2 => {
  const l = Math.hypot(v[0], v[1])
  return l > 0 ? [v[0] / l, v[1] / l] : v
}

/**
 * The rays of the fillet or bevel `op` among the operations `built` before it; undefined unless its
 * edge lies on a sloped floor.
 */
export function filletRays(
  op: OperationGeometry,
  built: readonly OperationGeometry[],
  stock: StockSize,
): readonly FilletRay[] | undefined {
  if (op.kind !== 'chamfer' || !isLoopChamfer(op)) return undefined
  if (op.plane !== undefined || !built.some((o) => 'slope' in o && o.slope !== undefined))
    return undefined
  const { length, width } = localStock(op.direction ?? '+z', stock)
  const face: Shape = {
    center: [length / 2, width / 2],
    contour: { kind: 'rectangle', length: length + 2, width: width + 2, cornerRadius: 0 },
  }
  const cuts = airsOf(op, built, face)
  const airs = cuts.airs.filter((a) => a.id !== op.edgeOf)
  /** The face at `p` and the floor that makes it; undefined: cut through. */
  const faceAt = (p: Vec2): { z: number; by: Air | undefined } | undefined => {
    let z = cuts.top
    let by: Air | undefined
    for (const a of airs) {
      if (!regionContains(a.region, p)) continue
      const floor = a.slope === undefined ? a.floor : slopeZ(a.slope, p)
      if (floor < z) [z, by] = [floor, a]
    }
    return Number.isFinite(z) ? { z, by } : undefined
  }
  const top = op.edge.top === undefined ? undefined : new EdgeTopIndex(op.edge.top)
  const own: Region = loopChamferRegion(op)
  const part = op.edge.side === 'outside'
  const solid = (p: Vec2) =>
    p[0] >= 0 && p[1] >= 0 && p[0] <= length && p[1] <= width && regionContains(own, p) === part
  // how far down the round or the bevel goes
  const deep = op.radius ?? loopChamferDepth(op)
  const bases = basesOf(op, deep)
  const heightAt = (b: Base) => (top?.at(b.at) ?? op.onZ) + b.up
  const along = bases.chains.flat()
  const beside = bases.beside.flat()
  const all = [...along, ...beside]
  const out: FilletRay[] = []
  let slanted = false
  for (const b of [...all, ...bases.fans]) {
    const edge = heightAt(b)
    // the places are read a step apart: a corner can be half a step nearer
    const far = Math.max(0, room(b, b.up >= deep ? all : along, 1) - RAY_STEP / 2)
    const ray = { at: b.at, into: b.into, edge, up: b.up, room: room(b, all, -1) }
    const point = (x: number): Vec2 => [b.at[0] + b.into[0] * x, b.at[1] + b.into[1] * x]
    const read = (x: number) => (solid(point(x)) ? faceAt(point(x)) : undefined)
    const pieces: { from: number; to: number; face: number; rise: number; steep: number }[] = []
    let last: { x: number; z: number } | undefined
    const start = Math.min(0.01, far)
    let gone: number | undefined
    for (let x = start; x < far;) {
      let f = read(x)
      if (f === undefined) {
        gone = x
        x += READ_STEP
        continue
      }
      // back to where the material begins
      for (; gone !== undefined && x - gone > NEAR;) {
        const m = (gone + x) / 2
        const r = read(m)
        if (r === undefined) gone = m
        else [x, f] = [m, r]
      }
      gone = undefined
      const g = f.by?.slope?.gradient ?? [0, 0]
      const rise = g[0] * b.into[0] + g[1] * b.into[1]
      // a wall: the tool keeps off it by the rule for walls
      if (last !== undefined && f.z > last.z + Math.abs(rise) * (x - last.x) + SAME_FACE) break
      if (x === start && f.by?.slope !== undefined && Math.abs(f.z + b.up - edge) <= SAME_FACE)
        slanted = true
      let [lo, hi] = [x, x]
      while (lo < far) {
        hi = Math.min(far, lo + READ_STEP)
        const r = read(hi)
        if (r === undefined || r.by !== f.by) break
        lo = hi
      }
      if (lo < far)
        while (hi - lo > NEAR) {
          const m = (lo + hi) / 2
          const r = read(m)
          if (r !== undefined && r.by === f.by) lo = m
          else hi = m
        }
      pieces.push({ from: x, to: lo, face: f.z - rise * x, rise, steep: Math.hypot(g[0], g[1]) })
      last = { x: lo, z: f.z + rise * (lo - x) }
      x = hi + NEAR
    }
    if (pieces.length === 0) pieces.push({ from: 0, to: 0, face: edge, rise: 0, steep: 0 })
    for (const p of pieces) out.push({ ...ray, ...p })
  }
  return slanted ? out.map(rounded) : undefined
}

const r5 = (x: number) => Math.round(x * 1e5) / 1e5
const rounded = (r: FilletRay): FilletRay => ({
  at: [r5(r.at[0]), r5(r.at[1])],
  into: [r5(r.into[0]), r5(r.into[1])],
  edge: r5(r.edge),
  up: r5(r.up),
  room: r5(r.room),
  from: r5(r.from),
  to: r5(r.to),
  face: r5(r.face),
  rise: r5(r.rise),
  steep: r5(r.steep),
})

/**
 * The places along the edge, as the tool runs along it: the chosen sides, the ramps past their
 * rounded corners (`up`: how much higher the tool is there) and the run-outs past their ends; the
 * sides `beside` them that stay sharp (`up`: the whole depth, no tool is there); and the fans at
 * the corners between them.
 */
function basesOf(
  op: Parameters<typeof edgeOfRun>[0],
  deep: number,
): { readonly chains: Base[][]; readonly beside: Base[][]; readonly fans: Base[] } {
  const { parts, ends } = edgeOfRun(op)
  const stock = isLoopChamfer(op) && op.edge.stock !== undefined
  // the air is on a loop's left, on a stock outline's right
  const intoOf = ({ back }: EdgePart, t: Vec2): Vec2 =>
    stock !== (back === true) ? [-t[1], t[0]] : [t[1], -t[0]]
  const used = parts.filter((p) => p.ramp === undefined || p.ramp.along < deep * SIDE_RAMP)
  const total = used.reduce((s, p) => s + elementLength(p.e), 0)
  const step = Math.max(RAY_STEP, total / MAX_RAYS)
  const chains = used.map((p): Base[] => {
    const l = elementLength(p.e)
    const n = Math.max(1, Math.ceil(l / step))
    return Array.from({ length: n + 1 }, (_, i) => {
      const { point, tangent } = elementPointAt(p.e, i / n)
      return {
        at: point,
        into: intoOf(p, tangent),
        up: p.ramp === undefined ? 0 : (p.ramp.along + (l * i) / n) / SIDE_RAMP,
      }
    })
  })
  // beside a sharp corner where the tool stops its shoulder still reaches the next side's face
  const beside = (isLoopChamfer(op) ? besideOf(op) : []).map((p): Base[] => {
    const n = Math.max(1, Math.ceil(elementLength(p.e) / step))
    return Array.from({ length: n + 1 }, (_, i) => {
      const { point, tangent } = elementPointAt(p.e, i / n)
      return { at: point, into: intoOf(p, tangent), up: deep }
    })
  })
  const fans: Base[] = []
  const same = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-4
  for (const a of [...chains, ...beside])
    for (const b of [...chains, ...beside]) {
      const [p, q] = [a.at(-1)!, b[0]!]
      if (!same(p.at, q.at)) continue
      const turn = Math.atan2(
        p.into[0] * q.into[1] - p.into[1] * q.into[0],
        p.into[0] * q.into[0] + p.into[1] * q.into[1],
      )
      const n = Math.ceil(Math.abs(turn) / FAN)
      const a0 = Math.atan2(p.into[1], p.into[0])
      for (let i = 1; i < n; i++) {
        const w = a0 + (turn * i) / n
        fans.push({ at: p.at, into: [Math.cos(w), Math.sin(w)], up: Math.max(p.up, q.up) })
      }
    }
  for (const end of ends) {
    if (end.runOut !== true) continue
    const into = unit([-end.air[0], -end.air[1]])
    const l = runOutOf(RAY_FAR, deep)
    const n = Math.ceil(l / RAY_STEP)
    chains.push(
      Array.from({ length: n + 1 }, (_, i) => ({
        at: [end.v[0] + (end.out[0] * l * i) / n, end.v[1] + (end.out[1] * l * i) / n],
        into,
        up: 0,
      })),
    )
  }
  return { chains, beside, fans }
}

/** The sides not chosen, from the sharp corners on at which the chosen ones stop. */
function besideOf(op: LoopChamferGeometry): EdgePart[] {
  return loopSideEnds(op).flatMap(({ kind, next }) => {
    if (kind !== 'concave') return []
    const { loop, elements: chosen } = loopChamferEdgeLoops(op)[next.loop]!
    const n = loop.elements.length
    const out: EdgePart[] = []
    let left = RAY_FAR
    for (let i = next.element; chosen?.[i] !== true && left > 0 && out.length < n;) {
      const e = loop.elements[i]!
      out.push({ e })
      left -= elementLength(e)
      i = (i + next.step + n) % n
    }
    return out
  })
}
