// Toolpaths as line segments for the viewport, and run playback: which segments the tool has
// done, found by following the tool position (`wpos`) forward along the path. Pure. Toolpaths
// are mm in the setup WCS; for an unrotated top setup that is the part frame (Z0 = stock top,
// docs/modes/plan-v0.1.md), other setups are placed on the part by the setup's frame (`placeBox`,
// the run layer's group matrix; task E2). Doc: docs/conventions/ui.md#viewport-task-35 (run scene)
import { applyPlacement, type Placement } from '../../../core/geometry/model'
import { NO_ROLE, roleCode, roleOfCode } from '../../../core/post/program'
import type { MoveRole, Toolpath, Vec3 } from '../../../core/toolpath/model'
import type { Box } from './mesh'

export interface ToolpathLines {
  /** Segment endpoints: 6 floats per segment. */
  readonly positions: Float32Array
  /** Per segment: `SEGMENT.feed`, `.rapid` or `.plunge` (a feed straight down, task 3.7). */
  readonly kind: Uint8Array
  /**
   * Per segment its move role code (hardening DF225 U1; `roleCode`, the line map's encoding,
   * `NO_ROLE` when unknown). Absent for an external file's moves: the group follows `kind`.
   */
  readonly role?: Uint8Array
  readonly segments: number
  /** The first segment of each toolpath (in the order given); a toolpath ends where the next starts. */
  readonly starts: Uint32Array
}

/** Segment kinds of `ToolpathLines.kind` (the colour group without a role: `segmentGroup`). */
export const SEGMENT = { feed: 0, rapid: 1, plunge: 2 } as const

/**
 * The four colour groups of the toolpath view (hardening DF225 U1, MQ9,
 * docs/plans/proposal-toolpath-ir.md#uses-of-roles): `cut` (`--vp-feed`), `entry` (plunges and
 * ramps, `--vp-plunge`), `leadLink` (leads and links, `--vp-lead-link`) and `nonCutting`
 * (approach, retract, traverse; `--vp-rapid`, dashed).
 */
export type RoleGroup = 'cut' | 'entry' | 'leadLink' | 'nonCutting'

export const ROLE_GROUPS: readonly RoleGroup[] = ['cut', 'entry', 'leadLink', 'nonCutting']

const GROUP_OF_ROLE: Readonly<Record<MoveRole, RoleGroup>> = {
  cut: 'cut',
  drill: 'cut',
  plunge: 'entry',
  ramp: 'entry',
  leadIn: 'leadLink',
  leadOut: 'leadLink',
  link: 'leadLink',
  approach: 'nonCutting',
  retract: 'nonCutting',
  traverse: 'nonCutting',
}

/**
 * A role's colour group (a drill cycle is `cut`; its rapids in the view are non-cutting,
 * `segmentGroup`). The gCode panel's role marks use it too.
 */
export function segmentGroupOfRole(role: MoveRole): RoleGroup {
  return GROUP_OF_ROLE[role]
}

/** The segment's role (undefined: not known, an external file's move). */
export function segmentRole(lines: ToolpathLines, i: number): MoveRole | undefined {
  const code = lines.role?.[i] ?? NO_ROLE
  return roleOfCode(code)
}

/**
 * The segment's colour group: by its role; a drill cycle's rapids (to and from the retract
 * level) are non-cutting, its feed is cut. Without a role (an external file) by `kind`: a rapid
 * is non-cutting, a plunge an entry, any other feed a cut.
 */
export function segmentGroup(lines: ToolpathLines, i: number): RoleGroup {
  const kind = lines.kind[i] ?? SEGMENT.feed
  const role = segmentRole(lines, i)
  if (role === undefined || (role === 'drill' && kind === SEGMENT.rapid))
    return kind === SEGMENT.rapid ? 'nonCutting' : kind === SEGMENT.plunge ? 'entry' : 'cut'
  return GROUP_OF_ROLE[role]
}

