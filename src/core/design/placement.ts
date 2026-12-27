/**
 * Placing an operation's shape on its face (step 4 of resolving a shape): the shape's definition
 * (a named shape's items, or a rotated rectangle as one item), mirrored and rotated, numbered from
 * its start points, and anchored by its placed bounding box. Cached per (definition, rotation,
 * mirror, scale) beside `resolveShape`.
 * Doc: docs/architecture/shapes.md#implementation-k3, docs/modes/design-v0.3.md#placing-a-shape-on-a-face
 *
 * Pure; the `Region2dPort` is passed in (`services.region2d` in commands, the host's port in the
 * evaluation and toolpath mappers).
 */
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Vec2 } from '../geometry/model'
import { chainBounds, line, regionLoops, type Bounds2 } from '../geometry/2d/model'
import {
  numberRegion,
  orientPath,
  orientRegion,
  translatePath,
  translateRegion,
  type Orientation,
} from '../geometry/2d/place'
import type { Region2dPort } from '../geometry/2d/port'
import { keepable, trapCount } from '../geometry/2d/traps'
import { Rational } from '../quantity/rational'
import { chainLength } from '../geometry/2d/measure'
import { regionRange } from '../geometry/slope'
import {
  isGeneralShape,
  isInlinePath,
  namedIds,
  shapeRotation,
  type Anchor,
  type Operation,
  type Part,
  type Shape,
} from './operation'
import { patternDefinition } from './pattern/definition'
import {
  definitionOf,
  resolveDefinition,
  resolveShape,
  shapeChains,
  type AnyShapeDefinition,
  type ResolvedShape,
} from './shape'
import { resolveEngraving, type EngravingLine } from './engraving/resolve'
import type { EngravingRecord } from './shape.dto'
import { isClosedLine, isOpenShape } from './surfaces'
import { areaOffFloor, floorStart, slotBand } from './floor-start'
import type { Outline } from '../geometry/outline'
import type { ShapeFacts, ShapeFactsTable } from './validate'
import { pushAll } from '../../shared/long-arrays'

const WHERE = 'placeShape'

/**
 * The resolver's definition of an operation's shape: a named shape's items, else one item. An
 * owned pattern shape (patterns P1) is its pattern with the cell's items in place (a named cell
 * from `shapes`, so the pattern follows edits of that shape: the definition is the cache key).
 */
export function shapeDefinition(
  s: Shape,
  shapes: Part['shapes'],
  /** Owned shapes being nested (P4 stacks): a cycle is a corrupt part, not a hang. */
  seen: ReadonlySet<string> = new Set(),
): AppResult<AnyShapeDefinition> {
  const missing = (shapeId: string) =>
    fail('internal.unexpected', `shape ${shapeId} is not loaded`, {
      where: WHERE,
      data: { shapeId },
    })
  switch (s.kind) {
    case 'named': {
      const named = shapes?.get(s.shapeId)
      if (named === undefined) return missing(s.shapeId)
      // a text (docs/modes/text.md): its record is the definition
      if (named.text !== undefined) return Ok([{ kind: 'text', op: 'add', ...named.text }])
      const p = named.pattern
      // offset items carry their sources (design-llm-first.md § Offset item)
      if (p === undefined) return Ok(definitionOf(named.items, shapes, s.shapeId))
      return patternDefinition(p, shapes, new Set([...seen, s.shapeId])).map((d) => [d] as const)
    }
    case 'rectangle':
      return Ok([
        {
          kind: 'rectangle',
          op: 'add',
          center: [0, 0],
          length: s.length.canonical,
          width: s.width.canonical,
          cornerRadius: s.cornerRadius.canonical,
        },
      ])
    case 'circle':
      return Ok([{ kind: 'circle', op: 'add', center: [0, 0], diameter: s.diameter.canonical }])
  }
}

/**
 * The orientation of an operation's shape (rotation, mirror and a named placement's `scale`:
 * scaled about the shape frame's origin, so anchoring the scaled box keeps the anchor point,
 * docs/modes/design-llm-first.md#placement-scale).
 */
