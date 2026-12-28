/**
 * The production worker tasks. The worker entry registers `WORKER_TASKS`; the test entry adds
 * fixtures. Doc: docs/architecture/workers.md#what-runs-on-a-worker
 */
import { z } from 'zod'
import { Err, fail, Ok, tryAsync, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { AnyWorkerTask, TaskControl, WorkerTask } from '../commands/jobs'
import {
  meshLevels,
  MeshLevelsSchema,
  type LevelOptions,
  type MeshLevels,
} from '../design/mesh-levels'
import {
  meshPlanes,
  MeshPlanesSchema,
  type MeshPlane,
  type PlaneOptions,
} from '../design/mesh-planes'
import { meshSlabs, MeshSlabsSchema, type MeshSlab } from '../design/mesh-slabs'
import {
  overcutsOf,
  OvercutsSchema,
  SuggestedCutSchema,
  type Overcuts,
  type SuggestedCut,
} from '../design/reference-overcut'
import { meshHoles, MeshHolesSchema, type HoleOptions, type MeshHoles } from '../design/mesh-holes'
import {
  compareBoolean,
  compareHeightmap,
  withMatch,
  boardHeights,
  WasteLoopsSchema,
  type WasteLoops,
  CompareRawSchema,
  prepareReference,
  referenceHeightmaps,
  transformSoup,
  type ReferenceMap,
  type CompareMesh,
  type CompareRaw,
  type PreparedReference,
} from '../design/reference-compare'
import { signedDistances } from '../design/mesh-distance'
import { DIRECTIONS, type Direction, type StockSize } from '../geometry/face'
import { layFlatOfMesh } from '../design/reference-orient'
import { FEATURE_EDGE_DEG, featureEdges, meshSection, sectionChains } from '../design/mesh-section'
import {
  fitSection,
  FittedLoopSchema,
  type FittedLoop,
  type SectionFitOptions,
} from '../design/reference-section'
import { createStlParser, STL_LIMITS, StlPositions, type StlSummary } from '../design/stl'
import { svgImportTask } from '../import/svg/task'
import { dxfImportTask } from '../import/dxf/task'
import { stepImportTask } from '../import/step/task'
import {
  checkingNewToolpaths,
  type SetupCheckRequest,
  type SetupCheckResult,
} from '../plan/setup-check'
import { SetupCheckRequestSchema, SetupCheckResultSchema } from '../plan/setup-check-schema'
import { runSteps, type Steps } from './steps'
import { readFontTask } from '../text/font-task'
import {
  evaluatePart,
  evaluateStep,
  type PartAtStep,
  type PartEvaluation,
} from '../geometry/evaluate'
import type { PartGeometryInput } from '../geometry/model'
import { OperationCache } from '../geometry/operation-cache'
import { needsRegion2d } from '../geometry/operations'
import type { Region2dPort } from '../geometry/2d/port'
import {
  PartAtStepSchema,
  PartEvaluationSchema,
  PartGeometryInputSchema,
} from '../geometry/schemas'
import type { Toolpath } from '../toolpath/model'
import { generateRequest, GeneratorRequestSchema, type GeneratorRequest } from '../toolpath/request'
import { ToolpathSchema, ToolpathSpotSchema, ToolpathToolSchema } from '../toolpath/schemas'
import {
  simulateHeightmap,
  SIMULATE_CELL_MIN,
  type CutMap,
  type SimulateInput,
  type SimulateSetup,
} from '../toolpath/simulate'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { inProcessStock, type InProcessStockMesh } from '../stock/mesh'
import { measureOvercut, type OvercutInput, type OvercutResult } from '../stock/overcut'
import { MetricsKept } from '../stock/kept-metrics'
import { stockMetrics, type StockMetrics, type StockMetricsInput } from '../stock/plan-metrics'
import type { ZStamp } from '../stock/z-dexel'
import { columnsOf } from '../run/sim/columns'
import type { SimStart } from '../run/sim/column-map'
import { simulateStock, SnapshotCache } from '../stock/simulate-stock'
import { seedRequest } from '../stock/adaptive-seed'
import type { SetupFrame, StockQuery } from '../stock/query'
import {
  AIR_MARGIN,
  AIR_MARGIN_OTHER,
  mayHoldAir,
  trimAir,
  trimReach,
  trimRegion,
  undersideFrame,
  type AirMargin,
  type AirTrimOptions,
} from '../stock/air-trim'
import { OperationGeometrySchema, RegionSchema } from '../geometry/schemas'

/** A stock's box and, for a bar, its shape (DF1532). */
const StockBoxSchema = z.object({
  length: z.number().positive(),
  width: z.number().positive(),
  thickness: z.number().positive(),
  shape: z.literal('roundBar').exactOptional(),
})

/** Operations built by earlier evaluations in this worker (unchanged ones are not rebuilt). */
const operationCache = new OperationCache()

/**
 * Triangles of the solids the geometry worker's kernel keeps across evaluations (unchanged
 * operations' solids and the part after the clone layers, `SolidPort.kept`): ≈ 40–60 MB of WASM
 * heap. A Clones feature of 100 counterbored holes keeps ≈ 60 000 (its operations ≈ 27 000, the
 * part after its clone layers ≈ 31 000), so this holds a few of them; 150 000 before clone
 * layers (docs/architecture/geometry.md#wasm-lifetime-and-ownership, #clone-layers).
 */
export const KEPT_TRIANGLES = 300_000

/** `evaluatePart` in the geometry lane, inside one `withSolids` arena. */
export const geometryEvaluate: WorkerTask<PartGeometryInput, PartEvaluation> = {
  name: 'geometry.evaluate',
  lane: 'geometry',
  input: PartGeometryInputSchema,
  output: PartEvaluationSchema,
  timeoutMs: 10_000,
  transfer: (e) => [e.positions, e.indices, e.triangleSurface],
  run: (input, ctl) => inArena(evaluatePart, input, ctl),
}

/**
 * The part at a step (`stepInput`): `evaluateStep` in the same worker, so the operations' solids
 * are the ones the normal evaluation built. Doc: docs/architecture/workers.md#parts-at-a-step
 */
export const geometryPartAtStep: WorkerTask<PartGeometryInput, PartAtStep> = {
  name: 'geometry.partAtStep',
  lane: 'geometry',
  input: PartGeometryInputSchema,
  output: PartAtStepSchema,
  timeoutMs: 10_000,
  transfer: (e) => [e.positions, e.indices, e.triangleSurface],
  run: (input, ctl) => inArena(evaluateStep, input, ctl),
}

async function inArena<T>(
  evaluate: (...args: Parameters<typeof evaluatePart>) => AppResult<T>,
  input: PartGeometryInput,
  ctl: TaskControl,
): AsyncAppResult<T> {
  const kernel = await ctl.solids()
  if (kernel.isErr()) return Err(kernel.unwrapErr())
  // the 2D port only when a shape operation needs it (general shapes, G1)
  let region2d: Region2dPort | undefined
  if (needsRegion2d(input)) {
    const port = ctl.region2d()
    if (port.isErr()) return Err(port.unwrapErr())
    region2d = port.unwrap()
  }
  const solids = kernel.unwrap()
  solids.keepSolids(KEPT_TRIANGLES)
  return solids.withSolids((s) => evaluate(input, s, ctl.steps, region2d, operationCache))
}

/** The toolpath of one plan operation (`GeneratorRequest`) in the toolpath lane. */
export const toolpathGenerate: WorkerTask<GeneratorRequest, Toolpath> = {
  name: 'toolpath.generate',
  lane: 'toolpath',
  input: GeneratorRequestSchema,
  output: ToolpathSchema,
  timeoutMs: 60_000,
  run: (request, ctl) => {
    const r = generateRequest(request, ctl.steps, ctl.region2d)
    // the job keeps a failure as data (stack dropped, plan.toolpath.generate); the log keeps it
    // whole, the one place it is reported
    if (r.isErr() && r.unwrapErr().code !== 'op.aborted') {
      const e = r.unwrapErr()
      ctl.log[e.severity]({ err: e.toJSON() }, 'toolpath generation failed')
    }
    return r
  },
}

const xyz = z.object({ x: z.number(), y: z.number(), z: z.number() })
export const StlSummarySchema: z.ZodType<StlSummary> = z.object({
  format: z.enum(['binary', 'ascii']),
  triangles: z.number().int().positive(),
  bounds: z.object({ min: xyz, max: xyz }),
  closed: z.boolean(),
})

/**
 * Parses a local STL file (a project asset) streamed through `ctl.files`, one step per chunk;
 * only the summary leaves the worker (docs/modes/reference-model.md#stl-parser-task-r2).
 */
export const stlParse: WorkerTask<{ path: string }, StlSummary> = {
  name: 'reference.parseStl',
  lane: 'geometry',
  input: z.object({ path: z.string().min(1) }),
  output: StlSummarySchema,
  timeoutMs: 120_000,
  async run({ path }, ctl) {
    const opened = await ctl.files.open(path)
    if (opened.isErr()) return opened
    const { size, chunks } = opened.unwrap()
    const created = createStlParser(size)
    if (created.isErr()) return created
    const parser = created.unwrap()
    const read = await tryAsync(
      async (): Promise<AppResult<StlSummary>> => {
        let done = 0
        for await (const chunk of chunks) {
          const step = ctl.steps.step({ done, total: size, label: 'Reading STL' })
          if (step.isErr()) return step
          const pushed = parser.push(chunk)
          if (pushed.isErr()) return pushed
          done += chunk.length
        }
        return parser.finish()
      },
      'persist.io',
      'reading the STL file failed',
    )
    return read.isOk() ? read.unwrap() : Err(read.unwrapErr().withContext('reference.parseStl'))
  },
}

/**
 * The triangles of an STL for the reference ghost: 9 float32 per triangle, source units, and its
 * feature edges (6 float32 per segment, source units; task U3 moved them off the renderer thread).
 */
export interface StlMesh {
  readonly positions: Float32Array
  readonly edges: Float32Array
}

/** Reads a stored reference's triangles with the streamed parser, one step per chunk. */
async function readStlPositions(
  path: string,
  triangles: number,
  ctl: TaskControl,
  where: string,
): Promise<AppResult<Float32Array>> {
  const opened = await ctl.files.open(path)
  if (opened.isErr()) return opened
  const { size, chunks } = opened.unwrap()
  const keep = new StlPositions(triangles)
  const created = createStlParser(size, STL_LIMITS, keep.add)
  if (created.isErr()) return created
  const parser = created.unwrap()
  const read = await tryAsync(
    async (): Promise<AppResult<Float32Array>> => {
      let done = 0
      for await (const chunk of chunks) {
        const step = ctl.steps.step({ done, total: size, label: 'Reading STL' })
        if (step.isErr()) return step
        const pushed = parser.push(chunk)
        if (pushed.isErr()) return pushed
        done += chunk.length
      }
      return parser.finish().map(() => keep.positions())
    },
    'persist.io',
    'reading the STL file failed',
  )
  return read.isOk() ? read.unwrap() : Err(read.unwrapErr().withContext(where))
}

const StlReadSchema = z.object({
  path: z.string().min(1),
  triangles: z.number().int().positive().max(STL_LIMITS.maxTriangles),
})

/**
 * Reads a stored reference's triangles for the viewport ghost (task R3,
 * docs/modes/reference-model.md#ghost-mesh-task-r3): the same streamed parser as `stlParse`, with
 * a sink that keeps every triangle. `triangles` (the record's count) sizes the buffer once. The
 * feature edges (`featureEdges`) are found here too (U3), so the renderer thread does not; both
 * buffers are transferred to the host, never cloned.
 */
export const stlMesh: WorkerTask<{ path: string; triangles: number }, StlMesh> = {
  name: 'reference.meshStl',
  lane: 'geometry',
  input: StlReadSchema,
  output: z.object({ positions: z.instanceof(Float32Array), edges: z.instanceof(Float32Array) }),
  timeoutMs: 120_000,
  transfer: (m) => [m.positions, m.edges],
  async run({ path, triangles }, ctl) {
    const read = await readStlPositions(path, triangles, ctl, 'reference.meshStl')
    if (read.isErr()) return read
    const positions = read.unwrap()
    return featureEdges(positions, FEATURE_EDGE_DEG, ctl.steps).map((edges) => ({
      positions,
      edges,
    }))
  },
}

/**
 * The normal of the face "lay flat" puts down (DF1615, `layFlatOfMesh`), null without a flat one.
 * Doc: docs/modes/import.md#bodies-parts-and-orientation
 */
export const stlFlatFace: WorkerTask<
  { path: string; triangles: number },
  { normal: readonly [number, number, number] | null }
> = {
  name: 'reference.flatFaceStl',
  lane: 'geometry',
  input: StlReadSchema,
  output: z.object({ normal: z.tuple([z.number(), z.number(), z.number()]).nullable() }),
  timeoutMs: 120_000,
  async run({ path, triangles }, ctl) {
    const read = await readStlPositions(path, triangles, ctl, 'reference.flatFaceStl')
    return read.map((soup) => ({ normal: layFlatOfMesh(soup) ?? null }))
  },
}

/**
 * The last reference mesh read by the section and levels tasks, kept in the worker: a new depth
 * or face does not read the file again.
 */
let keptMesh: { readonly path: string; readonly positions: Float32Array } | undefined

/**
 * Holes found on the kept mesh by face matrix and options (DF60 P3): a scale change reads the
 * same faces again (`reference.featureBelowTool`), so they are not cut again. Cleared with the mesh.
 */
const keptHoles = new Map<string, MeshHoles>()
const KEPT_HOLES_MAX = 24

async function referencePositions(
  path: string,
  triangles: number,
  ctl: TaskControl,
  where: string,
): Promise<AppResult<Float32Array>> {
  if (keptMesh?.path !== path) {
    const read = await readStlPositions(path, triangles, ctl, where)
    if (read.isErr()) return read
    keptMesh = { path, positions: read.unwrap() }
    keptHoles.clear()
    keptCompare = undefined
    keptMissing = undefined
  }
  return Ok(keptMesh.positions)
}

/**
 * The kept mesh placed for compares (DF60 P5 performance): welded, outward, its volume and BVH,
 * for the last placement; a compare after a design edit reuses it, and the kernel keeps the
 * reference solid under `key` (`SolidPort.kept`). Cleared with the mesh.
 */
let keptCompare: { readonly key: string; readonly reference: PreparedReference } | undefined

/**
 * The missing pieces over the threshold of the last boolean compare, for the overlay's volumes
 * (`reference.compareView`), by reference key, part hash and threshold.
 */
let keptMissing: { readonly key: string; readonly soup: Float32Array } | undefined

async function preparedReference(
  input: { path: string; triangles: number; matrix: readonly number[] },
  ctl: TaskControl,
  where: string,
): Promise<AppResult<{ key: string; reference: PreparedReference }>> {
  const read = await referencePositions(input.path, input.triangles, ctl, where)
  if (read.isErr()) return read
  const key = `reference.compare:${input.path}:${input.matrix.join(',')}`
  if (keptCompare?.key !== key)
    keptCompare = { key, reference: prepareReference(read.unwrap(), input.matrix) }
  return Ok(keptCompare)
}

/**
 * A hash of a part mesh's positions (two 32-bit FNV-1a over the float bits): the compare and
 * the overlay's view of one evaluation agree on it.
 */
export function positionsHash(positions: Float32Array): string {
  const words = new Uint32Array(positions.buffer, positions.byteOffset, positions.length)
  let a = 0x811c9dc5
  let b = 0x01000193 ^ words.length
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    a = Math.imul(a ^ w, 0x01000193)
    b = Math.imul(b ^ ((w >>> 16) | (w << 16)), 0x5bd1e995)
  }
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}:${words.length}`
}

/** A Float32Array from any realm (a jsdom test's arrays fail `instanceof` across realms). */
const FLOAT32 = z.custom<Float32Array>(
  (v) => Object.prototype.toString.call(v) === '[object Float32Array]',
  'expected a Float32Array',
)

export interface SectionInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the face frame (mm), the plane normal third. */
  readonly matrix: readonly number[]
  /** The plane's height in the face frame (mm): the face's level minus the section depth. */
  readonly level: number
  /** Also chain, orient and fit the loops (DF60 P1; mm, degrees). */
  readonly fit?: SectionFitOptions | undefined
}

export interface SectionOutput {
  readonly segments: Float32Array
  readonly loops?: readonly FittedLoop[] | undefined
}

/**
 * The reference section (task U3, docs/modes/design-v0.3.md#measure-and-snap): a stored
 * reference's mesh cut by a face-parallel plane, as segments in the face frame (mm), and with
 * `fit` the fitted loops (DF60 P1, docs/modes/reference-tools.md#section). The mesh is read once
 * per file and kept for the next depth; only the segments and loops leave the worker.
 */
export const referenceSection: WorkerTask<SectionInput, SectionOutput> = {
  name: 'reference.section',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    level: z.number(),
    fit: z
      .object({ tolerance: z.number().positive(), cornerAngle: z.number().positive() })
      .optional(),
  }),
  output: z.object({
    segments: FLOAT32,
    loops: z.array(FittedLoopSchema).readonly().optional(),
  }),
  timeoutMs: 120_000,
  transfer: (r) => [r.segments],
  async run({ path, triangles, matrix, level, fit }, ctl) {
    const read = await referencePositions(path, triangles, ctl, 'reference.section')
    if (read.isErr()) return read
    const positions = read.unwrap()
    const segments = meshSection(positions, matrix, level, ctl.steps)
    if (segments.isErr()) return segments
    if (fit === undefined) return Ok({ segments: segments.unwrap() })
    const chains = sectionChains(positions, matrix, level, ctl.steps)
    if (chains.isErr()) return chains
    return Ok({ segments: segments.unwrap(), loops: fitSection(chains.unwrap(), fit) })
  },
}

export interface LevelsInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the face frame (mm), the face at w = 0. */
  readonly matrix: readonly number[]
  readonly options: LevelOptions
}

/** The depth levels of a stored reference seen from a face (DF60 P1, `meshLevels`). */
export const referenceLevels: WorkerTask<LevelsInput, MeshLevels> = {
  name: 'reference.levels',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    options: z.object({
      minArea: z.number().nonnegative(),
      limit: z.number().int().positive(),
      sides: z.enum(['both', 'face']),
      extent: z.number(),
    }),
  }),
  output: MeshLevelsSchema,
  timeoutMs: 120_000,
  async run({ path, triangles, matrix, options }, ctl) {
    const read = await referencePositions(path, triangles, ctl, 'reference.levels')
    if (read.isErr()) return read
    return meshLevels(read.unwrap(), matrix, options, ctl.steps)
  },
}

export interface PlanesInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the face frame (mm), the face at w = 0. */
  readonly matrix: readonly number[]
  readonly options: PlaneOptions
}

/** The flat tilted faces of a stored reference seen from a face (DIR8, `meshPlanes`). */
export const referencePlanes: WorkerTask<PlanesInput, readonly MeshPlane[]> = {
  name: 'reference.planes',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    options: z.object({
      minArea: z.number().nonnegative(),
      limit: z.number().int().positive(),
      fit: z.object({ tolerance: z.number().positive(), cornerAngle: z.number().positive() }),
      triangle: z.number().int().nonnegative().optional(),
    }),
  }),
  output: MeshPlanesSchema,
  timeoutMs: 120_000,
  async run({ path, triangles, matrix, options }, ctl) {
    const read = await referencePositions(path, triangles, ctl, 'reference.planes')
    if (read.isErr()) return read
    return meshPlanes(read.unwrap(), matrix, options, ctl.steps)
  },
}

export interface SlabsInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the face frame (mm), the face at w = 0. */
  readonly matrix: readonly number[]
  /** Below the face (mm). */
  readonly depths: readonly number[]
}

/** A stored reference's exact volume above each depth, and its area there (`meshSlabs`). */
export const referenceSlabs: WorkerTask<SlabsInput, readonly MeshSlab[]> = {
  name: 'reference.slabs',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    depths: z.array(z.number()),
  }),
  output: MeshSlabsSchema,
  timeoutMs: 120_000,
  async run({ path, triangles, matrix, depths }, ctl) {
    const read = await referencePositions(path, triangles, ctl, 'reference.slabs')
    if (read.isErr()) return read
    return meshSlabs(read.unwrap(), matrix, depths, ctl.steps)
  },
}

export interface OvercutsInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the face frame (mm), the face at w = 0. */
  readonly matrix: readonly number[]
  readonly cuts: readonly SuggestedCut[]
}

/** What suggested cuts would take of a stored reference (`overcutsOf`, import.md). */
export const referenceOvercuts: WorkerTask<OvercutsInput, Overcuts> = {
  name: 'reference.overcuts',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    cuts: z.array(SuggestedCutSchema),
  }),
  output: OvercutsSchema,
  timeoutMs: 120_000,
  async run({ path, triangles, matrix, cuts }, ctl) {
    const read = await referencePositions(path, triangles, ctl, 'reference.overcuts')
    if (read.isErr()) return read
    const kernel = await ctl.solids()
    if (kernel.isErr()) return Err(kernel.unwrapErr())
    const r = overcutsOf(kernel.unwrap(), read.unwrap(), matrix, cuts, ctl.steps)
    // a mesh the library refuses is read by its sections, as an open one is
    if (r.isErr() && r.unwrapErr().code === 'geometry.evaluation') return Ok({ kind: 'open' })
    return r
  },
}

export interface HolesInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the face frame (mm), the face at w = 0. */
  readonly matrix: readonly number[]
  readonly options: HoleOptions
}

/** The holes of a stored reference seen from a face (DF60 P3, `meshHoles`). */
export const referenceHoles: WorkerTask<HolesInput, MeshHoles> = {
  name: 'reference.holes',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    options: z.object({
      maxDiameter: z.number().positive(),
      limit: z.number().int().positive(),
    }),
  }),
  output: MeshHolesSchema,
  timeoutMs: 120_000,
  async run({ path, triangles, matrix, options }, ctl) {
    const read = await referencePositions(path, triangles, ctl, 'reference.holes')
    if (read.isErr()) return read
    const key = JSON.stringify([matrix, options])
    const kept = keptHoles.get(key)
    if (kept !== undefined) return Ok(kept)
    const r = meshHoles(read.unwrap(), matrix, options, ctl.steps)
    if (r.isOk()) {
      if (keptHoles.size >= KEPT_HOLES_MAX) keptHoles.clear()
      keptHoles.set(key, r.unwrap())
    }
    return r
  },
}

/** A Uint32Array from any realm (see `FLOAT32`). */
const UINT32 = z.custom<Uint32Array>(
  (v) => Object.prototype.toString.call(v) === '[object Uint32Array]',
  'expected a Uint32Array',
)
const UINT16 = z.custom<Uint16Array>(
  (v) => Object.prototype.toString.call(v) === '[object Uint16Array]',
  'expected a Uint16Array',
)

export interface CompareInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the part frame (mm). */
  readonly matrix: readonly number[]
  readonly part: CompareMesh
  readonly threshold: number
  readonly stock: StockSize
  /** Faces the design's operations use, for the height maps. */
  readonly directions: readonly Direction[]
  /** The offcut sides of the through profiles with tabs: a frame held by tabs is not extra (DF90). */
  readonly waste?: WasteLoops | undefined
  /** Also what the match check needs: `CompareRaw.shared` and the pieces' `facet`. */
  readonly match?: true | undefined
}

/**
 * The design against its reference (DF60 P4, docs/modes/reference-tools.md#method-rt-f): the
 * kept reference mesh placed in the part frame and the evaluated part mesh; booleans when the
 * welded reference is closed and the library takes it, else height maps. Only the regions'
 * summaries leave the worker.
 */
export const referenceCompare: WorkerTask<CompareInput, CompareRaw> = {
  name: 'reference.compare',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    part: z.object({ positions: FLOAT32, indices: UINT32, triangleSurface: UINT32 }),
    threshold: z.number().positive(),
    stock: StockBoxSchema,
    directions: z.array(z.enum(DIRECTIONS)),
    waste: WasteLoopsSchema.optional(),
    match: z.literal(true).optional(),
  }),
  output: CompareRawSchema,
  timeoutMs: 120_000,
  async run(input, ctl) {
    const prepared = await preparedReference(input, ctl, 'reference.compare')
    if (prepared.isErr()) return prepared
    const { key, reference } = prepared.unwrap()
    const placed = reference.placed
    const opts = { threshold: input.threshold, stock: input.stock, directions: input.directions }
    const finished = (r: AppResult<CompareRaw>) =>
      input.match === true
        ? r.map((raw) => withMatch(raw, reference, input.part, input.stock, input.threshold))
        : r
    if (!reference.closed)
      return finished(
        compareHeightmap(placed, input.part, opts, ctl.steps, 'the reference mesh is open'),
      )
    const kernel = await ctl.solids()
    if (kernel.isErr()) return Err(kernel.unwrapErr())
    const solids = kernel.unwrap()
    // the reference solid is kept with the evaluation's solids (one budget, least recently used)
    solids.keepSolids(KEPT_TRIANGLES)
    const missingKey = `${key}|${positionsHash(input.part.positions)}|${input.threshold}`
    const r = compareBoolean(solids, reference, input.part, input.threshold, ctl.steps, {
      keepAs: key,
      waste: input.waste,
      ...(input.match === true ? { heights: boardHeights(reference, input.stock) } : {}),
      onMissing: (soup) => {
        keptMissing = { key: missingKey, soup }
      },
    })
    if (r.isOk() || r.unwrapErr().code !== 'geometry.evaluation') return finished(r)
    return finished(
      compareHeightmap(
        placed,
        input.part,
        opts,
        ctl.steps,
        `the solid library refused the meshes (${r.unwrapErr().message})`,
      ),
    )
  },
}

export interface CompareViewInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the part frame (mm). */
  readonly matrix: readonly number[]
  /** The part mesh's vertices as the window draws them (part frame, mm). */
  readonly positions: Float32Array
  /** The threshold of the compare whose missing pieces to return. */
  readonly threshold: number
}

export interface CompareViewOutput {
  /** Signed distance per vertex of `positions` to the reference: + extra, − missing (mm). */
  readonly distances: Float32Array
  /**
   * The missing pieces over the threshold (soup, part frame) when the last boolean compare in
   * this worker was of this mesh, reference and threshold; absent otherwise.
   */
  readonly missing?: Float32Array | undefined
}

/**
 * What the compare overlay draws (DF60 P5, docs/modes/reference-tools.md#overlay-ui): the signed
 * distance of each part vertex to the placed reference (the kept BVH) and the missing pieces the
 * last compare of the same mesh kept. Window plumbing only (RT-G): agents get the regions.
 */
export const referenceCompareView: WorkerTask<CompareViewInput, CompareViewOutput> = {
  name: 'reference.compareView',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    positions: FLOAT32,
    threshold: z.number().positive(),
  }),
  output: z.object({ distances: FLOAT32, missing: FLOAT32.optional() }),
  timeoutMs: 120_000,
  transfer: (r) => (r.missing === undefined ? [r.distances] : [r.distances, r.missing]),
  async run(input, ctl) {
    const prepared = await preparedReference(input, ctl, 'reference.compareView')
    if (prepared.isErr()) return prepared
    const { key, reference } = prepared.unwrap()
    const step = ctl.steps.step({ done: 0, total: 1, label: 'Measuring the part' })
    if (step.isErr()) return step
    const distances = signedDistances(reference.bvh, input.positions, !reference.closed)
    const missingKey = `${key}|${positionsHash(input.positions)}|${input.threshold}`
    // a copy: the kept soup must survive the transfer
    const missing = keptMissing?.key === missingKey ? keptMissing.soup.slice() : undefined
    return Ok({ distances, ...(missing === undefined ? {} : { missing }) })
  },
}

const V3 = z.tuple([z.number(), z.number(), z.number()]).readonly()

/** A plan's toolpaths per setup as the simulated cut and the stock model take them. */
const SimulateInputSchema = z.object({
  stock: StockBoxSchema,
  cell: z.number().min(SIMULATE_CELL_MIN).optional(),
  setups: z.array(
    z.object({
      direction: z.enum(DIRECTIONS),
      rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
      zero: z.tuple([z.number(), z.number()]).readonly().optional(),
      // stock model SM-10c: a tilted setup's frame and footprint
      tilt: z
        .object({
          frame: z.object({ origin: V3, u: V3, v: V3, n: V3 }),
          size: z.tuple([z.number(), z.number()]).readonly(),
        })
        .optional(),
      toolpaths: z.array(z.object({ tool: ToolpathToolSchema, toolpath: ToolpathSpotSchema })),
    }),
  ),
})

/** C4's as-cut stamps (`ZStamp`). */
const ZStampSchema = z.object({
  unit: z.string(),
  direction: z.enum(['+z', '-z']),
  region: z.union([z.literal('face'), RegionSchema]),
  floor: z.number(),
  on: z.number(),
})

/**
 * Stock model SM-5: snapshots of the truth at operation boundaries, kept by this worker between
 * runs (in memory only), so an edit of a later operation re-sweeps from the boundary before it.
 */
const stockSnapshots = new SnapshotCache()
/** What the plan statistics keep between two sweeps (DF1504). */
const metricsKept = new MetricsKept()

export interface InProcessStockTaskInput {
  readonly simulate: SimulateInput
  readonly stamps: readonly ZStamp[]
}

/**
 * The in-process stock display (cut-state C5, stock model SM-5,
 * docs/architecture/stock-model.md#where-it-runs): the plan's already-cut toolpaths swept into
 * the truth (`simulateStock`, resuming from the worker's snapshots), C4's stamps lowered in, the
 * solid meshed; the mesh is transferred to the host, which copies it to the window.
 */
export const stockInProcessTask: WorkerTask<InProcessStockTaskInput, InProcessStockMesh> = {
  name: 'stock.inProcess',
  lane: 'toolpath',
  input: z.object({ simulate: SimulateInputSchema, stamps: z.array(ZStampSchema) }),
  output: z.object({ positions: FLOAT32, indices: UINT32 }),
  timeoutMs: 120_000,
  transfer: (m) => [m.positions, m.indices],
  run: (input, ctl) =>
    inProcessStock(input.simulate, input.stamps, { cache: stockSnapshots, steps: ctl.steps }),
}

export interface StockStartTaskInput extends InProcessStockTaskInput {
  /** The simulated stock's grid (`ColumnMap`): the truth is swept at its cell. */
  readonly nu: number
  readonly nv: number
}

/**
 * "As cut so far" (DF227 SM8, stock model SM-5): the truth of the plan's already-cut toolpaths at
 * the simulated stock's cell, read into its column heights (`columnsOf`); transferred.
 */
export const stockStartTask: WorkerTask<StockStartTaskInput, SimStart> = {
  name: 'stock.start',
  lane: 'toolpath',
  input: z.object({
    simulate: SimulateInputSchema,
    stamps: z.array(ZStampSchema),
    nu: z.number().int().positive(),
    nv: z.number().int().positive(),
  }),
  output: z.object({ top: FLOAT32, under: FLOAT32 }) as unknown as z.ZodType<SimStart>,
  timeoutMs: 120_000,
  transfer: (s) => [s.top, s.under],
  run(input, ctl) {
    const sim = simulateStock(input.simulate, {
      stamps: input.stamps,
      cache: stockSnapshots,
      steps: ctl.steps,
    })
    if (sim.isErr()) return sim
    const start = columnsOf(sim.unwrap().model, input.nu, input.nv, input.simulate.stock.thickness)
    return start === undefined
      ? fail('internal.unexpected', 'the stock model is not the simulated stock grid', {
          where: 'stock.start',
        })
      : Ok(start)
  },
}

/**
 * The truth's optimisation metrics (stock model SM-11,
 * docs/architecture/stock-model.md#optimisation-metrics-sm-11): per measured operation its air
 * feed, removed volume and load on each face's height field, and the truth's volume after the plan
 * (`simulateStock`, resuming from this worker's snapshots). The host keeps the results by key.
 */
export const planMetricsTask: WorkerTask<StockMetricsInput, StockMetrics> = {
  name: 'plan.metrics',
  lane: 'toolpath',
  input: z.object({
    simulate: SimulateInputSchema,
    measure: z.array(z.string().nullable()),
    stamps: z.array(ZStampSchema),
  }),
  output: z.object({
    cell: z.number(),
    operations: z.array(
      z.object({
        planOperationId: z.string(),
        air: z.object({
          feed: z.number(),
          air: z.number(),
          cuttingAir: z.number(),
          seconds: z.number(),
        }),
        removed: z.number(),
        load: z.object({ mean: z.number(), cv: z.number() }).nullable(),
      }),
    ),
    volume: z.number(),
  }),
  timeoutMs: 240_000,
  run: (input, ctl) =>
    stockMetrics(input, { cache: stockSnapshots, steps: ctl.steps, kept: metricsKept }),
}

const OvercutFrameSchema = z.object({
  min: z.tuple([z.number(), z.number()]).readonly(),
  max: z.tuple([z.number(), z.number()]).readonly(),
})

/** What a setup's program removes that the design keeps (docs/architecture/stock-model.md#overcut-check). */
export const planOvercutTask: WorkerTask<OvercutInput, OvercutResult> = {
  name: 'plan.overcut',
  lane: 'toolpath',
  input: z.object({
    stock: SimulateInputSchema.shape.stock,
    setup: SimulateInputSchema.shape.setups.element,
    give: z.array(
      z.strictObject({
        side: z.number(),
        depth: z.number(),
        rings: z.array(z.strictObject({ at: V3, from: z.number(), to: z.number() })).optional(),
      }),
    ),
    before: z
      .object({ setups: SimulateInputSchema.shape.setups, stamps: z.array(ZStampSchema) })
      .exactOptional(),
    part: z.object({ positions: FLOAT32, indices: UINT32, tab: z.instanceof(Uint16Array) }),
    parts: z.array(
      z.object({
        frame: OvercutFrameSchema.optional(),
        outlines: z.array(OperationGeometrySchema),
      }),
    ),
    others: z.array(OvercutFrameSchema),
  }),
  output: z.object({
    cell: z.number(),
    overcuts: z.array(
      z.object({
        into: z.enum(['tab', 'other']).exactOptional(),
        toolpath: z.number(),
        at: V3,
        depth: z.number(),
        width: z.number(),
        area: z.number(),
      }),
    ),
  }),
  timeoutMs: 240_000,
  run: (input, ctl) => measureOvercut(input, { cache: stockSnapshots, steps: ctl.steps }),
}

/** SM-8: the truth before an operation that reads it, and the request to seed. */
export interface ToolpathSeedTaskInput {
  readonly request: GeneratorRequest
  /** The part's stock and the operation's setup face (the request's face frame). */
  readonly stock: StockSize
  readonly direction: Direction
  /** This plan's earlier operations not yet cut (exact). */
  readonly plan?: SimulateInput
  /** What earlier runs cut: the cut operations' toolpaths and C4's as-cut stamps. */
  readonly runs?: SimulateInput
  readonly stamps: readonly ZStamp[]
}

/**
 * Adaptive seeding (stock model SM-8, docs/architecture/stock-model.md#adaptive-seeding-sm-8):
 * the truth before a plan operation whose pass reads it (adaptive clearing after a rest), swept
 * from the earlier operations' toolpaths (resuming from this worker's snapshots), and its request
 * with each such pass's seed (`seedRequest`). The host keys the cache on the seeded request
 * (early cutoff) before it asks `toolpath.generate`.
 */
export const toolpathSeedTask: WorkerTask<ToolpathSeedTaskInput, GeneratorRequest> = {
  name: 'toolpath.seed',
  lane: 'toolpath',
  input: z.object({
    request: GeneratorRequestSchema,
    stock: StockBoxSchema,
    direction: z.enum(DIRECTIONS),
    plan: SimulateInputSchema.exactOptional(),
    runs: SimulateInputSchema.exactOptional(),
    stamps: z.array(ZStampSchema),
  }),
  output: GeneratorRequestSchema,
  timeoutMs: 120_000,
  run(input, ctl) {
    const port = ctl.region2d()
    if (port.isErr()) return port
    const truth: { plan?: StockQuery; runs?: StockQuery } = {}
    if (input.plan !== undefined) {
      const got = simulateStock(input.plan, { stamps: [], cache: stockSnapshots, steps: ctl.steps })
      if (got.isErr()) return Err(got.unwrapErr())
      truth.plan = got.unwrap().model
    }
    if (input.runs !== undefined) {
      const got = simulateStock(input.runs, {
        stamps: input.stamps,
        cache: stockSnapshots,
        steps: ctl.steps,
      })
      if (got.isErr()) return Err(got.unwrapErr())
      truth.runs = got.unwrap().model
    }
    return seedRequest(input.request, {
      port: port.unwrap(),
      truth,
      stock: input.stock,
      direction: input.direction,
    })
  },
}

/**
 * The simulated cut (v0.4 follow-up V2, docs/modes/deviation.md#implementation-s9-v2): the cut
 * map per setup direction from the plan's toolpaths (in their setups' WCS, machining order), on
 * the reference map's face-frame grid. The maps are transferred to the host; the compare job
 * reduces them to statistics and regions (DV-C). Toolpaths get the spot check: a plan's programs
 * are tens of thousands of moves, and they come from the host's own cache.
 */
export const simulateHeightmapTask: WorkerTask<SimulateInput, CutMap[]> = {
  name: 'simulate.heightmap',
  lane: 'toolpath',
  input: SimulateInputSchema,
  output: z.array(
    z.object({
      direction: z.enum(DIRECTIONS),
      cell: z.number(),
      nu: z.number().int().positive(),
      nv: z.number().int().positive(),
      h: FLOAT32,
      by: UINT16,
    }),
  ),
  timeoutMs: 120_000,
  transfer: (maps) => maps.flatMap((m) => [m.h, m.by]),
  run: (input, ctl) => simulateHeightmap(input, ctl.steps),
}

export interface ReferenceHeightmapInput {
  readonly path: string
  readonly triangles: number
  /** Column-major 4 × 4: source units → the part frame (mm). */
  readonly matrix: readonly number[]
  readonly stock: StockSize
  readonly directions: readonly Direction[]
  readonly cell: number
}

/**
 * The reference maps for the simulated-cut compare (V3, docs/modes/deviation.md#height-map-method):
 * the kept mesh placed in the part frame, its first surface per cell centre seen from each face,
 * on the cut map's grid. Transferred to the host, which subtracts the cut maps.
 */
export const referenceHeightmapTask: WorkerTask<ReferenceHeightmapInput, ReferenceMap[]> = {
  name: 'reference.heightmap',
  lane: 'geometry',
  input: StlReadSchema.extend({
    matrix: z.array(z.number()).length(16),
    stock: StockBoxSchema,
    directions: z.array(z.enum(DIRECTIONS)),
    cell: z.number().min(SIMULATE_CELL_MIN),
  }),
  output: z.array(
    z.object({
      direction: z.enum(DIRECTIONS),
      cell: z.number(),
      nu: z.number().int().positive(),
      nv: z.number().int().positive(),
      h: FLOAT32,
    }),
  ),
  timeoutMs: 120_000,
  transfer: (maps) => maps.map((m) => m.h),
  async run(input, ctl) {
    const read = await referencePositions(input.path, input.triangles, ctl, 'reference.heightmap')
    if (read.isErr()) return read
    const placed = transformSoup(read.unwrap(), input.matrix)
    return referenceHeightmaps(placed, input.stock, input.directions, input.cell, ctl.steps)
  },
}

/** SM-13: a generated toolpath and the truth before its operation. */
export interface ToolpathTrimTaskInput {
  readonly toolpath: Toolpath
  /** The plan's earlier operations (already cut ones too), swept as the truth before it. */
  readonly simulate: SimulateInput
  /** DF1179: per setup of `simulate`, whether it is this operation's own. */
  readonly own: readonly boolean[]
  readonly stamps: readonly ZStamp[]
  /** The toolpath's frame (its setup's WCS) in the stock frame. */
  readonly frame: SetupFrame
  /**
   * An earlier cut goes through (a freed piece may lie in its kerf): emptied rays read as the face
   * (`HeightFieldOptions.pinEmptied`).
   */
  readonly pinned: boolean
  /** DF1179: the operation cuts its part free: its last levels stay as they are (`underside`). */
  readonly loose: boolean
  readonly options: Omit<AirTrimOptions, 'field' | 'stock' | 'ownField' | 'underside'>
}

/** The trimmed toolpath; absent: nothing to trim, the toolpath stays as it is. */
export interface ToolpathTrimTaskResult {
  readonly trimmed?: Toolpath
}

/**
 * Air-cut trimming (stock model SM-13, docs/architecture/stock-model.md#air-cut-trimming-sm-13):
 * first whether the earlier cuts can hold air at all (`mayHoldAir`, on this lane since DF1327);
 * then the truth before a plan operation swept from the earlier operations' toolpaths (resuming
 * from this worker's snapshots, as `toolpath.seed`), read as the `upper` field in the operation's
 * WCS, and its toolpath's air re-linked (`trimAir`). No field in that frame: nothing to trim.
 */
export const toolpathTrimTask: WorkerTask<ToolpathTrimTaskInput, ToolpathTrimTaskResult> = {
  name: 'toolpath.trim',
  lane: 'toolpath',
  input: z.object({
    toolpath: ToolpathSchema,
    simulate: SimulateInputSchema,
    own: z.array(z.boolean()),
    stamps: z.array(ZStampSchema),
    frame: z.object({ origin: V3, u: V3, v: V3, n: V3 }),
    pinned: z.boolean(),
    loose: z.boolean(),
    options: z.object({
      tool: ToolpathToolSchema,
      maxFeed: z.number().positive().exactOptional(),
      margin: z.object({ xy: z.number(), z: z.number() }).exactOptional(),
      envelope: z
        .array(
          z.object({
            part: z.enum(['shank', 'nut', 'body']),
            radius: z.number(),
            zFrom: z.number(),
            zTo: z.number().exactOptional(),
          }),
        )
        .exactOptional(),
      workholding: z
        .object({
          zones: z.array(
            z.object({
              footprint: z.union([
                z.object({
                  kind: z.literal('polygon'),
                  points: z.array(z.tuple([z.number(), z.number()])),
                }),
                z.object({
                  kind: z.literal('circle'),
                  center: z.tuple([z.number(), z.number()]),
                  radius: z.number(),
                }),
              ]),
              zMax: z.number(),
            }),
          ),
          margin: z.number(),
          radius: z.number(),
        })
        .exactOptional(),
      maxFeedRate: V3.exactOptional(),
      planner: z
        .object({
          acceleration: V3,
          junctionDeviation: z.number(),
          arcTolerance: z.number(),
          blocks: z.number().int().exactOptional(),
          rxBytes: z.number().int().exactOptional(),
        })
        .exactOptional(),
    }),
  }),
  output: z.object({ trimmed: ToolpathSchema.exactOptional() }),
  timeoutMs: 120_000,
  run(input, ctl) {
    const swept = sweptForTrim(input, ctl.steps)
    if (swept === undefined) return Ok({})
    // a side or tilted operation reads the truth through every family (a Z-only model has no
    // side family to read a side face through)
    const axisZ = Math.abs(Math.abs(input.frame.n[2]) - 1) < 1e-9
    const read = (simulate: SimulateInput, stamps: readonly ZStamp[]) =>
      simulateStock(simulate, {
        stamps,
        cache: stockSnapshots,
        steps: ctl.steps,
        ...(axisZ ? {} : { families: 'xyz' as const }),
      }).map(({ model }) => ({
        stock: model.stock,
        field: model.heightField(input.frame, { mode: 'upper', pinEmptied: input.pinned }),
        under: input.loose
          ? model.heightField(undersideFrame(input.frame), { mode: 'upper' })
          : undefined,
      }))
    // first: `simulate` starts with the same cuts and resumes from their snapshot
    const own = swept.own === undefined ? undefined : read(swept.own, [])
    if (own?.isErr() === true) return Err(own.unwrapErr())
    const all = read(swept.all, input.stamps)
    if (all.isErr()) return Err(all.unwrapErr())
    const { stock, field, under } = all.unwrap()
    if (field === undefined || (input.loose && under === undefined)) return Ok({})
    const ownField = own?.unwrap().field
    const trimmed = trimAir(input.toolpath, {
      ...input.options,
      field,
      stock,
      ...(ownField === undefined ? {} : { ownField }),
      ...(under === undefined ? {} : { underside: under }),
    })
    return Ok(trimmed === input.toolpath ? {} : { trimmed })
  },
}

/**
 * What the trim sweeps: all the earlier cuts, and (DF1179) this setup's own apart where they can
 * prove anything by themselves; `all` then starts with them (what is left does not depend on the
 * order), so they are swept once. Undefined: the cuts can hold no air (the second early-out,
 * docs/architecture/stock-model.md#air-cut-trimming-sm-13). A stamp is not read here: it may.
 */
function sweptForTrim(
  { toolpath, simulate, own, stamps, frame, options }: ToolpathTrimTaskInput,
  steps: Steps,
): { readonly all: SimulateInput; readonly own?: SimulateInput } | undefined {
  const { stock, setups } = simulate
  const radius = options.tool.diameter / 2
  const region = trimRegion(toolpath, trimReach(radius))
  if (region === undefined) return undefined
  const here = setups.filter((_, k) => own[k] === true)
  const others = setups.filter((_, k) => own[k] !== true)
  const reading = (of: readonly SimulateSetup[], margin: AirMargin) => ({
    cuts: of.flatMap((s) => {
      const { wcs } = resolveSetupFrame(s, stock)
      return s.toolpaths.map((t) => ({
        toolpath: t.toolpath,
        radius: t.tool.diameter / 2,
        frame: wcs,
      }))
    }),
    margin,
  })
  const near = reading(here, AIR_MARGIN)
  const may = (readings: readonly (typeof near)[], point = false) =>
    mayHoldAir(toolpath, radius, readings, frame, stock, region, {
      point,
      // aborted: the sweep below ends at its first step
      stop: () => steps.step().isErr(),
    })
  const alone = others.length === 0 && stamps.length === 0
  if (stamps.length === 0 && !may(alone ? [near] : [near, reading(setups, AIR_MARGIN_OTHER)]))
    return undefined
  if (alone || here.length === 0 || (stamps.length === 0 && !may([near], true)))
    return { all: simulate }
  return {
    all: { ...simulate, setups: [...here, ...others] },
    own: { ...simulate, setups: here },
  }
}

/**
 * The checks of one setup's new toolpaths (KE5, docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5):
 * what the first `plan.warning.list` after Generate would compute on the main process. The host
 * keeps the answers by their content (lane-check.ts).
 */
export const planCheckTask: WorkerTask<SetupCheckRequest, SetupCheckResult> = {
  name: 'plan.check',
  lane: 'toolpath',
  input: SetupCheckRequestSchema,
  output: SetupCheckResultSchema,
  timeoutMs: 120_000,
  run: (input, ctl) => runSteps(checkingNewToolpaths(input), ctl.steps),
}

export const WORKER_TASKS: readonly AnyWorkerTask[] = [
  geometryEvaluate,
  geometryPartAtStep,
  toolpathGenerate,
  toolpathSeedTask,
  toolpathTrimTask,
  stlParse,
  stlFlatFace,
  stlMesh,
  referenceSection,
  referenceLevels,
  referencePlanes,
  referenceSlabs,
  referenceOvercuts,
  referenceHoles,
  referenceCompare,
  referenceCompareView,
  simulateHeightmapTask,
  stockInProcessTask,
  stockStartTask,
  planMetricsTask,
  planOvercutTask,
  planCheckTask,
  referenceHeightmapTask,
  svgImportTask,
  readFontTask,
  dxfImportTask,
  stepImportTask,
]