/** Per segment its group's index in `ROLE_GROUPS` (`segmentGroup`). */
export function segmentGroups(lines: ToolpathLines): Uint8Array {
  const out = new Uint8Array(lines.segments)
  for (let i = 0; i < lines.segments; i++) out[i] = ROLE_GROUPS.indexOf(segmentGroup(lines, i))
  return out
}

/**
 * The segment nearest to the screen point (`x`, `y`, CSS px from the canvas' top left) within
 * `maxPx`, among those `include` accepts (by their `ROLE_GROUPS` index); undefined when none.
 * `mvp` is the column-major model-view-projection matrix (three's `Matrix4.elements`); a segment
 * with an end behind the camera is skipped. Pure; O(segments), for a hover.
 */
export function nearestSegment(
  lines: ToolpathLines,
  groups: Uint8Array,
  mvp: ArrayLike<number>,
  size: { readonly width: number; readonly height: number },
  x: number,
  y: number,
  maxPx: number,
  include: (group: number) => boolean,
): number | undefined {
  const m = mvp
  const p = lines.positions
  let best: number | undefined
  let bestD = maxPx * maxPx
  const sx = [0, 0]
  const sy = [0, 0]
  for (let i = 0; i < lines.segments; i++) {
    if (!include(groups[i]!)) continue
    let behind = false
    for (let k = 0; k < 2; k++) {
      const o = 6 * i + 3 * k
      const px = p[o]!
      const py = p[o + 1]!
      const pz = p[o + 2]!
      const w = m[3]! * px + m[7]! * py + m[11]! * pz + m[15]!
      if (w <= 0) {
        behind = true
        break
      }
      sx[k] = (((m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!) / w + 1) / 2) * size.width
      sy[k] = ((1 - (m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!) / w) / 2) * size.height
    }
    if (behind) continue
    const dx = sx[1]! - sx[0]!
    const dy = sy[1]! - sy[0]!
    const len2 = dx * dx + dy * dy
    const t =
      len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - sx[0]!) * dx + (y - sy[0]!) * dy) / len2))
    const ex = sx[0]! + t * dx - x
    const ey = sy[0]! + t * dy - y
    const d = ex * ex + ey * ey
    if (d <= bestD) {
      bestD = d
      best = i
    }
  }
  return best
}

/** Arcs are drawn as chords of at most this angle (chord error r·(1 − cos 1.5°) ≈ 0.03 % of r). */
const ARC_STEP_RAD = (3 * Math.PI) / 180

/**
 * Flattens toolpaths (in machining order) into segments; drill cycles go down and up once. A feed
 * straight down (no XY motion) is a plunge.
 */
export function toolpathLines(toolpaths: readonly Toolpath[]): ToolpathLines {
  const pos: number[] = []
  const kind: number[] = []
  const role: number[] = []
  const starts: number[] = []
  let at: Vec3 | undefined
  let code = NO_ROLE
  const seg = (to: Vec3, isRapid: boolean) => {
    if (at !== undefined) {
      pos.push(at[0], at[1], at[2], to[0], to[1], to[2])
      const down = to[2] < at[2] && to[0] === at[0] && to[1] === at[1]
      kind.push(isRapid ? SEGMENT.rapid : down ? SEGMENT.plunge : SEGMENT.feed)
      role.push(code)
    }
    at = to
  }
  for (const tp of toolpaths) {
    starts.push(kind.length)
    for (const pass of tp.passes)
      for (const mv of pass.moves) {
        code = roleCode(mv.kind === 'drill' ? 'drill' : mv.role)
        switch (mv.kind) {
          case 'rapid':
            seg(mv.to, true)
            break
          case 'line':
            seg(mv.to, false)
            break
          case 'arc': {
            const from = at ?? mv.to
            const [cx, cy] = mv.center
            const a0 = Math.atan2(from[1] - cy, from[0] - cx)
            let a1 = Math.atan2(mv.to[1] - cy, mv.to[0] - cx)
            if (mv.cw && a1 >= a0) a1 -= 2 * Math.PI
            if (!mv.cw && a1 <= a0) a1 += 2 * Math.PI
            const r = Math.hypot(from[0] - cx, from[1] - cy)
            const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / ARC_STEP_RAD))
            for (let i = 1; i < n; i++) {
              const t = i / n
              const a = a0 + (a1 - a0) * t
              seg(
                [cx + r * Math.cos(a), cy + r * Math.sin(a), from[2] + (mv.to[2] - from[2]) * t],
                false,
              )
            }
            seg(mv.to, false)
            break
          }
          case 'drill': {
            const top: Vec3 = [mv.at[0], mv.at[1], mv.retract]
            seg(top, true)
            seg([mv.at[0], mv.at[1], mv.bottom], false)
            seg(top, true)
            break
          }
        }
      }
  }
  return {
    positions: new Float32Array(pos),
    kind: Uint8Array.from(kind),
    role: Uint8Array.from(role),
    segments: kind.length,
    starts: Uint32Array.from(starts),
  }
}

