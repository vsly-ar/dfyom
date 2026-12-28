/**
 * The reference queries' common steps (DF60 P1): which reference and face a call means, the
 * matrix from the STL to that face's frame, and the worker calls for levels and fitted sections.
 * Used by `design.reference.find` (reference-commands.ts) and `design.shape.import { from }`
 * (shape-commands.ts). Results are in the face frame of a stock face, depths positive into the
 * stock from the face (docs/modes/reference-tools.md#faces-and-frames). Since P2 a face may be named
 * by a setup of the part's plans (`{ setupId }`: that setup's direction face, RT-B), and point
 * results may also be given in that setup's WCS (`frame: 'setup'`).
 * Doc: docs/modes/reference-tools.md
 */
import { z } from 'zod'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { QueryContext } from '../commands/context'
import type { WorkerControl } from '../commands/jobs'
import type { ReferenceResolver } from '../expression/evaluate'
import { quantityFromSource } from '../expression/quantity'
import {
  DIRECTIONS,
  localStock,
  faceFrame,
  faceToFace,
  oppositeDirection,
  STOCK_FACE,
  type Direction,
  type StockSize,
} from '../geometry/face'
import { applyPlacement, unapplyPlacement, type Vec2, type Vec3 } from '../geometry/model'
import { setupDirection, setupRotation } from '../plan/setups'
import { plansPart } from '../plan/plan-parts'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { setupFrame, type WcsRotation } from '../toolpath/wcs'
import { Tool } from '../library/tool'
import { isEndMillType } from '../library/tool.dto'
import { Quantity } from '../quantity/quantity'
import type { QuantityDTO } from '../quantity/quantity.dto'
import {
  referenceCompare,
  referenceHeightmapTask,
  referenceHoles,
  referenceLevels,
  referenceOvercuts,
  referencePlanes,
  referenceSlabs,
  referenceSection,
  type CompareInput,
  type ReferenceHeightmapInput,
} from '../workers/tasks'
import type { CompareRaw, ReferenceMap } from './reference-compare'
import type { LoadedPart } from './load'
import type { HoleOptions, MeshHoles } from './mesh-holes'
import type { LevelOptions, MeshLevel, MeshLevels } from './mesh-levels'
import { TOOL_MATCH_TOLERANCE } from '../geometry/dfm'
import { fieldContext } from './operation'
import { PLANE_REFUSALS, type MeshPlane, type PlaneOptions } from './mesh-planes'
import type { MeshSlab } from './mesh-slabs'
import type { Overcuts, SuggestedCut } from './reference-overcut'
import { ghostMatrix, placedBox, sectionMatrix, type Placement } from './reference'
import type { ReferenceDTO } from './reference.dto'
import {
  SECTION_CORNER_DEG,
  SECTION_TOLERANCE_MM,
  type FittedLoop,
  type SectionFitOptions,
} from './reference-section'
import {
  bodySlopes,
  cutOtherwise,
  FilledBody,
  mirroredRegion,
  slopeCorners,
  slopeCut,
  slopeStart,
  slopeSuggestion,
  type BodySlope,
  type SlopeSides,
} from './reference-slopes'
import {
  boundsOfRegion,
  breakpoints,
  LEVEL_MERGE,
  readBands,
  referenceShapes,
  Regions,
  silhouetteOf,
  type Band,
} from './reference-voids'
import { groovesOf } from './reference-grooves'
import { requirePort } from './shape'
import { SurfaceTable } from './surfaces'
import { partFaceFrame, partFaceShift } from './workpiece'

/** Opposite stock face of each direction. */
const OPPOSITE: Readonly<Record<Direction, Direction>> = {
  '+z': '-z',
  '-z': '+z',
  '+x': '-x',
  '-x': '+x',
  '+y': '-y',
  '-y': '+y',
}

/**
 * A stock face (checked by `stockFace`, rule `stockFaceOnly`, so no bounds in the schema:
 * tools/list) or a setup of the part's plans (P2, RT-B).
 */
