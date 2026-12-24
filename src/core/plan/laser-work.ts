/**
 * Where the laser runs for a `laserLine` or `laserFill` pass (DF234 LZ6), in the setup frame: the
 * paths of a Line or a profile's outline, or the hatch of a pocket's or facing's area. Geometry
 * only; power, focus, way and reach are laser-marks.ts', the same as a witness mark's.
 * Doc: docs/modes/laser-passes.md
 */
import { toGeometryInput } from '../design/geometry-input'
import type { Region2dPort } from '../geometry/2d/port'
import { portMemo } from '../geometry/2d/traps'
import { chainBounds, regionLoops, type Bounds2, type Region } from '../geometry/2d/model'
import { hatch, hatchRows, type Segment } from '../geometry/hatch'
import { flattenLine, lineChains } from '../geometry/line'
import type { PartGeometryInput, Vec2 } from '../geometry/model'
import { pocketRegion, profileLoops, shapeOutline } from '../geometry/outline'
import { flattenLoop } from '../geometry/prism'
import type { Laser, LaserPreset } from '../library/laser'
import { Quantity } from '../quantity/quantity'
import { faceToSetup, partGeometry, setupXY, stockSizeOf } from './aids'
import type { LoadedPlan } from './plan'
import type { LaserWork, PassDTO, SetupDTO } from './plan.dto'
import { pushAll } from '../../shared/long-arrays'

/** One run of the beam: a polyline, with the dark run before and after it. */
export interface LaserPath {
  readonly points: readonly Vec2[]
  /** Ends where it starts (the first point is also the last one). */
  readonly closed: boolean
  /** Overscan (mm): the machine is at speed before the beam is on, and still after it is off. */
  readonly lead: number
}

export interface LaserRefusal {
  readonly rule: string
  readonly field: string
  readonly message: string
  readonly params?: Readonly<Record<string, number | string>>
}

/** What a laser pass draws, or why nothing. */
export interface LaserDrawing {
  readonly paths: readonly LaserPath[]
  /** Lines over the same places, no closer than needed, for the surface and way checks. */
  readonly probe: readonly Segment[]
  /** Distance of the probe's lines and points (mm). */
  readonly step: number
  readonly refusal?: LaserRefusal
}

/** More lines than this in one pass are refused: the program would be too large to check. */
export const LASER_STROKES_MAX = 40_000
export const LASER_OVERSCAN = 1
/** The checks look at least every 0.5 mm, and at no more than about 600 × 600 places. */
const PROBE = { step: 0.5, across: 600 } as const
/** Closer points are one: the program's coordinates have 3 or 4 decimals. */
const NEAR = 1e-3

const mm = (dto: Parameters<typeof Quantity.fromDTO>[0] | undefined): number | undefined =>
  dto === undefined ? undefined : Quantity.fromDTO(dto).mapOr(undefined, (q) => q.canonical)

/** A fill's values: entered, else the preset's, else the laser's spot for the interval. */
export interface FillParams {
  readonly interval: number | undefined
  readonly angle: number
  readonly overscan: number
  readonly bothWays: boolean
  readonly outline: boolean
}

export const fillParams = (
  pass: Pick<PassDTO, 'params'>,
  preset: LaserPreset | undefined,
  laser: Laser | undefined,
): FillParams => ({
  interval:
    mm(pass.params.lineInterval) ??
    preset?.lineInterval.mapOr<number | undefined>(undefined, (q) => q.canonical) ??
    laser?.spotSize.mapOr<number | undefined>(undefined, (q) => q.canonical),
  angle:
    mm(pass.params.angle) ??
    preset?.angle.mapOr<number | undefined>(undefined, (q) => q.canonical) ??
    0,
  overscan: mm(pass.params.overscan) ?? LASER_OVERSCAN,
  bothWays: pass.params.bothWays !== 'off',
  outline: pass.params.outline === 'on',
})

const memo = portMemo<LoadedPlan, PartGeometryInput | undefined>()

