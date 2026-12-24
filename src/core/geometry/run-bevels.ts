/**
 * The removal solid of a chamfer or fillet along the part's real edges (DF1122, RE4): one tube per
 * run (`part-edges.ts`), its section square to the edge, so every edge is bevelled at its own height
 * and a run on a slope gets the plane a cone moving along it leaves. Runs that meet at a corner join
 * as the V-bit turns there: a mitre where the material points out, the cone (or, with a corner lift,
 * the mitre) where it goes round the corner. Where a run ends beside material the bevel stops
 * at the walls there; where the material ends it runs out into the air.
 * Doc: docs/architecture/geometry.md#bevels-on-the-real-edges,
 * docs/plans/proposal-real-edges.md#heights-and-slopes
 *
 * Pure, headless, float64.
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { BevelHeights, climbs, linesOf } from './bevel-heights'
import { LOOP_CHAMFER_RUN, FLOOR_CLEARANCE, roundLevels, tabMasks } from './chamfer-solids'
import { arcSegments } from './contour'
import { faceFrame } from './face'
import { AIR, AIR_ROLE, localSolids, Table, type LocalMesh, type LocalSolids } from './local-solids'
import type { LabelledMesh } from './loft'
import {
  isLoopChamfer,
  isWallChamfer,
  OVERSHOOT,
  type ChamferGeometry,
  type PartGeometryInput,
  type SurfaceId,
  type Vec2,
  type Vec3,
} from './model'
import { PAST, wallCut, wallsBeside } from './edge-walls'
import type { PartEdge } from './part-edges'
import type { Triangulate } from './prism'
import { dot, surfaceShapes, type SurfaceShape } from './surface-shape'

/** How far the solid reaches above the face (mm): what stands higher there is another surface. */
const ABOVE = 0.05
/** Tubes that meet overlap by this (mm), so that their union leaves no film. */
const OVERLAP = 0.005
/** Runs meet when their ends are this near (mm). */
const SAME = 0.021
/** Two runs that turn by less than this go on into each other (radians). */
const STRAIGHT = (2 * Math.PI) / 180
/** An end surface nearly along the run does not end the bevel at a line of its own. */
const ALONG = 0.1
/** Places across a bevel are at least this far apart (mm). */
const BEND = 1e-4

/** The bevel of a chamfer in plan view; a fillet's bounding one. */
export function bevelOf(op: ChamferGeometry): {
  readonly width: number
  /** cot of half the included angle: the level bevel's gradient. */
  readonly cot: number
  readonly radius?: number
} {
  const cot = 1 / Math.tan((op.angle * Math.PI) / 360)
  if (isLoopChamfer(op) || isWallChamfer(op)) {
    const radius = isLoopChamfer(op) ? op.radius : undefined
    return { width: op.width, cot, ...(radius === undefined ? {} : { radius }) }
  }
  return { width: (op.diameter - op.edgeDiameter) / 2, cot }
}

/** A curved bevel has this many flats from the edge to the face. */
const ACROSS = 8
/** Its sections round an arc are at most this far apart (radians). */
const AROUND = Math.PI / 60
/** Beside an arc a straight run has this many sections more. */
const BESIDE_ARC = 14
/** So far from the arc (× the bevel's width): the cone touches no further ahead. */
const BESIDE_WIDTHS = 2.5

/** A run's face as a height over the face frame: z = z0 + gradient · (u, v). */
interface FacePlane {
  readonly z0: number
  readonly gradient: Vec2
}

const add = (a: Vec2, b: Vec2, k = 1): Vec2 => [a[0] + b[0] * k, a[1] + b[1] * k]
const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1]
const cross2 = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0]
const xy = (p: Vec3): Vec2 => [p[0], p[1]]
/** The height of a run's face at a place. */
export const heightAt = (f: FacePlane, p: Vec2): number => f.z0 + dot2(f.gradient, p)

/** The faces and end surfaces of runs in their face frames. */
export interface RunShapes {
  readonly face: (r: PartEdge) => FacePlane
  /** Its outline's line (n · p = c) or circle in plan view; undefined when it has none. */
  readonly end: (
    r: PartEdge,
    k: 0 | 1,
  ) =>
    | { readonly n: Vec2; readonly c: number }
    | { readonly at: Vec2; readonly radius: number }
    | undefined
}

