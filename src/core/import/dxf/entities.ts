/**
 * DXF entities → source segments in mm (IM1): `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE` and 2D
 * `POLYLINE` (lines and exact bulge arcs, the closed flag's implicit closing segment), `ELLIPSE`
 * (an exact elliptical segment, fitted later), `SPLINE` (NURBS by de Boor, sampled within 1 µm and
 * always arc-fitted), `INSERT`/`MINSERT` (the block with the insert's transform, nested to 16
 * levels). Entities whose extrusion is (0, 0, −1) are mirrored in X (the OCS rule); any other
 * tilted extrusion is skipped with a warning. Text is listed, everything else skipped and counted.
 * Doc: docs/modes/import.md#reading
 */
import { apply, compose, IDENTITY, type Affine, type Pt } from '../common/affine'
import { transformSeg, type Seg } from '../common/seg'
import { unescapeDxf, type DxfBlock, type DxfEntity, type DxfPair } from './read'

/** One entity's geometry: a closed loop or an open chain of segments, in mm. */
export interface Piece {
  readonly layer: string
  readonly type: string
  readonly segs: readonly Seg[]
  readonly closed: boolean
  /** Dense polyline of a spline: always arc-fitted (else only with `fitPolylines`). */
  readonly sampled?: boolean
  /** `TYPE on line n`, for warnings. */
  readonly ref: string
}

export interface EntityWalk {
  readonly pieces: Piece[]
  readonly imported: Record<string, number>
  readonly skipped: Record<string, number>
  readonly warnings: { rule: string; message: string; element?: string }[]
  readonly texts: { layer: string; text: string }[]
  /** Entities per layer (imported ones). */
  readonly perLayer: Record<string, number>
  /** Distinct Z values seen (rounded to 1 µm). */
  readonly zs: Set<number>
  inserts: number
  segments: number
}

export const emptyWalk = (): EntityWalk => ({
  pieces: [],
  imported: {},
  skipped: {},
  warnings: [],
  texts: [],
  perLayer: {},
  zs: new Set(),
  inserts: 0,
  segments: 0,
})

/** Block nesting limit. */
export const MAX_INSERT_DEPTH = 16
/** A MINSERT array gives at most this many copies. */
const MAX_ARRAY = 10_000
/** Chord deviation of a sampled spline (mm). */
const SPLINE_SAMPLE_TOL = 1e-3

const bump = (m: Record<string, number>, k: string, by = 1): void => {
  m[k] = (m[k] ?? 0) + by
}

/** Group-code reader over one entity's pairs. */
class Codes {
  constructor(readonly pairs: readonly DxfPair[]) {}
  num(code: number, def = 0): number {
    const p = this.pairs.find((q) => q.code === code)
    const v = p === undefined ? def : Number(p.value)
    return Number.isFinite(v) ? v : def
  }
  has(code: number): boolean {
    return this.pairs.some((q) => q.code === code)
  }
  str(code: number): string | undefined {
    return this.pairs.find((q) => q.code === code)?.value
  }
  all(code: number): number[] {
    return this.pairs.filter((q) => q.code === code).map((q) => Number(q.value))
  }
}

const TEXT_TYPES = new Set(['TEXT', 'MTEXT', 'ATTDEF', 'ATTRIB'])

/** The OCS matrix for an extrusion direction: identity, the X mirror, or undefined (tilted). */
function ocs(c: Codes): Affine | undefined {
  const nx = c.num(210, 0)
  const ny = c.num(220, 0)
  const nz = c.num(230, 1)
  const l = Math.hypot(nx, ny, nz)
  if (l === 0) return IDENTITY
  if (Math.abs(nx / l) < 1e-9 && Math.abs(ny / l) < 1e-9)
    return nz > 0 ? IDENTITY : [-1, 0, 0, 1, 0, 0]
  return undefined
}

const deg = (a: number): number => (a * Math.PI) / 180

/** An arc of a circle (counter-clockwise by `dt` > 0) as an exact elliptical segment. */
function circleSeg(c: Pt, r: number, t0: number, dt: number): Seg {
  return {
    kind: 'ellipse',
    c,
    u: { x: r, y: 0 },
    v: { x: 0, y: r },
    t0,
    dt,
    a: { x: c.x + r * Math.cos(t0), y: c.y + r * Math.sin(t0) },
    b: { x: c.x + r * Math.cos(t0 + dt), y: c.y + r * Math.sin(t0 + dt) },
  }
}

