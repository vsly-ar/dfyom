/**
 * Where a V-bit's axis runs along a groove's wall (DF147 SL4), and that way as a run of the edge
 * chamfer's generator (DF1299): the wall path of a ring in climb direction, led out past the stock
 * at open ends, and the ramp down along a stretch, since a through Line's groove may still be solid.
 * Doc: docs/modes/edge-chamfers.md#grooves-along-their-edges
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { closestOnChains } from '../geometry/2d/measure'
import type { Element } from '../geometry/2d/model'
import type { Vec2 } from '../geometry/model'
import {
  isWallRefusal,
  keptWall,
  wallChamferDepth,
  wallPath,
  type ChamferWall,
} from '../geometry/wall-chamfer'
import { openLead } from './line'
import type { ToolpathTool } from './model'
import { segLength, segPoint, segReverse, segSlice, type Seg, type Seg3 } from './path'
import { elementSeg } from './region-rings'

type FaceSize = { readonly length: number; readonly width: number }
/** Where a ring stands: its axis into the air by `offset`, its tip `depth` below the edge. */
type RingPlace = { readonly offset: number; readonly depth: number }
type GrooveTool = Pick<ToolpathTool, 'diameter' | 'tipDiameter' | 'angle'>

const TOL = 1e-6

const refused = (
  id: string,
  text: string,
  path: (string | number)[],
  rule: string,
  message: string,
  params?: Record<string, unknown>,
): AppResult<never> =>
  fail('model.invariant', `${id}: ${text}`, {
    where: 'wallChamferRings',
    issues: [{ path, rule, message, ...(params === undefined ? {} : { params }) }],
  })

/** A blind groove (or one above tabs): the bevel ends above its floor (rule `belowGroove`). */
export function aboveFloor(op: {
  readonly id: string
  readonly width: number
  readonly angle: number
  readonly wall: ChamferWall
}): AppResult<void> {
  const { floor } = op.wall
  const depth = wallChamferDepth(op)
  if (floor === undefined || depth <= floor + TOL) return Ok(undefined)
  return refused(
    op.id,
    `the bevel (${depth.toFixed(2)} mm deep) reaches below the groove's wall (${floor.toFixed(2)} mm)`,
    ['operations', op.id, 'width'],
    'belowGroove',
    'the bevel is deeper than the groove',
    { depth, floor },
  )
}

/**
 * The axis of `ring` along the kept wall, start to end; undefined where nothing is left of it,
 * refused (`model.invariant`) when the cone reaches the groove's other wall at the face (rule
 * `otherWall`) or the path cannot be followed (`tooTight`, `selfNear`).
 */
export function groovePath(
  op: { readonly id: string; readonly angle: number; readonly wall: ChamferWall },
  ring: RingPlace,
  tool: GrooveTool,
  face: FaceSize,
): AppResult<Element[] | undefined> {
  const t = Math.tan((((tool.angle ?? op.angle) / 2) * Math.PI) / 180)
  const g = op.wall.halfWidth
  // the axis at the wall less the ring's offset into the air (the slot)
  const d = g - ring.offset
  const reach = Math.min(tool.diameter / 2, (tool.tipDiameter ?? 0) / 2 + ring.depth * t)
  if (d - reach < -g - TOL)
    return refused(
      op.id,
      `the tool's cone (${(2 * reach).toFixed(2)} mm at the face) reaches past the slot's other wall`,
      ['operations', op.id, 'width'],
      'otherWall',
      'the chamfer and the tool tip are wider than the slot',
      { slot: 2 * g, reach: 2 * reach },
    )
  const elements = wallPath(op.wall, d, reach, face)
  return isWallRefusal(elements)
    ? refused(
        op.id,
        elements.message,
        ['operations', op.id, 'edgeOf'],
        elements.refused,
        elements.message,
      )
    : Ok(elements)
}

/** The unit direction in which `s` goes at its end `u`. */
function direction(s: Seg, u: 0 | 1): Vec2 {
  if (s.kind === 'line') {
    const l = Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
    return [(s.to[0] - s.from[0]) / l, (s.to[1] - s.from[1]) / l]
  }
  const a = s.start + s.sweep * u
  const k = Math.sign(s.sweep)
  return [-Math.sin(a) * k, Math.cos(a) * k]
}

/** `groovePath` as a run with the groove on its left. */
export interface GrooveRun {
  readonly segs: Seg[]
  readonly closed: boolean
  /** Whether it starts and ends past the stock's edge. */
  readonly airIn?: true
  readonly airOut?: true
}

