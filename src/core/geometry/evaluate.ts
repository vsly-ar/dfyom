/**
 * 2.5D part evaluation: build every operation's labelled solids, compose
 * `stock − ∪ (removal − retained)` as subtraction layers (one batch union of tools with disjoint
 * bounds per layer), map output triangles to surface ids and run the evaluation checks (errors
 * here; geometry warnings and pieces in `checks.ts`).
 * Doc: docs/architecture/geometry.md#building-the-solids, #surface-ids-in-meshes,
 * #evaluation-checks; steps: docs/architecture/workers.md#abort-and-pause
 */
import type { AppError } from '../../shared/errors/app-error'
import { ctx, Err, fail, Ok, type AppResult } from '../../shared/result'
import { boxOf, boxesOverlap, geometryChecks, type Box, type ComposedOperation } from './checks'
import { constructionSurfaces } from './construction'
import { edgeBreakResult, type EdgeBreakResult } from './edge-break-bevels'
import { runKey } from './edge-walls'
import { edgeBreakCheck } from './edge-break-check'
import { edgeBreakFindings, sharedStops } from './edge-break-runs'
import {
  isWallChamfer,
  type ChamferGeometry,
  type ConstructionSurface,
  type DfmWarning,
  type EdgeBreakEdge,
  type PartGeometryInput,
  type SurfaceId,
  removesMaterial,
} from './model'
import {
  limitedTo,
  operationSolids,
  placedSolids,
  stockSolids,
  type OperationSolids,
  type PlacedMesh,
} from './operations'
import { AIR_ROLE } from './local-solids'
import { bevelOf, runBevelSolids, runOfAir } from './run-bevels'
import { insideOut, partEdges, solidEdges, withoutWaste, type PartEdge } from './part-edges'
import type { Solid, SolidMesh, SolidPort } from './solid-port'
import { solidStepEdges, type SolidStepEdges } from './step-edges'
import { noSteps, type Steps } from '../workers/steps'
import type { Region2dPort } from './2d/port'
import { keepable, trapCount } from './2d/traps'
import { operationKey, type OperationCache } from './operation-cache'

/** Plain data, transferable to the renderer (typed-array buffers are transferred). */
export interface PartEvaluation {
  /** x, y, z per vertex (float32, part frame, mm); vertices split at surface boundaries. */
  readonly positions: Float32Array
  readonly indices: Uint32Array
  /** Index into `surfaces` per triangle. */
  readonly triangleSurface: Uint32Array
  /** Surface ids that have triangles, in operation order (stock first). */
  readonly surfaces: readonly SurfaceId[]
  /** Volume of the part including any loose pieces (mm³). */
  readonly volume: number
  /** Pieces of volume > ε_V: 1 when the part and every offcut hang together. */
  readonly pieces: number
  /** Geometry warnings in check order: `dfm.loosePiece`, `dfm.retainedRemoved`, `dfm.surfaceCutAway`. */
  readonly warnings: readonly DfmWarning[]
  /**
   * Referenced surfaces with no triangles, in reference order, with their consumers and patches
   * (docs/modes/construction-surfaces.md#resolution); empty when none.
   */
  readonly construction: readonly ConstructionSurface[]
  /**
   * The part's edges before each group of edge breaks (`PartGeometryInput.edgeBreaks`), in design
   * order; empty for a part without them
   * (docs/architecture/geometry.md#edges-before-an-edge-break).
   */
  readonly edges: readonly EdgesBefore[]
  /**
   * What became of every chamfer and fillet of `PartGeometryInput.edgeBreaks`, in design order
   * (docs/architecture/geometry.md#bevels-on-the-real-edges).
   */
  readonly breaks: readonly EdgeBreakResult[]
  readonly stats: { readonly ms: number; readonly triangles: number }
}

/** The edges a group of edge breaks can sit on. */
export interface EdgesBefore {
  /** The group's operations. */
  readonly operations: readonly string[]
  /** The part's edges before them; null when that part could not be read. */
  readonly runs: readonly PartEdge[] | null
}

/** What a part at a step has: no checks run on it (docs/architecture/geometry.md#part-at-a-step). */
export type PartAtStep = Pick<
  PartEvaluation,
  'positions' | 'indices' | 'triangleSurface' | 'surfaces' | 'volume' | 'stats'
> & {
  /** With `PartGeometryInput.readEdges`: the edges of the solid at the step. */
  readonly solidEdges?: SolidStepEdges
}

/** The composed part, for the checks. */
interface ComposedPart {
  readonly shape: Omit<PartAtStep, 'stats'>
  readonly part: Solid
  readonly stockSolids: OperationSolids
  readonly stockOriginalId: number
  readonly operations: readonly ComposedOperation[]
  readonly tables: ReadonlyMap<number, OperationSolids>
  readonly edges: readonly EdgesBefore[]
  readonly breaks: readonly EdgeBreakResult[]
}

const WHERE = 'evaluatePart'

