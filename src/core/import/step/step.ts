/**
 * STEP bodies: what the import worker returns per solid of a STEP file (a triangle mesh with its
 * B-rep face ranges, in mm), the checks and sums on it, and the binary STL a body is stored as.
 * Pure; no OCCT types outside `occt.ts` and the task. Doc: docs/modes/import.md#conversion,
 * ADR 0022.
 */
import { z } from 'zod'
import { fail, Ok, type AppResult } from '../../../shared/result'

/** Import limits (docs/modes/import.md#conversion). */
export const STEP_LIMITS = {
  /** The STEP file (bytes); refused before it is read. */
  maxBytes: 200 * 1024 * 1024,
  /** All bodies of one import together. */
  maxTriangles: 2_000_000,
  /** Read + mesh, wall clock. */
  timeoutMs: 120_000,
} as const

/** Tessellation: 0.01 mm chordal deviation (the section fit's tolerance), 0.1 rad. */
export const STEP_MESH = {
  linearUnit: 'millimeter',
  linearDeflectionType: 'absolute_value',
  linearDeflection: 0.01,
  angularDeflection: 0.1,
} as const

export interface Box3 {
  readonly min: { readonly x: number; readonly y: number; readonly z: number }
  readonly max: { readonly x: number; readonly y: number; readonly z: number }
}

/** One solid of the file, in mm (the file's unit converted by OCCT). */
export interface StepBody {
  /** Unique within the file: the product's name, numbered when several share it, or "Body n". */
  readonly name: string
  /** xyz per vertex (vertices are not shared between B-rep faces). */
  readonly positions: Float32Array
  /** Three vertex indices per triangle. */
  readonly indices: Uint32Array
  /** Per B-rep face its first and last triangle (inclusive), two entries per face. */
  readonly faces: Uint32Array
  readonly triangles: number
  readonly bounds: Box3
  /** mm³ (signed by orientation; positive for an outward-facing closed mesh). */
  readonly volume: number
  /** Every edge has exactly two triangles once coincident vertices are joined. */
  readonly closed: boolean
}

export interface StepImport {
  readonly bodies: readonly StepBody[]
  /** The length unit the file declares (information: OCCT converts to mm). */
  readonly fileUnit?: string
}

const XYZ = z.object({ x: z.number(), y: z.number(), z: z.number() })
export const StepImportSchema: z.ZodType<StepImport> = z.object({
  bodies: z.array(
    z.object({
      name: z.string(),
      positions: z.instanceof(Float32Array),
      indices: z.instanceof(Uint32Array),
      faces: z.instanceof(Uint32Array),
      triangles: z.number().int().nonnegative(),
      bounds: z.object({ min: XYZ, max: XYZ }),
      volume: z.number(),
      closed: z.boolean(),
    }),
  ),
  fileUnit: z.string().optional(),
}) as unknown as z.ZodType<StepImport>

const WHERE = 'step.import'

export function stepError(rule: string, message: string, params?: Record<string, number>) {
  return fail('input.malformed', message, {
    where: WHERE,
    issues: [{ path: ['path'], rule, message, ...(params === undefined ? {} : { params }) }],
  })
}

/** The unit of `SI_UNIT(.MILLI.,.METRE.)` / `CONVERSION_BASED_UNIT('INCH', …)` in the file. */
export function declaredUnit(text: string): string | undefined {
  const conv = /CONVERSION_BASED_UNIT\s*\(\s*'([^']+)'/i.exec(text)
  if (conv !== undefined && conv !== null) {
    const u = conv[1]!.toLowerCase()
    if (u.includes('inch')) return 'inch'
    if (u.includes('foot') || u.includes('feet')) return 'foot'
  }
  const si = /LENGTH_UNIT\s*\(\s*\)[^;]*SI_UNIT\s*\(\s*([.$A-Z]*)\s*,\s*\.METRE\.\s*\)/i.exec(text)
  if (si === null) return undefined
  const prefix = si[1]!.toUpperCase()
  return prefix === '.MILLI.'
    ? 'mm'
    : prefix === '.CENTI.'
      ? 'cm'
      : prefix === '$' || prefix === ''
        ? 'm'
        : prefix.replaceAll('.', '').toLowerCase() + 'm'
}

/** The raw mesh of one solid as the converter gives it (positions and indices as arrays). */
export interface RawBody {
  readonly name: string
  readonly positions: ArrayLike<number>
  readonly indices: ArrayLike<number>
  readonly faces: readonly { readonly first: number; readonly last: number }[]
}

/**
 * The bodies of a converted file: own typed arrays (transferable), names made unique, sums and
 * the closed check. `tooManyTriangles` over the limit, `emptyModel` without a triangle.
 */
