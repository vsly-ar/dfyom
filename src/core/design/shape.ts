/**
 * Named shapes of a part: the model (items with `Quantity` values), DTO conversion and
 * `resolveShape` – items to a region or an open path through the 2D port, cached per definition.
 * Doc: docs/architecture/shapes.md#resolving-a-shape, docs/architecture/shapes.md#implementation-k2,
 * docs/modes/design-v0.3.md#what-a-shape-is
 *
 * Resolution is pure and synchronous (it runs in the command step, shapes.md § Where the 2D layer
 * runs). Placement on a face (anchor, rotation, mirror) is the operation's (K3); this module
 * resolves in the shape frame.
 */
import type { Issue } from '../../shared/errors/app-error'
import { collect, Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Vec2 } from '../geometry/model'
import { chainLength } from '../geometry/2d/measure'
import {
  chainBounds,
  regionArea,
  regionLoops,
  type Bounds2,
  type Element,
  type Path,
  type Region,
} from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { keepable, trapCount } from '../geometry/2d/traps'
import { insideCorners } from '../geometry/shape-measure'
import { quantityFromDTO } from '../library/item'
import type { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import { memoByRecord } from './frozen-memo'
import { AREA_EPSILON, isIncompletePath, itemChain, PATH_INCOMPLETE } from './shape-items'
import { repeatCount, repeatIssues, repeatRegion } from './shape-repeat'
import { resolvePattern, type PatternDefinition, type PatternFacts } from './pattern/layout'
import type {
  EngravingRecord,
  PatternRecord,
  ShapeDTO,
  ShapeItem,
  ShapeItemDTO,
  ShapePoint,
  ShapeRepeat,
  ShapeSegment,
  ShapeSource,
  TextRecord,
} from './shape.dto'
import { resolveText, type TextDefinition } from './text/resolve'

/** A part's named shape with loaded quantities. */
export interface NamedShape {
  readonly id: string
  readonly name: string
  readonly items: readonly ShapeItem<Quantity>[]
  readonly source?: ShapeSource | undefined
  /** The feature owning it (patterns P1): no items, its geometry in `pattern`. */
  readonly owner?: string | undefined
  readonly pattern?: PatternRecord | undefined
  /** An engraved pattern's owned shape (engraved-patterns.md E3): its lines' record. */
  readonly engraving?: EngravingRecord | undefined
  /** A text's owned shape (docs/modes/text.md): its letters' record. */
  readonly text?: TextRecord | undefined
}

/** Default name of `shape<n>`: "Shape n" (design-v0.3.md § What a shape is). */
export const shapeName = (n: number): string => `Shape ${n}`

// ── generic item mapping ────────────────────────────────────────────────────────────────────

type ParamPath = readonly (string | number)[]

/**
 * The item with every quantity mapped by `f` (given its parameter path inside the item, e.g.
 * `['segments', 2, 'to', 0]`); other fields are copied, optional ones only when present.
 */
export function mapItem<A, B>(item: ShapeItem<A>, f: (a: A, path: ParamPath) => B): ShapeItem<B> {
  const own = mapKind(item, f)
  return item.repeat === undefined ? own : { ...own, repeat: mapRepeat(item.repeat, f) }
}

/** FR8: a repeat's quantities mapped by `f` (paths `repeat.count`, `repeat.step.0`, …). */
function mapRepeat<A, B>(r: ShapeRepeat<A>, f: (a: A, path: ParamPath) => B): ShapeRepeat<B> {
  const pt = (p: ShapePoint<A>, key: string): ShapePoint<B> => [
    f(p[0], ['repeat', key, 0]),
    f(p[1], ['repeat', key, 1]),
  ]
  switch (r.kind) {
    case 'linear':
      return { kind: 'linear', count: f(r.count, ['repeat', 'count']), step: pt(r.step, 'step') }
    case 'polar':
      return {
        kind: 'polar',
        count: f(r.count, ['repeat', 'count']),
        center: pt(r.center, 'center'),
        ...(r.angle === undefined ? {} : { angle: f(r.angle, ['repeat', 'angle']) }),
      }
    case 'mirror':
      return {
        kind: 'mirror',
        center: pt(r.center, 'center'),
        angle: f(r.angle, ['repeat', 'angle']),
      }
  }
}

function mapKind<A, B>(item: ShapeItem<A>, f: (a: A, path: ParamPath) => B): ShapeItem<B> {
  const pt = (p: ShapePoint<A>, ...path: (string | number)[]): ShapePoint<B> => [
    f(p[0], [...path, 0]),
    f(p[1], [...path, 1]),
  ]
  const opt = <K extends string>(key: K, v: A | undefined): { [P in K]?: B } =>
    (v === undefined ? {} : { [key]: f(v, [key]) }) as { [P in K]?: B }
  switch (item.kind) {
    case 'rectangle':
      return {
        kind: 'rectangle',
        op: item.op,
        center: pt(item.center, 'center'),
        length: f(item.length, ['length']),
        width: f(item.width, ['width']),
        cornerRadius: f(item.cornerRadius, ['cornerRadius']),
        ...(item.round === true ? { round: true as const } : {}),
        ...opt('rotation', item.rotation),
        ...opt('cornerSmooth', item.cornerSmooth),
      }
    case 'circle':
      return {
        kind: 'circle',
        op: item.op,
        center: pt(item.center, 'center'),
        diameter: f(item.diameter, ['diameter']),
      }
    case 'obround':
      return {
        kind: 'obround',
        op: item.op,
        center: pt(item.center, 'center'),
        length: f(item.length, ['length']),
        width: f(item.width, ['width']),
        ...opt('rotation', item.rotation),
      }
    case 'polygon':
      return {
        kind: 'polygon',
        op: item.op,
        center: pt(item.center, 'center'),
        sides: f(item.sides, ['sides']),
        diameter: f(item.diameter, ['diameter']),
        ...(item.across === undefined ? {} : { across: item.across }),
        ...opt('cornerRadius', item.cornerRadius),
        ...opt('rotation', item.rotation),
        ...opt('cornerSmooth', item.cornerSmooth),
      }
    case 'path':
      return {
        kind: 'path',
        op: item.op,
        start: pt(item.start, 'start'),
        segments: item.segments.map((s, k): ShapeSegment<B> => {
          const smooth = (v: A | undefined): { smooth?: B } =>
            v === undefined ? {} : { smooth: f(v, ['segments', k, 'smooth']) }
          switch (s.kind) {
            case 'line':
              return { kind: 'line', to: pt(s.to, 'segments', k, 'to') }
            case 'tangentArc':
              return { kind: 'tangentArc', to: pt(s.to, 'segments', k, 'to'), ...smooth(s.smooth) }
            case 'bezier':
              return {
                kind: 'bezier',
                c1: pt(s.c1, 'segments', k, 'c1'),
                c2: pt(s.c2, 'segments', k, 'c2'),
                to: pt(s.to, 'segments', k, 'to'),
              }
            case 'arc':
              return {
                kind: 'arc',
                to: pt(s.to, 'segments', k, 'to'),
                radius: f(s.radius, ['segments', k, 'radius']),
                cw: s.cw,
                ...(s.large === undefined ? {} : { large: s.large }),
                ...smooth(s.smooth),
              }
          }
        }),
        closed: item.closed,
        ...(item.fillets === undefined
          ? {}
          : {
              fillets: item.fillets.map((x, i) => ({
                vertex: x.vertex,
                radius: f(x.radius, ['fillets', i, 'radius']),
                ...(x.smooth === undefined
                  ? {}
                  : { smooth: f(x.smooth, ['fillets', i, 'smooth']) }),
              })),
            }),
        ...(item.levels === undefined
          ? {}
          : { levels: typeof item.levels === 'number' ? item.levels : [...item.levels] }),
      }
    case 'offset':
      // `source` is the resolver's (withOffsetSources), never mapped or stored
      return {
        kind: 'offset',
        op: item.op,
        shapeId: item.shapeId,
        distance: f(item.distance, ['distance']),
        direction: item.direction,
      }
  }
}

/** Every quantity of an item with its parameter path (`center.0`, `segments.2.radius`, …). */
export function itemQuantities<A>(item: ShapeItem<A>): { path: ParamPath; value: A }[] {
  const out: { path: ParamPath; value: A }[] = []
  mapItem(item, (value, path) => out.push({ path, value }))
  return out
}

// ── DTO ↔ model ─────────────────────────────────────────────────────────────────────────────

/**
 * The shape from its DTO; quantity issues carry `items.<n>.<param>` paths. Cached per frozen
 * record (frozen-memo.ts, hardening P5): a shape of hundreds of items is parsed once, not by every
 * `shapesOf` of every command.
 */
export const shapeFromDTO: (dto: ShapeDTO) => AppResult<NamedShape> = memoByRecord(parseShape)

function parseShape(dto: ShapeDTO): AppResult<NamedShape> {
  const results: AppResult<unknown>[] = []
  const items = dto.items.map((item, n) =>
    mapItem(item, (q: QuantityDTO, path) => {
      const r = quantityFromDTO(q, 'items', n, ...path)
      results.push(r)
      return r.unwrapOr(undefined as unknown as Quantity)
    }),
  )
  return collect(results).map(() => ({
    id: dto.id,
    name: dto.name,
    items,
    ...(dto.source === undefined ? {} : { source: dto.source }),
    ...(dto.owner === undefined ? {} : { owner: dto.owner }),
    ...(dto.pattern === undefined ? {} : { pattern: dto.pattern }),
    ...(dto.engraving === undefined ? {} : { engraving: dto.engraving }),
    ...(dto.text === undefined ? {} : { text: dto.text }),
  }))
}

export function itemToDTO(item: ShapeItem<Quantity>): ShapeItemDTO {
  return mapItem(item, (q) => q.toDTO())
}

export function shapeToDTO(s: NamedShape): ShapeDTO {
  return {
    id: s.id,
    name: s.name,
    items: s.items.map(itemToDTO),
    ...(s.source === undefined ? {} : { source: { ...s.source } }),
    ...(s.owner === undefined ? {} : { owner: s.owner }),
    ...(s.pattern === undefined ? {} : { pattern: s.pattern }),
    ...(s.engraving === undefined ? {} : { engraving: s.engraving }),
    ...(s.text === undefined ? {} : { text: s.text }),
  }
}

/** The resolver's numbers: lengths in mm, angles in degrees, `sides` as a number. */
export type ShapeDefinition = readonly ShapeItem<number>[]
/**
 * A shape's items, or a pattern (patterns P1): its one `pattern` item, the cell as items; or a
 * text (docs/modes/text.md): its one `text` item.
 */
export type AnyShapeDefinition =
  ShapeDefinition | readonly [PatternDefinition] | readonly [TextDefinition]

const numbersOf = (items: readonly ShapeItem<Quantity>[]): ShapeDefinition =>
  items.map((item) => mapItem(item, (q) => q.canonical))

/**
 * The resolver's definition of a shape's items. With `shapes` (the part's named shapes by id) the
 * sources of its offset items are inlined (`withOffsetSources`; `self`, the shape's own id, counts
 * as visited so a shape offsetting itself is a cycle); without, an offset item resolves as
 * `unknownShape`.
 */
export function definitionOf(
  items: readonly ShapeItem<Quantity>[],
  shapes?: ReadonlyMap<string, NamedShape>,
  self?: string,
): ShapeDefinition {
  const def = numbersOf(items)
  if (shapes === undefined) return def
  const lookup: ShapeLookup = (id) => {
    const s = shapes.get(id)
    // an owned shape (pattern, engraving) has no items: not a source (the args take named ids)
    return s === undefined || s.owner !== undefined ? undefined : numbersOf(s.items)
  }
  return withOffsetSources(def, lookup, new Set(self === undefined ? [] : [self]))
}

/** A named shape's definition by id (offset items not yet inlined), or undefined. */
export type ShapeLookup = (shapeId: string) => ShapeDefinition | undefined

/**
 * A lookup over stored shapes (commands, queries): named shapes only; one that does not load is
 * undefined (`unknownShape` where an offset needs it).
 */
export function lookupInDtos(shapes: readonly ShapeDTO[]): ShapeLookup {
  return (id) => {
    const dto = shapes.find((s) => s.id === id)
    if (dto === undefined || dto.owner !== undefined) return undefined
    const named = shapeFromDTO(dto)
    return named.isOk() ? numbersOf(named.unwrap().items) : undefined
  }
}

/**
 * The definition with every offset item's `source` inlined from `lookup`, recursively
 * (docs/modes/design-llm-first.md#offset-item): the source's own offsets are inlined too, a shape
 * met again on the chain (`seen`) is `shapeCycle`, a missing one `unknownShape`. The result is a
 * plain value, so `resolveShape`'s cache and the operations' staleness key on the sources too.
 */
export function withOffsetSources(
  def: ShapeDefinition,
  lookup: ShapeLookup,
  seen: ReadonlySet<string> = new Set(),
): ShapeDefinition {
  if (!def.some((item) => item.kind === 'offset')) return def
  return def.map((item): ShapeItem<number> => {
    if (item.kind !== 'offset') return item
    const { source: _, ...rest } = item
    if (seen.has(item.shapeId)) return { ...rest, source: 'shapeCycle' }
    const raw = lookup(item.shapeId)
    if (raw === undefined) return { ...rest, source: 'unknownShape' }
    return {
      ...rest,
      source: [...withOffsetSources(raw, lookup, new Set([...seen, item.shapeId]))],
    }
  })
}

// ── resolving ───────────────────────────────────────────────────────────────────────────────

/**
 * A resolved shape in its shape frame: a region (closed items), one open path, or several paths
 * (a text of a single-line font, docs/modes/text.md#geometry; only a Line cuts them). A pattern's
 * region (patterns P1) also carries what its layout found (cells, dropped slivers, the area, the
 * thin web; P2) and the `frame` placement anchors by (the boundary rectangle, so cells keep their
 * face-frame coordinates; placement.ts).
 */
export type ResolvedShape =
  | {
      readonly kind: 'region'
      readonly region: Region
      readonly frame?: Bounds2 | undefined
      readonly pattern?: PatternFacts | undefined
    }
  | { readonly kind: 'path'; readonly path: Path }
  | {
      readonly kind: 'paths'
      readonly paths: readonly Path[]
      readonly frame?: Bounds2 | undefined
    }

/** Every loop and path of a resolved shape. */
export const shapeChains = (r: ResolvedShape): readonly Path[] =>
  r.kind === 'region' ? regionLoops(r.region) : r.kind === 'path' ? [r.path] : r.paths

/**
 * Lines and arcs a resolved shape holds at most (the SVG import's limit), so Béziers cannot
 * multiply into an unbounded chain (`shapeElementsMax`, docs/modes/shape-curves.md#resolving).
 */
export const SHAPE_ELEMENTS_MAX = 20_000

const isPattern = (def: AnyShapeDefinition): def is readonly [PatternDefinition] =>
  def.length === 1 && def[0]!.kind === 'pattern'

const isText = (def: AnyShapeDefinition): def is readonly [TextDefinition] =>
  def.length === 1 && def[0]!.kind === 'text'

const WHERE = 'resolveShape'

/**
 * Whether a shape's issues only say that it has nothing drawn yet (DF320: its paths have no or too
 * few segments): the shape is empty, not invalid. Commands accept it; views draw nothing.
 */
export function onlyIncomplete(issues: readonly Pick<Issue, 'rule'>[]): boolean {
  return issues.length > 0 && issues.every((i) => i.rule === PATH_INCOMPLETE)
}

function invalid(issues: Issue[]): AppResult<never> {
  return fail('model.invariant', `${issues.length} invalid shape value(s)`, {
    issues,
    where: WHERE,
  })
}

/**
 * Item structure: the first item adds, an open path is the only item. `live` are the items that
 * draw something (an incomplete path, DF320, is left out as if it were not there).
 */
function structureIssues(
  def: readonly ShapeItem<number>[],
  live: readonly (readonly [number, ShapeItem<number>])[],
): Issue[] {
  const out: Issue[] = []
  if (def.length === 0)
    out.push({ path: ['items'], rule: 'empty', message: 'needs at least one item' })
  const [n0, first] = live[0] ?? [0, def[0]]
  if (first !== undefined && first.op !== 'add')
    out.push({
      path: ['items', n0, 'op'],
      rule: 'firstItemAdd',
      message: 'the first item must add',
    })
  if (live.length > 1)
    live.forEach(([n, item]) => {
      if (item.kind === 'path' && !item.closed)
        out.push({
          path: ['items', n, 'closed'],
          rule: 'openPathAlone',
          message: 'an open path must be the only item of its shape',
        })
    })
  // FR8: a repeat on an open path, a count out of range, copies all on the first
  for (const [n, item] of live) out.push(...repeatIssues(item, n))
  return out
}

/**
 * Steps 1–3 of shapes.md § Resolving a shape, uncached: items to chains, the fold of their `op`
 * through the port, validation. Errors are `model.invariant` with `items.<n>.<param>` paths, or
 * the port's `geometry.evaluation` (a bug: inputs are checked first).
 */
export function resolveDefinition(
  port: Region2dPort,
  shape: AnyShapeDefinition,
): AppResult<ResolvedShape> {
  if (isPattern(shape))
    return resolvePattern(port, shape[0], (cell) => resolveShape(port, cell))
      .map(({ region, frame, pitch: _, ...pattern }): ResolvedShape => ({
        kind: 'region',
        region,
        frame,
        pattern,
      }))
      .mapErr((e) => e.withContext(WHERE))
  if (isText(shape))
    return resolveText(port, shape[0]).mapErr((e) =>
      e.withContext(WHERE),
    ) as AppResult<ResolvedShape>
  const def = shape as readonly ShapeItem<number>[]
  if (def.some((item) => (item.kind as string) === 'pattern'))
    return invalid([
      { path: ['items'], rule: 'patternAlone', message: 'a pattern is the only item of its shape' },
    ])
  // DF320: a path that draws nothing yet is skipped; a shape of such paths only draws nothing
  const live = [...def.entries()].filter(([, item]) => !isIncompletePath(item))
  if (def.length > 0 && live.length === 0)
    return invalid(
      def.map((_, n) => ({
        path: ['items', n, 'segments'],
        rule: PATH_INCOMPLETE,
        message: 'the path draws nothing yet',
      })),
    )
  const structure = structureIssues(def, live)
  if (structure.length > 0) return invalid(structure)
  const issues: Issue[] = []
  // an offset item is a region already (its source resolved and offset), not a chain
  const chains = def.map((item, n) =>
    item.kind === 'offset' || isIncompletePath(item) ? undefined : itemChain(item, n, issues),
  )
  if (issues.length > 0) return invalid(issues)
  // shape curves (DF455): fitted curves multiply elements; the SVG import's limit holds per shape
  let elements = 0
  for (const [n, chain] of chains.entries()) {
    // FR8: every copy of a repeated item counts
    elements += (chain?.loop.elements.length ?? 0) * repeatCount(def[n]!.repeat)
    if (elements > SHAPE_ELEMENTS_MAX)
      return invalid([
        {
          path: def[n]!.repeat === undefined ? ['items', n, 'segments'] : ['items', n, 'repeat'],
          rule: 'shapeElementsMax',
          message: `the shape resolves to more than ${SHAPE_ELEMENTS_MAX} lines and arcs`,
          params: { max: SHAPE_ELEMENTS_MAX, actual: elements },
        },
      ])
  }
  const first = chains[live[0]![0]]
  if (first !== undefined && !first.closed) return Ok({ kind: 'path', path: first.loop })
  let acc: Region | undefined
  const steps: FoldStep[] = []
  for (const [n, item] of live) {
    const own =
      item.kind === 'offset'
        ? offsetRegion(port, item, n)
        : port
            .normalise([chains[n]!.loop])
            .mapErr((e) => e.prefixIssues('items', n).withContext(WHERE))
    // FR8: the copies joined first, then the item's op once
    const region =
      item.repeat === undefined || own.isErr()
        ? own
        : repeatRegion(port, own.unwrap(), item.repeat).mapErr((e) =>
            e.prefixIssues('items', n, 'repeat').withContext(WHERE),
          )
    if (region.isErr()) return region
    steps.push({ item: n, op: item.op, region: region.unwrap() })
    if (acc === undefined) {
      acc = region.unwrap()
      continue
    }
    const r =
      item.op === 'add'
        ? port.union(acc, region.unwrap())
        : item.op === 'subtract'
          ? port.difference(acc, region.unwrap())
          : port.intersect(acc, region.unwrap())
    if (r.isErr()) return Err(r.unwrapErr().prefixIssues('items', n).withContext(WHERE))
    acc = r.unwrap()
  }
  // the port's booleans return normalised regions; one more pass only after a fold
  let region = acc!
  if (live.length > 1) {
    const r = port.normalise(regionLoops(region))
    if (r.isErr()) return Err(r.unwrapErr().withContext(WHERE))
    region = r.unwrap()
  }
  const area = regionArea(region)
  if (region.pieces.length === 0 || area <= AREA_EPSILON)
    return invalid([
      { path: ['items'], rule: 'shapeEmpty', message: 'the shape has no area', params: { area } },
    ])
  const out: ResolvedShape = { kind: 'region', region }
  if (steps.some((s) => s.op !== 'add')) folds.set(out, steps)
  return Ok(out)
}

/** One item of a fold: its own region, its copies joined. */
export interface FoldStep {
  /** Its index in the shape's items. */
  readonly item: number
  readonly op: ShapeItem<number>['op']
  readonly region: Region
}

const folds = new WeakMap<ResolvedShape, readonly FoldStep[]>()

/** The items `resolveDefinition` folded into `r`; undefined where every item adds (DF1405). */
export const foldOf = (r: ResolvedShape): readonly FoldStep[] | undefined => folds.get(r)

type OffsetItem = Extract<ShapeItem<number>, { kind: 'offset' }>

/**
 * Item `n`, an offset item, as a region (docs/modes/design-llm-first.md#offset-item): its inlined
 * source resolved (cached), then offset through the port (`inward` = +d shrinks, `outward` = −d
 * grows with round convex corners), in the source's coordinates. Refusals are `model.invariant` at
 * `items.<n>.<param>`: `unknownShape`, `shapeCycle`, `offsetOpenPath`, `nonNegative`, `shapeEmpty`;
 * a source that does not resolve keeps its own issues under `items.<n>.shapeId`.
 */
function offsetRegion(port: Region2dPort, item: OffsetItem, n: number): AppResult<Region> {
  const at = (param: string, rule: string, message: string, params?: Record<string, unknown>) =>
    invalid([
      {
        path: ['items', n, param],
        rule,
        message,
        params: { shapeId: item.shapeId, ...params },
      },
    ])
  const src = item.source
  if (src === undefined || src === 'unknownShape')
    return at('shapeId', 'unknownShape', 'no such shape in the part')
  if (src === 'shapeCycle')
    return at('shapeId', 'shapeCycle', 'the shape would offset itself through this source')
  if (!(item.distance >= 0))
    return at('distance', 'nonNegative', 'must be 0 or more', { actual: item.distance })
  const resolved = resolveShape(port, src)
  if (resolved.isErr()) {
    const e = resolved.unwrapErr()
    // a cycle further down the chain is this item's cycle
    if (e.issues.some((i) => i.rule === 'shapeCycle'))
      return at('shapeId', 'shapeCycle', 'the shape would offset itself through this source')
    return Err(e.prefixIssues('items', n, 'shapeId').withContext(WHERE))
  }
  const r = resolved.unwrap()
  if (r.kind !== 'region')
    return at(
      'shapeId',
      'offsetOpenPath',
      'the source is an open path: only closed shapes can be offset',
    )
  if (item.distance === 0) return Ok(r.region)
  const d = item.direction === 'inward' ? item.distance : -item.distance
  const out = port.offset(r.region, d)
  if (out.isErr())
    return Err(out.unwrapErr().prefixIssues('items', n, 'distance').withContext(WHERE))
  const area = regionArea(out.unwrap())
  if (out.unwrap().pieces.length === 0 || area <= AREA_EPSILON)
    return at('distance', 'shapeEmpty', 'the inward offset leaves nothing of the source', {
      distance: item.distance,
    })
  return Ok(out.unwrap())
}

// ── cache ───────────────────────────────────────────────────────────────────────────────────

/** Entries kept per port: a project's shapes plus the variants of an editing session. */
export const SHAPE_CACHE_SIZE = 128

/** Least recently used results by definition key (`Map` keeps insertion order). */
class ShapeCache {
  private readonly entries = new Map<string, AppResult<ResolvedShape>>()
  get(key: string): AppResult<ResolvedShape> | undefined {
    const hit = this.entries.get(key)
    if (hit !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, hit)
    }
    return hit
  }
  set(key: string, value: AppResult<ResolvedShape>): void {
    this.entries.set(key, value)
    if (this.entries.size > SHAPE_CACHE_SIZE)
      this.entries.delete(this.entries.keys().next().value as string)
  }
}