export function runShapes(input: PartGeometryInput): RunShapes {
  const shapes = surfaceShapes(input)
  const local = (r: PartEdge) => {
    const f = faceFrame(r.direction, input.stock)
    return { f, uvn: (n: Vec3): Vec3 => [dot(n, f.u), dot(n, f.v), dot(n, f.n)] }
  }
  return {
    face: (r) => {
      const { f, uvn } = local(r)
      const p = r.points[0]!
      for (const s of shapes(r.face)) {
        if (s.kind !== 'plane') continue
        const [a, b, c] = uvn(s.n)
        if (Math.abs(c) < 0.017) continue
        const gradient: Vec2 = [-a / c, -b / c]
        const z0 = (s.c - dot(s.n, f.origin)) / c
        // of several planes under one name, the one the run lies on
        if (Math.abs(z0 + dot2(gradient, xy(p)) - p[2]) < SAME) return { z0, gradient }
      }
      return { z0: p[2], gradient: [0, 0] }
    },
    end: (r, k) => {
      const id: SurfaceId | undefined = r.ends?.[k]
      if (id === undefined) return undefined
      const { f, uvn } = local(r)
      const p = xy(r.points.at(k === 0 ? 0 : -1)!)
      const near = (s: SurfaceShape) => {
        const n = uvn(s.kind === 'plane' ? s.n : s.axis)
        if (s.kind === 'plane') {
          const l = Math.hypot(n[0], n[1])
          if (l < 0.5) return undefined
          const line = { n: [n[0] / l, n[1] / l] as Vec2, c: (s.c - dot(s.n, f.origin)) / l }
          return Math.abs(dot2(line.n, p) - line.c) < 2 * SAME ? line : undefined
        }
        if (Math.abs(n[2]) < 0.9998) return undefined
        const d: Vec3 = [s.at[0] - f.origin[0], s.at[1] - f.origin[1], s.at[2] - f.origin[2]]
        const at: Vec2 = [dot(d, f.u), dot(d, f.v)]
        const off = Math.abs(Math.hypot(p[0] - at[0], p[1] - at[1]) - s.radius)
        return off < 2 * SAME ? { at, radius: s.radius } : undefined
      }
      return shapes(id)
        .map(near)
        .find((s) => s !== undefined)
    },
  }
}

/** A place on a run: the run's unit direction, the way into the material, and its bevel there. */
export interface Station {
  readonly p: Vec2
  readonly t: Vec2
  /** Into the material, square to the run (plan view). */
  readonly m: Vec2
  /** The bevel's gradient there: √(cot² β − tan² θ), θ the edge's climb. */
  readonly g: number
  /** How far the face climbs per mm into the material. */
  readonly across: number
  /** The V-bit can bevel it: g at least half the level one, and the bevel meets the wall. */
  readonly reach: boolean
}

export function stationsOf(r: PartEdge, face: FacePlane, cot: number, fillet = false): Station[] {
  const e = r.element
  const raw = r.points.filter(
    (p, i) => i === 0 || Math.hypot(p[0] - r.points[i - 1]![0], p[1] - r.points[i - 1]![1]) > 1e-5,
  )
  return raw.map((q, i) => {
    const p = xy(q)
    let t: Vec2
    if (e?.kind === 'arc') {
      const d: Vec2 = [p[0] - e.centre[0], p[1] - e.centre[1]]
      const l = Math.hypot(...d) || 1
      t = e.ccw ? [-d[1] / l, d[0] / l] : [d[1] / l, -d[0] / l]
    } else {
      const wrap = r.ends === null
      const a = raw[i > 0 ? i - 1 : wrap ? raw.length - 2 : 0]!
      const b = raw[i + 1 < raw.length ? i + 1 : wrap ? 1 : i]!
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]
    }
    const m: Vec2 = [t[1], -t[0]]
    const along = dot2(face.gradient, t)
    const across = dot2(face.gradient, m)
    const g = Math.sqrt(Math.max(0, cot * cot - along * along))
    return { p, t, m, g, across, reach: fillet || (g >= cot / 2 - 1e-9 && g - across >= cot / 10) }
  })
}