/** The part with the operations the laser draws instead of a cut (`LoadedPlan.uncut`). */
const geometry = (plan: LoadedPlan, port: Region2dPort | undefined) =>
  plan.uncut === undefined
    ? partGeometry(plan, port)
    : memo(plan, port, () =>
        toGeometryInput(plan.uncut!, plan.stock, port).mapOr<PartGeometryInput | undefined>(
          undefined,
          (g) => g,
        ),
      )

export function laserDrawing(
  plan: LoadedPlan,
  setup: SetupDTO,
  work: LaserWork,
  name: string,
  fill: FillParams,
  spot: number,
  port: Region2dPort | undefined,
): LaserDrawing {
  const size = setupXY(setup, stockSizeOf(plan))
  const ids = new Set(work.designOperationIds)
  const shapes = (geometry(plan, port)?.operations ?? []).filter((g) => ids.has(g.id))
  const lines: LaserPath[] = []
  const areas: Vec2[][][] = []
  // DF234 LZ7, DF1364: a filled mark's open paths have nothing to hatch: traced after its lines
  let open = 0
  let closed = 0
  for (const g of shapes) {
    const place = faceToSetup(plan, setup, g.direction)
    if (place === undefined) continue
    const path = (points: readonly Vec2[], closed: boolean) => {
      const at = points.map(place)
      pushAll(lines, onStock({ points: closed ? [...at, at[0]!] : at, closed, lead: 0 }, size))
    }
    if (g.kind === 'line')
      for (const l of lineChains(g).lines) {
        const flat = flattenLine(l).map((p): Vec2 => [p[0], p[1]])
        // a closed line's last point is its first one
        path(l.closed ? flat.slice(0, -1) : flat, l.closed)
      }
    else if (g.kind === 'profile') {
      // FR6: every outline
      const { chains, closed } = profileLoops(g)
      for (const chain of chains) {
        if (chain.elements.length === 0) continue
        const ring = flattenLoop(chain, 'shrink').points
        path(closed ? ring : [...ring, chain.elements.at(-1)!.b], closed)
      }
    } else if (g.kind === 'mark') {
      // DF234 LZ7: its outlines and paths traced, or its areas hatched (docs/modes/design-mark.md#plan)
      const filled: Region[] = []
      for (const s of g.shapes) {
        const o = shapeOutline(s)
        if (o.kind === 'path') {
          open++
          const ring = flattenLoop(o.path, 'shrink').points
          path([...ring, o.path.elements.at(-1)!.b], false)
        } else if (work.type === 'laserLine')
          for (const l of regionLoops(o.region)) path(flattenLoop(l, 'shrink').points, true)
        else {
          closed++
          filled.push(o.region)
        }
      }
      for (const region of joined(filled, port))
        for (const piece of inset(region, spot / 2, port).pieces)
          areas.push(
            regionLoops({ pieces: [piece] }).map((l) =>
              flattenLoop(l, 'shrink').points.map((p) => place(p)),
            ),
          )
    } else if (g.kind === 'facing' && g.region === undefined)
      areas.push([[[0, 0], [size[0], 0], size, [0, size[1]]]])
    else if (g.kind === 'pocket' || g.kind === 'facing') {
      const o = g.kind === 'facing' ? shapeOutline(g.region!) : undefined
      const region =
        g.kind === 'pocket' ? pocketRegion(g).region : o?.kind === 'region' ? o.region : undefined
      if (region === undefined) continue
      // each island and each separate area with its own rings
      for (const piece of inset(region, spot / 2, port).pieces)
        areas.push(
          regionLoops({ pieces: [piece] }).map((l) =>
            flattenLoop(l, 'shrink').points.map((p) => place(p)),
          ),
        )
    }
  }
  if (work.type === 'laserLine') {
    const paths = nearestFirst(lines)
    const probe = paths.flatMap(strokesOf)
    return {
      paths,
      probe,
      step: PROBE.step,
      ...(probe.length === 0
        ? { refusal: beside(name) }
        : probe.length > LASER_STROKES_MAX
          ? { refusal: tooDense(name, probe.length, 'passes') }
          : {}),
    }
  }
  const none = { paths: [], probe: [], step: PROBE.step }
  if (areas.length === 0 && open > 0 && closed === 0)
    return {
      ...none,
      refusal: {
        rule: 'fillOpen',
        field: 'passes',
        message: `${name}: open paths have no area to fill: trace them as an outline`,
      },
    }
  if (areas.length === 0 && lines.length === 0) return { ...none, refusal: beside(name) }
  const rings = areas.flat()
  const { interval } = fill
  if (interval === undefined)
    return {
      ...none,
      refusal: {
        rule: 'noInterval',
        field: 'strategy.lineInterval',
        message: `${name}: enter its line interval, or the laser's spot size in the machine`,
      },
    }
  if (!(interval > 0))
    return {
      ...none,
      refusal: {
        rule: 'laserInterval',
        field: 'strategy.lineInterval',
        message: `${name}: the line interval must be more than 0`,
      },
    }
  if (!(fill.overscan >= 0))
    return {
      ...none,
      refusal: {
        rule: 'laserOverscan',
        field: 'strategy.overscan',
        message: `${name}: the overscan must be 0 or more`,
      },
    }
  const o = { interval, angle: fill.angle, bothWays: fill.bothWays }
  const rows = hatchRows(rings, o)
  if (rows > LASER_STROKES_MAX)
    return { ...none, refusal: tooDense(name, rows, 'strategy.lineInterval') }
  const clip = (s: readonly Segment[]): Segment[] =>
    s.flatMap((x) => [clipSegment(x, size)].filter((c) => c !== undefined))
  const hatched = clip(hatch(rings, o))
  const outlines = fill.outline
    ? nearestFirst(
        rings.flatMap((r) =>
          r.length < 3 ? [] : onStock({ points: [...r, r[0]!], closed: true, lead: 0 }, size),
        ),
      )
    : []
  // DF1364: the open paths beside the areas, in the same pass
  const traced = nearestFirst(lines)
  const count =
    hatched.length + [...outlines, ...traced].reduce((n, p) => n + p.points.length - 1, 0)
  if (count > LASER_STROKES_MAX)
    return { ...none, refusal: tooDense(name, count, 'strategy.lineInterval') }
  if (hatched.length + traced.length === 0) return { ...none, refusal: beside(name) }
  const step = Math.max(PROBE.step, Math.max(size[0], size[1]) / PROBE.across)
  const probed = interval >= step ? hatched : clip(hatch(rings, { ...o, interval: step }))
  return {
    paths: [
      ...hatched.map((points) => ({ points, closed: false, lead: fill.overscan })),
      ...outlines,
      ...traced,
    ],
    // a thin area may have lines only between the coarse ones
    probe: [...(probed.length === 0 ? hatched : probed), ...traced.flatMap(strokesOf)],
    step,
  }
}

