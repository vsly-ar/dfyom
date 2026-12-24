/**
 * A text's owned shape (`<featureId>_glyphs`) resolved: its record (the characters' glyphs in font
 * units and the layout) to geometry in the text's own frame, x = 0 at the alignment point and
 * y = 0 on the first line's baseline. Outline glyphs are Béziers fitted to biarcs as SVG import
 * does and filled non-zero (a region with the counters as holes); single-line glyphs are strokes
 * fitted to lines and arcs (several open paths). Pure: the same record gives the same geometry.
 * Doc: docs/modes/text.md#geometry
 */
import { fail, Err, Ok, type AppResult } from '../../../shared/result'
import { fitClosedPolyline, fitOpenPolyline } from '../../geometry/2d/fit-polyline'
import {
  chainBounds,
  regionLoops,
  type Bounds2,
  type Loop,
  type Path,
  type Region,
} from '../../geometry/2d/model'
import { translatePath, translateRegion } from '../../geometry/2d/place'
import type { Region2dPort } from '../../geometry/2d/port'
import { keepable, trapCount } from '../../geometry/2d/traps'
import { CHORD_TOLERANCE, type Vec2 } from '../../geometry/model'
import { buildChain, emptyStats } from '../../import/common/chain'
import { fillLoops } from '../../import/common/fill'
import type { Seg } from '../../import/common/seg'
import { layoutText, type TextPlacement } from '../../text/font'
import type { TextRecord } from '../shape.dto'
import { pushAll } from '../../../shared/long-arrays'

/** The resolver's definition of a text: the only item of its shape. */
export interface TextDefinition extends TextRecord {
  readonly kind: 'text'
  readonly op: 'add'
}

export type ResolvedText =
  | { readonly kind: 'region'; readonly region: Region; readonly frame: Bounds2 }
  | { readonly kind: 'paths'; readonly paths: readonly Path[]; readonly frame: Bounds2 }

/**
 * Lines and arcs a text resolves to at most: 500 characters of a detailed serif stay below; a text
 * over it is refused rather than slowing every later step (docs/modes/text.md#limits).
 */
export const TEXT_ELEMENTS_MAX = 60_000

/** A stroke's vertex turning more than this may be a corner (Hershey's round letters turn less). */
const STROKE_CORNER = (35 * Math.PI) / 180

// ── path data ───────────────────────────────────────────────────────────────────────────────

/** The path data's subpaths as segments, scaled (`TextGlyph.d`: absolute M, L, Q, C). */
export function glyphSegments(d: string, scale: number): Seg[][] {
  const out: Seg[][] = []
  let segs: Seg[] = []
  let at = { x: 0, y: 0 }
  for (const m of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const v = (m[2] ?? '')
      .trim()
      .split(/ +/)
      .map((t) => Number(t) * scale)
    const n = { M: 2, L: 2, Q: 4, C: 6 }[m[1] as 'M' | 'L' | 'Q' | 'C']
    // damaged data draws nothing rather than NaN geometry
    if (v.length !== n || !v.every(Number.isFinite)) return []
    const p = (i: number) => ({ x: v[i]!, y: v[i + 1]! })
    const to = p(n - 2)
    if (m[1] === 'M') {
      if (segs.length > 0) out.push(segs)
      segs = []
    } else if (m[1] === 'L') segs.push({ kind: 'line', a: at, b: to })
    else if (m[1] === 'C')
      segs.push({ kind: 'cubic', p0: at, c1: p(0), c2: p(2), p3: to, quad: false })
    else {
      const q = p(0)
      segs.push({
        kind: 'cubic',
        p0: at,
        c1: { x: at.x + (2 / 3) * (q.x - at.x), y: at.y + (2 / 3) * (q.y - at.y) },
        c2: { x: to.x + (2 / 3) * (q.x - to.x), y: to.y + (2 / 3) * (q.y - to.y) },
        p3: to,
        quad: true,
      })
    }
    at = to
  }
  if (segs.length > 0) out.push(segs)
  return out
}

// ── glyphs ──────────────────────────────────────────────────────────────────────────────────

/** One glyph at mm scale, the pen at the origin. */
export interface GlyphShape {
  readonly region?: Region
  readonly paths?: readonly Path[]
  /** Its loops or strokes. */
  readonly chains: readonly Path[]
  readonly bounds: Bounds2 | undefined
  readonly elements: number
  /** Its stroke gap, measured once (narrow.ts). */
  gap?: { readonly value: number | undefined }
}