/**
 * `toolpathLines` that answers the same lines while it is given the same toolpath objects
 * (hardening DF1212): what is drawn from them, the GPU buffers included, is then kept when only
 * the selection, the colours or another part of the scene changed. One per place that draws.
 */
export function keptToolpathLines(): typeof toolpathLines {
  let last: { readonly of: readonly Toolpath[]; readonly lines: ToolpathLines } | undefined
  return (toolpaths) => {
    if (last?.of.length === toolpaths.length && last.of.every((t, i) => t === toolpaths[i]))
      return last.lines
    last = { of: [...toolpaths], lines: toolpathLines(toolpaths) }
    return last.lines
  }
}

const boundsOf = new WeakMap<ToolpathLines, Box>()

/** The box of all segments, kept with the lines (DF1501). */
export function linesBounds(lines: ToolpathLines): Box | undefined {
  if (lines.segments === 0) return undefined
  const kept = boundsOf.get(lines)
  if (kept !== undefined) return kept
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const p = lines.positions
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p[i + k]!)
      max[k] = Math.max(max[k]!, p[i + k]!)
    }
  const box = { min, max }
  boundsOf.set(lines, box)
  return box
}

/** Z values closer than this are one level (mm). */
const LEVEL_MM = 0.01

/**
 * How many levels of each toolpath (as `lines.starts`; one entry for lines without starts) lie
 * over each other (hardening DF1201): the level cuts by their Z, each counted by the share of
 * their common box it covers. Ten stepdowns of a pocket are 10; the rows of a sloped floor, each at
 * its own Z beside the last, stay near 1, and so does a drilling. At least 1. Pure.
 */
export function stackedLevels(lines: ToolpathLines): Float32Array {
  const paths = Math.max(1, lines.starts.length)
  const out = new Float32Array(paths).fill(1)
  const p = lines.positions
  for (let path = 0; path < paths; path++) {
    const from = lines.starts[path] ?? 0
    const to = lines.starts[path + 1] ?? lines.segments
    const boxes = new Map<number, [number, number, number, number]>()
    for (let i = from; i < to; i++) {
      const o = 6 * i
      if (lines.kind[i] !== SEGMENT.feed || Math.abs(p[o + 5]! - p[o + 2]!) >= LEVEL_MM) continue
      const z = Math.round(p[o + 2]! / LEVEL_MM)
      let b = boxes.get(z)
      if (b === undefined) boxes.set(z, (b = [Infinity, Infinity, -Infinity, -Infinity]))
      b[0] = Math.min(b[0], p[o]!, p[o + 3]!)
      b[1] = Math.min(b[1], p[o + 1]!, p[o + 4]!)
      b[2] = Math.max(b[2], p[o]!, p[o + 3]!)
      b[3] = Math.max(b[3], p[o + 1]!, p[o + 4]!)
    }
    if (boxes.size === 0) continue
    const all = [...boxes.values()]
    // a straight slot's level has no width: a little, so that its levels count too
    const area = (b: readonly number[]) => (b[2]! - b[0]! + 0.1) * (b[3]! - b[1]! + 0.1)
    const whole = [0, 1, 2, 3].map((k) =>
      all.reduce((v, b) => (k < 2 ? Math.min(v, b[k]!) : Math.max(v, b[k]!)), all[0]![k]!),
    )
    out[path] = Math.max(1, all.reduce((n, b) => n + area(b), 0) / area(whole))
  }
  return out
}