export function grooveRun(
  op: { readonly id: string; readonly angle: number; readonly wall: ChamferWall },
  ring: RingPlace,
  tool: GrooveTool,
  face: FaceSize,
): AppResult<GrooveRun | undefined> {
  return groovePath(op, ring, tool, face).map((elements) => {
    const along = (elements ?? []).flatMap((e) => elementSeg(e) ?? [])
    if (along.length === 0) return undefined
    // the kept side left of the path has the groove on its right
    const segs = op.wall.side === 'left' ? along.reverse().map(segReverse) : along
    if (op.wall.closed === true) return { segs, closed: true }
    const [first, last] = [segs[0]!, segs.at(-1)!]
    const [a, b] = [segPoint(first, 0), segPoint(last, 1)]
    const [t0, t1] = [direction(first, 0), direction(last, 1)]
    const back: Vec2 = [-t0[0], -t0[1]]
    const [l0, l1] = [
      openLead(a, back, tool.diameter / 2, face),
      openLead(b, t1, tool.diameter / 2, face),
    ]
    const from = (p: Vec2, t: Vec2, l: number): Vec2 => [p[0] + t[0] * l, p[1] + t[1] * l]
    return {
      segs: [
        ...(l0 === undefined ? [] : [{ kind: 'line' as const, from: from(a, back, l0), to: a }]),
        ...segs,
        ...(l1 === undefined ? [] : [{ kind: 'line' as const, from: b, to: from(b, t1, l1) }]),
      ],
      closed: false,
      ...(l0 === undefined ? {} : { airIn: true as const }),
      ...(l1 === undefined ? {} : { airOut: true as const }),
    }
  })
}

/** The groove's kept wall as a chain: where its edge lies. */
export const grooveEdge = (wall: ChamferWall): Element[] => keptWall(wall) ?? []

/**
 * Whether a place on the edge lies past the end of the open path `ring`: beside a groove's round
 * end, which is not bevelled.
 */
export function pastEnds(ring: GrooveRun): (p: Vec2) => boolean {
  if (ring.closed) return () => false
  const ends = [
    { at: segPoint(ring.segs[0]!, 0), out: direction(segReverse(ring.segs[0]!), 1) },
    { at: segPoint(ring.segs.at(-1)!, 1), out: direction(ring.segs.at(-1)!, 1) },
  ]
  const chain = {
    elements: ring.segs.map((s): Element => {
      const [a, b] = [segPoint(s, 0), segPoint(s, 1)]
      return s.kind === 'line'
        ? { kind: 'line', a, b }
        : { kind: 'arc', a, b, centre: s.center, ccw: s.sweep > 0 }
    }),
  }
  return (p) => {
    const q = closestOnChains([chain], p)?.point
    return (
      q !== undefined &&
      ends.some(
        ({ at, out }) =>
          Math.hypot(q[0] - at[0], q[1] - at[1]) < 1e-6 &&
          (p[0] - at[0]) * out[0] + (p[1] - at[1]) * out[1] > 1e-6,
      )
    )
  }
}

/**
 * The way down along the start of `segs`, from the face at `top` to `z` where they start, at most
 * `angle`° steep: back and forth where they are short.
 */
export function rampDown(segs: readonly Seg[], z: number, top: number, angle: number): Seg3[] {
  const need = (top - z) / Math.tan((angle * Math.PI) / 180)
  const length = segs.reduce((n, s) => n + segLength(s), 0)
  if (!(need > 0) || length < 1e-9) return []
  // the last leg ends at the start
  const legs = Math.ceil(need / length - 1e-9)
  const leg: Seg[] = []
  let left = need / legs
  for (const s of segs) {
    const l = segLength(s)
    leg.push(l <= left ? s : segSlice(s, 0, left / l))
    left -= l
    if (left <= 1e-9) break
  }
  const back = [...leg].reverse().map(segReverse)
  const went = leg.reduce((n, s) => n + segLength(s), 0)
  const out: Seg3[] = []
  let at = top
  for (let k = 0; k < legs; k++)
    for (const seg of (legs - k) % 2 === 1 ? back : leg) {
      const next = at - ((top - z) * segLength(seg)) / (went * legs)
      out.push({ seg, z0: at, z1: next })
      at = next
    }
  out.push({ ...out.pop()!, z1: z })
  return out
}