/** One tube: consecutive places the V-bit reaches, and what is at its two ends. */
interface Tube {
  readonly run: PartEdge
  /** The surface of its sides that never survive. */
  readonly air: number
  readonly face: FacePlane
  readonly at: readonly Station[]
  readonly closed: boolean
  /** Whether the tube starts and ends where its run does. */
  readonly whole: readonly [boolean, boolean]
  /** The bevel where it is curved: round an arc on a slope. */
  readonly heights?: BevelHeights
  /** Radius when the material lies inside the arc: the section never passes its centre. */
  readonly inner: number
}

/** How a tube's end section leaves the square one: how far along the run at `d` into the material. */
type EndShift = (d: number) => number

/** An end section that follows walls, with the places where they turn (`d`, ascending). */
interface WallEnd {
  readonly shift: EndShift
  readonly bends: readonly number[]
}

/**
 * DF1329: the end of a bevel along the walls whose foot starts at the end of its run (`foot`, the
 * mesh's points): a wall may turn within the bevel's width, and an arc's chords lie inside it.
 * `out`: the way along the run into the wall. Undefined where the foot does not reach the width
 * `limit` going into the material all the way: no section follows it. Where it turns along the run
 * before that (DF1342) the section follows it so far: the wall there is cut out of the bevel.
 */
export function endAtWalls(
  foot: readonly Vec2[],
  s: Pick<Station, 'p' | 't' | 'm'>,
  out: 1 | -1,
  limit: number,
): WallEnd | undefined {
  const at: { d: number; a: number }[] = []
  let turned = false
  for (const q of foot) {
    const f = add(q, s.p, -1)
    const [d, a] = [dot2(f, s.m), dot2(f, s.t) * out]
    const last = at.at(-1)
    if (last !== undefined && d < last.d - 1e-9) return undefined
    // a wall along the run ends no section but at its corner
    if (last !== undefined && d < last.d + BEND) {
      if (Math.abs(a - last.a) <= BEND) continue
      turned = true
      break
    }
    at.push({ d, a })
    if (d >= limit) break
  }
  if (at.length < 2 || Math.abs(at[0]!.d) > SAME) return undefined
  if (!turned && at.at(-1)!.d < limit) return undefined
  const slopes = at.slice(1).map((x, i) => (x.a - at[i]!.a) / (x.d - at[i]!.d))
  // the clearance is square to the wall
  const clear = (slope: number) => FLOOR_CLEARANCE * Math.hypot(1, slope)
  const places = at.map(({ d, a }, i) => ({
    d,
    a: a - Math.max(...slopes.slice(Math.max(0, i - 1), i + 1).map(clear)),
  }))
  return {
    shift: (over) => {
      const d = turned ? Math.min(over, places.at(-1)!.d) : over
      const i = Math.max(
        0,
        Math.min(
          places.length - 2,
          places.findLastIndex((x) => x.d <= d),
        ),
      )
      const [x, y] = [places[i]!, places[i + 1]!]
      return out * (x.a + ((y.a - x.a) * (d - x.d)) / (y.d - x.d))
    },
    bends: places.slice(1, turned ? undefined : -1).map((x) => x.d),
  }
}

type Quad = [number, number, number, number]

/** A section point: `d` into the material and its height. */
type Corner = readonly [d: number, z: number]

export interface RunBevelContext {
  readonly triangulate: Triangulate
  readonly input: PartGeometryInput
  /**
   * A part at a step: what lies over the edge there may not be cut yet, so the bevel goes up through
   * the stock.
   */
  readonly step?: boolean
  /** The sides that never survive are named per run (`runOfAir`), to tell which run fails. */
  readonly blame?: boolean
}

/** The surface before the runs' own air: `air` itself and the bevel. */
const OWN_SURFACES = 2

/** The run (its index) that surface `face` of a bevel made with `blame` is the air of. */
export const runOfAir = (face: number): number => face - OWN_SURFACES