const caches = new WeakMap<Region2dPort, ShapeCache>()

/**
 * `resolveDefinition`, cached per port by the definition's numbers (results are plain data and
 * deterministic, so equal numbers give equal results; errors are cached too). Commands, queries
 * and later the geometry and toolpath mappers call it many times per edit.
 */
export function resolveShape(
  port: Region2dPort,
  def: AnyShapeDefinition,
): AppResult<ResolvedShape> {
  let cache = caches.get(port)
  if (cache === undefined) {
    cache = new ShapeCache()
    caches.set(port, cache)
  }
  const key = JSON.stringify(def)
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const before = trapCount(port)
  const r = resolveDefinition(port, def)
  // DF630: never a trap's error (shapes.md#traps-of-the-library)
  if (keepable(port, before)) cache.set(key, r)
  return r
}

/** The port, or the error of a host without one (services.region2d, commands.md § Services). */
export function requirePort(
  port: Region2dPort | undefined,
  where: string,
): AppResult<Region2dPort> {
  return port === undefined
    ? fail('internal.unexpected', 'no 2D geometry port in this host', { where })
    : Ok(port)
}

// ── summary for queries ─────────────────────────────────────────────────────────────────────

/** Elements as plain data for queries (mm). */
export type ElementOut =
  | { kind: 'line'; a: [number, number]; b: [number, number] }
  | {
      kind: 'arc'
      a: [number, number]
      b: [number, number]
      centre: [number, number]
      ccw: boolean
    }