const segStart = (s: Seg) => (s.kind === 'cubic' ? s.p0 : s.a)
const segEnd = (s: Seg) => (s.kind === 'cubic' ? s.p3 : s.b)

function outlineGlyph(port: Region2dPort, d: string, scale: number): AppResult<GlyphShape> {
  const stats = emptyStats()
  const loops: Loop[] = []
  for (const segs of glyphSegments(d, scale)) {
    // a contour is closed whether or not the font draws its last line
    const [a, b] = [segStart(segs[0]!), segEnd(segs[segs.length - 1]!)]
    if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-9) segs.push({ kind: 'line', a: b, b: a })
    const chain = buildChain(segs, true, stats)
    if (chain !== undefined && chain.closed) loops.push({ elements: chain.elements })
  }
  if (loops.length === 0) return Ok({ chains: [], bounds: undefined, elements: 0 })
  // non-zero: overlapping contours of a letter are one solid; a counter runs the other way
  const filled = fillLoops([{ rule: 'nonzero', loops }])
  return port.normalise(filled.loops.map((l) => l.loop)).map((region): GlyphShape => {
    const chains = regionLoops(region)
    const elements = chains.flatMap((l) => l.elements)
    return { region, chains, bounds: chainBounds(elements), elements: elements.length }
  })
}

function strokeGlyph(d: string, scale: number): GlyphShape {
  const paths: Path[] = []
  for (const segs of glyphSegments(d, scale)) {
    const pts: Vec2[] = []
    for (const s of segs) {
      const [a, b] = [segStart(s), segEnd(s)]
      if (pts.length === 0) pts.push([a.x, a.y])
      const last = pts[pts.length - 1]!
      if (Math.hypot(b.x - last[0], b.y - last[1]) > 1e-6) pts.push([b.x, b.y])
    }
    if (pts.length < 2) continue
    const first = pts[0]!
    const last = pts[pts.length - 1]!
    // fitted anew at every evaluation: saved letters keep their geometry (no DF1381)
    const o = { tolerance: CHORD_TOLERANCE, cornerAngle: STROKE_CORNER, straightSides: false }
    // a closed letter ("O") stays one path that ends where it starts
    const closed = pts.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6
    paths.push({
      elements: closed
        ? fitClosedPolyline(pts.slice(0, -1), o).elements
        : fitOpenPolyline(pts, o).elements,
    })
  }
  const elements = paths.flatMap((p) => p.elements)
  return { paths, chains: paths, bounds: chainBounds(elements), elements: elements.length }
}

/** Glyphs kept per port, so typing builds only the letters that are new at this size. */
const GLYPH_CACHE_SIZE = 512
const caches = new WeakMap<Region2dPort, Map<string, GlyphShape>>()

function glyphShape(
  port: Region2dPort,
  singleLine: boolean,
  d: string,
  scale: number,
): AppResult<GlyphShape> {
  let cache = caches.get(port)
  if (cache === undefined) caches.set(port, (cache = new Map()))
  const key = `${singleLine ? 1 : 0}|${scale}|${d}`
  const hit = cache.get(key)
  if (hit !== undefined) return Ok(hit)
  const before = trapCount(port)
  const r = singleLine ? Ok<GlyphShape>(strokeGlyph(d, scale)) : outlineGlyph(port, d, scale)
  if (r.isOk() && keepable(port, before)) {
    cache.set(key, r.unwrap())
    if (cache.size > GLYPH_CACHE_SIZE) cache.delete(cache.keys().next().value as string)
  }
  return r
}

// ── the text ────────────────────────────────────────────────────────────────────────────────

const invalid = (rule: string, message: string, params: Record<string, unknown> = {}) =>
  fail('model.invariant', message, {
    issues: [{ path: ['text'], rule, message, params }],
    where: 'resolveText',
  })

/** The record's glyph shapes by character, and where the layout puts them. */
export function letterShapes(
  port: Region2dPort,
  t: TextRecord,
): AppResult<{ shapes: Map<string, GlyphShape>; layout: TextPlacement }> {
  const scale = t.height / t.font.capHeight
  const shapes = new Map<string, GlyphShape>()
  for (const [char, g] of Object.entries(t.font.glyphs)) {
    const r = glyphShape(port, t.font.singleLine, g.d, scale)
    if (r.isErr()) return Err(r.unwrapErr().withContext('resolveText'))
    shapes.set(char, r.unwrap())
  }
  return Ok({
    shapes,
    layout: layoutText(t.font, t, (char) => {
      const b = shapes.get(char)?.bounds
      return b === undefined ? undefined : [b.min[0], b.max[0]]
    }),
  })
}