export const FaceArg = z
  .union([z.string(), z.object({ setupId: z.string() })])
  .describe('Stock face (default stock.top) or {setupId}: its direction face')
export type FaceArgValue = z.output<typeof FaceArg>

/** A face arg resolved: the direction, and the setup when one named it. */
export interface ResolvedFace {
  readonly direction: Direction
  readonly setup?: { readonly id: string; readonly rotation: WcsRotation }
}

/**
 * The face a `face` arg means: a stock face, or `{ setupId }` of a plan of the part (its
 * direction face; `unknownSetup` otherwise). Issues at `path`.
 */
export function resolveFace(
  doc: ProjectDoc,
  partId: string,
  face: FaceArgValue | undefined,
  path: readonly string[],
  where: string,
): AppResult<ResolvedFace> {
  if (typeof face !== 'object') {
    const d = stockFace(face, path, where)
    return d.isErr() ? d : Ok({ direction: d.unwrap() })
  }
  for (const plan of Object.values(doc.plans)) {
    if (!plansPart(plan, partId)) continue
    const setup = plan.setups.find((x) => x.id === face.setupId)
    if (setup !== undefined)
      return Ok({
        direction: setupDirection(setup),
        setup: { id: setup.id, rotation: setupRotation(setup) },
      })
  }
  return fail('input.malformed', `${face.setupId}: no setup of a plan of ${partId}`, {
    issues: [
      {
        path: [...path, 'setupId'],
        rule: 'unknownSetup',
        message: "not a setup of this part's plans (plan.get lists them)",
      },
    ],
    where,
  })
}

/**
 * The reference a call means: `referenceId`, or the part's only one (`noReference` without any,
 * `referenceAmbiguous` with several).
 */
export function targetReference(
  doc: ProjectDoc,
  partId: string,
  referenceId: string | undefined,
  where: string,
): AppResult<ReferenceDTO> {
  const refs = Object.values(doc.references).filter((r) => r.partId === partId)
  const refuse = (rule: string, message: string) =>
    fail('input.malformed', `${partId}: ${message}`, {
      issues: [{ path: ['referenceId'], rule, message }],
      where,
    })
  if (referenceId !== undefined) {
    const ref = refs.find((r) => r.id === referenceId)
    return ref === undefined ? refuse('unknownReference', 'no such reference') : Ok(ref)
  }
  if (refs.length === 0) return refuse('noReference', 'the part has no reference model')
  if (refs.length > 1)
    return refuse(
      'referenceAmbiguous',
      `the part has ${refs.length} references; give referenceId (${refs.map((r) => r.id).join(', ')})`,
    )
  return Ok(refs[0]!)
}

/** The direction of a stock face target (default the top); other surfaces → `stockFaceOnly`. */
export function stockFace(
  face: string | undefined,
  path: readonly string[],
  where: string,
): AppResult<Direction> {
  const name = face ?? STOCK_FACE['+z']
  const d = DIRECTIONS.find((x) => STOCK_FACE[x] === name)
  if (d !== undefined) return Ok(d)
  return fail('input.malformed', `${name}: not a stock face`, {
    issues: [
      {
        path: [...path],
        rule: 'stockFaceOnly',
        message: 'a reference is read from a stock face (stock.top, stock.bottom, stock.side[n])',
      },
    ],
    where,
  })
}

/** What the worker needs to read a reference from a face. */
export interface ReferenceView {
  readonly ref: ReferenceDTO
  readonly direction: Direction
  readonly face: string
  readonly opposite: string
  /** STL (source units) → the face frame (mm), the face at w = 0, the stock below. */
  readonly matrix: number[]
  /** The stock's extent along the face normal (mm). */
  readonly extent: number
  /** With a setup face and `frame: 'setup'`: face frame (u, v, w) → the setup's WCS (X, Y, Z). */
  readonly wcs?: (p: Vec3) => Vec3
}