const beside = (name: string): LaserRefusal => ({
  rule: 'offStock',
  field: 'passes',
  message: `${name}: the stock has nothing there to draw on`,
})

const tooDense = (name: string, lines: number, field: string): LaserRefusal => ({
  rule: 'tooDense',
  field,
  message: `${name}: ${lines} lines, more than ${LASER_STROKES_MAX}: use a larger line interval or a smaller area`,
  params: { lines, max: LASER_STROKES_MAX },
})

/** The area the beam's centre may go to: half a spot inside the edge. */
function inset(region: Region, d: number, port: Region2dPort | undefined): Region {
  if (port === undefined || !(d > 0)) return region
  return port.offset(region, d).mapOr(region, (r) => r)
}

/**
 * Areas of separate shapes (DF1364), those over each other joined: the hatch counts its rings
 * even-odd, so a place two shapes share would stay empty.
 */
function joined(regions: readonly Region[], port: Region2dPort | undefined): Region[] {
  if (port === undefined) return [...regions]
  const out: { region: Region; box: Bounds2 }[] = []
  for (const region of regions) {
    let box = chainBounds(region.pieces.flatMap((p) => p.outer.elements))
    if (box === undefined) continue
    let one = region
    for (let i = out.length - 1; i >= 0; i--) {
      const o = out[i]!
      if (!touch(o.box, box)) continue
      const u = port.union(o.region, one)
      if (u.isErr()) continue
      one = u.unwrap()
      box = {
        min: [Math.min(o.box.min[0], box.min[0]), Math.min(o.box.min[1], box.min[1])],
        max: [Math.max(o.box.max[0], box.max[0]), Math.max(o.box.max[1], box.max[1])],
      }
      out.splice(i, 1)
      // the joined box may reach one already passed
      i = out.length
    }
    out.push({ region: one, box })
  }
  return out.map((o) => o.region)
}