export const shapeOrientation = (s: Shape): Orientation => ({
  rotation: shapeRotation(s),
  mirror: s.kind === 'named' && s.mirror,
  ...(s.kind === 'named' && s.scale !== undefined && s.scale !== 1 ? { scale: s.scale } : {}),
})

/** A resolved shape oriented in the face frame's axes and numbered, with its exact bounds. */
export interface OrientedShape {
  readonly shape: ResolvedShape
  readonly bounds: Bounds2
  /** Each shape of a mark of several (DF1364); `shape` is then every chain of them. */
  readonly members?: readonly ResolvedShape[]
}

/** Entries kept per port (as the resolve cache). */
const ORIENTED_CACHE_SIZE = 128
const caches = new WeakMap<Region2dPort, Map<string, AppResult<OrientedShape>>>()

function orient(r: ResolvedShape, o: Orientation): OrientedShape {
  const shape: ResolvedShape =
    r.kind === 'region'
      ? {
          kind: 'region',
          region: numberRegion(orientRegion(r.region, o)),
          ...(r.pattern === undefined ? {} : { pattern: r.pattern }),
        }
      : r.kind === 'path'
        ? { kind: 'path', path: orientPath(r.path, o) }
        : { kind: 'paths', paths: r.paths.map((p) => orientPath(p, o)) }
  if (r.kind !== 'path' && r.frame !== undefined) {
    // a pattern anchors by its frame (the boundary rectangle), whatever cells fit (patterns P1);
    // a text by its letters' height and width, whatever descends (text.md#placement)
    const { min, max } = r.frame
    const corner = (x: number, y: number) =>
      orientPath({ elements: [line([x, y], [x, y + 1])] }, o).elements[0]!.a
    const pts = [corner(min[0], min[1]), corner(max[0], min[1]), corner(max[0], max[1])]
    pts.push(corner(min[0], max[1]))
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    const bounds: Bounds2 = {
      min: [Math.min(...xs), Math.min(...ys)],
      max: [Math.max(...xs), Math.max(...ys)],
    }
    return { shape, bounds }
  }
  const bounds = chainBounds(shapeChains(shape).flatMap((l) => l.elements)) ?? {
    min: [0, 0],
    max: [0, 0],
  }
  return { shape, bounds }
}

/**
 * The definition resolved (`resolveShape`), mirrored, rotated about the shape frame's origin and
 * numbered; cached per port by (definition, rotation, mirror). The translation is applied by
 * `placeShape` per call (it is linear in the elements).
 */
export function orientedShape(
  port: Region2dPort,
  def: AnyShapeDefinition,
  o: Orientation,
): AppResult<OrientedShape> {
  let cache = caches.get(port)
  if (cache === undefined) caches.set(port, (cache = new Map()))
  const key = `${o.rotation}|${o.mirror ? 1 : 0}|${o.scale ?? 1}|${JSON.stringify(def)}`
  const hit = cache.get(key)
  if (hit !== undefined) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const before = trapCount(port)
  const r = resolveShape(port, def).map((resolved) => orient(resolved, o))
  // DF630: never a trap's error (shapes.md#traps-of-the-library)
  if (!keepable(port, before)) return r
  cache.set(key, r)
  if (cache.size > ORIENTED_CACHE_SIZE) cache.delete(cache.keys().next().value as string)
  return r
}

/** Groups kept per port: one entry holds every shape of a mark. */
const GROUP_CACHE_SIZE = 8
const groups = new WeakMap<Region2dPort, Map<string, AppResult<OrientedShape>>>()

/** The box around boxes. */
const around = (all: readonly Bounds2[]): Bounds2 => {
  const [first, ...rest] = all
  if (first === undefined) return { min: [0, 0], max: [0, 0] }
  let [x0, y0, x1, y1] = [...first.min, ...first.max]
  for (const { min, max } of rest) {
    x0 = Math.min(x0, min[0])
    y0 = Math.min(y0, min[1])
    x1 = Math.max(x1, max[0])
    y1 = Math.max(y1, max[1])
  }
  return { min: [x0, y0], max: [x1, y1] }
}