/**
 * The reference read from the stock face of `direction`. The reference is placed on the stock
 * (its position is the stock's); DF912: on a framed part every point read from it is in the part
 * frame's face frame (`shift`, `partFaceShift`), as the positions an operation stores, so an
 * operation made from it lands on the reference. The `wcs` map and the depths are the stock's.
 */
export function referenceView(
  ref: ReferenceDTO,
  placement: Placement,
  stock: StockSize,
  direction: Direction,
  wcsRotation?: WcsRotation,
  shift: Vec2 = [0, 0],
): ReferenceView {
  const frame = partFaceFrame(direction, stock, shift)
  const setup = wcsRotation === undefined ? undefined : setupFrame(direction, wcsRotation, stock)
  return {
    ref,
    direction,
    face: STOCK_FACE[direction],
    opposite: STOCK_FACE[OPPOSITE[direction]],
    matrix: sectionMatrix(ghostMatrix(ref.asset.bounds, placement), frame),
    extent: localStock(direction, stock).thickness,
    ...(setup === undefined
      ? {}
      : { wcs: (p: Vec3) => unapplyPlacement(setup, applyPlacement(frame, p)) }),
  }
}

export function assetPath(
  ctx: Pick<QueryContext, 'services'>,
  ref: ReferenceDTO,
  where: string,
): AppResult<string> {
  const session = ctx.services.project
  if (session === undefined)
    return fail('internal.unexpected', 'no project session configured', { where })
  const file = session.assetFile(ref.asset.path)
  return file.isErr()
    ? Err(file.unwrapErr().withContext(where, { referenceId: ref.id }))
    : Ok(file.unwrap())
}

const NO_PROGRESS = () => undefined

/** The fitted section `depth` mm below the face (largest loops first). */
export async function fittedSection(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  depth: number,
  fit: SectionFitOptions,
  where: string,
): AsyncAppResult<FittedLoop[]> {
  const path = assetPath(ctx, view.ref, where)
  if (path.isErr()) return path
  const r = await ctx.services.workers.run(
    referenceSection,
    {
      path: path.unwrap(),
      triangles: view.ref.asset.triangles,
      matrix: view.matrix,
      level: -depth,
      fit,
    },
    { signal: new AbortController().signal, progress: NO_PROGRESS },
  )
  if (r.isErr()) return Err(r.unwrapErr().withContext(where, { referenceId: view.ref.id }))
  return Ok([...(r.unwrap().loops ?? [])])
}

/** The depth levels seen from the face (and its opposite with `sides: 'both'`). */
export async function referenceLevelsOf(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  options: Omit<LevelOptions, 'extent'>,
  where: string,
): AsyncAppResult<MeshLevels> {
  const path = assetPath(ctx, view.ref, where)
  if (path.isErr()) return path
  const r = await ctx.services.workers.run(
    referenceLevels,
    {
      path: path.unwrap(),
      triangles: view.ref.asset.triangles,
      matrix: view.matrix,
      options: { ...options, extent: view.extent },
    },
    { signal: new AbortController().signal, progress: NO_PROGRESS },
  )
  return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId: view.ref.id })) : r
}

/**
 * Kept answers of `referencePlanesOf`: recreating a model reads the same faces for every shape
 * it makes. By the asset (named by its content), the face and the options; the oldest leave.
 */
const planesKept = new Map<string, readonly MeshPlane[]>()
const PLANES_KEPT = 8

/** The flat tilted faces seen from a view's face, or the one a triangle lies in (DIR8). */
export async function referencePlanesOf(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  options: PlaneOptions,
  where: string,
): AsyncAppResult<readonly MeshPlane[]> {
  const path = assetPath(ctx, view.ref, where)
  if (path.isErr()) return path
  const key = JSON.stringify([view.ref.asset.sha256, view.matrix, options])
  const kept = planesKept.get(key)
  if (kept !== undefined) return Ok(kept)
  const r = await ctx.services.workers.run(
    referencePlanes,
    { path: path.unwrap(), triangles: view.ref.asset.triangles, matrix: view.matrix, options },
    { signal: new AbortController().signal, progress: NO_PROGRESS },
  )
  if (r.isErr()) return Err(r.unwrapErr().withContext(where, { referenceId: view.ref.id }))
  if (planesKept.size >= PLANES_KEPT) planesKept.delete(planesKept.keys().next().value!)
  planesKept.set(key, r.unwrap())
  return r
}