/** The bevels of `op` on `runs`, in the face frame of its direction. */
export function runBevelSolids(
  op: ChamferGeometry,
  runs: readonly PartEdge[],
  { triangulate, input, step = false, blame = false }: RunBevelContext,
): AppResult<LocalSolids> {
  const { width, cot, radius } = bevelOf(op)
  const table = new Table()
  const label = table.add(
    isLoopChamfer(op) || isWallChamfer(op) ? (radius === undefined ? 'bevel' : 'round') : 'cone',
  )
  const airs = blame ? new Map(runs.map((r) => [r, table.add(AIR_ROLE)])) : undefined
  const airOf = (r: PartEdge): number => airs?.get(r) ?? AIR
  const shapes = runShapes(input)
  const lift = isLoopChamfer(op) && op.cornerLift === true
  const blind =
    isLoopChamfer(op) && op.edge.depth !== undefined
      ? op.onZ - op.edge.depth + FLOOR_CLEARANCE
      : undefined
  // round an arc on a slope, and beside one, the bevel is curved (`BevelHeights`)
  const faces = runs.map((r) => shapes.face(r))
  const lines = linesOf(runs.map((r) => r.points))
  const isArc = (r: PartEdge) => r.element?.kind === 'arc'
  const curved = new Map<number, BevelHeights>()
  if (radius === undefined)
    for (const n of new Set(lines)) {
      const of = runs.flatMap((r, i) => (lines[i] === n ? [{ run: r, face: faces[i]! }] : []))
      if (!of.some(({ run, face }) => isArc(run) && climbs(face.gradient))) continue
      const heights = new BevelHeights(
        of.map(({ run }) => run.points),
        of.map(({ run, face }) => ({ gradient: face.gradient, element: run.element })),
        { width, cot },
      )
      curved.set(n, heights)
    }
  const tubes = runs.flatMap((r, i) => {
    const heights = curved.get(lines[i]!)
    const run =
      heights === undefined ? r : isArc(r) ? finerArc(r) : nearArcs(r, runs.filter(isArc), width)
    return tubesOf(run, faces[i]!, cot, width, radius !== undefined).map((t): Tube => ({
      ...t,
      air: airOf(r),
      ...(heights === undefined ? {} : { heights }),
    }))
  })
  const meshes: LabelledMesh[] = []

  /** The bottom of a section at a place, from the wall to the face; `q` its point at `d`. */
  const profile = (tube: Tube, s: Station): Corner[] => {
    // a little past the face's line: it is crossed by the bevel, never by the side over it
    const limit = Math.min(width + PAST, tube.inner)
    const top = heightAt(tube.face, add(s.p, s.m, width))
    if (radius !== undefined) {
      const z = heightAt(tube.face, s.p)
      const levels = roundLevels(radius, z, LOOP_CHAMFER_RUN, blind).map(
        ({ z: at, rho }): Corner => [Math.min(limit, rho - LOOP_CHAMFER_RUN), at],
      )
      const [d, last] = levels.at(-1)!
      return d < limit ? [...levels, [limit, Math.max(last, top) + PAST]] : levels
    }
    if (tube.heights !== undefined) {
      const { heights } = tube
      const over = (d: number): Corner => {
        const z = heights.bevel(add(s.p, s.m, d))
        return [d, Math.max(z, blind ?? -Infinity)]
      }
      const rim = Math.min(width, tube.inner)
      const across = Array.from({ length: ACROSS + 1 }, (_, k) => over((k * rim) / ACROSS))
      // on the face itself, not where a search on the rim ends
      if (rim === width) across[ACROSS] = [width, Math.max(top, blind ?? -Infinity)]
      const [d, z] = across.at(-1)!
      return [
        over(-LOOP_CHAMFER_RUN),
        ...across,
        ...(rim < width ? [] : [[d + PAST, z + PAST * cot] as const]),
      ]
    }
    const at = (d: number) => top - (width - d) * s.g
    let bend = -LOOP_CHAMFER_RUN / 2
    let foot = at(-LOOP_CHAMFER_RUN)
    if (blind !== undefined && foot < blind && blind < at(limit)) {
      bend = Math.min(limit - 1e-4, width - (top - blind) / s.g)
      foot = blind
    }
    return [
      [-LOOP_CHAMFER_RUN, foot],
      [bend, Math.max(foot, at(bend))],
      [limit, at(limit)],
    ]
  }

  /** `bends`: where the walls at the tube's ends turn; its sections then have a roof over each place. */
  const section = (
    tube: Tube,
    s: Station,
    shift: EndShift,
    bends: readonly number[] = [],
  ): Vec3[] => {
    const bottom = withPlaces(profile(tube, s), bends)
    // along the run the bevel climbs with the face
    const climb = dot2(tube.face.gradient, s.t)
    const place = (d: number): { q: Vec2; along: number } => {
      const along = shift(d)
      return { q: add(add(s.p, s.m, d), s.t, along), along }
    }
    const out = bottom.map(([d, z]): Vec3 => {
      const { q, along } = place(d)
      return [q[0], q[1], z + climb * along]
    })
    const rim = out.at(-1)![2]
    const roof = (d: number): Vec3 => {
      const { q } = place(d)
      return [q[0], q[1], step ? OVERSHOOT : Math.max(rim, heightAt(tube.face, q)) + ABOVE]
    }
    if (bends.length > 0) return [...out, ...bottom.map(([d]) => roof(d)).reverse()]
    return [...out, roof(bottom.at(-1)![0]), roof(-LOOP_CHAMFER_RUN)]
  }

  const ends = tubes.flatMap((tube) =>
    tube.closed ? [] : ([0, 1] as const).map((k) => ({ tube, k })),
  )
  const wallsAt = (tube: Tube, k: 0 | 1): WallEnd | undefined => {
    const foot = tube.run.foot?.[k]
    if (foot === undefined || foot.length < 3 || !tube.whole[k] || tube.run.open[k])
      return undefined
    const limit = Math.min(width + PAST, tube.inner)
    return endAtWalls(foot, tube.at.at(k === 0 ? 0 : -1)!, k === 0 ? -1 : 1, limit)
  }
  /** What the tube's end at `k` does, and the cone it needs. */
  const endOf = (tube: Tube, k: 0 | 1): EndShift => {
    const s = tube.at.at(k === 0 ? 0 : -1)!
    const out = k === 0 ? -1 : 1
    if (!tube.whole[k]) return () => 0
    const here = tube.run.points.at(k === 0 ? 0 : -1)!
    const other = ends.find((e) => {
      if (e.k === k || !e.tube.whole[e.k] || (e.tube === tube && tube.at.length < 3)) return false
      const p = e.tube.run.points.at(e.k === 0 ? 0 : -1)!
      return Math.hypot(p[0] - here[0], p[1] - here[1], p[2] - here[2]) <= SAME
    })
    if (other !== undefined) {
      const o = other.tube.at.at(other.k === 0 ? 0 : -1)!
      const [a, b] = k === 1 ? [s, o] : [o, s]
      const turn = Math.atan2(cross2(a.t, b.t), dot2(a.t, b.t))
      if (turn > STRAIGHT) {
        // the material goes round the corner
        if (lift) return (d) => out * (d * Math.tan(Math.min(turn, 2.6) / 2) + OVERLAP / 2)
        // each corner once: from the run that ends there
        if (k === 1) meshes.push(corner(tube, s, other.tube, o))
        return () => out * OVERLAP
      }
      // an arc is left as it is: the straight run beside it overlaps
      return () =>
        tube.run.element?.kind === 'arc' && other.tube.run.element?.kind === 'line'
          ? 0
          : out * OVERLAP
    }
    const walls = wallsAt(tube, k)
    if (walls !== undefined) return walls.shift
    const e = shapes.end(tube.run, k)
    const open = tube.run.open[k]
    const beyond = open ? out * ABOVE : -out * FLOOR_CLEARANCE
    if (e === undefined) return () => (open ? out * (width + ABOVE) : beyond)
    return (d) => {
      const q = add(s.p, s.m, d)
      if ('n' in e) {
        const nt = dot2(e.n, s.t)
        return Math.abs(nt) < ALONG ? beyond : (e.c - dot2(e.n, q)) / nt + beyond
      }
      const f: Vec2 = [q[0] - e.at[0], q[1] - e.at[1]]
      const nt = dot2(f, s.t)
      const root = nt * nt - dot2(f, f) + e.radius * e.radius
      if (root < 0 || Math.abs(nt) < ALONG * e.radius) return beyond
      const [x, y] = [-nt - Math.sqrt(root), -nt + Math.sqrt(root)]
      return (Math.abs(x) < Math.abs(y) ? x : y) + beyond
    }
  }

  /** The cone where the V-bit turns round a corner of the material. */
  const corner = (a: Tube, s: Station, b: Tube, o: Station): LabelledMesh => {
    const faces = [
      [a, s],
      [b, o],
    ] as const
    const rings: { r: number; z: number }[] = []
    if (radius !== undefined) {
      const z = heightAt(a.face, s.p)
      for (const l of roundLevels(radius, z, 0, blind))
        if (l.rho > 0) rings.push({ r: l.rho, z: l.z })
      rings.unshift({ r: 0, z: rings[0]!.z })
      rings.push({ r: radius, z: z + ABOVE })
    } else {
      let tip = Math.max(...faces.map(([t, x]) => profileFoot(t.face, x, width)))
      const steep = Math.min(
        0.95 * cot,
        Math.max(...faces.map(([t]) => Math.hypot(...t.face.gradient))),
      )
      const rim = Math.max(...faces.map(([t, x]) => heightAt(t.face, x.p)))
      const reach = (rim - tip) / (cot - steep)
      const roof = tip + reach * cot + ABOVE
      let r0 = 0
      if (blind !== undefined && tip < blind && blind < rim) {
        r0 = (blind - tip) / cot
        tip = blind
      }
      rings.push({ r: 0, z: tip })
      if (r0 > 0) rings.push({ r: r0, z: tip })
      rings.push({ r: r0 + (roof - tip) / cot, z: roof })
    }
    if (step) rings.push({ r: rings.at(-1)!.r, z: Math.max(OVERSHOOT, rings.at(-1)!.z + ABOVE) })
    return turned(s.p, rings, label, a.air)
  }

  for (const tube of tubes) {
    const first = endOf(tube, 0)
    const last = endOf(tube, 1)
    const n = tube.at.length
    const profiles = tube.at.flatMap((s) => profile(tube, s).map(([d]) => d))
    const bends = ([0, 1] as const)
      .flatMap((k) => wallsAt(tube, k)?.bends ?? [])
      .sort((a, b) => a - b)
      .filter((d) => d < Math.max(...profiles) && !profiles.some((x) => Math.abs(x - d) < BEND))
      .filter((d, i, all) => i === 0 || d - all[i - 1]! >= BEND)
    const rings = tube.at.map((s, i) =>
      section(
        tube,
        s,
        tube.closed ? () => 0 : i === 0 ? first : i === n - 1 ? last : () => 0,
        bends,
      ),
    )
    const roofed = bends.length > 0
    const mesh = tubeMesh(rings, tube, roofed, label, step ? label : tube.air, triangulate)
    if (mesh.isErr()) return mesh.map(() => undefined as never)
    meshes.push(mesh.unwrap())
  }
  if (meshes.length === 0)
    return fail('geometry.evaluation', `${op.id}: no edge to bevel`, {
      issues: [{ path: ['edgeOf'], rule: 'chamferEmpty', message: 'no edge to bevel' }],
      where: 'runBevelSolids',
    })
  const local = (mesh: LabelledMesh): LocalMesh => ({ mesh, at: [0, 0, 0] })
  // the walls beside the edge stand (DF1342)
  const beside = wallsBeside(runs, width)
  const cut =
    beside === undefined
      ? []
      : wallCut(beside.feet, 2 * width + 1, besideHeights(runs, width * cot), label).map(local)
  // a bottom chamfer keeps off the tabs that hold the part (E4b)
  if (!isLoopChamfer(op) || op.edge.tabs === undefined)
    return Ok(localSolids(op.id, table, { removal: meshes.map(local), cut }))
  const [u, v] = op.edge.shape.center
  const deep = -input.stock.thickness - input.stock.length - input.stock.width
  const levels = [
    { z: deep, rho: 0 },
    { z: OVERSHOOT, rho: 0 },
  ]
  return tabMasks(op, levels, label, triangulate).map((masks) =>
    localSolids(op.id, table, {
      removal: meshes.map(local),
      cut: [...cut, ...masks.map((mesh): LocalMesh => ({ mesh, at: [u, v, 0] }))],
    }),
  )
}

