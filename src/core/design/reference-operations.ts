/**
 * Recognition (v0.6 IM8): a reference model read as 2.5D operations. The existing finders
 * (levels, sections, holes; reference-tools.md) are chained: the levels from both faces cut the
 * body into bands, each band's section gives loops, equal loops in consecutive bands form a
 * column, and a column becomes the outline, an opening, a pocket from either face or a step;
 * round columns the holes finder explains are its hole suggestions. Walls are checked near each
 * band's ends: a 45° slope at the face is an edge chamfer suggestion, anything else (a round-over,
 * a bevel through the thickness) a finding; a local dent at a band's end that the rest of the loop
 * does not share (a finger notch swept with a tapered ball) is a `notch` finding with its place and
 * size. Enclosed voids and floors nobody sees are undercuts.
 * The finders run through `RecognitionIO`, so this file has no worker or document access.
 * Doc: docs/modes/import.md#recognition-from-a-model-to-operations
 */
import { Err, Ok, type AsyncAppResult } from '../../shared/result'
import { closestOnChains, elementPointAt } from '../geometry/2d/measure'
import { elementLength } from '../geometry/2d/model'
import type { MeshLevel } from './mesh-levels'
import type { FittedLoop } from './reference-section'

type P2 = readonly [number, number]
type Bounds = readonly [P2, P2]

/** What recognition reads: the face's levels (both sides), sections and hole groups. */
export interface RecognitionIO {
  /** Closed and open loops at `depth` below `face` (`opposite`: below the opposite face). */
  section(face: 'face' | 'opposite', depth: number): AsyncAppResult<readonly FittedLoop[]>
}

/** A hole group as `find { kind: 'holes' }` gives it (the parts recognition reads). */
export interface HoleGroupIn {
  readonly holes: readonly P2[]
  readonly size: {
    readonly diameter: number
    /** The mouth's depth below the face (mm). */
    readonly top?: number | undefined
    readonly mouth?: { readonly diameter: number } | undefined
    readonly steps?: readonly { readonly diameter: number }[] | undefined
  }
  readonly suggest: {
    readonly command: string
    readonly args: Record<string, unknown>
    readonly also?: readonly Record<string, unknown>[] | undefined
    readonly clones?: { readonly rows: readonly Record<string, unknown>[] } | undefined
    /** `belowFace`: the mouth is below the face, the depths are from the surface there. */
    readonly note?: 'belowFace' | undefined
  }
}

export interface RecognitionInput {
  readonly face: string
  readonly opposite: string
  /** Stock extent along the face normal (mm). */
  readonly thickness: number
  /** The body's depth range below the face (mm). */
  readonly body: { readonly top: number; readonly bottom: number }
  readonly levels: readonly MeshLevel[]
  readonly holes: readonly HoleGroupIn[]
  /** Face-frame point of `face` in the opposite face's frame (a mirror). */
  readonly toOpposite: (p: P2) => P2
  /** Section fit tolerance (mm). */
  readonly tolerance: number
  /** Loops smaller than this are ignored (mm²). */
  readonly minArea: number
}

export type OperationKind = 'profile' | 'pocket' | 'hole' | 'chamfer' | 'facing'
export type OperationRole = 'outline' | 'opening' | 'pocket' | 'step' | 'holes' | 'edge' | 'facing'

export interface ShapeSummary {
  readonly bounds: Bounds
  readonly area: number
  readonly minInsideRadius?: number
  readonly sharpCount: number
  readonly circle?: { readonly center: P2; readonly diameter: number }
}

/**
 * A suggested operation. Placeholders in `args`: `$from` (the id of the shape `from` makes,
 * `shapeIds[0]` of its result), `$placeAt` (that call's `section.shapes[0].placeAt.center`) and
 * `$op:<n>` (the id of the operation made for row n).
 */
export interface RecognisedOperation {
  readonly kind: OperationKind
  readonly role: OperationRole
  readonly face: string
  /** Below `face` (mm), or below row `onRow`'s floor when that is set; absent: through. */
  readonly depth?: number
  /**
   * The row (a facing of the same face) whose floor `depth` is measured from: the pocket's
   * `on` is `$op:<onRow>.floor`, so its depth reads as a drawing gives it (DF188).
   */
  readonly onRow?: number
  readonly shape?: ShapeSummary
  readonly suggest: {
    readonly command: string
    readonly args: Record<string, unknown>
    /** `design.shape.import { from }` to send first; its shape is `$from`. */
    readonly from?: Record<string, unknown>
    /** Holes: the same command for the other holes, or `design.clones.add` rows (as `find holes`). */
    readonly also?: readonly Record<string, unknown>[]
    readonly clones?: { readonly rows: readonly Record<string, unknown>[] }
  }
  readonly note?: string
}