/** The body's volume above each depth below the face, and its section area there (DF1377). */
export async function referenceSlabsOf(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  depths: readonly number[],
  where: string,
): AsyncAppResult<readonly MeshSlab[]> {
  const path = assetPath(ctx, view.ref, where)
  if (path.isErr()) return path
  const r = await ctx.services.workers.run(
    referenceSlabs,
    { path: path.unwrap(), triangles: view.ref.asset.triangles, matrix: view.matrix, depths },
    { signal: new AbortController().signal, progress: NO_PROGRESS },
  )
  return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId: view.ref.id })) : r
}

/** What each cut would take of the body (docs/modes/import.md#cuts-into-the-model). */
export async function referenceOvercutsOf(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  cuts: readonly SuggestedCut[],
  where: string,
): AsyncAppResult<Overcuts> {
  const path = assetPath(ctx, view.ref, where)
  if (path.isErr()) return path
  const r = await ctx.services.workers.run(
    referenceOvercuts,
    { path: path.unwrap(), triangles: view.ref.asset.triangles, matrix: view.matrix, cuts },
    { signal: new AbortController().signal, progress: NO_PROGRESS },
  )
  return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId: view.ref.id })) : r
}

/** The body's depth range below a view's face (mm), within the stock: its placed box. */
export function bodyDepths(
  view: ReferenceView,
  placement: Placement,
  stock: StockSize,
): { readonly top: number; readonly bottom: number } {
  const frame = faceFrame(view.direction, stock)
  const box = placedBox(view.ref.asset.bounds, placement)
  let top = Infinity
  let bottom = -Infinity
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z]) {
        const d =
          (frame.origin[0] - x) * frame.n[0] +
          (frame.origin[1] - y) * frame.n[1] +
          (frame.origin[2] - z) * frame.n[2]
        top = Math.min(top, d)
        bottom = Math.max(bottom, d)
      }
  return { top: Math.max(0, top), bottom: Math.min(view.extent, bottom) }
}

/** Levels recognition reads a body's bands from (largest areas win). */
export const BAND_LEVELS = { limit: 64, sides: 'both' } as const
/** Voids smaller than this are no pocket of their own (mm²). */
export const VOID_MIN_AREA = 1
/** Slopes recognition cuts per side (largest win). */
const SLOPE_LIMIT = 64

/** A body read for its 2.5D shapes: its levels, its slopes, and itself with those filled. */
export interface ReadBody {
  readonly levels: readonly MeshLevel[]
  readonly depths: { readonly top: number; readonly bottom: number }
  readonly opposite: ReferenceView
  /** Face-frame point in the opposite face's frame (a mirror). */
  readonly toOpposite: (p: Vec2) => Vec2
  readonly sides: SlopeSides
  readonly slopes: readonly BodySlope[]
  readonly filled: FilledBody
}