export function stepBodies(
  raw: readonly RawBody[],
  limits: { readonly maxTriangles: number } = STEP_LIMITS,
): AppResult<StepBody[]> {
  const total = raw.reduce((s, b) => s + Math.floor(b.indices.length / 3), 0)
  if (total > limits.maxTriangles)
    return stepError(
      'tooManyTriangles',
      `${total} triangles: more than the ${limits.maxTriangles} an import may have`,
      { limit: limits.maxTriangles, actual: total },
    )
  const kept = raw.filter((b) => b.indices.length >= 3)
  if (kept.length === 0) return stepError('emptyModel', 'the file has no solid with a surface')
  const names = bodyNames(kept.map((b) => b.name))
  return Ok(
    kept.map((b, i) => {
      const positions = Float32Array.from(b.positions)
      const indices = Uint32Array.from(b.indices)
      const faces = new Uint32Array(b.faces.length * 2)
      b.faces.forEach((f, k) => {
        faces[2 * k] = f.first
        faces[2 * k + 1] = f.last
      })
      return {
        name: names[i]!,
        positions,
        indices,
        faces,
        triangles: indices.length / 3,
        bounds: boundsOf(positions),
        volume: volumeOf(positions, indices),
        closed: isClosed(positions, indices),
      }
    }),
  )
}

/** Names as given, trimmed; empty → "Body n"; a name several bodies share gets " n" each. */
/** Product names some writers give every body (OCCT: "Open CASCADE STEP translator 7.8 1"). */
const WRITER_NAME = /^\s*open cascade step translator\b/i

export function bodyNames(given: readonly string[]): string[] {
  const trimmed = given.map(
    (n, i) => (WRITER_NAME.test(n) ? '' : n.trim().slice(0, 120)) || `Body ${i + 1}`,
  )
  const count = new Map<string, number>()
  for (const n of trimmed) count.set(n, (count.get(n) ?? 0) + 1)
  const seen = new Map<string, number>()
  return trimmed.map((n) => {
    if (count.get(n)! < 2) return n
    const k = (seen.get(n) ?? 0) + 1
    seen.set(n, k)
    return `${n} ${k}`
  })
}

export function boundsOf(p: ArrayLike<number>): Box3 {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i + 2 < p.length; i += 3)
    for (let a = 0; a < 3; a++) {
      const v = p[i + a]!
      if (v < min[a]!) min[a] = v
      if (v > max[a]!) max[a] = v
    }
  return {
    min: { x: min[0]!, y: min[1]!, z: min[2]! },
    max: { x: max[0]!, y: max[1]!, z: max[2]! },
  }
}

export function volumeOf(p: ArrayLike<number>, idx: ArrayLike<number>): number {
  let v = 0
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = 3 * idx[t]!
    const b = 3 * idx[t + 1]!
    const c = 3 * idx[t + 2]!
    const ax = p[a]!
    const ay = p[a + 1]!
    const az = p[a + 2]!
    const bx = p[b]!
    const by = p[b + 1]!
    const bz = p[b + 2]!
    const cx = p[c]!
    const cy = p[c + 1]!
    const cz = p[c + 2]!
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
  }
  return v / 6
}

/**
 * Closed: after joining vertices at equal float32 coordinates (OCCT gives each B-rep face its own
 * vertices), every undirected edge belongs to exactly two triangles.
 */
export function isClosed(p: Float32Array, idx: Uint32Array): boolean {
  const ids = new Map<string, number>()
  const weld = new Uint32Array(p.length / 3)
  for (let v = 0; v < weld.length; v++) {
    const key = `${p[3 * v]},${p[3 * v + 1]},${p[3 * v + 2]}`
    let id = ids.get(key)
    if (id === undefined) ids.set(key, (id = ids.size))
    weld[v] = id
  }
  const edges = new Map<number, number>()
  const n = ids.size
  for (let t = 0; t + 2 < idx.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = weld[idx[t + e]!]!
      const b = weld[idx[t + ((e + 1) % 3)]!]!
      if (a === b) continue
      const key = a < b ? a * n + b : b * n + a
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  for (const c of edges.values()) if (c !== 2) return false
  return edges.size > 0
}

/**
 * The body as a binary STL (80-byte header, count, 50 bytes per triangle with its face normal):
 * the project's mesh asset, read by every reference tool as an imported STL is.
 */
export function stlBytes(body: Pick<StepBody, 'name' | 'positions' | 'indices'>): Uint8Array {
  const n = body.indices.length / 3
  const out = new Uint8Array(84 + 50 * n)
  const view = new DataView(out.buffer)
  const header = `DFYOM STEP body ${body.name}`.slice(0, 80)
  for (let i = 0; i < header.length; i++) out[i] = header.charCodeAt(i) & 0x7f
  view.setUint32(80, n, true)
  const p = body.positions
  const idx = body.indices
  for (let t = 0; t < n; t++) {
    const at = 84 + 50 * t
    const a = 3 * idx[3 * t]!
    const b = 3 * idx[3 * t + 1]!
    const c = 3 * idx[3 * t + 2]!
    const ux = p[b]! - p[a]!
    const uy = p[b + 1]! - p[a + 1]!
    const uz = p[b + 2]! - p[a + 2]!
    const vx = p[c]! - p[a]!
    const vy = p[c + 1]! - p[a + 1]!
    const vz = p[c + 2]! - p[a + 2]!
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l
    ny /= l
    nz /= l
    view.setFloat32(at, nx, true)
    view.setFloat32(at + 4, ny, true)
    view.setFloat32(at + 8, nz, true)
    for (const [k, v] of [a, b, c].entries())
      for (let j = 0; j < 3; j++) view.setFloat32(at + 12 + 12 * k + 4 * j, p[v + j]!, true)
  }
  return out
}
