/**
 * The check of every chamfer and fillet against its own outline (DF1670, DF1671). The bevel and the
 * toolpath follow the runs picked for them (`edge-break-runs.ts`); a wrong pick, or a wrong height,
 * is wrong in both, and comparing the two finds nothing. So this reads neither the pick's rules nor
 * the heights the bevel was made with, only the outline, the edges of the solid before the bevel,
 * whatever operation they are named after, and the finished part's mesh:
 * - `dfm.edgeBreakLeft`: an edge lies on the chosen outline and no run of the chamfer covers it;
 * - `dfm.edgeBreakInto`: the bevel goes deeper than below its edge, or lies away from it. A plan
 *   stops the program for it as for an overcut.
 * Doc: docs/architecture/geometry.md#the-check-of-an-edge-break
 *
 * Pure, headless.
 */
import { elementPointAt } from './2d/measure'
import { elementLength } from './2d/model'
import { onLevel } from './edge-break-runs'
import type { EdgeBreakResult } from './edge-break-bevels'
import { faceFrame } from './face'
import {
  isLoopChamfer,
  isWallChamfer,
  unapplyPlacement,
  type ChamferGeometry,
  type DfmWarning,
  type EdgeBreakEdge,
  type PartGeometryInput,
  type Vec2,
  type Vec3,
} from './model'
import { loopChamferEdgeLoops } from './outline'
import type { LabelledPart, PartEdge } from './part-edges'
import { bevelOf, runShapes } from './run-bevels'
import { surfaceParts } from './surface-shape'
import { faceWaste } from './waste'

/** The outline is looked at this often (mm). */
const EVERY = 0.5
/** An edge lies on the outline within this (mm). */
const ON = 0.02
/** Less than this of an edge is no finding (mm): what a corner's places miss. */
const LEAST = 0.6
/** A bevel is as deep as it should be within this (mm). */
const DEEPER = 0.05
/** A bevel away from its edge that is smaller only touches the part there (mm²). */
const AWAY = 0.05
/** An edge lies this far above the floor of the cut it belongs to (mm). */
const OVER_FLOOR = 1e-3
/** Cell of the grids (mm). */
const CELL = 2

export interface EdgeBreakCheck {
  readonly input: PartGeometryInput
  /** The edges before each group, index by index with `input.edgeBreaks`. */
  readonly before: readonly { readonly runs: readonly PartEdge[] | null }[]
  readonly results: readonly EdgeBreakResult[]
  /** The finished part. */
  readonly part: LabelledPart
}

/** What lies near a place in plan view. */
class Grid<T> {
  readonly #cells = new Map<string, Set<T>>()
  add(a: Vec2 | Vec3, b: Vec2 | Vec3, item: T): void {
    const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])]
    const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])]
    for (let i = Math.floor((x0 - ON) / CELL); i <= Math.floor((x1 + ON) / CELL); i++)
      for (let j = Math.floor((y0 - ON) / CELL); j <= Math.floor((y1 + ON) / CELL); j++) {
        const key = `${i},${j}`
        const cell = this.#cells.get(key)
        if (cell === undefined) this.#cells.set(key, new Set([item]))
        else cell.add(item)
      }
  }
  near(p: Vec2 | Vec3, reach = 0): Set<T> {
    const out = new Set<T>()
    for (let i = Math.floor((p[0] - reach) / CELL); i <= Math.floor((p[0] + reach) / CELL); i++)
      for (let j = Math.floor((p[1] - reach) / CELL); j <= Math.floor((p[1] + reach) / CELL); j++)
        for (const t of this.#cells.get(`${i},${j}`) ?? []) out.add(t)
    return out
  }
}

interface Segment {
  readonly run: PartEdge
  readonly a: Vec3
  readonly b: Vec3
}

function segments(runs: readonly PartEdge[]): Grid<Segment> {
  const grid = new Grid<Segment>()
  for (const run of runs)
    run.points
      .slice(1)
      .forEach((b, i) => grid.add(run.points[i]!, b, { run, a: run.points[i]!, b }))
  return grid
}

/** The heights of the edges at `p` that go the way `way`, the air on their left. */
function edgesAt(grid: Grid<Segment>, p: Vec2, way: Vec2): { run: PartEdge; z: number }[] {
  return [...grid.near(p)].flatMap(({ run, a, b }) => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const l = Math.hypot(dx, dy)
    if (l === 0 || way[0] * dx + way[1] * dy < 0.9 * l) return []
    const s = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (l * l)))
    return Math.hypot(a[0] + s * dx - p[0], a[1] + s * dy - p[1]) > ON
      ? []
      : [{ run, z: a[2] + s * (b[2] - a[2]) }]
  })
}

interface Place {
  readonly p: Vec2
  readonly way: Vec2
  readonly length: number
}

/**
 * Places all along the chosen part of the chamfer's own outline, the air on the left of `way`;
 * `whole`: along what is left out of it too.
 */