/** What `find operations` and `shape.import from` both start from (import.md#slopes). */
export async function readBody(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  placement: Placement,
  l: LoadedPart,
  rg: Regions,
  fit: SectionFitOptions,
  minArea: number,
  where: string,
): AsyncAppResult<ReadBody> {
  const stock: StockSize = {
    length: l.stock.length.canonical,
    width: l.stock.width.canonical,
    thickness: l.stock.thickness.canonical,
  }
  const levels = await referenceLevelsOf(ctx, view, { minArea, ...BAND_LEVELS }, where)
  if (levels.isErr()) return levels
  // DF912: both faces in the part frame's face frames (no shift without a frame)
  const other = oppositeDirection(view.direction)
  const [su, sv] = partFaceShift(l, view.direction)
  const [ou, ov] = partFaceShift(l, other)
  const opposite = referenceView(view.ref, placement, stock, other, undefined, [ou, ov])
  const mapped = (from: Direction, to: Direction, s: Vec2, o: Vec2) => {
    const { m, t } = faceToFace(from, to, stock)
    return (q: Vec2): Vec2 => {
      const p = [q[0] + s[0], q[1] + s[1]] as const
      return [
        m[0][0] * p[0] + m[0][1] * p[1] + t[0] - o[0],
        m[1][0] * p[0] + m[1][1] * p[1] + t[1] - o[1],
      ]
    }
  }
  const depths = bodyDepths(view, placement, stock)
  const options: PlaneOptions = { minArea, limit: SLOPE_LIMIT, fit }
  const near = await referencePlanesOf(ctx, view, options, where)
  if (near.isErr()) return near
  const far = await referencePlanesOf(ctx, opposite, options, where)
  if (far.isErr()) return far
  const face = localStock(view.direction, stock)
  const back = localStock(other, stock)
  const sides: SlopeSides = {
    face: { planes: near.unwrap(), top: depths.top, face, shift: [su, sv] },
    opposite: {
      planes: far.unwrap(),
      top: view.extent - depths.bottom,
      face: back,
      shift: [ou, ov],
    },
  }
  const slopes: BodySlope[] = []
  for (const x of bodySlopes(rg, sides, levels.unwrap().levels)) {
    const own = x.side === 'face' ? view : opposite
    const start = await slopeStart(rg, x, levels.unwrap().levels, (d) =>
      fittedSection(ctx, own, d, fit, where),
    )
    if (start.isErr()) return Err(start.unwrapErr())
    slopes.push({ ...x, start: start.unwrap() })
  }
  const toFace = mapped(other, view.direction, [ou, ov], [su, sv])
  const sloped = new FilledBody(rg, slopes, toFace, view.extent)
  // only a better reading of what is left over (DF1614): where the 2D library fails on it the walls
  // are read as they are, and a section that cannot be read is met again by the finders
  const grooves = (
    await groovesOf(
      new Regions(rg.port, fit.tolerance),
      breakpoints(depths, levels.unwrap().levels),
      view.extent,
      async (d) => {
        const s = await fittedSection(ctx, view, d, fit, where)
        return s.isErr() ? s : Ok(sloped.loops(s.unwrap(), d))
      },
    )
  ).unwrapOr([])
  const filled =
    grooves.length === 0 ? sloped : new FilledBody(rg, slopes, toFace, view.extent, grooves)
  return rg.done(
    {
      levels: levels.unwrap().levels,
      depths,
      opposite,
      toOpposite: mapped(view.direction, other, [su, sv], [ou, ov]),
      sides,
      slopes,
      filled,
    },
    where,
  )
}

/** The bands of a read body, its slopes filled. */
const bandsOf = (
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  body: ReadBody,
  rg: Regions,
  fit: SectionFitOptions,
  where: string,
): AsyncAppResult<Band[]> =>
  readBands(
    breakpoints(body.depths, body.levels),
    rg,
    async (d) => {
      const s = await fittedSection(ctx, view, d, fit, where)
      return s.isErr() ? s : Ok(body.filled.loops(s.unwrap(), d))
    },
    where,
  )

/** The shape of the slope of the view's face that `depth` lies in, per slope there. */
function slopeShapes(rg: Regions, body: ReadBody, bands: readonly Band[], depth: number) {
  const silhouette = silhouetteOf(rg, bands)
  return body.slopes
    .filter((s) => s.side === 'face' && depth >= s.top - LEVEL_MERGE && depth <= s.bottom)
    .map((s) => ({
      bounds: s.bounds,
      region: slopeCut(
        rg,
        silhouette,
        s,
        body.filled.solidAt(s, bands, body.toOpposite),
        body.sides.face,
      ).shape,
    }))
}