/**
 * The shapes of a mark of several (DF1364): each oriented about the origin of its own coordinates,
 * which they share, so they keep their places to each other; `bounds` is their common box. Cached
 * as one entry: hundreds of strokes would push every other shape out of the shapes' caches.
 * Doc: docs/modes/design-mark.md#several-shapes-df1364
 */
function orientedGroup(
  port: Region2dPort,
  ids: readonly string[],
  s: Extract<Shape, { kind: 'named' }>,
  shapes: Part['shapes'],
): AppResult<OrientedShape> {
  const defs: AnyShapeDefinition[] = []
  for (const shapeId of ids) {
    const def = shapeDefinition({ ...s, shapeId }, shapes)
    if (def.isErr()) return def
    defs.push(def.unwrap())
  }
  const o = shapeOrientation(s)
  let cache = groups.get(port)
  if (cache === undefined) groups.set(port, (cache = new Map()))
  const key = `${o.rotation}|${o.mirror ? 1 : 0}|${o.scale ?? 1}|${ids.join()}|${JSON.stringify(defs)}`
  const hit = cache.get(key)
  if (hit !== undefined) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const before = trapCount(port)
  const r = ((): AppResult<OrientedShape> => {
    const members: OrientedShape[] = []
    for (const [i, def] of defs.entries()) {
      const one = resolveDefinition(port, def).map((resolved) => orient(resolved, o))
      if (one.isErr()) return Err(one.unwrapErr().prefixIssues('shapes', ids[i]!))
      members.push(one.unwrap())
    }
    return Ok({
      shape: { kind: 'paths', paths: members.flatMap((m) => shapeChains(m.shape)) },
      bounds: around(members.map((m) => m.bounds)),
      members: members.map((m) => m.shape),
    })
  })()
  if (!keepable(port, before)) return r
  cache.set(key, r)
  if (cache.size > GROUP_CACHE_SIZE) cache.delete(cache.keys().next().value as string)
  return r
}

/**
 * An operation's shape resolved and oriented (`orientedShape`), with every shape of a mark of
 * several. Issues of a named shape are prefixed with its id.
 */
export function orientedPlacement(
  port: Region2dPort,
  s: Shape,
  shapes: Part['shapes'],
): AppResult<OrientedShape> {
  if (s.kind === 'named' && s.moreShapeIds !== undefined)
    return orientedGroup(port, namedIds(s), s, shapes)
  return shapeDefinition(s, shapes).andThen((def) =>
    orientedShape(port, def, shapeOrientation(s)).mapErr((e) =>
      s.kind === 'named' ? e.prefixIssues('shapes', s.shapeId) : e,
    ),
  )
}

/** A point of a box by the anchor (min, centre, max per axis). */
const anchorPoint = (b: Bounds2, a: Anchor): Vec2 => [
  a.u === 'min' ? b.min[0] : a.u === 'max' ? b.max[0] : (b.min[0] + b.max[0]) / 2,
  a.v === 'min' ? b.min[1] : a.v === 'max' ? b.max[1] : (b.min[1] + b.max[1]) / 2,
]

/** Where the anchor point of a placement's box lies in the shapes' own (oriented) coordinates. */
export const anchorInShape = (
  port: Region2dPort,
  s: Shape,
  shapes: Part['shapes'],
): AppResult<Vec2> => orientedPlacement(port, s, shapes).map((o) => anchorPoint(o.bounds, s.anchor))

/** An operation's shape placed in its face frame. */
export interface PlacedShape {
  /** Region or open path relative to `centre`, numbered (design-v0.3.md#surfaces). */
  readonly outline: ResolvedShape
  /** Each shape of a mark of several (DF1364), relative to `centre`; else absent. */
  readonly members?: readonly ResolvedShape[]
  /** Centre of the placed bounding box, `[u, v]` in the face frame (mm). */
  readonly centre: Vec2
  /** Size of the placed bounding box along `u` and `v` (mm). */
  readonly size: Vec2
}