const pt = (p: Vec2): [number, number] => [p[0], p[1]]
const elementOut = (e: Element): ElementOut =>
  e.kind === 'line'
    ? { kind: 'line', a: pt(e.a), b: pt(e.b) }
    : { kind: 'arc', a: pt(e.a), b: pt(e.b), centre: pt(e.centre), ccw: e.ccw }

export interface ShapeSummary {
  readonly kind: 'region' | 'path'
  /** Region pieces (outer loop counter-clockwise, holes clockwise); one open path. */
  readonly pieces?: { outer: ElementOut[]; holes: ElementOut[][] }[]
  readonly path?: ElementOut[]
  readonly elements: number
  /** mm²; 0 for a path. */
  readonly area: number
  readonly bounds: { min: [number, number]; max: [number, number] }
  /** mm; for a path its length. */
  readonly length: number
  /**
   * Smallest inside corner radius with the region cut as a pocket (0: a sharp corner), the same
   * corners the pocket's DFM corner check takes (`insideCorners`); a shape alone has no cut side.
   * Absent when the region has no such corner, and for a path.
   */
  readonly smallestInsideRadius?: number
}

/**
 * The smallest inside corner radius of a region read as a pocket (0: a sharp corner), as the
 * pocket's DFM corner check sees it: the inside corners of the cut of `insideCorners` (convex
 * vertices turning more than `CORNER_MIN_TURN`, counter-clockwise arcs; an island's notch counts).
 * Undefined without such corners.
 */
export function smallestInsideRadius(region: Region): number | undefined {
  const corners = insideCorners(regionLoops(region), 1)
  return corners.length === 0
    ? undefined
    : corners.reduce((m, c) => Math.min(m, c.radius), Infinity)
}

export function shapeSummary(r: ResolvedShape): ShapeSummary {
  const loops = shapeChains(r)
  const all = loops.flatMap((l) => l.elements)
  const b: Bounds2 = chainBounds(all) ?? { min: [0, 0], max: [0, 0] }
  const common = {
    elements: all.length,
    bounds: { min: pt(b.min), max: pt(b.max) },
    length: loops.reduce((s, l) => s + chainLength(l), 0),
  }
  // (several paths are a text's strokes, which the shape tools never take)
  if (r.kind !== 'region') return { kind: 'path', path: all.map(elementOut), area: 0, ...common }
  const inside = smallestInsideRadius(r.region)
  return {
    kind: 'region',
    pieces: r.region.pieces.map((p) => ({
      outer: p.outer.elements.map(elementOut),
      holes: p.holes.map((h) => h.elements.map(elementOut)),
    })),
    area: regionArea(r.region),
    ...common,
    ...(inside === undefined ? {} : { smallestInsideRadius: inside }),
  }
}