/**
 * Most operations in one subtraction layer: on the stress case (30 pockets + 120 drills) one
 * batch union of everything took ≈ 145 ms, chunks of 25 ≈ 24 ms each (`npm run perf`), keeping
 * every step under 50 ms (docs/architecture/workers.md#abort-and-pause).
 */
export const UNION_CHUNK = 25

/**
 * Most clone operations in one clone layer: instances of one source never overlap, so a layer
 * of 100 is still a compose, and one step stays near 100 ms at 100 counterbored holes (spike S6,
 * docs/research/s6-clone-budgets.md#levers; docs/architecture/geometry.md#clone-layers).
 */
export const CLONE_LAYER = 100

/**
 * Most operations in one layer of a part at a step: fewer, longer booleans take about 30 % less
 * time on the stress part than `UNION_CHUNK` (docs/architecture/geometry.md#part-at-a-step).
 */
export const STEP_LAYER = 100

/**
 * Subtraction layers (docs/architecture/geometry.md#building-the-solids): each tool joins the
 * first layer that has room (`chunk`) and none of whose tools' bounds it overlaps, else opens a
 * new one. Tools of one layer are pairwise disjoint, so their batch union is a cheap compose and
 * `stock − layer₁ − layer₂ − …` never unions overlapping tools – a union of overlapping tools
 * builds geometry the stock subtraction then cuts again (the exit part's facing under its
 * pocket and profile: one union of the three cost more than the three subtractions).
 * Only the grouping depends on the bounds; any grouping gives the same solid.
 */
export function subtractionLayers<T extends { readonly box: Box }>(
  tools: readonly T[],
  chunk = UNION_CHUNK,
): T[][] {
  const layers: T[][] = []
  for (const t of tools) {
    const layer = layers.find(
      (l) => l.length < chunk && l.every((u) => !boxesOverlap(t.box, u.box)),
    )
    if (layer === undefined) layers.push([t])
    else layer.push(t)
  }
  return layers
}

/**
 * The tools of the clone groups (`PartGeometryInput.cloneGroups`), group by group (a source
 * operation, then its instances), and the other tools in operation order. Ids not in `tools`
 * are skipped; an id in two groups counts once.
 */
export function cloneOrder<T extends { readonly op: { readonly id: string } }>(
  tools: readonly T[],
  groups: readonly (readonly string[])[] = [],
): { clones: T[]; rest: T[] } {
  const byId = new Map(tools.map((t) => [t.op.id, t]))
  const clones: T[] = []
  const taken = new Set<T>()
  for (const id of groups.flat()) {
    const t = byId.get(id)
    if (t === undefined || taken.has(t)) continue
    taken.add(t)
    clones.push(t)
  }
  return { clones, rest: tools.filter((t) => !taken.has(t)) }
}

/** What is cut up to a group of edge breaks, and the group; the last stage has no group. */
interface Stage<T> {
  readonly cuts: readonly T[]
  readonly breaks: readonly T[]
}

/**
 * The tools in stages, one per group of edge breaks (`PartGeometryInput.edgeBreaks`): a stage cuts
 * every other tool up to the group's last one, then the group. Without groups, one stage.
 */
export function edgeBreakStages<T extends { readonly op: { readonly id: string } }>(
  tools: readonly T[],
  groups: readonly (readonly Pick<EdgeBreakEdge, 'operation'>[])[] = [],
): Stage<T>[] {
  const groupOf = new Map(groups.flatMap((g, i) => g.map((e) => [e.operation, i] as const)))
  const last = new Map<number, number>()
  tools.forEach((t, i) => {
    const g = groupOf.get(t.op.id)
    if (g !== undefined) last.set(g, i)
  })
  const stages: Stage<T>[] = []
  let from = 0
  // a Map keeps the first time a key is set: sort by the last tool
  for (const [g, to] of [...last].sort((a, b) => a[1] - b[1])) {
    stages.push({
      cuts: tools.slice(from, to).filter((t) => !groupOf.has(t.op.id)),
      breaks: tools.filter((t) => groupOf.get(t.op.id) === g),
    })
    from = to
  }
  return [...stages, { cuts: tools.slice(from).filter((t) => !groupOf.has(t.op.id)), breaks: [] }]
}

/**
 * `region2d` builds general shapes (v0.3: named, rotated, `on`, blind, tab positions); without it
 * such an operation fails with `internal.unexpected` (a host bug, `needsRegion2d`). `cache`
 * reuses operations built by earlier evaluations whose input is unchanged (`operation-cache.ts`).
 * `steps.step()` runs after each operation's solids, after each subtraction layer and `toMesh`,
 * and inside the checks; an abort returns `op.aborted` (the arena frees everything). With
 * `cloneGroups`, their tools are subtracted first in clone layers (`CLONE_LAYER`) and, with a
 * cache, the part after them is kept (docs/architecture/geometry.md#clone-layers). With
 * `edgeBreaks`, it stops before each group and reads the part's edges
 * (docs/architecture/geometry.md#edges-before-an-edge-break).
 */