function outlinePlaces(op: ChamferGeometry, whole = false): Place[] {
  if (isWallChamfer(op) || (isLoopChamfer(op) && op.edge.stock !== undefined)) return []
  if (!isLoopChamfer(op)) {
    const r = op.edgeDiameter / 2
    const n = Math.max(8, Math.ceil((2 * Math.PI * r) / EVERY))
    return Array.from({ length: n }, (_, i) => {
      const w = (2 * Math.PI * (i + 0.5)) / n
      const [c, s] = [Math.cos(w), Math.sin(w)]
      return {
        p: [op.center[0] + r * c, op.center[1] + r * s],
        way: [-s, c],
        length: (2 * Math.PI * r) / n,
      }
    })
  }
  return loopChamferEdgeLoops(op).flatMap(({ loop, chosen, elements }) =>
    loop.elements.flatMap((e, i): Place[] => {
      if (!whole && (!chosen || elements?.[i] === false)) return []
      const length = elementLength(e)
      const n = Math.max(1, Math.ceil(length / EVERY))
      return Array.from({ length: n }, (_, k) => {
        const { point, tangent } = elementPointAt(e, (k + 0.5) / n)
        const l = Math.hypot(...tangent) || 1
        return { p: point, way: [tangent[0] / l, tangent[1] / l], length: length / n }
      })
    }),
  )
}

/** The findings on every edge break the part has, in design order. */
export function edgeBreakCheck(c: EdgeBreakCheck): DfmWarning[] {
  const { input, part } = c
  const chamfers = new Map(
    input.operations.flatMap((o) => (o.kind === 'chamfer' ? [[o.id, o] as const] : [])),
  )
  const results = new Map(c.results.map((r) => [r.operation, r]))
  const faces = bevelFaces(part, new Set(chamfers.keys()))
  return (input.edgeBreaks ?? []).flatMap((group, i) => {
    const runs = c.before[i]?.runs ?? undefined
    if (runs === undefined) return []
    const grids = new Map<string, Grid<Segment>>()
    const gridOf = (direction: string) => {
      let g = grids.get(direction)
      if (g === undefined)
        grids.set(direction, (g = segments(runs.filter((r) => r.direction === direction))))
      return g
    }
    return group.flatMap((edge): DfmWarning[] => {
      const op = chamfers.get(edge.operation)
      const result = results.get(edge.operation)
      // a chamfer without a bevel has its own finding; a user plane's edges are not read
      if (op === undefined || op.plane !== undefined) return []
      if (result?.runs === undefined || result.bevel === 'none') return []
      const all = gridOf(op.direction ?? '+z')
      const found = edgesOn(op, edge, input, all, result)
      const left = leftSharp(op, found, result.failed ?? 0)
      const into = goesInto(op, input, found, result.runs, all, faces.get(op.id) ?? [])
      return [...(left ?? []), ...(into ?? [])]
    })
  })
}

interface EdgePlace extends Place {
  readonly z: number
  readonly covered: boolean
}

/** The places of the outline where the part has the chamfer's edge, and whether a run covers it. */
function edgesOn(
  op: ChamferGeometry,
  edge: EdgeBreakEdge,
  input: PartGeometryInput,
  all: Grid<Segment>,
  result: EdgeBreakResult,
): EdgePlace[] {
  // one picked run is no outline
  if (edge.at !== undefined) return []
  const taken = segments(result.runs ?? [])
  const floor =
    isLoopChamfer(op) && op.edge.depth !== undefined
      ? op.onZ - op.edge.depth + OVER_FLOOR
      : -Infinity
  return outlinePlaces(op).flatMap((at) => {
    const here = edgesAt(all, at.p, at.way).filter(({ z }) => z > floor)
    const own =
      edge.level === undefined
        ? here
        : here.filter(({ run }) => onLevel([run], edge.level!, op, input).length > 0)
    if (own.length === 0) return []
    return [
      {
        ...at,
        z: Math.max(...own.map((o) => o.z)),
        covered: edgesAt(taken, at.p, at.way).length > 0,
      },
    ]
  })
}

const tenth = (x: number): number => Math.round(x * 10) / 10

/** `failed`: the length `dfm.edgeBreakPartly` names already. */
function leftSharp(
  op: ChamferGeometry,
  found: readonly EdgePlace[],
  failed: number,
): DfmWarning[] | undefined {
  const open = found.filter((f) => !f.covered)
  const length = open.reduce((n, f) => n + f.length, 0) - failed
  if (length < LEAST) return undefined
  const [sharp, of] = [tenth(length), tenth(found.reduce((n, f) => n + f.length, 0))]
  const at = open[Math.floor(open.length / 2)]!.p.map(tenth)
  return [
    {
      code: 'dfm.edgeBreakLeft',
      severity: 'warning',
      message: `${op.id}: ${sharp} of ${of} mm of its edge are not cut, near (${at.join(', ')}): its toolpath does not go there`,
      operation: op.id,
      parameter: 'edgeOf',
      params: { edgeOf: op.edgeOf, sharp, of, at },
    },
  ]
}

type Triangle = readonly [Vec3, Vec3, Vec3]