const half = (p: 'min' | 'centre' | 'max', extent: number) =>
  p === 'min' ? -extent / 2 : p === 'max' ? extent / 2 : 0

/**
 * The shape placed on its face: the oriented shape's bounding box anchored so its `anchor` point
 * lies at `center` (design-v0.3.md: rotation about the anchor point, anchors on the placed box).
 * Errors: the shape's own (`model.invariant` at `items.…`, prefixed with the shape id for a named
 * shape) or `internal.unexpected` for a shape that is not loaded.
 */
export function placeShape(
  port: Region2dPort,
  s: Shape,
  shapes: Part['shapes'],
  /**
   * FR1: the shape the toolpath cuts (`cutShapeOf`): its outline instead of the nominal one,
   * placed where the nominal is (the nominal's box anchors it, so a size moves about its own
   * centre and the shape frame stays put). docs/modes/fits.md#model
   */
  cut?: { readonly shape: Shape; readonly shapes: Part['shapes'] },
): AppResult<PlacedShape> {
  const o = orientedPlacement(port, s, shapes)
  if (o.isErr()) return Err(o.unwrapErr().withContext(WHERE))
  const { bounds, members } = o.unwrap()
  let shape = o.unwrap().shape
  if (cut !== undefined) {
    const cutDef = shapeDefinition(cut.shape, cut.shapes)
    if (cutDef.isErr()) return cutDef
    const c = orientedShape(port, cutDef.unwrap(), shapeOrientation(cut.shape))
    if (c.isErr()) {
      const e = s.kind === 'named' ? c.unwrapErr().prefixIssues('shapes', s.shapeId) : c.unwrapErr()
      return Err(e.withContext(WHERE))
    }
    shape = c.unwrap().shape
  }
  const size: Vec2 = [bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1]]
  const mid: Vec2 = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2]
  const centre: Vec2 = [
    s.center[0].canonical - half(s.anchor.u, size[0]),
    s.center[1].canonical - half(s.anchor.v, size[1]),
  ]
  const shift: Vec2 = [-mid[0], -mid[1]]
  const moved = (r: ResolvedShape): ResolvedShape =>
    r.kind === 'region'
      ? { kind: 'region', region: translateRegion(r.region, shift) }
      : r.kind === 'path'
        ? { kind: 'path', path: translatePath(r.path, shift) }
        : { kind: 'paths', paths: r.paths.map((p) => translatePath(p, shift)) }
  return Ok({
    outline: moved(shape),
    ...(members === undefined ? {} : { members: members.map(moved) }),
    centre,
    size,
  })
}

/**
 * An engraved pattern's lines where the placement `s` of its owned shape puts them. The resolved
 * lines are in the face frame, so the placement mirrors and turns them about the face frame's
 * origin and then moves them by its centre; its anchor has no meaning here (`placeShape` anchors
 * the box of what is drawn). A mirrored copy's lines keep their direction of travel, so their
 * levels stay with their ends.
 * Doc: docs/modes/clones-mirror.md#how-an-instance-is-mirrored
 */
export function placedEngraving(
  port: Region2dPort | undefined,
  s: Extract<Shape, { kind: 'named' }>,
  rec: EngravingRecord,
  shapes: Part['shapes'],
): AppResult<readonly EngravingLine[]> {
  const o = shapeOrientation(s)
  const turned = o.mirror || o.rotation % 360 !== 0 || (o.scale ?? 1) !== 1
  const center: Vec2 = [s.center[0].canonical, s.center[1].canonical]
  if (!turned && center[0] === 0 && center[1] === 0)
    return resolveEngraving(rec, shapes, port).map((r) => r.lines)
  const orient = (c: EngravingLine['shape']['contour']): EngravingLine['shape']['contour'] => {
    if (!turned) return c
    if (c.kind === 'path') return { ...c, path: orientPath(c.path, o) }
    return c.kind === 'region' ? { ...c, region: orientRegion(c.region, o) } : c
  }
  return resolveEngraving(rec, shapes, port).map((r) =>
    r.lines.map((l) => ({ ...l, shape: { ...l.shape, center, contour: orient(l.shape.contour) } })),
  )
}