/** Why a picked face is no sloped pocket: the finder's reason, or what cuts it instead. */
export const FACE_REFUSALS = [...PLANE_REFUSALS, 'chamfer', 'groove', 'small'] as const
export type FaceRefusal = (typeof FACE_REFUSALS)[number]

/** The face of the reference a triangle lies in, and the sloped pocket that cuts it. */
export interface PickedFace {
  /** The stock face it is read from: the view's, or the opposite when it faces that way. */
  readonly face: string
  readonly plane: MeshPlane
  readonly refusal?: FaceRefusal
  readonly slope?: {
    readonly row: BodySlope
    readonly corners: ReturnType<typeof slopeCorners>
    readonly suggestion: ReturnType<typeof slopeSuggestion>
  }
}

/** The sloped pocket for the face a triangle lies in (UXD-03, reference-tools.md#4-slopes). */
export async function pickedFaceOf(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  placement: Placement,
  l: LoadedPart,
  triangle: number,
  len: (mm: number) => string,
  where: string,
): AsyncAppResult<PickedFace> {
  const port = requirePort(ctx.services.region2d, where)
  if (port.isErr()) return port
  const fit = fitOptions({})
  const rg = new Regions(port.unwrap(), fit.tolerance)
  const read = await readBody(ctx, view, placement, l, rg, fit, VOID_MIN_AREA, where)
  if (read.isErr()) return read
  const body = read.unwrap()
  let side: BodySlope['side'] = 'face'
  let own = view
  let picked: MeshPlane | undefined
  for (const [k, v] of [
    ['face', view],
    ['opposite', body.opposite],
  ] as const) {
    const r = await referencePlanesOf(ctx, v, { minArea: 0, limit: 1, fit, triangle }, where)
    if (r.isErr()) return r
    side = k
    own = v
    picked = r.unwrap()[0]
    if (picked?.refusal !== 'away') break
  }
  if (picked === undefined)
    return fail('input.malformed', 'the reference has no such triangle', {
      issues: [{ path: ['triangle'], rule: 'unknownTriangle', message: 'no face at the triangle' }],
      where,
    })
  const p = picked
  const { min, max } = boundsOfRegion(rg.material(p.loops))
  const row = body.slopes.find(
    (s) =>
      s.side === side &&
      Math.abs(s.top - p.top) <= LEVEL_MERGE &&
      Math.abs(s.bottom - p.bottom) <= LEVEL_MERGE &&
      [0, 1].every(
        (k) =>
          Math.abs(s.bounds.min[k]! - min[k]!) <= LEVEL_MERGE &&
          Math.abs(s.bounds.max[k]! - max[k]!) <= LEVEL_MERGE,
      ),
  )
  if (row === undefined)
    return rg.done(
      {
        face: own.face,
        plane: p,
        refusal: p.refusal ?? cutOtherwise(p, body.sides[side].top) ?? ('small' as const),
      },
      where,
    )
  const bands = await bandsOf(ctx, view, body, rg, fit, where)
  if (bands.isErr()) return Err(bands.unwrapErr())
  const outline = silhouetteOf(rg, bands.unwrap())
  const silhouette = side === 'face' ? outline : mirroredRegion(outline, body.toOpposite)
  return rg.done(
    {
      face: own.face,
      plane: p,
      slope: {
        row,
        corners: slopeCorners(rg, silhouette, row),
        suggestion: slopeSuggestion(rg, row, {
          silhouette,
          solid: body.filled.solidAt(row, bands.unwrap(), body.toOpposite),
          side: body.sides[side],
          face: own.face,
          direction: own.direction,
          planes: l.dto.planes ?? [],
          len,
        }),
      },
    },
    where,
  )
}

/**
 * The shapes `from.loops: 'void' | 'outline' | 'slope'` names at `depth` below the view's face
 * (`referenceShapes`, docs/modes/import.md#voids-and-steps-open-at-the-outline, #slopes).
 */