export type FindingKind = 'nonVerticalWall' | 'undercut' | 'roundOver' | 'notch' | 'unrecognised'

export interface Finding {
  readonly kind: FindingKind
  readonly face: string
  readonly depth?: number
  readonly bounds: Bounds
  readonly note: string
}

export interface Recognition {
  readonly operations: readonly RecognisedOperation[]
  readonly findings: readonly Finding[]
  /** mm³, from the band sections: the volume removed from the outline's prism and how much of it the operations explain. */
  readonly coverage: { readonly removedVolume: number; readonly recognisedVolume: number }
}

// ── helpers ───────────────────────────────────────────────────────────────────────────────

const r3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000
  return r === 0 ? 0 : r
}
const rb = (b: Bounds): Bounds => [
  [r3(b[0][0]), r3(b[0][1])],
  [r3(b[1][0]), r3(b[1][1])],
]
const boundsOf = (l: FittedLoop): Bounds => [
  [l.bounds.min[0], l.bounds.min[1]],
  [l.bounds.max[0], l.bounds.max[1]],
]
const sameBounds = (a: Bounds, b: Bounds, tol: number) =>
  Math.abs(a[0][0] - b[0][0]) <= tol &&
  Math.abs(a[0][1] - b[0][1]) <= tol &&
  Math.abs(a[1][0] - b[1][0]) <= tol &&
  Math.abs(a[1][1] - b[1][1]) <= tol
const contains = (outer: Bounds, inner: Bounds, tol: number) =>
  inner[0][0] >= outer[0][0] - tol &&
  inner[0][1] >= outer[0][1] - tol &&
  inner[1][0] <= outer[1][0] + tol &&
  inner[1][1] <= outer[1][1] + tol
const centreOf = (b: Bounds): P2 => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2]
/** Signed growth of `edge` over `mid` per side (minU, minV, maxU, maxV); > 0: `edge` is bigger. */
const growth = (edge: Bounds, mid: Bounds) => [
  mid[0][0] - edge[0][0],
  mid[0][1] - edge[0][1],
  edge[1][0] - mid[1][0],
  edge[1][1] - mid[1][1],
]
const SIDES = ['−U side', '−V side', '+U side', '+V side'] as const

/** The bounds of `b` in the opposite face's frame (mirrored, so min and max re-sorted). */
function mirrored(b: Bounds, to: (p: P2) => P2): Bounds {
  const p = to(b[0])
  const q = to(b[1])
  return [
    [Math.min(p[0], q[0]), Math.min(p[1], q[1])],
    [Math.max(p[0], q[0]), Math.max(p[1], q[1])],
  ]
}

function summary(l: FittedLoop): ShapeSummary {
  return {
    bounds: rb(boundsOf(l)),
    area: r3(Math.abs(l.area)),
    ...(l.minInsideRadius === undefined ? {} : { minInsideRadius: r3(l.minInsideRadius) }),
    sharpCount: l.sharp.length,
    ...(l.circle === undefined
      ? {}
      : {
          circle: {
            center: [r3(l.circle.centre[0]), r3(l.circle.centre[1])] as P2,
            diameter: r3(l.circle.diameter),
          },
        }),
  }
}

interface Band {
  readonly a: number
  readonly b: number
  readonly loops: readonly FittedLoop[]
}

/** Equal loops (role and bounds) in consecutive bands. */
interface Column {
  readonly role: 'outer' | 'hole'
  /** Band indices first..last. */
  first: number
  last: number
  /** The loop in the first band. */
  readonly loop: FittedLoop
  readonly bounds: Bounds
}

/** Depths where a band ends: the body's top and bottom and every level between. */
function breakpoints(input: RecognitionInput, merge: number): number[] {
  const { top, bottom } = input.body
  const all = [top, bottom, ...input.levels.map((l) => l.depth)]
    .filter((d) => d >= top - merge && d <= bottom + merge)
    .sort((x, y) => x - y)
  const out: number[] = []
  for (const d of all) if (out.length === 0 || d - out.at(-1)! > merge) out.push(d)
  out[0] = top
  out[out.length - 1] = bottom
  return out
}