/** The segment from `p` to `q` with a DXF bulge (tan of a quarter of the signed sweep). */
export function bulgeSeg(p: Pt, q: Pt, bulge: number): Seg {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-12) return { kind: 'line', a: p, b: q }
  const dx = q.x - p.x
  const dy = q.y - p.y
  const k = (1 - bulge * bulge) / (4 * bulge)
  const c = { x: (p.x + q.x) / 2 - dy * k, y: (p.y + q.y) / 2 + dx * k }
  const r = Math.hypot(p.x - c.x, p.y - c.y)
  const t0 = Math.atan2(p.y - c.y, p.x - c.x)
  return {
    kind: 'ellipse',
    c,
    u: { x: r, y: 0 },
    v: { x: 0, y: r },
    t0,
    dt: 4 * Math.atan(bulge),
    a: p,
    b: q,
  }
}

const same = (a: Pt, b: Pt): boolean => a.x === b.x && a.y === b.y

/** Segments of a polyline's vertices and bulges (closed: the implicit closing segment added). */
function polySegs(pts: readonly Pt[], bulges: readonly number[], closed: boolean): Seg[] {
  const segs: Seg[] = []
  const n = pts.length
  for (let i = 0; i + 1 < n; i++)
    if (!same(pts[i]!, pts[i + 1]!)) segs.push(bulgeSeg(pts[i]!, pts[i + 1]!, bulges[i] ?? 0))
  if (closed && n > 1 && !same(pts[n - 1]!, pts[0]!))
    segs.push(bulgeSeg(pts[n - 1]!, pts[0]!, bulges[n - 1] ?? 0))
  return segs
}

// ── splines ─────────────────────────────────────────────────────────────────────────────────

interface Nurbs {
  readonly degree: number
  readonly knots: readonly number[]
  readonly ctrl: readonly Pt[]
  readonly weights: readonly number[]
}

/** de Boor's algorithm on the homogeneous control points. */
export function nurbsPoint(s: Nurbs, t: number): Pt {
  const p = s.degree
  const n = s.ctrl.length
  let k = p
  while (k < n - 1 && t >= s.knots[k + 1]!) k++
  const d: [number, number, number][] = []
  for (let j = 0; j <= p; j++) {
    const i = Math.min(Math.max(j + k - p, 0), n - 1)
    const w = s.weights[i] ?? 1
    d.push([s.ctrl[i]!.x * w, s.ctrl[i]!.y * w, w])
  }
  for (let r = 1; r <= p; r++)
    for (let j = p; j >= r; j--) {
      const lo = s.knots[j + k - p]!
      const hi = s.knots[j + 1 + k - r]!
      const a = hi === lo ? 0 : (t - lo) / (hi - lo)
      const x = d[j - 1]!
      const y = d[j]!
      d[j] = [(1 - a) * x[0] + a * y[0], (1 - a) * x[1] + a * y[1], (1 - a) * x[2] + a * y[2]]
    }
  const [x, y, w] = d[p]!
  return w === 0 ? { x, y } : { x: x / w, y: y / w }
}

/** Points along a NURBS (in mm after `m`), each chord within `SPLINE_SAMPLE_TOL` of the curve. */
function sampleNurbs(s: Nurbs, m: Affine): Pt[] {
  const p = s.degree
  const t0 = s.knots[p]!
  const t1 = s.knots[s.ctrl.length]!
  const spans = [...new Set(s.knots.filter((k) => k >= t0 && k <= t1))].sort((a, b) => a - b)
  const at = (t: number) => apply(m, nurbsPoint(s, Math.min(t, t1 - (t1 - t0) * 1e-12)))
  const out: Pt[] = [apply(m, nurbsPoint(s, t0))]
  const off = (q: Pt, a: Pt, b: Pt) => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const l = Math.hypot(dx, dy)
    return l === 0
      ? Math.hypot(q.x - a.x, q.y - a.y)
      : Math.abs(dx * (q.y - a.y) - dy * (q.x - a.x)) / l
  }
  const rec = (ta: number, tb: number, a: Pt, b: Pt, depth: number) => {
    const tm = (ta + tb) / 2
    const pm = at(tm)
    const e = Math.max(off(pm, a, b), off(at((ta + tm) / 2), a, b), off(at((tm + tb) / 2), a, b))
    if (depth < 14 && (depth < 2 || e > SPLINE_SAMPLE_TOL)) {
      rec(ta, tm, a, pm, depth + 1)
      rec(tm, tb, pm, b, depth + 1)
    } else out.push(b)
  }
  for (let i = 0; i + 1 < spans.length; i++) {
    const a = out[out.length - 1]!
    const tb = spans[i + 1]!
    rec(spans[i]!, tb, a, tb >= t1 ? apply(m, nurbsPoint(s, t1 - (t1 - t0) * 1e-12)) : at(tb), 0)
  }
  // the exact end point (a clamped spline ends on its last control point)
  out[out.length - 1] = apply(m, nurbsPoint(s, t1 - (t1 - t0) * 1e-12))
  return out
}