export function evaluatePart(
  input: PartGeometryInput,
  solids: SolidPort,
  steps: Steps = noSteps,
  region2d?: Region2dPort,
  cache?: OperationCache,
): AppResult<PartEvaluation> {
  const started = performance.now()
  return composePart(input, solids, steps, UNION_CHUNK, region2d, cache).andThen((c) =>
    geometryChecks(
      {
        part: c.part,
        operations: c.operations,
        tables: c.tables,
        keeps: keepsOf(input),
        skins: skinsOf(input),
      },
      solids,
      steps,
    ).andThen((checks) =>
      constructionSurfaces(
        {
          stock: input.stock,
          stockSolids: c.stockSolids,
          stockOriginalId: c.stockOriginalId,
          operations: c.operations,
          surfaces: c.shape.surfaces,
          references: input.references ?? [],
          dependants: input.dependants ?? {},
        },
        solids,
        steps,
      ).map((cs): PartEvaluation => ({
        ...c.shape,
        pieces: checks.pieces,
        warnings: [
          ...checks.warnings,
          ...cs.warnings,
          ...edgeBreakFindings({
            input,
            before: findingGroups(input, c.edges),
            results: c.breaks,
            operations: c.operations,
            after: () => partEdges(c.shape, input),
          }),
          ...edgeBreakCheck({
            input,
            before: findingGroups(input, c.edges),
            results: c.breaks,
            part: c.shape,
          }),
        ],
        construction: cs.construction,
        edges: c.edges,
        breaks: c.breaks,
        stats: statsOf(c.shape, started),
      })),
    ),
  )
}

/** `evaluatePart` without the checks, for the part at a step (`stepInput`); same caches. */
export function evaluateStep(
  input: PartGeometryInput,
  solids: SolidPort,
  steps: Steps = noSteps,
  region2d?: Region2dPort,
  cache?: OperationCache,
): AppResult<PartAtStep> {
  const started = performance.now()
  // nothing is read before its edge breaks: they are cuts like any other, bevelled as in the whole
  // part (`input.bevels`)
  const { edgeBreaks: _, ...plain } = input
  return composePart(plain, solids, steps, STEP_LAYER, region2d, cache).map(({ shape }) => ({
    ...shape,
    ...(input.readEdges === true ? { solidEdges: solidStepEdges(shape, input) } : {}),
    stats: statsOf(shape, started),
  }))
}

/** The edges read before each of `input.edgeBreaks`: a group left out whole has none. */
function findingGroups(
  input: PartGeometryInput,
  edges: readonly EdgesBefore[],
): Pick<EdgesBefore, 'runs'>[] {
  const of = new Map(edges.flatMap((e) => e.operations.map((id) => [id, e] as const)))
  return (input.edgeBreaks ?? []).map(
    (g) => g.map((e) => of.get(e.operation)).find((e) => e !== undefined) ?? { runs: null },
  )
}

const statsOf = (shape: Pick<PartAtStep, 'indices'>, started: number): PartAtStep['stats'] => ({
  ms: performance.now() - started,
  triangles: shape.indices.length / 3,
})

/** What is known of a part's chamfers from an earlier try at composing it. */
interface BevelTries {
  /** The solid from the operation's loops could not be made: its runs are taken. */
  readonly fromRuns: ReadonlySet<string>
  /** The runs whose bevel cannot be made (`runKey`): left out, the others are bevelled. */
  readonly lost: ReadonlyMap<string, ReadonlySet<string>>
  /** Not from its runs either: left out. */
  readonly dropped: ReadonlySet<string>
  /** Filled by a try that fails: the runs of each chamfer of `fromRuns` that it fails on. */
  readonly blamed: Map<string, Set<string>>
}

/**
 * So many times runs are taken out of one chamfer: all that fail are found at once, and more only
 * where the end of a run is made anew because the one beside it went.
 */
const RUN_TRIES = 4

/**
 * The part composed. A chamfer or fillet whose solid from its loops cannot be made (its solids fail,
 * or the part then has triangles on no surface) is made from its runs; the runs that fail as well are
 * left out, and the whole chamfer when none is to blame: one bad chamfer never stops the evaluation
 * (docs/architecture/geometry.md#a-bevel-that-cannot-be-made).
 */
function composePart(
  input: PartGeometryInput,
  solids: SolidPort,
  steps: Steps,
  chunk: number,
  region2d?: Region2dPort,
  cache?: OperationCache,
): AppResult<ComposedPart> {
  const chamfers = new Set(input.operations.flatMap((o) => (o.kind === 'chamfer' ? [o.id] : [])))
  const read = new Set((input.edgeBreaks ?? []).flat().map((e) => e.operation))
  const fromRuns = new Set<string>()
  const lost = new Map<string, ReadonlySet<string>>()
  const tried = new Map<string, number>()
  const dropped = new Set<string>()
  for (;;) {
    const blamed = new Map<string, Set<string>>()
    const tries = { fromRuns, lost, dropped, blamed }
    const r = composeOnce(input, solids, steps, chunk, tries, region2d, cache)
    if (r.isOk()) return r
    const bad = failedBevels(r.unwrapErr(), chamfers).filter((id) => !dropped.has(id))
    if (bad.length === 0) return Err(r.unwrapErr())
    for (const id of bad) {
      if (read.has(id) && !fromRuns.has(id)) {
        fromRuns.add(id)
        continue
      }
      const [runs, n] = [blamed.get(id), tried.get(id) ?? 0]
      tried.set(id, n + 1)
      if (runs === undefined || n >= RUN_TRIES) dropped.add(id)
      else lost.set(id, new Set([...(lost.get(id) ?? []), ...runs]))
    }
  }
}