const WALL_OFFSET = 0.02
/** Offsets from a band's end (mm) where walls are searched for notches (up to half the band). */
const NOTCH_LADDER = [WALL_OFFSET, 0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32]
/** A wall point is in a dent when farther from the mid loop than both of these (mm, × the median). */
const DENT_MIN = 0.25
const DENT_RATIO = 1.5
/** A dent shorter than this along the loop (mm) is a corner of a uniform inset, not a notch. */
const DENT_MIN_LENGTH = 1
/** Sample spacing along a loop (mm), and the most samples per loop. */
const DENT_STEP = 0.25
const DENT_MAX_SAMPLES = 4000

interface Dent {
  bounds: Bounds
  /** Largest distance into the wall beyond the loop's uniform inset (mm). */
  width: number
}

/**
 * Stretches of `edge` (a loop near a band's end) farther from `mid` than the rest of the loop: the
 * median distance is the uniform inset (a round-over, a chamfer: zero for a vertical wall), a
 * point is in a dent beyond `DENT_RATIO` × it and `DENT_MIN` more; runs of such points at least
 * `DENT_MIN_LENGTH` long and at most half the loop are dents.
 */
export function dentsOf(edge: FittedLoop, mid: FittedLoop): Dent[] {
  const els = edge.loop.elements
  const perimeter = els.reduce((t, e) => t + elementLength(e), 0)
  if (perimeter === 0) return []
  const step = Math.max(DENT_STEP, perimeter / DENT_MAX_SAMPLES)
  const pts: P2[] = []
  for (const e of els) {
    const n = Math.max(1, Math.ceil(elementLength(e) / step))
    for (let k = 0; k < n; k++) pts.push(elementPointAt(e, k / n).point)
  }
  const d = pts.map((p) => closestOnChains([mid.loop], p)?.distance ?? 0)
  const median = [...d].sort((x, y) => x - y)[d.length >> 1]!
  const limit = Math.max(median + DENT_MIN, DENT_RATIO * median)
  const inDent = d.map((x) => x > limit)
  if (inDent.every((x) => x) || !inDent.some((x) => x)) return []
  // runs of dent points, starting after a point outside any dent so a run never wraps apart
  const start = inDent.findIndex((x) => !x)
  const out: Dent[] = []
  let run: number[] = []
  const close = () => {
    const length = run.length * step
    if (run.length > 0 && length >= DENT_MIN_LENGTH && length <= perimeter / 2) {
      const us = run.map((i) => pts[i]![0])
      const vs = run.map((i) => pts[i]![1])
      out.push({
        bounds: [
          [Math.min(...us), Math.min(...vs)],
          [Math.max(...us), Math.max(...vs)],
        ],
        width: Math.max(...run.map((i) => d[i]! - median)),
      })
    }
    run = []
  }
  for (let k = 1; k <= pts.length; k++) {
    const i = (start + k) % pts.length
    if (inDent[i]) run.push(i)
    else close()
  }
  close()
  return out
}

const overlap = (a: Bounds, b: Bounds, grow: number) =>
  a[0][0] <= b[1][0] + grow &&
  b[0][0] <= a[1][0] + grow &&
  a[0][1] <= b[1][1] + grow &&
  b[0][1] <= a[1][1] + grow
const union = (a: Bounds, b: Bounds): Bounds => [
  [Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1])],
  [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1])],
]

// ── recognition ───────────────────────────────────────────────────────────────────────────