/** Placed extents as exact rationals for re-anchoring (rounded to 1e-9 mm). */
export function exactExtents(size: Vec2): readonly [Rational, Rational] {
  const r = (x: number) => Rational.create(BigInt(Math.round(x * 1e9)), 1_000_000_000n).unwrap()
  return [r(size[0]), r(size[1])]
}

/**
 * Validation facts of the named shapes of `ops` (validate.ts `ShapeFacts`): open from the
 * definition; with the port, loop count and loop length of the placed shape. A shape that does
 * not resolve fails with its own error.
 */
export function shapeFacts(
  ops: readonly Operation[],
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
): AppResult<ShapeFactsTable> {
  const out = new Map<string, ShapeFacts>()
  for (const op of ops) {
    // E4: an engraved pattern's owned lines resolve here, so their issues (`engravingTooMany`)
    // reach the feature's fields as a pattern's cells' do
    if (op.kind === 'line' && port !== undefined)
      for (const p of op.paths) {
        if (isInlinePath(p)) continue
        const rec = shapes?.get(p.shapeId)?.engraving
        if (rec === undefined) continue
        const r = resolveEngraving(rec, shapes, port)
        if (r.isErr())
          return Err(r.unwrapErr().prefixIssues('operations', op.id, 'shapes', p.shapeId))
      }
    // DF1198 LC4: a Line's tabs hold closed loops, `count` on each
    if (op.kind === 'line' && op.tabs !== undefined) {
      const open = !isClosedLine(op, shapes)
      const lengths: number[] = []
      if (!open && port !== undefined)
        for (const p of op.paths) {
          if (isInlinePath(p)) continue
          const placed = placeShape(port, p, shapes)
          if (placed.isErr()) return Err(placed.unwrapErr().prefixIssues('operations', op.id))
          const o = placed.unwrap().outline
          if (o.kind === 'region') pushAll(lengths, regionLoops(o.region).map(chainLength))
        }
      out.set(op.id, {
        open,
        ...(lengths.length === 0
          ? {}
          : { length: lengths.reduce((a, b) => a + b, 0), outlines: lengths }),
      })
      continue
    }
    // DF145: a facing's shape region too; a piece's chamfer has the whole edge it follows (E2)
    const shape =
      op.kind === 'pocket' || op.kind === 'profile' || op.kind === 'surfaceFinish'
        ? op.shape
        : op.kind === 'facing' && op.region?.kind === 'shape'
          ? op.region.shape
          : op.kind === 'chamfer' && op.sourceEdge.isSome()
            ? op.sourceEdge.unwrap().shape
            : undefined
    // FR6: a blind profile on a floor: how much of its slot band lies off it
    const offFloor =
      op.kind === 'profile' && port !== undefined ? floorFact(op, ops, shapes, port) : Ok(undefined)
    if (offFloor.isErr()) return Err(offFloor.unwrapErr().prefixIssues('operations', op.id))
    // DF1196: where a floor that starts above its surface can fall to
    const bounds = runOutBounds(op, shape, shapes, port)
    if (bounds.isErr()) return Err(bounds.unwrapErr().prefixIssues('operations', op.id))
    const floor = {
      ...(offFloor.unwrap() === undefined ? {} : { offFloor: offFloor.unwrap()! }),
      ...(bounds.unwrap() === undefined ? {} : { bounds: bounds.unwrap()! }),
    }
    if (shape?.kind !== 'named') {
      if (Object.keys(floor).length > 0) out.set(op.id, { open: false, ...floor })
      continue
    }
    const open = isOpenShape(shape, shapes)
    if (port === undefined) {
      out.set(op.id, { open })
      continue
    }
    const placed = placeShape(port, shape, shapes)
    if (placed.isErr()) return Err(placed.unwrapErr().prefixIssues('operations', op.id))
    const o = placed.unwrap().outline
    if (o.kind === 'path')
      out.set(op.id, { open: true, loops: 1, length: chainLength(o.path), ...floor })
    else if (o.kind === 'paths') out.set(op.id, { open: true, loops: o.paths.length, length: 0 })
    else {
      const pieces = o.region.pieces
      const holes = pieces.reduce((n, p) => n + p.holes.length, 0)
      const lengths = pieces.map((p) => chainLength(p.outer))
      // FR6: tab positions run along the outlines one after the other
      out.set(op.id, {
        open,
        loops: pieces.length + holes,
        length: lengths.reduce((a, b) => a + b, 0),
        ...(pieces.length > 1 ? { outlines: lengths } : {}),
        ...(holes > 0 ? { holes } : {}),
        ...floor,
      })
    }
  }
  return Ok(out)
}