/** The chamfers to blame for a failed evaluation: none when anything else is. */
function failedBevels(e: AppError, chamfers: ReadonlySet<string>): string[] {
  if (e.code !== 'geometry.evaluation') return []
  const air = e.issues?.find((i) => i.rule === 'airSurface')
  if (air !== undefined) {
    const owners = Object.keys(air.params ?? {}).map((k) => k.replace(/\.air$/, ''))
    return owners.every((id) => chamfers.has(id)) ? owners : []
  }
  const id = e.frames.find((f) => f.where === WHERE)?.data?.['operation']
  return typeof id === 'string' && chamfers.has(id) ? [id] : []
}

function composeOnce(
  input: PartGeometryInput,
  solids: SolidPort,
  steps: Steps,
  chunk: number,
  { fromRuns, lost, dropped, blamed }: BevelTries,
  region2d?: Region2dPort,
  cache?: OperationCache,
): AppResult<ComposedPart> {
  const stock = stockSolids(input.stock)
  if (stock.isErr()) return Err(stock.unwrapErr())
  const stockSolidsValue = stock.unwrap()
  // with a cache: each operation's input as its key, for its built meshes and its solid
  const keys = new Map<OperationSolids, string>()
  if (cache !== undefined) keys.set(stockSolidsValue, operationKey('stock', input.stock))
  const ops: OperationSolids[] = []
  const context = {
    triangulate: (rings: Parameters<SolidPort['triangulate']>[0]) => solids.triangulate(rings),
    ...(region2d === undefined ? {} : { region2d }),
  }
  /** The bevel on a chamfer's runs; the runs are a part of its key. */
  const bevelFromRuns = (
    op: ChamferGeometry,
    runs: readonly PartEdge[],
  ): AppResult<OperationSolids> => {
    // tried again: its air says which run it is
    const blame = fromRuns.has(op.id)
    const fresh = () =>
      runBevelSolids(op, runs, { triangulate: context.triangulate, input, step: atStep, blame })
        .map((local) => placedSolids(op.direction ?? '+z', input.stock, local))
        .mapErr(ctx(WHERE, { operation: op.id }))
    if (cache === undefined) return fresh()
    const key = `${operationKey(op, input.stock)}\n${atStep}${blame ? 'blame' : ''}${JSON.stringify(runs)}`
    const r = cache.solids(key, fresh)
    if (r.isOk()) keys.set(r.unwrap(), key)
    return r
  }
  const limits = new Map((input.limits ?? []).map((l) => [l.operation, l]))
  /** The solids of an operation as far as the step cuts it, under a key of their own (DF1401). */
  const limited = (made: OperationSolids): OperationSolids => {
    const limit = limits.get(made.id)
    const out = limitedTo(made, limit)
    const key = keys.get(made)
    if (out !== made && key !== undefined) keys.set(out, `${key}\n${JSON.stringify(limit)}`)
    return out
  }
  const chamferOf = new Map(
    input.operations.flatMap((o) => (o.kind === 'chamfer' ? [[o.id, o] as const] : [])),
  )
  const edgeOf = new Map((input.edgeBreaks ?? []).flat().map((e) => [e.operation, e]))
  // the part at a step gets its bevels from the whole part
  const atStep = input.bevels !== undefined
  const bevels = new Map((input.bevels ?? []).map((b) => [b.operation, b]))
  for (const op of input.operations) {
    // DF108: a pattern's roughing pocket removes a part of what the pattern's pocket removes
    // DF122 R4: a roughing profile likewise
    if ((op.kind === 'pocket' || op.kind === 'profile') && op.roughing === true) continue
    // DF234 LZ7, DF1359: a mark and a surface finish leave the solid as it is
    if (!removesMaterial(op)) continue
    const known = bevels.get(op.id)
    if (dropped.has(op.id) || known?.bevel === 'none') continue
    if (op.kind === 'chamfer' && known?.runs !== undefined) {
      const made = bevelFromRuns(op, known.runs)
      if (made.isErr()) return Err(made.unwrapErr())
      ops.push(limited(made.unwrap()))
      continue
    }
    // made from its runs once they are read
    if (op.kind === 'chamfer' && fromRuns.has(op.id)) {
      ops.push(noSolids(op, input))
      continue
    }
    const uncut = limits.get(op.id)?.uncut
    const fresh = () =>
      operationSolids(op, input.stock, uncut === undefined ? context : { ...context, uncut })
    const key =
      cache === undefined
        ? undefined
        : operationKey(op, input.stock) + (uncut === undefined ? '' : `\nuncut ${uncut.join()}`)
    const before = trapCount(region2d)
    const r = key === undefined ? fresh() : cache!.solids(key, fresh, region2d)
    if (r.isErr()) return Err(r.unwrapErr().withContext(WHERE, { operation: op.id }))
    // a chamfer whose sides or outline are gone cuts nothing (the design's `dfm.edgeBreakStale`)
    // and a Line without lines (an engraved pattern none of whose lines fits) neither (FT5)
    if ((op.kind === 'chamfer' || op.kind === 'line') && r.unwrap().removal.length === 0) continue
    // DF631: a build through a 2D-library trap keys no kept solid either
    if (key !== undefined && keepable(region2d, before)) keys.set(r.unwrap(), key)
    ops.push(limited(r.unwrap()))
  }

  // manifold-3d evaluates booleans lazily: `status()` forces each stage, so the work lands
  // between the steps it belongs to (docs/architecture/workers.md#abort-and-pause)
  const force = (solid: Solid): AppResult<Solid> => solids.status(solid).map(() => solid)
  // one original id per operation (and the stock): (original id, face id) → surface; the solid
  // of an unchanged operation (same key) is the one the kernel kept from an earlier evaluation
  const tables = new Map<number, OperationSolids>()
  const build = (op: OperationSolids): AppResult<{ id: number; solid: Solid }> => {
    const make = () =>
      solids.reserveOriginalId().andThen((originalId) =>
        composeOperation(op, originalId, solids)
          .andThen(force)
          .map((solid) => ({ solid, originalId })),
      )
    const key = keys.get(op)
    return (key === undefined ? make() : solids.kept(key, make)).map(({ solid, originalId }) => {
      tables.set(originalId, op)
      return { id: originalId, solid }
    })
  }

  const composed = new Map<OperationSolids, ComposedOperation>()
  const placed = ops.map((op) => ({ op, box: boxOf(op.removal) }))
  // per stage (one without edge breaks): clone groups first (their own layers, the kept part after
  // them), then the rest, then the bevels
  const layersOf = (tools: typeof placed) => {
    const { clones, rest } = cloneOrder(tools, input.cloneGroups)
    return {
      clones,
      cloneLayers: subtractionLayers(clones, CLONE_LAYER),
      layers: subtractionLayers(rest, chunk),
    }
  }
  const stages = edgeBreakStages(placed, sharedStops(input, placed)).map((s) => ({
    cuts: layersOf([...s.cuts]),
    breaks: layersOf([...s.breaks]),
    tools: s.breaks,
    group: s.breaks.map((t) => t.op.id),
  }))
  const count = (l: ReturnType<typeof layersOf>) => l.cloneLayers.length + l.layers.length
  let all = stages.reduce((n, s) => n + count(s.cuts) + count(s.breaks), 0)
  let total = ops.length + all + 2 * (stages.length - 1) + 1
  let done = 0
  let subtracted = 0
  /** The stock, once it is made. */
  let uncut: Solid | undefined
  const step = (label: string, n = 1) => steps.step({ done: (done += n), total, label })
  const subtractLayers = (
    from: Solid,
    ls: readonly (readonly { op: OperationSolids }[])[],
  ): AppResult<Solid> => {
    let part = from
    for (const layer of ls) {
      const tools = layer.map((t) => composed.get(t.op)!.solid)
      const next = (tools.length === 1 ? Ok(tools[0]!) : solids.union(tools))
        // the stock itself has no film between two cuts, which is what a cut goes wrong at (DF1420)
        .andThen((tool) =>
          part === uncut ? solids.subtract(part, tool) : solids.subtractChecked(part, tool),
        )
        .andThen(force)
      if (next.isErr()) return Err(next.unwrapErr())
      part = next.unwrap()
      const st = step(`subtract ${++subtracted}/${all}`)
      if (st.isErr()) return Err(st.unwrapErr())
    }
    return Ok(part)
  }
  // what is cut so far, for the keys of the kept clone layers and of the read edges
  const cutIds: number[] = []
  const cutKeys: (string | undefined)[] = [keys.get(stockSolidsValue)]
  const subtractAll = (from: Solid, l: ReturnType<typeof layersOf>): AppResult<Solid> => {
    // from − clone layers: kept across evaluations, keyed by the original ids of the stock, all
    // that is cut before and the clone operations (a kept or rebuilt operation solid has its own
    // id, so equal ids mean equal inputs); an edit elsewhere then subtracts only the other layers
    const prefix = (): AppResult<{ solid: Solid; originalId: number }> =>
      subtractLayers(from, l.cloneLayers).map((solid) => ({
        solid,
        originalId: stockOriginalId!,
      }))
    let cloned: AppResult<Solid>
    if (l.cloneLayers.length === 0) cloned = Ok(from)
    else if (cache === undefined) cloned = prefix().map((p) => p.solid)
    else {
      const ids = l.clones.map((t) => composed.get(t.op)!.originalId).join(',')
      let made = false
      cloned = solids
        .kept(`clone layers ${cutIds.join(',')}|${ids}`, () => {
          made = true
          return prefix()
        })
        .andThen((p) => {
          if (made) return Ok(p.solid)
          subtracted += l.cloneLayers.length
          return step('clone layers', l.cloneLayers.length).map(() => p.solid)
        })
    }
    // − layer₁ − layer₂ − …, one step per layer
    return cloned
      .andThen((part) => subtractLayers(part, l.layers))
      .map((part) => {
        for (const { op } of [...l.cloneLayers, ...l.layers].flat()) {
          cutIds.push(composed.get(op)!.originalId)
          cutKeys.push(keys.get(op))
        }
        return part
      })
  }
  // as far beside an edge as walls matter: the widest bevel, in steps, so that the edges are read
  // again only when it grows past one
  const widest = Math.max(0, ...[...chamferOf.values()].map((op) => bevelOf(op).width))
  const reach = WALL_REACH * Math.ceil((widest + 0.01) / WALL_REACH)
  /** The edges of the part so far, in two steps; `null` when they cannot be read from its mesh. */
  const readEdges = (part: Solid): AppResult<readonly PartEdge[] | null> => {
    let left = 2
    const read = (): AppResult<readonly PartEdge[]> =>
      solids
        .toMesh(part)
        .andThen((mesh) => labelMesh(mesh, [stockSolidsValue, ...ops], tables))
        .andThen((mesh) =>
          insideOut(mesh, input)
            ? fail('geometry.evaluation', 'the solid is inside out somewhere')
            : step('edge mesh', --left).map(() => solidEdges(mesh, input, reach)),
        )
    const known = cutKeys.every((k) => k !== undefined)
    const r =
      cache !== undefined && known ? cache.edges([reach, ...cutKeys].join('\n'), read) : read()
    // the finished part may still be whole: a later operation can cut such triangles away
    if (r.isErr() && r.unwrapErr().code !== 'geometry.evaluation') return Err(r.unwrapErr())
    const runs = r.isErr() ? null : withoutWaste(r.unwrap(), input)
    return step('edges', left).map(() => runs)
  }
  const edges: EdgesBefore[] = []
  const results = new Map<string, EdgeBreakResult>()
  /**
   * The bevels of a group on the edges read before it: each from its loops, from its runs, or none.
   * Edges that could not be read, a user plane and a chamfer whose own loops are gone leave them as
   * they are.
   */
  const bevelsOf = (
    { tools, breaks }: (typeof stages)[number],
    runs: readonly PartEdge[] | null,
  ): AppResult<ReturnType<typeof layersOf>> => {
    let changed = false
    const out: typeof placed = []
    for (const tool of tools) {
      const id = tool.op.id
      const op = chamferOf.get(id)
      const failed = fromRuns.has(id)
      if (op === undefined || op.plane !== undefined || runs === null) {
        // its solid from the loops failed and there is nothing else to make it from
        if (failed) results.set(id, { operation: id, bevel: 'none', none: 'failed' })
        else out.push(tool)
        changed ||= failed
        continue
      }
      const result = edgeBreakResult(op, edgeOf.get(id) ?? {}, runs, input, failed, lost.get(id))
      results.set(id, result)
      if (result.bevel === 'loops') {
        out.push(tool)
        continue
      }
      changed = true
      const at = ops.indexOf(tool.op)
      if (result.bevel !== 'runs' || result.runs === undefined) {
        ops.splice(at, 1)
        continue
      }
      const made = bevelFromRuns(op, result.runs)
      const s = made.andThen((x) => build(x).mapErr(ctx(WHERE, { operation: id })))
      if (made.isErr() || s.isErr()) {
        if (failed) blame(id, badAlone(op, result.runs))
        return Err(s.unwrapErr())
      }
      const solids = made.unwrap()
      const box = boxOf(solids.removal)
      composed.set(solids, { op: solids, originalId: s.unwrap().id, solid: s.unwrap().solid, box })
      ops[at] = solids
      out.push({ op: solids, box })
    }
    if (!changed) return Ok(breaks)
    const layers = layersOf(out)
    all += count(layers) - count(breaks)
    total += count(layers) - count(breaks)
    return Ok(layers)
  }
  const blame = (id: string, runs: readonly PartEdge[]): void => {
    if (runs.length === 0) return
    const known = blamed.get(id) ?? new Set()
    for (const r of runs) known.add(runKey(r))
    blamed.set(id, known)
  }
  /** The runs whose own bevel has no solid; one with nothing to bevel is not to blame. */
  const badAlone = (op: ChamferGeometry, runs: readonly PartEdge[]): PartEdge[] =>
    runs.filter((r) => {
      const made = bevelFromRuns(op, [r]).andThen(build)
      return made.isErr() && made.unwrapErr().issues?.[0]?.rule !== 'chamferEmpty'
    })
  /** A triangle of the part on the air of a bevel: the run it is of. */
  const blameAir = (id: string, face: number): void => {
    const run = fromRuns.has(id) ? results.get(id)?.runs?.[runOfAir(face)] : undefined
    if (run !== undefined) blame(id, [run])
  }
  let stockOriginalId: number | undefined
  const built = build(stockSolidsValue).andThen((stockSolid) => {
    stockOriginalId = stockSolid.id
    for (const { op, box } of placed) {
      if (op.removal.length === 0) {
        const st = step(op.id)
        if (st.isErr()) return Err(st.unwrapErr())
        continue
      }
      const s = build(op).mapErr(ctx(WHERE, { operation: op.id }))
      if (s.isErr()) return Err(s.unwrapErr())
      const { id, solid } = s.unwrap()
      composed.set(op, { op, originalId: id, solid, box })
      const st = step(op.id)
      if (st.isErr()) return Err(st.unwrapErr())
    }
    cutIds.push(stockSolid.id)
    let part = (uncut = stockSolid.solid)
    for (const stage of stages) {
      const { cuts, group } = stage
      const cut = subtractAll(part, cuts)
      if (cut.isErr()) return cut
      part = cut.unwrap()
      if (group.length === 0) continue
      const runs = readEdges(part)
      if (runs.isErr()) return Err(runs.unwrapErr())
      edges.push({ operations: group, runs: runs.unwrap() })
      const breaks = bevelsOf(stage, runs.unwrap())
      if (breaks.isErr()) return Err(breaks.unwrapErr())
      const bevelled = subtractAll(part, breaks.unwrap())
      if (bevelled.isErr()) return bevelled
      part = bevelled.unwrap()
    }
    return Ok(part)
  })
  if (built.isErr()) return Err(built.unwrapErr())
  const part = built.unwrap()

  const status = solids.status(part)
  if (status.isErr()) return Err(status.unwrapErr())
  const partStatus = status.unwrap()
  if (partStatus !== 'NoError') {
    const message = `part solid has status ${partStatus}`
    return fail('geometry.evaluation', message, {
      issues: [{ path: [], rule: 'status', message, params: { status: partStatus } }],
      where: WHERE,
    })
  }
  return solids
    .toMesh(part)
    .andThen((mesh) => step('mesh').map(() => mesh))
    .andThen((mesh) =>
      labelMesh(mesh, [stockSolidsValue, ...ops], tables, blameAir, limits.size > 0),
    )
    .andThen((labelled) =>
      solids.volume(part).map((volume) => ({
        shape: { ...labelled, volume },
        part,
        stockSolids: stockSolidsValue,
        stockOriginalId: stockOriginalId!,
        operations: ops.flatMap((op) => composed.get(op) ?? []),
        tables,
        edges,
        breaks: (input.edgeBreaks ?? []).flat().map(
          ({ operation }): EdgeBreakResult =>
            results.get(operation) ??
            (dropped.has(operation)
              ? { operation, bevel: 'none', none: 'failed' }
              : // no solid of its own: its loops or sides are gone
                { operation, bevel: ops.some((o) => o.id === operation) ? 'loops' : 'none' }),
        ),
      })),
    )
}

