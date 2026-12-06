/**
 * Hardening DF198 BH8: flush metal threaded inserts at the spoilboard top. A cut below the stock
 * bottom (a through profile, pocket or hole, a registration hole into the table) whose tool
 * footprint passes over a hole ring (the hole Ø + 2 × `INSERT_RING_MARGIN`) would cut into the
 * insert: `insertHits` finds them per operation.
 * Doc: docs/modes/bed-hole-pattern.md#implementation-notes-bh8
 *
 * Pure and headless; mm in the setup frame (the frame of `checkOperations`' moves and of the bed
 * bolts: a hole at `hole − placement`).
 */
import type { Vec3 } from '../../toolpath/model'
import { below, checkMoves, moveSegments, type CheckOperation } from './check'

/** The ring around a hole that counts as the insert: hole radius + this (mm; ring Ø = hole Ø + 4). */
export const INSERT_RING_MARGIN = 2
/** A cut this far below the stock bottom counts as breakthrough (mm; the fixture plate's). */
const BREAKTHROUGH_EPS = 1e-4

/** A bed hole in the setup frame (mm). */
export interface InsertHole {
  readonly label: string
  readonly x: number
  readonly y: number
}

/** The first breakthrough over an insert of one operation, and every hole it passes over. */
export interface InsertHit {
  readonly planOperationId: string
  /** The holes whose ring the breakthrough passes over, in the order first met. */
  readonly holes: readonly string[]
  /** Index of the first such move in the operation's expanded move list. */
  readonly moveIndex: number
  /** The first hole's centre at that move's lowest Z there (setup frame). */
  readonly at: Vec3
  readonly lowestZ: number
}

export interface InsertCheck {
  readonly hits: readonly InsertHit[]
  /** The first operation that cuts below the stock bottom at all (unplaced setups), if any. */
  readonly through?: string
}

/** XY distance from `p` to segment ab. */
function pointSegment(p: readonly [number, number], a: Vec3, b: Vec3): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l2 = dx * dx + dy * dy
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1])
}

/**
 * Every cut of the program (in machining order) below `stockBottom` against the hole rings of
 * radius `ringRadius`, with the tool's cutting radius: a hit when the tool footprint overlaps the
 * ring. Holes off the stock count too: the tool's footprint decides (a profile's breakthrough
 * beside the stock edge cuts the spoilboard there).
 */
export function insertHits(input: {
  readonly operations: readonly CheckOperation[]
  readonly holes: readonly InsertHole[]
  readonly ringRadius: number
  readonly stockBottom: number
}): InsertCheck {
  const { holes, ringRadius } = input
  const floor = input.stockBottom - BREAKTHROUGH_EPS
  const hits: InsertHit[] = []
  let through: string | undefined
  let pos: Vec3 | undefined
  for (const op of input.operations) {
    const reach = op.tool.diameter / 2 + ringRadius
    // the operation's breakthrough pieces, then only the holes near them (≤ 2,000 holes)
    const parts: { a: Vec3; b: Vec3; slack: number; index: number }[] = []
    checkMoves(op).forEach((m, index) => {
      const start: Vec3 = pos ?? m.to
      pos = m.to
      if (m.kind === 'rapid') return
      for (const s of moveSegments(start, m)) {
        const part = below(s, floor)
        if (part !== undefined) parts.push({ ...part, slack: s.slack, index })
      }
    })
    if (parts.length === 0) continue
    through ??= op.planOperationId
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const p of parts) {
      x0 = Math.min(x0, p.a[0], p.b[0])
      y0 = Math.min(y0, p.a[1], p.b[1])
      x1 = Math.max(x1, p.a[0], p.b[0])
      y1 = Math.max(y1, p.a[1], p.b[1])
    }
    const near = holes.filter(
      (h) => h.x >= x0 - reach && h.x <= x1 + reach && h.y >= y0 - reach && h.y <= y1 + reach,
    )
    if (near.length === 0) continue
    const met: string[] = []
    let first: { index: number; at: Vec3; lowestZ: number } | undefined
    for (const p of parts)
      for (const h of near) {
        if (met.includes(h.label)) continue
        if (pointSegment([h.x, h.y], p.a, p.b) - p.slack >= reach - 1e-6) continue
        met.push(h.label)
        const lowestZ = Math.min(p.a[2], p.b[2])
        first ??= { index: p.index, at: [h.x, h.y, lowestZ], lowestZ }
      }
    if (first !== undefined)
      hits.push({
        planOperationId: op.planOperationId,
        holes: met,
        moveIndex: first.index,
        at: first.at,
        lowestZ: first.lowestZ,
      })
  }
  return through === undefined ? { hits } : { hits, through }
}
