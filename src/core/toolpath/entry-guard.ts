/**
 * The export's entry guard (hardening DF1397): the program's operations as one path, each
 * operation entered where its own generated toolpath enters, and no move that goes sideways while
 * it comes down through air. It reads the moves alone, not the links that made them, so a link put
 * on the wrong toolpath is refused whatever numbered it.
 * Doc: docs/modes/safe-links.md#entry-guard-df1397
 *
 * Pure, headless.
 */
import type { MoveRole, Toolpath, Vec3 } from './model'
import { moveEnd } from './stats'

/** How far apart two positions in XY still count as one (mm). */
const SAME_XY = 0.01
const EPS = 1e-6

export interface EntryHit {
  /** Index into the operations. */
  readonly index: number
  readonly from: Vec3
  readonly to: Vec3
}

/** Fed straight down by definition (`MoveRole`); a ramp and a lead-in may go sideways. */
const STRAIGHT: ReadonlySet<MoveRole> = new Set(['approach', 'plunge'])

const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1]) > SAME_XY

/** Where a toolpath's first cut starts: the end of the rapids before it. */
function entryOf(tp: Toolpath): Vec3 | undefined {
  let at: Vec3 | undefined
  for (const m of tp.passes.flatMap((p) => p.moves)) {
    if (m.kind !== 'rapid') return at
    at = m.to
  }
  return undefined
}

/** The first wrong entry of each operation of the program, in program order. */
export function entryHits(
  ops: readonly { readonly toolpath: Toolpath; readonly generated: Toolpath }[],
): EntryHit[] {
  const out: EntryHit[] = []
  let at: Vec3 | undefined
  for (const [index, op] of ops.entries()) {
    const entry = entryOf(op.generated)
    let entered = false
    let hit: EntryHit | undefined
    for (const m of op.toolpath.passes.flatMap((p) => p.moves)) {
      const to = moveEnd(m)
      if (at !== undefined && hit === undefined) {
        const down = to[2] < at[2] - EPS && apart(at, to)
        const straight = m.kind === 'rapid' || (m.kind !== 'drill' && STRAIGHT.has(m.role))
        const astray = m.kind !== 'rapid' && !entered && entry !== undefined && apart(at, entry)
        if (astray || (down && straight)) hit = { index, from: at, to }
      }
      if (m.kind !== 'rapid') entered = true
      at = to
    }
    if (hit !== undefined) out.push(hit)
  }
  return out
}
