/**
 * The fed moves of a toolpath by where they are (its own WCS): what asks which moves pass over a
 * point. Pure, headless. Doc: docs/modes/safe-links.md#regions-without-a-cut-df1399
 */
import type { Vec2 } from '../geometry/model'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { feedPieces } from '../toolpath/stock-heights'

/** Side of the buckets the moves are found by (mm). */
const BUCKET = 8

/** One straight piece of a fed move. */
export type Segment = Parameters<typeof feedPieces>[2][number]

const indexes = new WeakMap<Toolpath, Map<string, Segment[]>>()

const bucket = (x: number, y: number): string =>
  `${Math.floor(x / BUCKET)},${Math.floor(y / BUCKET)}`

function segments(tp: Toolpath): Map<string, Segment[]> {
  const known = indexes.get(tp)
  if (known !== undefined) return known
  const list: Segment[] = []
  let at: Vec3 | undefined
  for (const pass of tp.passes) for (const m of pass.moves) at = feedPieces(at, m, list)
  const out = new Map<string, Segment[]>()
  for (const s of list) {
    const n = Math.max(1, Math.ceil(Math.hypot(s.bx - s.ax, s.by - s.ay) / (BUCKET / 2)))
    let last: string | undefined
    for (let i = 0; i <= n; i++) {
      const key = bucket(s.ax + ((s.bx - s.ax) * i) / n, s.ay + ((s.by - s.ay) * i) / n)
      if (key === last) continue
      last = key
      const had = out.get(key)
      if (had === undefined) out.set(key, [s])
      else had.push(s)
    }
  }
  indexes.set(tp, out)
  return out
}

/** Whether `tp` has fed moves in the buckets around the box `a`–`b`: without any it cuts none of it. */
export function movesNear(tp: Toolpath, a: Vec2, b: Vec2, radius: number): boolean {
  const all = segments(tp)
  const reach = radius + BUCKET / 2
  const from = (k: 0 | 1) => Math.floor((Math.min(a[k], b[k]) - reach) / BUCKET)
  const to = (k: 0 | 1) => Math.floor((Math.max(a[k], b[k]) + reach) / BUCKET)
  for (let i = from(0); i <= to(0); i++)
    for (let j = from(1); j <= to(1); j++) if (all.has(`${i},${j}`)) return true
  return false
}

/** Whether `hit` holds for a fed piece near (x, y), given its distance from there. */
export function someMove(
  tp: Toolpath,
  [x, y]: Vec2,
  radius: number,
  hit: (s: Segment, distance: number) => boolean,
): boolean {
  const all = segments(tp)
  const reach = radius + BUCKET / 2
  for (let i = Math.floor((x - reach) / BUCKET); i <= Math.floor((x + reach) / BUCKET); i++)
    for (let j = Math.floor((y - reach) / BUCKET); j <= Math.floor((y + reach) / BUCKET); j++)
      for (const s of all.get(`${i},${j}`) ?? []) if (hit(s, distance(s, x, y))) return true
  return false
}

function distance(s: Segment, x: number, y: number): number {
  const [dx, dy] = [s.bx - s.ax, s.by - s.ay]
  const l = dx * dx + dy * dy
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / l))
  return Math.hypot(x - s.ax - t * dx, y - s.ay - t * dy)
}