/**
 * The opacity of a toolpath of one level, what each level more takes off, and the least
 * (DF1201): any toolpath, and the focused one, which stays the clearest but still lets the part
 * show through a stack of levels.
 */
export const LINE_OPACITY = {
  any: { one: 0.75, perLevel: 0.05, least: 0.25 },
  focused: { one: 1, perLevel: 0.05, least: 0.5 },
} as const

export const lineOpacity = (levels: number, which: keyof typeof LINE_OPACITY = 'any'): number => {
  const { one, perLevel, least } = LINE_OPACITY[which]
  return Math.max(least, one - perLevel * (levels - 1))
}

const levelsOf = new WeakMap<ToolpathLines, Float32Array>()

/** `stackedLevels`, kept with the lines (DF1212: counted once per set of lines). */
export function keptLevels(lines: ToolpathLines): Float32Array {
  let out = levelsOf.get(lines)
  if (out === undefined) levelsOf.set(lines, (out = stackedLevels(lines)))
  return out
}

/**
 * The end (exclusive) of what the tool is cutting from segment `done` on: the way to the level it
 * goes to and that level, within the toolpath (DF1201); `done` when nothing is done yet or all is.
 */
export function runningEnd(lines: ToolpathLines, done: number): number {
  if (done <= 0 || done >= lines.segments) return done
  const end = lines.starts.find((s) => s > done) ?? lines.segments
  const p = lines.positions
  const z = (i: number, k: 2 | 5) => p[6 * i + k]!
  const level = (i: number) => Math.abs(z(i, 5) - z(i, 2)) < LEVEL_MM
  let i = done
  while (i < end && !level(i)) i++
  if (i === end) return end
  const at = z(i, 2)
  while (i < end && level(i) && Math.abs(z(i, 2) - at) < LEVEL_MM) i++
  return i
}

/** v0.7 PW5: the toolpath (index as `lines.starts`) holding segment `segment`. */
export function toolpathOfSegment(lines: Pick<ToolpathLines, 'starts'>, segment: number): number {
  const s = lines.starts
  let lo = 0
  let hi = s.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (s[mid]! <= segment) lo = mid
    else hi = mid - 1
  }
  return lo
}

const keptBounds = new WeakMap<ToolpathLines, Map<number, Box | undefined>>()

/**
 * v0.7 PW5: the box (WCS) of toolpath `index`'s segments; undefined without any. Kept with the
 * lines, which never change: each selection asks for it (DF1501).
 */
export function toolpathBounds(lines: ToolpathLines, index: number): Box | undefined {
  let kept = keptBounds.get(lines)
  if (kept === undefined) keptBounds.set(lines, (kept = new Map()))
  if (!kept.has(index)) kept.set(index, measuredBounds(lines, index))
  return kept.get(index)
}

function measuredBounds(lines: ToolpathLines, index: number): Box | undefined {
  if (index < 0 || index >= lines.starts.length) return undefined
  const from = lines.starts[index]!
  const to = index + 1 < lines.starts.length ? lines.starts[index + 1]! : lines.segments
  if (to <= from) return undefined
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const p = lines.positions
  for (let i = from * 6; i < to * 6; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p[i + k]!)
      max[k] = Math.max(max[k]!, p[i + k]!)
    }
  return { min, max }
}