/** Walls beside the edges are looked for this far, or a multiple of it (mm, DF1342). */
const WALL_REACH = 5

/** Stands for a chamfer whose bevel is made once its edges are read. */
const noSolids = (op: ChamferGeometry, input: PartGeometryInput): OperationSolids =>
  placedSolids(op.direction ?? '+z', input.stock, {
    id: op.id,
    surfaces: [],
    removal: [],
    cut: [],
    retained: [],
    nominal: [],
  })

/** (∪ removal − ∪ cut) − ∪ retained, each mesh placed into the part frame (face frame + offset). */
function composeOperation(op: OperationSolids, id: number, solids: SolidPort): AppResult<Solid> {
  const place = (meshes: readonly PlacedMesh[]): AppResult<Solid[]> => {
    const out: Solid[] = []
    for (const m of meshes) {
      // vertices are in the part frame already (placed in float64, operations.ts)
      const s = solids.fromMesh(m.mesh, id)
      if (s.isErr()) return Err(s.unwrapErr())
      out.push(s.unwrap())
    }
    return Ok(out)
  }
  const unionOf = (meshes: readonly PlacedMesh[]): AppResult<Solid | undefined> =>
    meshes.length === 0
      ? Ok(undefined)
      : place(meshes).andThen((ss) => (ss.length === 1 ? Ok(ss[0]!) : solids.union(ss)))
  const minus = (a: Solid, meshes: readonly PlacedMesh[]): AppResult<Solid> =>
    unionOf(meshes).andThen((b) => (b === undefined ? Ok(a) : solids.subtract(a, b)))

  return unionOf(op.removal).andThen((removal) =>
    removal === undefined
      ? fail('internal.unexpected', `operation ${op.id} has no removal`, { where: WHERE })
      : minus(removal, op.cut)
          .andThen((r) => minus(r, op.retained))
          .andThen((r) =>
            op.within === undefined
              ? Ok(r)
              : unionOf(op.within).andThen((b) =>
                  b === undefined ? Ok(r) : solids.intersect(r, b),
                ),
          ),
  )
}