/** From below every bevel to above every solid that makes one. */
const besideHeights = (runs: readonly PartEdge[], depth: number): readonly [number, number] => {
  const heights = runs.flatMap((r) => r.points.map((p) => p[2]))
  return [Math.min(...heights) - 3 * depth - 3, Math.max(OVERSHOOT, ...heights) + 1]
}

/** A section's bottom with more places on it. */
function withPlaces(bottom: readonly Corner[], more: readonly number[]): readonly Corner[] {
  if (more.length === 0) return bottom
  const on = more.map((d): Corner => {
    const i = bottom.findIndex(([x]) => x > d)
    const [[d0, z0], [d1, z1]] = [bottom[i - 1]!, bottom[i]!]
    return [d, z0 + ((z1 - z0) * (d - d0)) / (d1 - d0)]
  })
  return [...bottom, ...on].sort((a, b) => a[0] - b[0])
}

/** Where the bevel meets the wall: w · g below the face at the bevel's width. */
const profileFoot = (face: FacePlane, s: Station, width: number): number =>
  heightAt(face, add(s.p, s.m, width)) - width * s.g

/** An arc with more places between its own, all on it. */
function finerArc(run: PartEdge): PartEdge {
  const e = run.element
  if (e?.kind !== 'arc') return run
  const angle = (p: Vec3) => Math.atan2(p[1] - e.centre[1], p[0] - e.centre[0])
  const points = run.points.slice(1).flatMap((b, i): Vec3[] => {
    const a = run.points[i]!
    const r = Math.hypot(a[0] - e.centre[0], a[1] - e.centre[1])
    const from = angle(a)
    let turn = angle(b) - from
    if (e.ccw) while (turn < 0) turn += 2 * Math.PI
    else while (turn > 0) turn -= 2 * Math.PI
    const n = Math.max(1, Math.ceil(Math.abs(turn) / AROUND))
    return Array.from({ length: n }, (_, k): Vec3 => {
      if (k === n - 1) return b
      const at = from + (turn * (k + 1)) / n
      const [x, y] = [e.centre[0] + r * Math.cos(at), e.centre[1] + r * Math.sin(at)]
      return [x, y, a[2] + ((b[2] - a[2]) * (k + 1)) / n]
    })
  })
  return { ...run, points: [run.points[0]!, ...points] }
}