const touch = (a: Bounds2, b: Bounds2): boolean =>
  a.min[0] <= b.max[0] && b.min[0] <= a.max[0] && a.min[1] <= b.max[1] && b.min[1] <= a.max[1]

/** The path's straight pieces. */
export const strokesOf = (p: Pick<LaserPath, 'points'>): Segment[] =>
  p.points.slice(1).map((b, i) => [p.points[i]!, b])

/** The part of a segment over the stock's up face; undefined when it is beside it. */
export function clipSegment([a, b]: Segment, size: readonly [number, number]): Segment | undefined {
  let [t0, t1] = [0, 1]
  for (const k of [0, 1] as const) {
    const d = b[k] - a[k]
    if (d === 0) {
      if (a[k] < 0 || a[k] > size[k]) return undefined
      continue
    }
    const [u, v] = [-a[k] / d, (size[k] - a[k]) / d]
    t0 = Math.max(t0, Math.min(u, v))
    t1 = Math.min(t1, Math.max(u, v))
  }
  if (t1 - t0 <= 1e-6) return undefined
  const at = (t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  return [t0 === 0 ? a : at(t0), t1 === 1 ? b : at(t1)]
}

const same = (a: Vec2, b: Vec2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < NEAR

/** The path without points on top of each other, cut where it leaves the stock. */
function onStock(p: LaserPath, size: readonly [number, number]): LaserPath[] {
  const points: Vec2[] = []
  for (const q of p.points) if (points.length === 0 || !same(points.at(-1)!, q)) points.push(q)
  if (p.closed && points.length > 1 && same(points[0]!, points.at(-1)!))
    points[points.length - 1] = points[0]!
  if (points.length < 2) return []
  const inside = (q: Vec2) => q[0] >= 0 && q[1] >= 0 && q[0] <= size[0] && q[1] <= size[1]
  if (points.every(inside)) return [{ ...p, points }]
  const out: Vec2[][] = []
  for (const s of strokesOf({ points })) {
    const c = clipSegment(s, size)
    if (c === undefined || same(c[0], c[1])) continue
    const last = out.at(-1)
    if (last !== undefined && last.at(-1) === c[0]) last.push(c[1])
    else out.push([...c])
  }
  return out.map((q) => ({ points: q, closed: false, lead: p.lead }))
}

/** The paths from the first one on, each time the nearest next: an open one from either end. */
function nearestFirst(paths: readonly LaserPath[]): LaserPath[] {
  const left = [...paths]
  const out: LaserPath[] = []
  let at: Vec2 | undefined
  while (left.length > 0) {
    let best = { i: 0, d: Infinity, from: 0 }
    left.forEach((p, i) => {
      if (at === undefined && i > 0) return
      // a closed path may start at any of its points
      const starts = p.closed ? p.points.keys() : [0, p.points.length - 1]
      for (const from of at === undefined ? [0] : starts) {
        const q = p.points[from]!
        const d = at === undefined ? 0 : Math.hypot(q[0] - at[0], q[1] - at[1])
        if (d < best.d - 1e-9) best = { i, d, from }
      }
    })
    const [p] = left.splice(best.i, 1) as [LaserPath]
    const points =
      best.from === 0
        ? p.points
        : p.closed
          ? [...p.points.slice(best.from), ...p.points.slice(1, best.from + 1)]
          : p.points.toReversed()
    out.push({ ...p, points })
    at = points.at(-1)
  }
  return out
}