/** A SPLINE's NURBS, or a reason it cannot be read. */
function splineOf(c: Codes): Nurbs | string {
  const degree = Math.round(c.num(71, 3))
  const knots = c.all(40)
  const xs = c.all(10)
  const ys = c.all(20)
  const ctrl = xs.map((x, i) => ({ x, y: ys[i] ?? NaN }))
  const weights = c.all(41)
  if (!(degree >= 1 && degree <= 11)) return `degree ${degree}`
  if (ctrl.length < degree + 1) return 'too few control points'
  if (knots.length !== ctrl.length + degree + 1) return 'knot count does not match'
  if ([...knots, ...ctrl.flatMap((q) => [q.x, q.y]), ...weights].some((v) => !Number.isFinite(v)))
    return 'a value is not a number'
  for (let i = 1; i < knots.length; i++) if (knots[i]! < knots[i - 1]!) return 'knots decrease'
  if (knots[degree]! >= knots[ctrl.length]!) return 'empty knot range'
  if (weights.length > 0 && (weights.length !== ctrl.length || weights.some((w) => !(w > 0))))
    return 'weights do not match'
  return { degree, knots, ctrl, weights: weights.length > 0 ? weights : ctrl.map(() => 1) }
}

// ── entity walk ─────────────────────────────────────────────────────────────────────────────

/**
 * Adds an entity's geometry under the transform `m` (units and enclosing inserts). `layer` is the
 * effective layer (entities on layer `0` inside a block take the insert's layer).
 */