/**
 * The text's region or paths. The `frame` it is anchored by is its ink width by the letters'
 * height: from the last line's baseline to the first line's cap height, so an accent or a
 * descender typed later never moves the text (docs/modes/text.md#placement).
 * Errors: `model.invariant` at `text`: `textEmpty` (nothing drawn), `textTooDetailed`.
 */
export function resolveText(port: Region2dPort, t: TextRecord): AppResult<ResolvedText> {
  const p = letterShapes(port, t)
  if (p.isErr()) return p
  const { shapes, layout } = p.unwrap()
  if (layout.glyphs.length === 0) return invalid('textEmpty', 'the text draws nothing')
  let elements = 0
  let min = Infinity
  let max = -Infinity
  for (const g of layout.glyphs) {
    const s = shapes.get(g.char)!
    elements += s.elements
    min = Math.min(min, g.x + s.bounds!.min[0])
    max = Math.max(max, g.x + s.bounds!.max[0])
  }
  if (elements > TEXT_ELEMENTS_MAX)
    return invalid(
      'textTooDetailed',
      `the text has more than ${TEXT_ELEMENTS_MAX} lines and arcs`,
      {
        max: TEXT_ELEMENTS_MAX,
        actual: elements,
      },
    )
  const frame: Bounds2 = {
    min: [min, (1 - layout.lines) * t.lineSpacing * t.height],
    max: [max, t.height],
  }
  if (t.font.singleLine)
    return Ok({
      kind: 'paths',
      paths: layout.glyphs.flatMap((g) =>
        (shapes.get(g.char)!.paths ?? []).map((path) => translatePath(path, [g.x, g.y])),
      ),
      frame,
    })
  const parts = layout.glyphs.map((g) => {
    const s = shapes.get(g.char)!
    return {
      region: translateRegion(s.region!, [g.x, g.y]),
      box: {
        min: [s.bounds!.min[0] + g.x, s.bounds!.min[1] + g.y],
        max: [s.bounds!.max[0] + g.x, s.bounds!.max[1] + g.y],
      } as Bounds2,
    }
  })
  const pieces: Region['pieces'][number][] = []
  for (const cluster of clusters(parts.map((x) => x.box))) {
    const r = unionAll(
      port,
      cluster.map((i) => parts[i]!.region),
    )
    if (r.isErr()) return Err(r.unwrapErr().withContext('resolveText'))
    pushAll(pieces, r.unwrap().pieces)
  }
  return Ok({ kind: 'region', region: { pieces }, frame })
}

/** Groups of boxes that touch (directly or through others), each in order, by first member. */
function clusters(boxes: readonly Bounds2[]): number[][] {
  const root = boxes.map((_, i) => i)
  const find = (i: number): number => {
    let r = i
    while (root[r]! !== r) r = root[r] = root[root[r]!]!
    return r
  }
  const gap = 1e-4
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i]!, boxes[j]!]
      if (
        a.min[0] <= b.max[0] + gap &&
        b.min[0] <= a.max[0] + gap &&
        a.min[1] <= b.max[1] + gap &&
        b.min[1] <= a.max[1] + gap
      ) {
        const [x, y] = [find(i), find(j)]
        root[Math.max(x, y)] = Math.min(x, y)
      }
    }
  const out = new Map<number, number[]>()
  boxes.forEach((_, i) => {
    const r = find(i)
    out.set(r, [...(out.get(r) ?? []), i])
  })
  return [...out.values()]
}

/** The union, halves first (a long overlapping text stays near-linear). */
function unionAll(port: Region2dPort, regions: readonly Region[]): AppResult<Region> {
  if (regions.length === 1) return Ok(regions[0]!)
  const mid = regions.length >> 1
  const a = unionAll(port, regions.slice(0, mid))
  if (a.isErr()) return a
  const b = unionAll(port, regions.slice(mid))
  if (b.isErr()) return b
  return port.union(a.unwrap(), b.unwrap())
}