export async function recogniseOperations(
  input: RecognitionInput,
  io: RecognitionIO,
): AsyncAppResult<Recognition> {
  const tolB = Math.max(0.05, 5 * input.tolerance)
  const merge = 0.01
  const { top, bottom } = input.body
  const T = input.thickness
  const near = (x: number, y: number) => Math.abs(x - y) <= merge
  const closed = async (face: 'face' | 'opposite', depth: number) => {
    const s = await io.section(face, depth)
    return s.map((ls) => ls.filter((l) => !l.open && Math.abs(l.area) >= input.minArea))
  }

  // bands and their mid sections
  const cuts = breakpoints(input, merge)
  const bands: Band[] = []
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!
    const b = cuts[i + 1]!
    const s = await closed('face', (a + b) / 2)
    if (s.isErr()) return Err(s.unwrapErr())
    bands.push({ a, b, loops: s.unwrap() })
  }

  // columns
  const columns: Column[] = []
  const columnOf = new Map<FittedLoop, Column>()
  bands.forEach((band, i) => {
    for (const l of band.loops) {
      const bounds = boundsOf(l)
      const c = columns.find(
        (x) => x.last === i - 1 && x.role === l.role && sameBounds(x.bounds, bounds, tolB),
      )
      if (c !== undefined) c.last = i
      else columns.push({ role: l.role, first: i, last: i, loop: l, bounds })
      columnOf.set(l, c ?? columns.at(-1)!)
    }
  })
  const span = (c: Column) => ({ a: bands[c.first]!.a, b: bands[c.last]!.b })

  const operations: RecognisedOperation[] = []
  const findings: Finding[] = []
  const opOf = new Map<Column, number>()
  let recognised = 0

  // outline: the outer column with the largest loop
  const outers = columns.filter((c) => c.role === 'outer')
  const outline = outers.reduce<Column | undefined>(
    (m, c) => (m === undefined || Math.abs(c.loop.area) > Math.abs(m.loop.area) ? c : m),
    undefined,
  )
  if (outline === undefined)
    return Ok({ operations, findings, coverage: { removedVolume: 0, recognisedVolume: 0 } })

  // facings when the body is thinner than the stock; pockets from a faced side are measured from
  // the facing's floor (DF188)
  let topFacing: number | undefined
  let bottomFacing: number | undefined
  if (top > merge) {
    topFacing = operations.length
    operations.push({
      kind: 'facing',
      role: 'facing',
      face: input.face,
      depth: r3(top),
      suggest: { command: 'design.facing.add', args: { depth: String(r3(top)) } },
    })
  }
  if (bottom < T - merge) {
    bottomFacing = operations.length
    operations.push({
      kind: 'facing',
      role: 'facing',
      face: input.opposite,
      depth: r3(T - bottom),
      suggest: {
        command: 'design.facing.add',
        args: { on: input.opposite, depth: String(r3(T - bottom)) },
      },
    })
  }
  /** A pocket `depth` below `face`: from the facing floor of that face when there is one. */
  const pocketOn = (row: number | undefined, depth: number, faced: number, on?: string) => {
    if (row === undefined) {
      const d = String(r3(depth))
      return {
        args: { ...(on === undefined ? {} : { on }), depth: d },
        depth: r3(depth),
        onRow: undefined,
        note: undefined,
      }
    }
    const d = r3(depth - faced)
    return {
      args: { on: `$op:${row}.floor`, depth: String(d) },
      depth: d,
      onRow: row,
      note: `From the facing's floor (row ${row + 1}); ${r3(depth)} mm below the stock face`,
    }
  }

  const fromArgs = (face: 'face' | 'opposite', depth: number, c: Column) => {
    const b = face === 'face' ? c.bounds : mirrored(c.bounds, input.toOpposite)
    return {
      face: face === 'face' ? input.face : input.opposite,
      depth: String(r3(depth)),
      loops: c.role === 'outer' ? 'outer' : 'holes',
      match: rb(b),
    }
  }
  const named = { kind: 'named', shapeId: '$from', center: '$placeAt' }
  const anchor = { u: 'min', v: 'min' }
  const add = (c: Column, op: RecognisedOperation) => {
    opOf.set(c, operations.length)
    operations.push(op)
  }

  // the outline profile, through
  {
    const { a, b } = span(outline)
    const mid = (a + b) / 2
    add(outline, {
      kind: 'profile',
      role: 'outline',
      face: input.face,
      shape: summary(outline.loop),
      suggest: {
        command: 'design.profile.add',
        args: { side: 'outside', shape: named, anchor },
        from: fromArgs('face', mid, outline),
      },
    })
  }

  // holes the finder explains
  const holeCentres: { p: P2; d: number[] }[] = []
  for (const g of input.holes) {
    const ds = [
      g.size.diameter,
      ...(g.size.mouth === undefined ? [] : [g.size.mouth.diameter]),
      ...(g.size.steps ?? []).map((s) => s.diameter),
    ]
    for (const p of g.holes) holeCentres.push({ p, d: ds })
    operations.push({
      kind: 'hole',
      role: 'holes',
      face: input.face,
      shape: {
        bounds: rb([
          [Math.min(...g.holes.map((h) => h[0])), Math.min(...g.holes.map((h) => h[1]))],
          [Math.max(...g.holes.map((h) => h[0])), Math.max(...g.holes.map((h) => h[1]))],
        ]),
        area: r3((Math.PI * g.size.diameter ** 2) / 4),
        sharpCount: 0,
      },
      suggest: {
        command: g.suggest.command,
        // a Bolt hole whose mouth is the top facing's floor goes on it (its depths are from there)
        args:
          topFacing !== undefined &&
          g.suggest.note === 'belowFace' &&
          g.size.top !== undefined &&
          Math.abs(g.size.top - top) <= tolB
            ? { ...g.suggest.args, on: `$op:${topFacing}.floor` }
            : { ...g.suggest.args },
        ...(g.suggest.also === undefined ? {} : { also: g.suggest.also.map((a) => ({ ...a })) }),
        ...(g.suggest.clones === undefined
          ? {}
          : { clones: { rows: g.suggest.clones.rows.map((x) => ({ ...x })) } }),
      },
      note: `${g.holes.length} × Ø ${r3(g.size.diameter)}`,
    })
  }
  const byHoleFinder = (c: Column) => {
    const ci = c.loop.circle
    if (ci === undefined) return false
    return holeCentres.some(
      (h) =>
        Math.hypot(h.p[0] - ci.centre[0], h.p[1] - ci.centre[1]) <= tolB &&
        h.d.some((d) => Math.abs(d - ci.diameter) <= 2 * tolB),
    )
  }

  // reachability: a column is open above when it starts at the body top or a reachable void
  // above holds it (a deeper pocket inside a shallower one), and the same below
  const voids = columns.filter((c) => c.role === 'hole')
  const fromTop = new Set<Column>()
  for (const c of [...voids].sort((x, y) => x.first - y.first)) {
    if (c.first === 0) fromTop.add(c)
    else if ([...fromTop].some((p) => p.last === c.first - 1 && contains(p.bounds, c.bounds, tolB)))
      fromTop.add(c)
  }
  const fromBottom = new Set<Column>()
  for (const c of [...voids].sort((x, y) => y.last - x.last)) {
    if (c.last === bands.length - 1) fromBottom.add(c)
    else if (
      [...fromBottom].some((p) => p.first === c.last + 1 && contains(p.bounds, c.bounds, tolB))
    )
      fromBottom.add(c)
  }
  const islandIn = (c: Column) =>
    voids.some(
      (v) =>
        v.first <= c.first &&
        v.last >= c.first &&
        contains(v.bounds, c.bounds, tolB) &&
        !sameBounds(v.bounds, c.bounds, tolB),
    )

  for (const c of voids) {
    const { a, b } = span(c)
    const height = b - a
    const area = Math.abs(c.loop.area)
    if (byHoleFinder(c)) {
      recognised += area * height
      continue
    }
    const mid = (bands[c.first]!.a + bands[c.first]!.b) / 2
    if (fromTop.has(c) && near(b, bottom)) {
      recognised += area * height
      add(c, {
        kind: 'profile',
        role: 'opening',
        face: input.face,
        shape: summary(c.loop),
        suggest: {
          command: 'design.profile.add',
          args: { side: 'inside', shape: named, anchor },
          from: fromArgs('face', mid, c),
        },
      })
    } else if (fromTop.has(c)) {
      recognised += area * height
      const p = pocketOn(topFacing, b, top)
      add(c, {
        kind: 'pocket',
        role: 'pocket',
        face: input.face,
        depth: p.depth,
        ...(p.onRow === undefined ? {} : { onRow: p.onRow }),
        shape: summary(c.loop),
        suggest: {
          command: 'design.pocket.add',
          args: { shape: named, anchor, ...p.args },
          from: fromArgs('face', mid, c),
        },
        ...(p.note === undefined ? {} : { note: p.note }),
      })
    } else if (fromBottom.has(c)) {
      recognised += area * height
      const midLast = (bands[c.last]!.a + bands[c.last]!.b) / 2
      const p = pocketOn(bottomFacing, T - a, T - bottom, input.opposite)
      add(c, {
        kind: 'pocket',
        role: 'pocket',
        face: input.opposite,
        depth: p.depth,
        ...(p.onRow === undefined ? {} : { onRow: p.onRow }),
        shape: { ...summary(c.loop), bounds: rb(mirrored(c.bounds, input.toOpposite)) },
        suggest: {
          command: 'design.pocket.add',
          args: { shape: named, anchor, ...p.args },
          from: fromArgs('opposite', T - midLast, c),
        },
        ...(p.note === undefined ? {} : { note: p.note }),
      })
    } else
      findings.push({
        kind: 'undercut',
        face: input.face,
        depth: r3(a),
        bounds: rb(c.bounds),
        note: `An enclosed void from ${r3(a)} to ${r3(b)} mm: not reachable from either face`,
      })
  }

  // steps: smaller outer columns at the top or bottom of the body; islands are not recognised
  for (const c of outers) {
    if (c === outline) continue
    const { a, b } = span(c)
    if (islandIn(c)) {
      findings.push({
        kind: 'unrecognised',
        face: input.face,
        depth: r3(a),
        bounds: rb(c.bounds),
        note: 'An island inside a pocket (import the section with loops all for one pocket shape)',
      })
      continue
    }
    const ring = Math.abs(outline.loop.area) - Math.abs(c.loop.area)
    if (near(a, top)) {
      recognised += ring * (b - a)
      add(c, {
        kind: 'profile',
        role: 'step',
        face: input.face,
        depth: r3(b),
        shape: summary(c.loop),
        suggest: {
          command: 'design.profile.add',
          args: { side: 'outside', shape: named, anchor, depth: String(r3(b)) },
          from: fromArgs('face', (a + bands[c.first]!.b) / 2, c),
        },
      })
    } else if (near(b, bottom)) {
      recognised += ring * (b - a)
      add(c, {
        kind: 'profile',
        role: 'step',
        face: input.opposite,
        depth: r3(T - a),
        shape: { ...summary(c.loop), bounds: rb(mirrored(c.bounds, input.toOpposite)) },
        suggest: {
          command: 'design.profile.add',
          args: {
            on: input.opposite,
            side: 'outside',
            shape: named,
            anchor,
            depth: String(r3(T - a)),
          },
          from: fromArgs('opposite', T - (bands[c.last]!.a + b) / 2, c),
        },
      })
    } else
      findings.push({
        kind: 'undercut',
        face: input.face,
        depth: r3(a),
        bounds: rb(c.bounds),
        note: `The outline steps in between ${r3(a)} and ${r3(b)} mm: not reachable in 2.5D`,
      })
  }

  // floors no face sees
  for (const l of input.levels)
    if (l.visibleArea < Math.max(input.minArea, 0.01 * l.area))
      findings.push({
        kind: 'undercut',
        face: l.facing === 'face' ? input.face : input.opposite,
        depth: r3(l.depth),
        bounds: rb(l.bounds),
        note: `A flat floor at ${r3(l.depth)} mm that no face sees`,
      })

  // walls
  const walls = await checkWalls(input, io, bands, columnOf, opOf, tolB)
  if (walls.isErr()) return Err(walls.unwrapErr())
  for (const w of walls.unwrap()) {
    if (w.kind === 'chamfer') operations.push(w.op)
    else findings.push(w.finding)
  }

  // coverage: the outline's prism minus the material in each band
  let material = 0
  for (const band of bands) {
    const area = band.loops.reduce(
      (s, l) => s + (l.role === 'outer' ? Math.abs(l.area) : -Math.abs(l.area)),
      0,
    )
    material += area * (band.b - band.a)
  }
  const removed = Math.max(0, Math.abs(outline.loop.area) * (bottom - top) - material)
  return Ok({
    operations,
    findings,
    coverage: {
      removedVolume: Math.round(removed),
      recognisedVolume: Math.round(Math.min(recognised, removed)),
    },
  })
}