/** The faces of the finished part's bevels, by the operation that made them (part frame). */
function bevelFaces(part: LabelledPart, chamfers: ReadonlySet<string>): Map<string, Triangle[]> {
  const owners = part.surfaces.map((s) => surfaceParts(s).owner)
  const { positions: p, indices } = part
  const out = new Map<string, Triangle[]>()
  part.triangleSurface.forEach((s, t) => {
    const owner = owners[s]!
    if (!chamfers.has(owner)) return
    const corner = (k: number): Vec3 => {
      const v = 3 * indices[3 * t + k]!
      return [p[v]!, p[v + 1]!, p[v + 2]!]
    }
    const face: Triangle = [corner(0), corner(1), corner(2)]
    const known = out.get(owner)
    if (known === undefined) out.set(owner, [face])
    else known.push(face)
  })
  return out
}

/** Twice the area of a triangle (mm²). */
function doubleArea([a, b, c]: Triangle): number {
  const from = (q: Vec3): Vec3 => [q[0] - a[0], q[1] - a[1], q[2] - a[2]]
  const [u, v] = [from(b), from(c)]
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
}

function goesInto(
  op: ChamferGeometry,
  input: PartGeometryInput,
  found: readonly EdgePlace[],
  runs: readonly PartEdge[],
  all: Grid<Segment>,
  faces: readonly Triangle[],
): DfmWarning[] | undefined {
  if (faces.length === 0) return undefined
  const { width, cot, radius } = bevelOf(op)
  const depth = radius ?? width * cot
  const reach = 2 * width + EVERY
  const edges = new Grid<Vec3>()
  const add = (p: Vec3) => edges.add(p, p, p)
  for (const f of found) add([f.p[0], f.p[1], f.z])
  // the runs say where, the solid's own edges how high: a run at a wrong height is found too
  for (const r of runs)
    r.points.slice(1).forEach((b, i) => {
      const a = r.points[i]!
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
      const l = Math.hypot(dx, dy)
      const n = Math.max(1, Math.ceil(l / EVERY))
      for (let k = 0; l > 0 && k < n; k++) {
        const p: Vec2 = [a[0] + ((k + 0.5) / n) * dx, a[1] + ((k + 0.5) / n) * dy]
        for (const { z } of edgesAt(all, p, [dx / l, dy / l])) add([p[0], p[1], z])
      }
    })
  const shapes = runShapes(input)
  // a face that slopes across the edge lowers the bevel's foot by what it falls over the width
  const slope = Math.max(0, ...runs.map((r) => Math.hypot(...shapes.face(r).gradient)))
  const frame = faceFrame(op.direction ?? '+z', input.stock)
  // a corner lift goes on along the corner, as far as its angle takes it
  const lifts = isLoopChamfer(op) && op.cornerLift === true
  let worst: { by: number; at: Vec3 } | undefined
  let away: Vec3 | undefined
  // a bevel of single sides runs out over the next one
  const outline = new Grid<Vec2>()
  for (const { p, way } of outlinePlaces(op, true))
    if (edgesAt(all, p, way).length > 0) outline.add(p, p, p)
  const byOutline = (p: Vec3) =>
    [...outline.near(p, reach)].some((e) => Math.hypot(e[0] - p[0], e[1] - p[1]) <= reach)
  const heightsNear = (p: Vec3) =>
    [...edges.near(p, reach)].flatMap((e) =>
      Math.hypot(e[0] - p[0], e[1] - p[1]) <= reach ? [e[2]] : [],
    )
  // what the bevel takes of the offcut is no fault: it runs out into it
  const waste = faceWaste(input.operations, op.direction ?? '+z', input.stock)
  let area = 0
  for (const face of faces) {
    const at = face.map((v) => unapplyPlacement(frame, v)) as unknown as Triangle
    const middle = [0, 1, 2].map((k) => (at[0][k]! + at[1][k]! + at[2][k]!) / 3) as unknown as Vec3
    if (waste?.covers([middle[0], middle[1]], 0) === true) continue
    if (!lifts && [middle, ...at].every((p) => heightsNear(p).length === 0 && !byOutline(p))) {
      area += doubleArea(at) / 2
      away ??= middle
    }
    for (const p of at) {
      const by = Math.min(...heightsNear(p)) - depth * (1 + slope) - p[2]
      if (by < Infinity && by > DEEPER + slope * EVERY && by > (worst?.by ?? 0))
        worst = { by, at: p }
    }
  }
  if (area < AWAY) away = undefined
  const place = worst?.at ?? away
  if (place === undefined) return undefined
  const [x, y, z] = place.map((k) => Math.round(k * 100) / 100) as unknown as Vec3
  const by = Math.round((worst?.by ?? 0) * 100) / 100
  return [
    {
      code: 'dfm.edgeBreakInto',
      severity: 'warning',
      message:
        worst === undefined
          ? `${op.id}: its bevel cuts into the part away from its edge, near (${x}, ${y}, ${z})`
          : `${op.id}: its bevel goes ${by} mm too deep into the part near (${x}, ${y}, ${z})`,
      operation: op.id,
      parameter: 'edgeOf',
      params: { edgeOf: op.edgeOf, by, at: [x, y, z] },
    },
  ]
}