/**
 * Per-triangle surface ids via (original id, face id); `air` or an unknown key is a bug
 * (`geometry.evaluation`, rule `airSurface`). Vertices are split per surface.
 */
function labelMesh(
  mesh: SolidMesh,
  order: readonly OperationSolids[],
  tables: ReadonlyMap<number, OperationSolids>,
  /** Told of every triangle on the air of an operation, with its face id. */
  onAir?: (operation: string, face: number) => void,
  /** A limited cut ends inside material, there and at what a later one expected cut: `<id>.air`. */
  airShows = false,
): AppResult<Pick<PartEvaluation, 'positions' | 'indices' | 'triangleSurface' | 'surfaces'>> {
  const triangles = mesh.triangleFace.length
  const rank = new Map(order.map((op, i) => [op, i]))
  // global key of a surface: operation rank × 2^16 + face
  const keyOf = new Uint32Array(triangles)
  const bad = new Map<string, number>()
  const owners = new Set<string>()
  for (let t = 0; t < triangles; t++) {
    const op = tables.get(mesh.triangleOriginal[t]!)
    const face = mesh.triangleFace[t]!
    const air = op === undefined || (op.surfaces[face] ?? AIR_ROLE) === AIR_ROLE
    if (op === undefined || (air && !airShows)) {
      const k = op === undefined ? `original ${mesh.triangleOriginal[t]}` : `${op.id}.air`
      bad.set(k, (bad.get(k) ?? 0) + 1)
      if (op !== undefined) {
        owners.add(op.id)
        onAir?.(op.id, face)
      }
      continue
    }
    keyOf[t] = rank.get(op)! * 65536 + face
  }
  if (bad.size > 0) {
    const params = Object.fromEntries(bad)
    const message = `triangles on air or unknown surfaces: ${JSON.stringify(params)}`
    return fail('geometry.evaluation', message, {
      issues: [{ path: [], rule: 'airSurface', message, params }],
      where: WHERE,
      // where the failure is, when it is one operation's (the navigator marks it, DF1293)
      ...(owners.size === 1 && bad.size === 1 ? { data: { operation: [...owners][0]! } } : {}),
    })
  }
  // several face ids may share one role (the tiles of a face): one surface per id
  const keys = [...new Set(keyOf)].sort((a, b) => a - b)
  const surfaces: SurfaceId[] = []
  const byId = new Map<SurfaceId, number>()
  const surfaceIndex = new Map<number, number>()
  for (const k of keys) {
    const op = order[Math.floor(k / 65536)]!
    const id = `${op.id}.${op.surfaces[k % 65536] ?? AIR_ROLE}`
    let i = byId.get(id)
    if (i === undefined) {
      i = surfaces.length
      surfaces.push(id)
      byId.set(id, i)
    }
    surfaceIndex.set(k, i)
  }

  // split vertices at surface boundaries: one output vertex per (vertex, surface)
  const triangleSurface = new Uint32Array(triangles)
  const indices = new Uint32Array(triangles * 3)
  const vertexCount = mesh.positions.length / 3
  // most vertices lie on one surface: its output index in typed arrays, the others in a map
  const firstSurface = new Int32Array(vertexCount).fill(-1)
  const firstOut = new Uint32Array(vertexCount)
  const more = new Map<number, number>()
  const pos = new Float32Array(9 * triangles)
  let count = 0
  const emit = (v: number): number => {
    pos[3 * count] = mesh.positions[3 * v]!
    pos[3 * count + 1] = mesh.positions[3 * v + 1]!
    pos[3 * count + 2] = mesh.positions[3 * v + 2]!
    return count++
  }
  for (let t = 0; t < triangles; t++) {
    const s = surfaceIndex.get(keyOf[t]!)!
    triangleSurface[t] = s
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[3 * t + k]!
      let out: number
      if (firstSurface[v] === s) out = firstOut[v]!
      else if (firstSurface[v] === -1) {
        firstSurface[v] = s
        out = firstOut[v] = emit(v)
      } else {
        const key = s * vertexCount + v
        const known = more.get(key)
        out = known ?? emit(v)
        if (known === undefined) more.set(key, out)
      }
      indices[3 * t + k] = out
    }
  }
  return Ok({ positions: pos.slice(0, 3 * count), indices, triangleSurface, surfaces })
}

/** The profiles whose onion skin a skin pass cuts at the end. */
const skinsOf = (input: PartGeometryInput): ReadonlySet<string> =>
  new Set(input.operations.flatMap((op) => (op.kind === 'profile' && op.skin?.pass ? [op.id] : [])))

/** DF160: each one-sided chamfer (SL4) → the Line whose side it keeps. */
function keepsOf(input: PartGeometryInput): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  for (const op of input.operations)
    if (op.kind === 'chamfer' && isWallChamfer(op)) out.set(op.id, op.edgeOf)
  return out
}