type Wall =
  | { readonly kind: 'chamfer'; readonly op: RecognisedOperation }
  | { readonly kind: 'finding'; readonly finding: Finding }

/**
 * Compares each band's loops near its ends with its middle. A slope one way at the top and the
 * other at the bottom is a wall not vertical through the band; a change only near one end is an
 * edge feature, sized by bisection: linear at 45° at the body's top on a recognised loop is an
 * edge chamfer, a curve a round-over, the rest a non-vertical wall.
 */
async function checkWalls(
  input: RecognitionInput,
  io: RecognitionIO,
  bands: readonly Band[],
  columnOf: ReadonlyMap<FittedLoop, Column>,
  opOf: ReadonlyMap<Column, number>,
  tolB: number,
): AsyncAppResult<Wall[]> {
  const out: Wall[] = []
  const sections = new Map<number, readonly FittedLoop[]>()
  const at = async (depth: number): AsyncAppResult<readonly FittedLoop[]> => {
    const hit = sections.get(depth)
    if (hit !== undefined) return Ok(hit)
    const s = await io.section('face', depth)
    if (s.isErr()) return s
    const loops = s.unwrap().filter((l) => !l.open && Math.abs(l.area) >= input.minArea)
    sections.set(depth, loops)
    return Ok(loops)
  }
  /** The loop at `depth` matching `mid` (same role, nearest centre, overlapping). */
  const matchLoop = async (
    depth: number,
    mid: FittedLoop,
  ): AsyncAppResult<FittedLoop | undefined> => {
    const s = await at(depth)
    if (s.isErr()) return Err(s.unwrapErr())
    const mb = boundsOf(mid)
    const c = centreOf(mb)
    let best: FittedLoop | undefined
    let dist = Infinity
    for (const l of s.unwrap()) {
      if (l.role !== mid.role) continue
      const b = boundsOf(l)
      if (b[1][0] < mb[0][0] || b[0][0] > mb[1][0] || b[1][1] < mb[0][1] || b[0][1] > mb[1][1])
        continue
      const lc = centreOf(b)
      const d = Math.hypot(lc[0] - c[0], lc[1] - c[1])
      if (d < dist) [best, dist] = [l, d]
    }
    return Ok(best)
  }
  /** `match`'s growth of the loop at `depth` over `mid` per side (undefined: no loop there). */
  const match = async (depth: number, mid: FittedLoop): AsyncAppResult<number[] | undefined> => {
    const l = await matchLoop(depth, mid)
    if (l.isErr()) return Err(l.unwrapErr())
    const best = l.unwrap()
    return Ok(best === undefined ? undefined : growth(boundsOf(best), boundsOf(mid)))
  }
  /**
   * Notches at one end of the band: dents (`dentsOf`) on the ladder of offsets up to half the band,
   * those overlapping across consecutive offsets one notch; a notch seen at the first offset
   * is open there, its depth refined by bisection between the last offset that shows it and the
   * next.
   */
  const notches = async (
    band: Band,
    mid: FittedLoop,
    end: 'top' | 'bottom',
  ): AsyncAppResult<{ bounds: Bounds; width: number; depth: number }[]> => {
    const h = band.b - band.a
    const sign = end === 'top' ? 1 : -1
    const edge = end === 'top' ? band.a : band.b
    const dentsAt = async (off: number): AsyncAppResult<Dent[]> => {
      const l = await matchLoop(edge + sign * off, mid)
      if (l.isErr()) return Err(l.unwrapErr())
      const loop = l.unwrap()
      return Ok(loop === undefined ? [] : dentsOf(loop, mid))
    }
    type Notch = { bounds: Bounds; width: number; last: number; next: number }
    const found: Notch[] = []
    const ladder = NOTCH_LADDER.filter((o) => o < h / 2)
    for (const [k, off] of ladder.entries()) {
      const ds = await dentsAt(off)
      if (ds.isErr()) return Err(ds.unwrapErr())
      const next = ladder[k + 1] ?? h / 2
      for (const dt of ds.unwrap()) {
        const n = found.find((x) => x.last === ladder[k - 1] && overlap(x.bounds, dt.bounds, 1))
        if (n === undefined) {
          if (k === 0) found.push({ bounds: dt.bounds, width: dt.width, last: off, next })
        } else {
          n.bounds = union(n.bounds, dt.bounds)
          n.width = Math.max(n.width, dt.width)
          n.last = off
          n.next = next
        }
      }
    }
    const out: { bounds: Bounds; width: number; depth: number }[] = []
    for (const n of found) {
      let lo = n.last
      let hi = n.next
      for (let i = 0; i < 6; i++) {
        const m = (lo + hi) / 2
        const ds = await dentsAt(m)
        if (ds.isErr()) return Err(ds.unwrapErr())
        if (ds.unwrap().some((dt) => overlap(n.bounds, dt.bounds, 1))) lo = m
        else hi = m
      }
      out.push({ bounds: n.bounds, width: n.width, depth: (lo + hi) / 2 })
    }
    return Ok(out)
  }
  const big = (g: readonly number[] | undefined) =>
    g === undefined ? 0 : Math.max(...g.map((x) => Math.abs(x)))

  for (const band of bands) {
    const h = band.b - band.a
    if (h <= 4 * WALL_OFFSET) continue
    for (const mid of band.loops) {
      const column = columnOf.get(mid)
      const gTop = await match(band.a + WALL_OFFSET, mid)
      if (gTop.isErr()) return gTop
      const gBot = await match(band.b - WALL_OFFSET, mid)
      if (gBot.isErr()) return gBot
      const top = gTop.unwrap()
      const bot = gBot.unwrap()
      const b = rb(boundsOf(mid))
      const what =
        mid.role === 'outer'
          ? 'the outer wall'
          : mid.circle !== undefined
            ? 'a round hole'
            : 'a void'
      // a slope through the band: one side grows at one end and shrinks at the other
      const sloped =
        top !== undefined &&
        bot !== undefined &&
        top.some((t, k) => Math.abs(t) > tolB && Math.abs(bot[k]!) > tolB && t * bot[k]! < 0)
      // notches: local dents at an end (the bounds may not show them: a round-over on the same
      // side outweighs a notch, and a notch inside a side leaves the bounds as they are)
      if (!sloped && mid.circle === undefined)
        for (const end of ['top', 'bottom'] as const) {
          const ns = await notches(band, mid, end)
          if (ns.isErr()) return Err(ns.unwrapErr())
          const edge = end === 'top' ? band.a : band.b
          for (const n of ns.unwrap()) {
            const [[u0, v0], [u1, v1]] = n.bounds
            out.push({
              kind: 'finding',
              finding: {
                kind: 'notch',
                face: input.face,
                depth: r3(edge),
                bounds: rb(n.bounds),
                note: `${what}, ${end} edge at ${r3(edge)} mm: a notch ${r3(u1 - u0)} × ${r3(v1 - v0)} mm round (${r3((u0 + u1) / 2)}, ${r3((v0 + v1) / 2)}), ${r3(n.width)} mm into the wall, ${r3(n.depth)} mm deep; not 2.5D (a swept tool shape, e.g. a tapered ball end mill): add it as a Line along its centre line with that tool (a drawing's centre-line layer gives the path)`,
              },
            })
          }
        }
      if (big(top) <= tolB && big(bot) <= tolB) continue
      if (sloped) {
        // one finding per sloped side (a divider bevelled at both ends gives two)
        for (const [k, t] of top!.entries()) {
          const u = bot![k]!
          if (!(Math.abs(t) > tolB && Math.abs(u) > tolB && t * u < 0)) continue
          const run = Math.abs(t - u)
          const angle = (Math.atan2(run, h - 2 * WALL_OFFSET) * 180) / Math.PI
          out.push({
            kind: 'finding',
            finding: {
              kind: 'nonVerticalWall',
              face: input.face,
              depth: r3(band.a),
              bounds: b,
              note: `${what}, ${SIDES[k]}: sloped ${r3(angle)}° over the ${r3(h)} mm from ${r3(band.a)} to ${r3(band.b)} mm (${r3(run)} mm), not 2.5D`,
            },
          })
        }
        continue
      }
      for (const end of ['top', 'bottom'] as const) {
        const g = end === 'top' ? top : bot
        if (big(g) <= tolB) continue
        const sign = end === 'top' ? 1 : -1
        const edge = end === 'top' ? band.a : band.b
        // bisection for the feature's height: the last offset that still differs from mid
        let lo = WALL_OFFSET
        let hi = h / 2
        for (let i = 0; i < 8; i++) {
          const m = (lo + hi) / 2
          const gm = await match(edge + sign * m, mid)
          if (gm.isErr()) return gm
          if (big(gm.unwrap()) > tolB) lo = m
          else hi = m
        }
        const height = (lo + hi) / 2
        const half = await match(edge + (sign * height) / 2, mid)
        if (half.isErr()) return half
        const w0 = big(g)
        const width = (w0 * height) / Math.max(height - WALL_OFFSET, 1e-9)
        const ratio = big(half.unwrap()) / width
        const angle = (Math.atan2(width, height) * 180) / Math.PI
        const atFace = end === 'top' && Math.abs(edge - input.body.top) <= 0.01
        const opIndex = column === undefined ? undefined : opOf.get(column)
        if (
          ratio >= 0.4 &&
          ratio <= 0.6 &&
          Math.abs(angle - 45) <= 5 &&
          atFace &&
          opIndex !== undefined
        ) {
          const size = r3((width + height) / 2)
          out.push({
            kind: 'chamfer',
            op: {
              kind: 'chamfer',
              role: 'edge',
              face: input.face,
              depth: size,
              suggest: {
                command: 'design.chamfer.add',
                args: { edgeOf: `$op:${opIndex}`, width: String(size) },
              },
              note: `${what}: ${size} × 45° at the top edge`,
            },
          })
        } else if (ratio < 0.4) {
          // a quarter round at the edge: inset w at offset δ gives R = w + δ + √(2wδ)
          const radius = w0 + WALL_OFFSET + Math.sqrt(2 * w0 * WALL_OFFSET)
          out.push({
            kind: 'finding',
            finding: {
              kind: 'roundOver',
              face: input.face,
              depth: r3(edge),
              bounds: b,
              note: `${what}, ${end} edge at ${r3(edge)} mm: rounded, R ≈ ${r3(radius)} mm (a round-over bit or 3D passes)`,
            },
          })
        } else
          out.push({
            kind: 'finding',
            finding: {
              kind: 'nonVerticalWall',
              face: input.face,
              depth: r3(edge),
              bounds: b,
              note: `${what}, ${end} edge at ${r3(edge)} mm: ${r3(width)} mm inset over ${r3(height)} mm (${r3(angle)}°)`,
            },
          })
      }
    }
  }
  return Ok(out)
}