/**
 * A straight run with more places near its ends at `arcs`: beside an arc on a slope the bevel turns
 * where the cone still touches it from the arc.
 */
function nearArcs(run: PartEdge, arcs: readonly PartEdge[], width: number): PartEdge {
  const [a, b] = [run.points[0]!, run.points.at(-1)!]
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  const meets = (p: Vec3) =>
    arcs.some((r) =>
      [r.points[0]!, r.points.at(-1)!].some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < SAME),
    )
  if (run.points.length !== 2 || !(length > 0)) return run
  const reach = Math.min(BESIDE_WIDTHS * width, length / 2) / length
  const steps = Array.from({ length: BESIDE_ARC }, (_, k) => ((k + 1) * reach) / BESIDE_ARC)
  const us = [
    ...(meets(a) ? steps : []),
    ...(meets(b) ? steps.map((u) => 1 - u).reverse() : []),
  ].filter((u, i, all) => i === 0 || u - all[i - 1]! > 1e-6)
  const at = (u: number): Vec3 => [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ]
  return { ...run, points: [a, ...us.map(at), b] }
}

/** A run cut into its places in reach. */
function tubesOf(
  run: PartEdge,
  face: FacePlane,
  cot: number,
  width: number,
  fillet: boolean,
): Omit<Tube, 'air'>[] {
  const all = stationsOf(run, face, cot, fillet)
  const e = run.element
  const inner =
    e?.kind === 'arc' && !e.ccw
      ? Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
      : Math.max(width, 1) * 2
  const closed = run.ends === null
  if (all.every((s) => s.reach)) {
    const at = closed ? all.slice(0, -1) : all
    return at.length < 2 ? [] : [{ run, face, at, closed, whole: [!closed, !closed], inner }]
  }
  // a closed run starts at a place out of reach
  const ring = closed ? all.slice(0, -1) : all
  const from = closed ? ring.findIndex((s) => !s.reach) : 0
  const order = [...ring.slice(from), ...ring.slice(0, from)]
  const out: Omit<Tube, 'air'>[] = []
  let open: Station[] = []
  const flush = (end: boolean) => {
    if (open.length > 1)
      out.push({
        run,
        face,
        at: open,
        closed: false,
        whole: [!closed && open[0] === all[0], !closed && end],
        inner,
      })
    open = []
  }
  for (const s of order) {
    if (s.reach) open.push(s)
    else flush(false)
  }
  flush(true)
  return out
}

