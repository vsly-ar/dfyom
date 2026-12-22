/**
 * A through Cut along closed paths as a profile (DF1198 LC4): `side: 'on'`, the slot as wide as its
 * flat end mill. What a through profile of a closed loop has (its slot, its loose piece) is read
 * from it, so the two never differ.
 * Doc: docs/modes/engraved-patterns.md#line-for-cutting-df1198
 */
import { reverseLoop, signedArea, type Loop } from './2d/model'
import { lineChains } from './line'
import type { LineGeometry, ProfileTabs, StockGeometry } from './model'
import { profileLoops, type ProfileGeometry } from './outline'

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
  // counter-clockwise, as the outlines of a region
  const loops = lines.map((l): Loop => {
    const loop = { elements: l.elements }
    return signedArea(loop) < 0 ? reverseLoop(loop) : loop
  })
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

/**
 * LC4: a through Line with tabs as the profile that cuts it (`line`), from its face; undefined when
 * its lines are not all closed (`lineProfile`).
 */
export function tabbedLine(op: LineGeometry, tabs: ProfileTabs): ProfileGeometry | undefined {
  const p = lineProfile(op)
  if (p === undefined) return undefined
  return { ...p, ...(op.onZ === 0 ? {} : { onZ: op.onZ }), tabs, line: true }
}

/** A tabbed Line's profile read as the Line again, for the checks of its paths (`dfm.lineMerge`). */
export function lineOfProfile(op: ProfileGeometry, stock: StockGeometry): LineGeometry {
  return {
    kind: 'line',
    id: op.id,
    onZ: op.onZ ?? 0,
    paths: profileLoops(op).chains.map((outer) => ({
      center: [0, 0],
      contour: { kind: 'region', region: { pieces: [{ outer, holes: [] }] } },
    })),
    depth: { start: stock.thickness, end: stock.thickness },
    cutter: { kind: 'flat', diameter: op.slotWidth },
    through: true,
  }
}

/** The profile of a tabbed Line cut with a tool of `diameter`: its slot is that wide. */
export const withToolSlot = <T extends { readonly line?: true; readonly slotWidth: number }>(
  op: T,
  diameter: number,
): T => (op.line === true ? { ...op, slotWidth: diameter } : op)