/** The box around `box` placed by `frame` (WCS → part frame); `box` itself without a frame. */
export function placeBox(box: Box | undefined, frame: Placement | undefined): Box | undefined {
  if (box === undefined || frame === undefined) return box
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const x of [box.min[0], box.max[0]])
    for (const y of [box.min[1], box.max[1]])
      for (const z of [box.min[2], box.max[2]]) {
        const q = applyPlacement(frame, [x, y, z])
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k]!, q[k]!)
          max[k] = Math.max(max[k]!, q[k]!)
        }
      }
  return { min, max }
}

/** Distance from `q` to segment `i`. */
function distanceToSegment(lines: ToolpathLines, i: number, q: readonly number[]): number {
  const p = lines.positions
  const o = 6 * i
  const ax = p[o]!
  const ay = p[o + 1]!
  const az = p[o + 2]!
  const dx = p[o + 3]! - ax
  const dy = p[o + 4]! - ay
  const dz = p[o + 5]! - az
  const len2 = dx * dx + dy * dy + dz * dz
  const t =
    len2 === 0
      ? 0
      : Math.min(1, Math.max(0, ((q[0]! - ax) * dx + (q[1]! - ay) * dy + (q[2]! - az) * dz) / len2))
  return Math.hypot(ax + t * dx - q[0]!, ay + t * dy - q[1]!, az + t * dz - q[2]!)
}

/** Status reports have 3 decimals; arc chords deviate a little more on large radii. */
export const PLAYBACK_TOLERANCE_MM = 0.1

/** Segments per box of `chunkBoxes`. */
const CHUNK = 64

const boxesOf = new WeakMap<Float32Array, Float32Array>()

/**
 * The box (min XYZ, max XYZ) around every `CHUNK` segments, built once per path (alpha PF4): a
 * search of a long path skips whole chunks the tool is not at.
 */
function chunkBoxes(lines: ToolpathLines): Float32Array {
  const known = boxesOf.get(lines.positions)
  if (known !== undefined) return known
  const p = lines.positions
  const n = Math.ceil(lines.segments / CHUNK)
  const boxes = new Float32Array(6 * n)
  for (let c = 0; c < n; c++) {
    const end = Math.min(lines.segments, (c + 1) * CHUNK) * 6
    for (let k = 0; k < 3; k++) {
      let min = Infinity
      let max = -Infinity
      for (let i = c * CHUNK * 6 + k; i < end; i += 3) {
        const v = p[i]!
        if (v < min) min = v
        if (v > max) max = v
      }
      boxes[6 * c + k] = min
      boxes[6 * c + 3 + k] = max
    }
  }
  boxesOf.set(p, boxes)
  return boxes
}

/**
 * The segment the tool is on, searching forward from `from` (never back: the path revisits XY
 * positions at other depths, and rapids retrace). Segments before the result are done. A position
 * on no later segment (a tool change, the post's own moves) keeps `from`; that looks at the whole
 * rest of the path, so chunks whose box the tool is not at are skipped (PF4: at 41 copies the
 * plain search took a third of the window's time, and Stop waited behind it).
 */
export function advancePlayback(
  lines: ToolpathLines,
  from: number,
  tool: readonly number[],
  tolerance = PLAYBACK_TOLERANCE_MM,
): number {
  const boxes = chunkBoxes(lines)
  const away = (c: number): boolean => {
    for (let k = 0; k < 3; k++)
      if (tool[k]! < boxes[6 * c + k]! - tolerance || tool[k]! > boxes[6 * c + 3 + k]! + tolerance)
        return true
    return false
  }
  let i = Math.max(0, from)
  while (i < lines.segments) {
    const c = Math.floor(i / CHUNK)
    const end = Math.min(lines.segments, (c + 1) * CHUNK)
    if (away(c)) i = end
    else for (; i < end; i++) if (distanceToSegment(lines, i, tool) <= tolerance) return i
  }
  return from
}