/**
 * The closed mesh through sections of one point count: the bevel's below, the last two above, or
 * (`roofed`) one above each place of the bevel, in reverse.
 */
function tubeMesh(
  rings: readonly (readonly Vec3[])[],
  { closed, at, air }: Pick<Tube, 'closed' | 'at' | 'air'>,
  roofed: boolean,
  label: number,
  /** Of what is over the edge. */
  over: number,
  triangulate: Triangulate,
): AppResult<LabelledMesh> {
  const n = rings.length
  const k = rings[0]!.length
  /** The last place of the bevel. */
  const rim = (roofed ? k / 2 : k - 2) - 1
  const positions = Float64Array.from(rings.flat(2))
  const tris: number[] = []
  const faces: number[] = []
  // seen along the run a section goes from the wall into the material, then back above it
  for (let i = 0; i + (closed ? 0 : 1) < n; i++) {
    const [a, b] = [i * k, ((i + 1) % n) * k]
    for (let j = 0; j < k; j++) {
      const l = (j + 1) % k
      tris.push(a + j, b + l, a + l, a + j, b + j, b + l)
      // the side over the wall may end in the material
      const face = j > rim && j < k - 1 ? air : j === rim ? over : label
      faces.push(face, face)
    }
  }
  if (!closed)
    for (const i of [0, n - 1]) {
      if (roofed) {
        // from place to place, so that no point on a straight line is left out
        for (let j = 0; j < rim; j++) {
          const [a, b, c, d] = [j, j + 1, k - 2 - j, k - 1 - j].map((x) => x + i * k) as Quad
          if (i === 0) tris.push(a, b, c, a, c, d)
          else tris.push(a, c, b, a, d, c)
          faces.push(label, label)
        }
        continue
      }
      const s = at[i]!
      const flat = rings[i]!.map((q): Vec2 => [dot2([q[0] - s.p[0], q[1] - s.p[1]], s.m), q[2]])
      const cap = triangulate([flat])
      if (cap.isErr()) return cap.map(() => undefined as never)
      const c = cap.unwrap()
      for (let t = 0; t < c.length; t += 3) {
        const [x, y, z] = [c[t]! + i * k, c[t + 1]! + i * k, c[t + 2]! + i * k]
        if (i === 0) tris.push(x, y, z)
        else tris.push(x, z, y)
        faces.push(label)
      }
    }
  return Ok({ positions, triangles: Uint32Array.from(tris), faces: Uint32Array.from(faces) })
}

