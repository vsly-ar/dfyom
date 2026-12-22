/**
 * A through Cut along closed paths as a profile (DF1198 LC4): `side: 'on'`, the slot as wide as its
 * flat end mill. What a through profile of a closed loop has (its slot, its loose piece) is read
 * from it, so the two never differ.
 * Doc: docs/modes/engraved-patterns.md#line-for-cutting-df1198
 */
import type { Loop } from './2d/model'
import { lineChains } from './line'
import type { LineGeometry } from './model'
import type { ProfileGeometry } from './outline'

const known = new WeakMap<LineGeometry, ProfileGeometry | null>()

/**
 * The profile of a through Line whose lines are all closed, one outline per loop; undefined for any
 * other Line (blind, engraved, an open line among them, loops that share edges).
 */
export function lineProfile(op: LineGeometry): ProfileGeometry | undefined {
  let p = known.get(op)
  if (p === undefined) {
    p = build(op) ?? null
    known.set(op, p)
  }
  return p ?? undefined
}

function build(op: LineGeometry): ProfileGeometry | undefined {
  if (op.through !== true) return undefined
  const { lines, coincident } = lineChains(op)
  if (lines.length === 0 || coincident > 0 || lines.some((l) => !l.closed)) return undefined
  const loops = lines.map((l): Loop => ({ elements: l.elements }))
  return {
    kind: 'profile',
    id: op.id,
    ...(op.direction === undefined ? {} : { direction: op.direction }),
    ...(op.plane === undefined ? {} : { plane: op.plane }),
    shape: {
      center: [0, 0],
      contour: { kind: 'region', region: { pieces: loops.map((outer) => ({ outer, holes: [] })) } },
    },
    side: 'on',
    slotWidth: op.cutter.diameter,
    tabs: { count: 0, width: 0, thickness: 0 },
  }
}