export async function referenceShapesOf(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  placement: Placement,
  l: LoadedPart,
  which: 'void' | 'outline' | 'slope',
  depth: number,
  fit: SectionFitOptions,
  where: string,
): AsyncAppResult<ReturnType<typeof referenceShapes>> {
  const port = requirePort(ctx.services.region2d, where)
  if (port.isErr()) return port
  const rg = new Regions(port.unwrap(), fit.tolerance)
  const read = await readBody(ctx, view, placement, l, rg, fit, VOID_MIN_AREA, where)
  if (read.isErr()) return read
  const body = read.unwrap()
  const bands = await bandsOf(ctx, view, body, rg, fit, where)
  if (bands.isErr()) return Err(bands.unwrapErr())
  return rg.done(
    which === 'slope'
      ? slopeShapes(rg, body, bands.unwrap(), depth)
      : referenceShapes(rg, bands.unwrap(), which, depth, VOID_MIN_AREA),
    where,
  )
}

/** The holes seen from the face (DF60 P3), largest diameters first. */
export async function referenceHolesOf(
  ctx: Pick<QueryContext, 'services'>,
  view: ReferenceView,
  options: HoleOptions,
  where: string,
): AsyncAppResult<MeshHoles> {
  const path = assetPath(ctx, view.ref, where)
  if (path.isErr()) return path
  const r = await ctx.services.workers.run(
    referenceHoles,
    { path: path.unwrap(), triangles: view.ref.asset.triangles, matrix: view.matrix, options },
    { signal: new AbortController().signal, progress: NO_PROGRESS },
  )
  return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId: view.ref.id })) : r
}

/**
 * The design against the reference (DF60 P4): the worker's pieces for the evaluated part mesh;
 * `matrix` takes the STL to the part frame; `control` is the compare job's (abort, pause, progress).
 */
export async function referenceCompareOf(
  ctx: Pick<QueryContext, 'services'>,
  ref: ReferenceDTO,
  input: Omit<CompareInput, 'path' | 'triangles'>,
  control: WorkerControl,
  where: string,
): AsyncAppResult<CompareRaw> {
  const path = assetPath(ctx, ref, where)
  if (path.isErr()) return path
  const r = await ctx.services.workers.run(
    referenceCompare,
    { path: path.unwrap(), triangles: ref.asset.triangles, ...input },
    control,
  )
  return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId: ref.id })) : r
}

/** The reference maps for the simulated-cut compare (V3) on the geometry lane. */
export async function referenceHeightmapsOf(
  ctx: Pick<QueryContext, 'services'>,
  ref: ReferenceDTO,
  input: Omit<ReferenceHeightmapInput, 'path' | 'triangles'>,
  control: WorkerControl,
  where: string,
): AsyncAppResult<ReferenceMap[]> {
  const path = assetPath(ctx, ref, where)
  if (path.isErr()) return path
  const r = await ctx.services.workers.run(
    referenceHeightmapTask,
    { path: path.unwrap(), triangles: ref.asset.triangles, ...input },
    control,
  )
  return r.isErr() ? Err(r.unwrapErr().withContext(where, { referenceId: ref.id })) : r
}

/** The largest flat end mill of the starter tools (mm): what an empty library is read as. */
const STARTER_FLAT_MM = 6

/** What the library can bore: its drills' diameters and its largest flat end mill (mm). */
export interface HoleMakers {
  readonly drills: readonly number[]
  readonly largestFlat: number
}

/** The library's drills and largest flat end mill; without a flat one, the starter tools'. */
export function holeMakers(ctx: Pick<QueryContext, 'services'>): HoleMakers {
  const drills: number[] = []
  let largestFlat = 0
  for (const item of ctx.services.library?.list('tool').items ?? []) {
    const t = item.values
    if (!(t instanceof Tool)) continue
    if (t.type === 'drill') drills.push(t.diameter.canonical)
    if (t.type === 'flatEndMill') largestFlat = Math.max(largestFlat, t.diameter.canonical)
  }
  return { drills, largestFlat: largestFlat > 0 ? largestFlat : STARTER_FLAT_MM }
}

