/**
 * FR8 repeat and mirror in a shape: the placements of an item's copies (linear, polar, mirror),
 * their checks, and the region of the copies joined. The resolver (shape.ts) applies the item's
 * `op` once to that region. Pure TS apart from the port's booleans.
 * Doc: docs/modes/design-v0.3.md#repeat-and-mirror-fr8,
 * docs/plans/proposal-fits-and-repeats.md#5-repeat-and-mirror-in-a-shape
 */
import type { Issue } from '../../shared/errors/app-error'
import { Err, Ok, type AppResult } from '../../shared/result'
import type { Vec2 } from '../geometry/model'
import type { Loop, Region } from '../geometry/2d/model'
import { orientPath, orientRegion, translatePath, translateRegion } from '../geometry/2d/place'
import type { Region2dPort } from '../geometry/2d/port'
import { REPEAT_COUNT_MAX, REPEAT_COUNT_MIN, type ShapeItem, type ShapeRepeat } from './shape.dto'

/** One copy: mirrored (x → −x) and turned about the origin, then moved by `offset`. */
export interface RepeatPlacement {
  readonly rotation: number
  readonly mirror: boolean
  readonly offset: Vec2
}

const IDENTITY: RepeatPlacement = { rotation: 0, mirror: false, offset: [0, 0] }

/** cos and sin in degrees, exact at multiples of 90° (as place.ts). */
function cosSin(deg: number): readonly [number, number] {
  const turn = (((deg % 360) + 360) % 360) / 90
  if (Number.isInteger(turn)) return [[1, 0, -1, 0][turn]!, [0, 1, 0, -1][turn]!]
  const r = (deg * Math.PI) / 180
  return [Math.cos(r), Math.sin(r)]
}

/** The point under the placement's orientation alone (no offset). */
function orientPoint(p: Vec2, o: { rotation: number; mirror: boolean }): Vec2 {
  const [c, s] = cosSin(o.rotation)
  const x = o.mirror ? -p[0] : p[0]
  return [c * x - s * p[1], s * x + c * p[1]]
}

/** A point placed as copy `pl` places it. */
export function placePoint(p: Vec2, pl: RepeatPlacement): Vec2 {
  const q = orientPoint(p, pl)
  return [q[0] + pl.offset[0], q[1] + pl.offset[1]]
}

/** The orientation about `pivot` instead of the origin: the offset keeps `pivot` in place. */
function about(pivot: Vec2, rotation: number, mirror: boolean): RepeatPlacement {
  const q = orientPoint(pivot, { rotation, mirror })
  return { rotation, mirror, offset: [pivot[0] - q[0], pivot[1] - q[1]] }
}

/** The polar repeat's angle between copies (degrees): as given, or 360° ÷ count. */
export const polarAngle = (r: Extract<ShapeRepeat<number>, { kind: 'polar' }>): number =>
  r.angle ?? 360 / r.count

/** How many copies a repeat makes (the item itself included). */
export const repeatCount = (r: ShapeRepeat<number> | undefined): number =>
  r === undefined ? 1 : r.kind === 'mirror' ? 2 : r.count

/**
 * The placements of every copy, the item itself first. A mirror across the line through `point`
 * at `angle` is x → −x turned by 2·angle − 180°, about `point`.
 */
export function repeatPlacements(r: ShapeRepeat<number> | undefined): RepeatPlacement[] {
  if (r === undefined) return [IDENTITY]
  switch (r.kind) {
    case 'linear':
      return Array.from({ length: r.count }, (_, k) => ({
        rotation: 0,
        mirror: false,
        offset: [k * r.step[0], k * r.step[1]] as Vec2,
      }))
    case 'polar': {
      const a = polarAngle(r)
      return Array.from({ length: r.count }, (_, k) =>
        k === 0 ? IDENTITY : about(r.center, k * a, false),
      )
    }
    case 'mirror':
      return [IDENTITY, about(r.center, 2 * r.angle - 180, true)]
  }
}

/** A region placed as one copy (a mirror keeps outer loops counter-clockwise). */
export function placeRegion(region: Region, pl: RepeatPlacement): Region {
  if (pl === IDENTITY) return region
  return translateRegion(orientRegion(region, pl), pl.offset)
}

/** A loop or path placed as one copy (its direction of travel kept), for drawing copies. */
export function placeLoop(loop: Loop, pl: RepeatPlacement): Loop {
  if (pl === IDENTITY) return loop
  return translatePath(orientPath(loop, pl), pl.offset)
}

/**
 * Issues of item `n`'s repeat, at `items.<n>.repeat.<param>`: an open path (`repeatOpenPath`),
 * a count that is not a whole number from 2 to 200 (`range`), a linear step of zero length or a
 * polar angle of 0 or beyond ±360° (`repeatOverlaps`: every copy on the first).
 */
export function repeatIssues(item: ShapeItem<number>, n: number): Issue[] {
  const r = item.repeat
  if (r === undefined) return []
  const at = (param: string[], rule: string, message: string, params?: Record<string, unknown>) =>
    ({
      path: ['items', n, 'repeat', ...param],
      rule,
      message,
      ...(params === undefined ? {} : { params }),
    }) satisfies Issue
  if (item.kind === 'path' && !item.closed)
    return [at([], 'repeatOpenPath', 'an open path cannot be repeated: close it')]
  const out: Issue[] = []
  if (r.kind !== 'mirror') {
    if (!Number.isInteger(r.count) || r.count < REPEAT_COUNT_MIN || r.count > REPEAT_COUNT_MAX)
      out.push(
        at(
          ['count'],
          'range',
          `must be a whole number from ${REPEAT_COUNT_MIN} to ${REPEAT_COUNT_MAX}`,
          { min: REPEAT_COUNT_MIN, max: REPEAT_COUNT_MAX, actual: r.count },
        ),
      )
  }
  if (r.kind === 'linear' && Math.hypot(r.step[0], r.step[1]) < 1e-6)
    out.push(at(['step'], 'repeatOverlaps', 'the step is zero: every copy lies on the first'))
  if (r.kind === 'polar' && out.length === 0) {
    const a = polarAngle(r)
    if (!(Math.abs(a) > 1e-9 && Math.abs(a) <= 360))
      out.push(
        at(['angle'], 'range', 'must be more than 0° and at most 360°', {
          min: 0,
          max: 360,
          actual: a,
        }),
      )
  }
  return out
}

/**
 * The item's region repeated: its copies joined (the item's `op` is applied once afterwards by
 * the resolver). Copies without holes are joined in one `normalise` (counter-clockwise loops are
 * united); copies with holes are united pairwise, as a balanced tree.
 */
export function repeatRegion(
  port: Region2dPort,
  region: Region,
  repeat: ShapeRepeat<number> | undefined,
): AppResult<Region> {
  const placements = repeatPlacements(repeat)
  if (placements.length === 1) return Ok(region)
  const copies = placements.map((pl) => placeRegion(region, pl))
  if (region.pieces.every((p) => p.holes.length === 0))
    return port.normalise(copies.flatMap((c) => c.pieces.map((p) => p.outer)))
  let level = copies
  while (level.length > 1) {
    const next: Region[] = []
    for (let i = 0; i < level.length; i += 2) {
      const b = level[i + 1]
      if (b === undefined) {
        next.push(level[i]!)
        continue
      }
      const u = port.union(level[i]!, b)
      if (u.isErr()) return Err(u.unwrapErr())
      next.push(u.unwrap())
    }
    level = next
  }
  return Ok(level[0]!)
}
