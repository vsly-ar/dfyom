/**
 * How far apart a text's strokes are, for `dfm.textNarrow` (docs/modes/text.md#checks-dfm): a
 * groove wider than that fills the letters in. Strokes meet at every corner and crossing, where
 * their distance is 0, so a letter's gap is the **median** over its strokes of the distance along
 * the normal to the next one (none: far): below it, over half of the letter runs together. Only
 * letters and digits count: a dot filled in still reads. Neighbouring letters count by the space
 * between their boxes when the letter spacing is negative: the font's own spacing is its design.
 */
import { arcSweep, type Element, type Path } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { Vec2 } from '../../geometry/model'
import type { TextRecord } from '../shape.dto'
import { letterShapes } from './resolve'

/**
 * Strokes closer than this × the height are one drawn stroke: the bold and serif Hershey letters
 * draw their stems as two lines 0.05 × the height apart, meant to run together.
 */
const PAIR = 0.06
/** A dot or a comma filled in still reads. */
const LETTER = /[\p{L}\p{N}]/u
/** Samples along a stroke, × the height apart. */
const STEP = 1 / 30

export interface TextGap {
  /** The letter, or the two neighbours. */
  readonly char: string
  readonly gap: number
}

/** Elements as points: arcs every 15°. */
function flat(p: Path): Vec2[] {
  const out: Vec2[] = []
  const start = p.elements[0]
  if (start !== undefined) out.push(start.a)
  for (const e of p.elements) out.push(...inner(e), e.b)
  return out
}

function inner(e: Element): Vec2[] {
  if (e.kind === 'line') return []
  const sweep = arcSweep(e)
  const n = Math.ceil(Math.abs(sweep) / (Math.PI / 12))
  return Array.from({ length: Math.max(0, n - 1) }, (_, i): Vec2 => {
    const a = (sweep * (i + 1)) / n
    const [x, y] = [e.a[0] - e.centre[0], e.a[1] - e.centre[1]]
    return [
      e.centre[0] + x * Math.cos(a) - y * Math.sin(a),
      e.centre[1] + x * Math.sin(a) + y * Math.cos(a),
    ]
  })
}

/** The median distance between the strokes of one letter; undefined when most face none. */
export function strokeGap(
  chains: readonly Path[],
  height: number,
  pair: number,
): number | undefined {
  const segs = chains.flatMap((c) => {
    const pts = flat(c)
    return pts.slice(1).map((b, i): [Vec2, Vec2] => [pts[i]!, b])
  })
  const found: number[] = []
  for (const [a, b] of segs) {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const len = Math.hypot(dx, dy)
    if (len < 1e-9) continue
    const n = Math.max(1, Math.round(len / (height * STEP)))
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n
      const p: Vec2 = [a[0] + dx * t, a[1] + dy * t]
      const side = (s: number) => nearest(p, [(-dy / len) * s, (dx / len) * s], segs, pair * height)
      found.push(Math.min(side(1), side(-1)))
    }
  }
  if (found.length === 0) return undefined
  found.sort((x, y) => x - y)
  const gap = found[found.length >> 1]!
  return gap === Infinity ? undefined : gap
}

/** How far along `n` the next stroke is, at least `from`; Infinity without one. */
function nearest(p: Vec2, n: Vec2, segs: readonly (readonly [Vec2, Vec2])[], from: number): number {
  let best = Infinity
  for (const [c, d] of segs) {
    const [ex, ey] = [d[0] - c[0], d[1] - c[1]]
    const det = ex * n[1] - ey * n[0]
    if (Math.abs(det) < 1e-12) continue
    const [rx, ry] = [c[0] - p[0], c[1] - p[1]]
    const t = (ex * ry - ey * rx) / det
    const u = (n[0] * ry - n[1] * rx) / det
    if (t > Math.max(from, 1e-9) && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t)
  }
  return best
}

/** The gaps of a text's letters and between its neighbours; [] when it does not resolve. */
export function textGaps(port: Region2dPort, t: TextRecord): readonly TextGap[] {
  const r = letterShapes(port, t)
  if (r.isErr()) return []
  const { shapes, layout } = r.unwrap()
  const out: TextGap[] = []
  for (const char of new Set(layout.glyphs.map((g) => g.char))) {
    const s = shapes.get(char)!
    const gap = (s.gap ??= {
      value: LETTER.test(char)
        ? strokeGap(s.chains, t.height, t.font.singleLine ? PAIR : 0)
        : undefined,
    }).value
    if (gap !== undefined) out.push({ char, gap })
  }
  if (t.letterSpacing >= 0) return out
  layout.glyphs.forEach((g, i) => {
    const next = layout.glyphs[i + 1]
    if (next === undefined || next.line !== g.line) return
    const gap =
      next.x + shapes.get(next.char)!.bounds!.min[0] - g.x - shapes.get(g.char)!.bounds!.max[0]
    // overlapping letters are meant to run together
    if (gap > 1e-6) out.push({ char: g.char + next.char, gap })
  })
  return out
}