export function walkEntity(
  e: DxfEntity,
  m: Affine,
  layerIn: string | undefined,
  blocks: ReadonlyMap<string, DxfBlock>,
  w: EntityWalk,
  depth = 0,
  maxSegments = Infinity,
): void {
  const c = new Codes(e.pairs)
  const layer = layerIn !== undefined && e.layer === '0' ? layerIn : e.layer
  const ref = `${e.type} on line ${e.line}`
  if (c.num(67, 0) === 1) {
    bump(w.skipped, 'paperSpace')
    return
  }
  if (TEXT_TYPES.has(e.type)) {
    bump(w.skipped, e.type)
    const t = c.str(1)
    if (t !== undefined && t.trim() !== '' && w.texts.length < 200)
      w.texts.push({ layer, text: plainText(unescapeDxf(t)).slice(0, 200) })
    return
  }
  const z = (code: number) => {
    if (c.has(code)) w.zs.add(Math.round(c.num(code) * 1e6) / 1e6)
  }
  const push = (segs: Seg[], closed: boolean, extra: { sampled?: boolean } = {}) => {
    if (segs.length === 0) return
    w.segments += segs.length
    if (w.segments > maxSegments) return
    w.pieces.push({
      layer,
      type: e.type,
      segs: segs.map((s) => transformSeg(m, s)),
      closed,
      ref,
      ...extra,
    })
    bump(w.imported, e.type)
    bump(w.perLayer, layer)
  }
  const tilted = (): boolean => {
    w.warnings.push({
      rule: 'ocsTilted',
      message: `${e.type} is drawn on a tilted plane (extrusion direction not ±Z) and is skipped`,
      element: ref,
    })
    bump(w.skipped, e.type)
    return true
  }
  switch (e.type) {
    case 'LINE': {
      z(30)
      const a = { x: c.num(10), y: c.num(20) }
      const b = { x: c.num(11), y: c.num(21) }
      if (!same(a, b)) push([{ kind: 'line', a, b }], false)
      return
    }
    case 'CIRCLE':
    case 'ARC': {
      const o = ocs(c)
      if (o === undefined) return void tilted()
      z(30)
      const centre = apply(o, { x: c.num(10), y: c.num(20) })
      const r = c.num(40)
      if (!(r > 0)) {
        bump(w.skipped, e.type)
        return
      }
      const mirror = o[0] < 0
      if (e.type === 'CIRCLE') {
        push([circleSeg(centre, r, 0, Math.PI), circleSeg(centre, r, Math.PI, Math.PI)], true)
        return
      }
      let a0 = deg(c.num(50))
      let dt = deg(c.num(51)) - a0
      while (dt <= 0) dt += 2 * Math.PI
      while (dt > 2 * Math.PI) dt -= 2 * Math.PI
      if (mirror) {
        // the X mirror maps angle θ to π − θ and reverses the sense
        a0 = Math.PI - a0
        push([circleSeg(centre, r, a0, -dt)], false)
        return
      }
      push([circleSeg(centre, r, a0, dt)], false)
      return
    }
    case 'LWPOLYLINE': {
      const o = ocs(c)
      if (o === undefined) return void tilted()
      z(38)
      const pts: Pt[] = []
      const bulges: number[] = []
      for (const p of e.pairs) {
        if (p.code === 10) {
          pts.push({ x: Number(p.value), y: NaN })
          bulges.push(0)
        } else if (p.code === 20 && pts.length > 0)
          pts[pts.length - 1] = { ...pts[pts.length - 1]!, y: Number(p.value) }
        else if (p.code === 42 && bulges.length > 0) bulges[bulges.length - 1] = Number(p.value)
      }
      polyline(pts, bulges, (c.num(70) & 1) === 1, o)
      return
    }
    case 'POLYLINE': {
      const flags = c.num(70)
      if (flags & (8 | 16 | 64)) {
        bump(w.skipped, flags & 8 ? 'POLYLINE 3D' : 'POLYLINE mesh')
        return
      }
      const o = ocs(c)
      if (o === undefined) return void tilted()
      const pts: Pt[] = []
      const bulges: number[] = []
      for (const v of e.vertices ?? []) {
        const vc = new Codes(v.pairs)
        // spline frame control points are not on the curve
        if (vc.num(70) & 16) continue
        if (vc.has(30)) w.zs.add(Math.round(vc.num(30) * 1e6) / 1e6)
        pts.push({ x: vc.num(10), y: vc.num(20) })
        bulges.push(vc.num(42))
      }
      polyline(pts, bulges, (flags & 1) === 1, o)
      return
    }
    case 'ELLIPSE': {
      const nz = c.num(230, 1)
      if (Math.abs(c.num(210, 0)) > 1e-9 || Math.abs(c.num(220, 0)) > 1e-9 || nz === 0)
        return void tilted()
      z(30)
      const centre = { x: c.num(10), y: c.num(20) }
      const u = { x: c.num(11), y: c.num(21) }
      const ratio = c.num(40, 1)
      if (!(Math.hypot(u.x, u.y) > 0 && ratio > 0)) {
        bump(w.skipped, e.type)
        return
      }
      // the minor axis is N × major, scaled
      const v = nz > 0 ? { x: -u.y * ratio, y: u.x * ratio } : { x: u.y * ratio, y: -u.x * ratio }
      const t0 = c.num(41, 0)
      let dt = c.num(42, 2 * Math.PI) - t0
      while (dt <= 1e-12) dt += 2 * Math.PI
      while (dt > 2 * Math.PI + 1e-3) dt -= 2 * Math.PI
      const at = (t: number): Pt => ({
        x: centre.x + u.x * Math.cos(t) + v.x * Math.sin(t),
        y: centre.y + u.y * Math.cos(t) + v.y * Math.sin(t),
      })
      const seg = (s0: number, d: number): Seg => ({
        kind: 'ellipse',
        c: centre,
        u,
        v,
        t0: s0,
        dt: d,
        a: at(s0),
        b: at(s0 + d),
      })
      // written parameters are rounded (6.2832): within 1e-3 rad it is the whole ellipse
      const full = Math.abs(dt - 2 * Math.PI) < 1e-3
      push(full ? [seg(t0, Math.PI), seg(t0 + Math.PI, Math.PI)] : [seg(t0, dt)], full)
      return
    }
    case 'SPLINE': {
      if (Math.abs(c.num(210, 0)) > 1e-9 || Math.abs(c.num(220, 0)) > 1e-9) return void tilted()
      const s = splineOf(c)
      let pts: Pt[]
      if (typeof s === 'string') {
        const fx = c.all(11)
        const fy = c.all(21)
        if (fx.length >= 2 && fx.every(Number.isFinite) && fy.every(Number.isFinite)) {
          pts = fx.map((x, i) => apply(m, { x, y: fy[i] ?? 0 }))
          w.warnings.push({
            rule: 'splineFitPoints',
            message: `a spline (${s}) is read through its fit points`,
            element: ref,
          })
        } else {
          w.warnings.push({
            rule: 'splineInvalid',
            message: `a spline is skipped: ${s}`,
            element: ref,
          })
          bump(w.skipped, e.type)
          return
        }
      } else pts = sampleNurbs(s, m)
      const closed =
        (c.num(70) & 1) === 1 || (pts.length > 2 && same(pts[0]!, pts[pts.length - 1]!))
      if (closed && same(pts[0]!, pts[pts.length - 1]!)) pts.pop()
      const segs: Seg[] = []
      for (let i = 0; i + 1 < pts.length; i++)
        if (!same(pts[i]!, pts[i + 1]!)) segs.push({ kind: 'line', a: pts[i]!, b: pts[i + 1]! })
      if (closed && pts.length > 2) segs.push({ kind: 'line', a: pts[pts.length - 1]!, b: pts[0]! })
      // already in mm: pushed without the transform
      if (segs.length === 0) return
      w.segments += segs.length
      if (w.segments > maxSegments) return
      w.pieces.push({ layer, type: e.type, segs, closed, ref, sampled: true })
      bump(w.imported, e.type)
      bump(w.perLayer, layer)
      return
    }
    case 'INSERT': {
      const name = unescapeDxf(c.str(2) ?? '')
      const block = blocks.get(name.toUpperCase())
      if (block === undefined) {
        w.warnings.push({
          rule: 'blockMissing',
          message: `block "${name}" is not defined`,
          element: ref,
        })
        bump(w.skipped, e.type)
        return
      }
      if (depth >= MAX_INSERT_DEPTH) {
        w.warnings.push({
          rule: 'insertDepth',
          message: `inserts nest deeper than ${MAX_INSERT_DEPTH} levels; the deeper ones are skipped`,
          element: ref,
        })
        bump(w.skipped, e.type)
        return
      }
      const o = ocs(c)
      if (o === undefined) return void tilted()
      const sx = c.num(41, 1)
      const sy = c.num(42, 1)
      const rot = deg(c.num(50, 0))
      const cols = Math.max(1, Math.round(c.num(70, 1)))
      const rows = Math.max(1, Math.round(c.num(71, 1)))
      const dc = c.num(44, 0)
      const dr = c.num(45, 0)
      if (cols * rows > MAX_ARRAY) {
        w.warnings.push({
          rule: 'insertArray',
          message: 'an insert array is too large and is skipped',
          element: ref,
        })
        bump(w.skipped, e.type)
        return
      }
      const cs = Math.cos(rot)
      const sn = Math.sin(rot)
      bump(w.imported, e.type)
      w.inserts++
      for (let r = 0; r < rows; r++)
        for (let k = 0; k < cols; k++) {
          // array offsets are along the rotated insert axes
          const ox = k * dc
          const oy = r * dr
          const at = { x: c.num(10) + cs * ox - sn * oy, y: c.num(20) + sn * ox + cs * oy }
          const local: Affine = compose(compose(o, [cs, sn, -sn, cs, at.x, at.y]), [
            sx,
            0,
            0,
            sy,
            -sx * block.base.x,
            -sy * block.base.y,
          ])
          const mm = compose(m, local)
          for (const be of block.entities)
            walkEntity(be, mm, layer, blocks, w, depth + 1, maxSegments)
        }
      return
    }
    default:
      bump(w.skipped, e.type)
  }

  function polyline(pts: Pt[], bulges: number[], closed: boolean, o: Affine): void {
    const ok = pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    if (!ok || pts.length < 2) {
      bump(w.skipped, e.type)
      return
    }
    let segs = polySegs(pts, bulges, closed)
    if (o[0] < 0) segs = segs.map((s) => transformSeg(o, s))
    push(segs, closed && segs.length >= 2)
  }
}

/** MTEXT formatting codes dropped (`\P` paragraphs as spaces, `{\fArial;…}` groups unwrapped). */
function plainText(s: string): string {
  return s
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;\\{}]*;/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .trim()
}