/**
 * DF1196: the placed bounds of a rotated or named shape under a sloped floor of negative depth;
 * undefined for any other operation (an axis-aligned shape's are read without the port).
 */
function runOutBounds(
  op: Operation,
  shape: Shape | undefined,
  shapes: Part['shapes'],
  port: Region2dPort | undefined,
): AppResult<ShapeFacts['bounds']> {
  if (
    (op.kind !== 'pocket' && op.kind !== 'facing') ||
    op.slope === undefined ||
    op.depth.canonical >= 0 ||
    port === undefined ||
    shape === undefined ||
    !isGeneralShape(shape)
  )
    return Ok(undefined)
  return placedOutline(port, shape, shapes).map((o) => {
    if (o?.kind !== 'region') return undefined
    const [u0, u1] = regionRange(o.region, [1, 0])
    const [v0, v1] = regionRange(o.region, [0, 1])
    return { min: [u0, v0], max: [u1, v1] }
  })
}

/** An operation's shape placed in its face frame (absolute `[u, v]`), for the floor check. */
function placedOutline(
  port: Region2dPort,
  shape: Shape,
  shapes: Part['shapes'],
): AppResult<Outline | undefined> {
  return placeShape(port, shape, shapes).map(({ outline, centre }) =>
    outline.kind === 'region'
      ? { kind: 'region', region: translateRegion(outline.region, centre) }
      : outline.kind === 'path'
        ? { kind: 'path', path: translatePath(outline.path, centre) }
        : undefined,
  )
}

/**
 * FR6: the area (mm²) of a blind profile's slot band off the pocket floor it starts on
 * (`floor-start.ts`); undefined when it starts on a stock face or a whole-face facing's floor
 * (every band lies on that), or `on` names no floor (the `onSurface` rule reports it).
 */
function floorFact(
  op: Extract<Operation, { kind: 'profile' }>,
  ops: readonly Operation[],
  shapes: Part['shapes'],
  port: Region2dPort,
): AppResult<number | undefined> {
  if (op.depth.isNone()) return Ok(undefined)
  const index = ops.indexOf(op)
  const floorId = op.on.endsWith('.floor') ? op.on.slice(0, -'.floor'.length) : undefined
  const owner = floorId === undefined ? -1 : ops.findIndex((o) => o.id === floorId)
  if (owner < 0 || owner >= index) return Ok(undefined)
  const start = floorStart(ops, { id: op.on, owner, onTarget: true })
  if (start?.kind !== 'pocket') return Ok(undefined)
  const pocket = start.op
  return placedOutline(port, op.shape, shapes).andThen((outline) =>
    outline === undefined
      ? Ok(undefined)
      : placedOutline(port, pocket.shape, shapes).andThen((floor) =>
          floor?.kind !== 'region'
            ? Ok(undefined)
            : slotBand(port, outline, op.side, op.slotWidth.canonical).andThen((band) =>
                areaOffFloor(port, band, floor.region, pocket.floorRadius.canonical),
              ),
        ),
  )
}