/** A solid of revolution about a corner of the edge: rings bottom to top, the first of radius 0. */
function turned(
  p: Vec2,
  rings: readonly { r: number; z: number }[],
  label: number,
  air: number,
): LabelledMesh {
  const n = Math.max(8, arcSegments(Math.max(...rings.map((r) => r.r)), 2 * Math.PI))
  const positions: number[] = [p[0], p[1], rings[0]!.z]
  for (const { r, z } of rings.slice(1))
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n
      positions.push(p[0] + r * Math.cos(a), p[1] + r * Math.sin(a), z)
    }
  const tris: number[] = []
  const faces: number[] = []
  const at = (ring: number, i: number) => 1 + (ring - 1) * n + (i % n)
  const top = rings.length - 1
  for (let i = 0; i < n; i++) {
    tris.push(0, at(1, i + 1), at(1, i))
    faces.push(label)
    for (let k = 1; k < top; k++) {
      tris.push(at(k, i), at(k, i + 1), at(k + 1, i + 1), at(k, i), at(k + 1, i + 1), at(k + 1, i))
      faces.push(label, label)
    }
    if (i > 0 && i + 1 < n) {
      tris.push(at(top, 0), at(top, i), at(top, i + 1))
      faces.push(air)
    }
  }
  return {
    positions: Float64Array.from(positions),
    triangles: Uint32Array.from(tris),
    faces: Uint32Array.from(faces),
  }
}