/**
 * Whether a hole is too wide to bore (DF1379): no drill of its size (a flat floor takes none) and
 * twice the largest flat end mill or more, which leaves a core a helix cannot reach
 * (`toolFit`, drilling). It is cut as a pocket or an opening then.
 */
export function tooWideToBore(
  size: { readonly diameter: number; readonly bottom: 'through' | 'flat' | 'cone' },
  m: HoleMakers,
): boolean {
  if (size.diameter < 2 * m.largestFlat) return false
  return (
    size.bottom === 'flat' ||
    !m.drills.some((d) => Math.abs(d - size.diameter) <= TOOL_MATCH_TOLERANCE)
  )
}

/**
 * The smallest library tool that could make a hole (a drill or an end mill, mm), for the
 * `noTool` note and `reference.featureBelowTool`; undefined without one (DF60 P3).
 */
export function smallestHoleTool(ctx: Pick<QueryContext, 'services'>): number | undefined {
  const library = ctx.services.library
  if (library === undefined) return undefined
  let best: number | undefined
  for (const item of library.list('tool').items) {
    const t = item.values
    if (!(t instanceof Tool) || !(t.type === 'drill' || isEndMillType(t.type))) continue
    const d = t.diameter.canonical
    if (d > 0 && (best === undefined || d < best)) best = d
  }
  return best
}

/** Stock surfaces only, as for placement: a reference is read against the stock. */
export const stockResolver = (l: LoadedPart): ReferenceResolver =>
  SurfaceTable.build(l.part.operations, l.stock).resolver(0, l.variables)

/** A length source (project units, `stock.*` formulas) → mm; issues at `path`. */
export function lengthArg(
  source: string,
  l: LoadedPart,
  path: readonly string[],
  where: string,
): AppResult<number> {
  const q = quantityFromSource(source, fieldContext('length', l.units), stockResolver(l))
  return q.isErr()
    ? Err(
        q
          .unwrapErr()
          .prefixIssues(...path)
          .withContext(where),
      )
    : Ok(q.unwrap().canonical)
}

/** Fit options from the args (mm, degrees), with the doc's defaults. */
export function fitOptions(a: {
  tolerance?: number | undefined
  cornerAngle?: number | undefined
}): SectionFitOptions {
  return {
    tolerance: a.tolerance ?? SECTION_TOLERANCE_MM,
    cornerAngle: a.cornerAngle ?? SECTION_CORNER_DEG,
  }
}

/** The placement of a stored record in mm and degrees. */
export function storedPlacement(ref: ReferenceDTO, where: string): AppResult<Placement> {
  const vals: number[] = []
  for (const dto of [
    ref.scale,
    ref.rotation.x,
    ref.rotation.y,
    ref.rotation.z,
    ref.position.x,
    ref.position.y,
    ref.position.z,
  ] as QuantityDTO[]) {
    const q = Quantity.fromDTO(dto)
    if (q.isErr()) return Err(q.unwrapErr().withContext(where, { referenceId: ref.id }))
    vals.push(q.unwrap().canonical)
  }
  const [scale, rx, ry, rz, px, py, pz] = vals as [number, ...number[]]
  return Ok({
    sourceUnit: ref.sourceUnit,
    scale,
    rotation: { x: rx!, y: ry!, z: rz! },
    position: { x: px!, y: py!, z: pz! },
  })
}

/** "Section 12.5 mm" (project units). */
export function sectionName(depthMm: number, units: UnitSystem): string {
  const t = (v: number, d: number) => {
    const s = v.toFixed(d)
    return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
  }
  return units === 'mm' ? `Section ${t(depthMm, 3)} mm` : `Section ${t(depthMm / 25.4, 4)}"`
}
