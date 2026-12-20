/**
 * The pocket's slot rule (heatsink presets H1, HS-E, Q201): a piece of a pocket's region that is a
 * straight slot exactly as wide as the tool (a sharp rectangle whose width is the tool's Ø within
 * `SLOT_FIT_TOLERANCE` on each side) is cut once per level along its centre line instead of as a
 * ring (whose return leg is in air). The slot's ends that lie on the stock edge or beyond it are
 * **open**: the centre line runs past the edge as an open pocket's tool centre does (DF61's
 * `openReach`), so the slot opens fully, and the tool steps down there with no ramp; a closed end
 * stops a radius short of it and is entered by a ramp along the centre line. No finishing ring
 * (the walls are as the tool leaves them). Generic: any pocket, not only patterns. H3: a slot with
 * round ends (two parallel lines joined by arcs of half its width: an obround, a Round rectangle)
 * is one too; its ends are where the tool's own round ends are.
 * Doc: docs/modes/pattern-presets.md#plan, docs/modes/pattern-presets.md#implementation-h1,
 * docs/modes/pattern-presets.md#implementation-h3
 *
 * DF943: on a framed part an end that lies on the part frame, or less than R past it, runs past the
 * frame into the waste by the same reach, where the caller allows it (`SlotFrame`): its square
 * corners in the part are cut. The waste is material, so such an end is entered as a closed one.
 * Doc: docs/plans/proposal-stock-and-part.md#slot-ends-at-the-frame-df943
 *
 * The DFM rest-material check (shape-measure.ts) takes the same slots out first: the centre line
 * leaves nothing in them.
 *
 * Pure. Face frame (the pocket generator's frame).
 */
import type { StockGeometry, Vec2 } from './model'
import type { Region, RegionPiece } from './2d/model'
import type { Region2dPort } from './2d/port'
import { faceRectangle, ON_EDGE, openReach, type FaceRect } from './open-sides'

/**
 * A slot is the tool's Ø within this on each side: the pocket's `TOOL_FIT_TOLERANCE`
 * (toolpath/pocket.ts; geometry does not import toolpath, a test keeps them equal).
 */
export const SLOT_FIT_TOLERANCE = 0.01

/**
 * How far past the stock edge a narrow slot's open end runs beyond the tool radius (mm, DF164):
 * the tool steps down there with its disc wholly in air.
 */
export const SLOT_AIR = 0.5

/**
 * A narrow slot's finishing loop (DF164): the tool centre `offset` (w / 2 − R) either side of the
 * centre line; a closed round end (`roundA`, `roundB`) turns on an arc of that radius about the
 * point `offset` inside the line's end, every other end straight across.
 */
export interface SlotFinish {
  readonly offset: number
  readonly roundA: boolean
  readonly roundB: boolean
}

/** One slot's tool-centre line, `a` to `b`, and which of its ends are open (beyond the stock). */
export interface SlotPass {
  readonly a: Vec2
  readonly b: Vec2
  readonly openA: boolean
  readonly openB: boolean
  /** DF943: the end runs past the part frame into the waste (material: it is not `open`). */
  readonly wasteA?: true | undefined
  readonly wasteB?: true | undefined
  /** DF164: a narrow slot's finishing loop; undefined: as wide as the tool, no finishing (H1). */
  readonly finish?: SlotFinish | undefined
}

/** DF943: the part frame past which slot ends may run into the waste (face frame). */
export interface SlotFrame {
  readonly face: FaceRect
  /** The other parts' frames on the stock: no end runs into one. */
  readonly others: readonly FaceRect[]
}

/** Angle tolerance of "parallel" and "square" (sine of the angle between the sides). */
const SQUARE = 1e-6

const sub = (p: Vec2, q: Vec2): Vec2 => [p[0] - q[0], p[1] - q[1]]
const len = (v: Vec2) => Math.hypot(v[0], v[1])
const mid = (p: Vec2, q: Vec2): Vec2 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]

/** The piece's four corners when it is a rectangle of four lines without holes. */
function rectangleCorners(piece: RegionPiece): Vec2[] | undefined {
  if (piece.holes.length > 0) return undefined
  const els = piece.outer.elements
  if (els.length !== 4 || els.some((e) => e.kind !== 'line')) return undefined
  const c = els.map((e) => e.a)
  const sides = c.map((p, i) => sub(c[(i + 1) % 4]!, p))
  for (let i = 0; i < 4; i++) {
    const u = sides[i]!
    const v = sides[(i + 1) % 4]!
    const lu = len(u)
    const lv = len(v)
    if (lu <= 0 || lv <= 0) return undefined
    // adjacent sides square (so opposite sides are parallel)
    if (Math.abs(u[0] * v[0] + u[1] * v[1]) / (lu * lv) > SQUARE) return undefined
  }
  return c
}

/** A slot's two ends: each the end's two corners and its far point on the centre line. */
interface SlotEnds {
  readonly e1: readonly [Vec2, Vec2]
  readonly e2: readonly [Vec2, Vec2]
  readonly m1: Vec2
  readonly m2: Vec2
  readonly width: number
  readonly round: boolean
}

/** A sharp rectangle's ends: its short sides. */
function rectangleEnds(piece: RegionPiece): SlotEnds | undefined {
  const c = rectangleCorners(piece)
  if (c === undefined) return undefined
  const s0 = len(sub(c[1]!, c[0]!))
  const s1 = len(sub(c[2]!, c[1]!))
  const [e1, e2, width] =
    s0 <= s1
      ? [[c[0]!, c[1]!] as const, [c[2]!, c[3]!] as const, s0]
      : [[c[1]!, c[2]!] as const, [c[3]!, c[0]!] as const, s1]
  return { e1, e2, m1: mid(e1[0], e1[1]), m2: mid(e2[0], e2[1]), width, round: false }
}

/**
 * H3: a round-ended slot's ends: exactly two lines, antiparallel, the elements between them arcs
 * about one centre each side of radius half the lines' distance (within `SLOT_FIT_TOLERANCE`).
 * The corners are where the arcs start; the far point is the arc centre plus that radius.
 */
function roundEnds(piece: RegionPiece): SlotEnds | undefined {
  if (piece.holes.length > 0) return undefined
  const els = piece.outer.elements
  const lines = els.flatMap((e, i) => (e.kind === 'line' ? [i] : []))
  if (lines.length !== 2 || lines.length === els.length) return undefined
  const [i, j] = lines as [number, number]
  const l1 = els[i]!
  const l2 = els[j]!
  const u = sub(l1.b, l1.a)
  const v = sub(l2.b, l2.a)
  const lu = len(u)
  const lv = len(v)
  if (lu <= 0 || lv <= 0) return undefined
  // antiparallel (the loop runs up one side and down the other)
  if ((u[0] * v[0] + u[1] * v[1]) / (lu * lv) > -1 + SQUARE) return undefined
  if (Math.abs(u[0] * v[1] - u[1] * v[0]) / (lu * lv) > SQUARE) return undefined
  const d: Vec2 = [u[0] / lu, u[1] / lu]
  const width = Math.abs(-d[1] * (l2.a[0] - l1.a[0]) + d[0] * (l2.a[1] - l1.a[1]))
  /** The arcs from element `from` + 1 up to `to` − 1 (cyclic): one centre, radius width / 2. */
  const end = (from: number, to: number): Vec2 | undefined => {
    let centre: Vec2 | undefined
    for (let k = (from + 1) % els.length; k !== to; k = (k + 1) % els.length) {
      const e = els[k]!
      if (e.kind !== 'arc') return undefined
      if (centre !== undefined && len(sub(e.centre, centre)) > SLOT_FIT_TOLERANCE) return undefined
      if (Math.abs(len(sub(e.a, e.centre)) - width / 2) > SLOT_FIT_TOLERANCE) return undefined
      centre ??= e.centre
    }
    return centre
  }
  const c2 = end(i, j)
  const c1 = end(j, i)
  if (c1 === undefined || c2 === undefined) return undefined
  const r = width / 2
  return {
    e1: [l2.b, l1.a],
    e2: [l1.b, l2.a],
    m1: [c1[0] - d[0] * r, c1[1] - d[1] * r],
    m2: [c2[0] + d[0] * r, c2[1] + d[1] * r],
    width,
    round: true,
  }
}

/** Whether a point lies on the edge of the face rectangle (within `ON_EDGE`) or beyond it. */
const onOrBeyond = (p: Vec2, face: Pick<StockGeometry, 'length' | 'width'>) =>
  p[0] <= ON_EDGE ||
  p[1] <= ON_EDGE ||
  p[0] >= face.length - ON_EDGE ||
  p[1] >= face.width - ON_EDGE

/** The extent of rectangle `r` along `axis` (0: x, 1: y). */
const extent = (r: FaceRect, axis: 0 | 1): readonly [number, number] => {
  const lo = r.at?.[axis] ?? 0
  return [lo, lo + (axis === 0 ? r.length : r.width)]
}

/**
 * DF943: where the tool centre ends when a square slot end runs past the part frame: `m` the end's
 * middle, `out` the direction out of the slot there, `other` the far end's middle. Undefined (the
 * end stays closed): the slot is not square to a frame side, the end lies inside the frame or at
 * least `R` past it (the tool then covers the slot's full width at the frame already), the slot lies
 * in the waste, or another part's frame is too near for the tool to reach the frame side.
 */
function wasteEnd(
  m: Vec2,
  out: Vec2,
  other: Vec2,
  width: number,
  R: number,
  allowance: number,
  frame: SlotFrame,
): Vec2 | undefined {
  const axis = Math.abs(out[0]) > Math.abs(out[1]) ? 0 : 1
  const across = axis === 0 ? 1 : 0
  if (Math.abs(out[across]) > SQUARE) return undefined
  const s = Math.sign(out[axis])
  const [lo, hi] = extent(frame.face, axis)
  const side = s > 0 ? hi : lo
  const past = (m[axis] - side) * s
  if (past < -ON_EDGE || past >= R - 1e-9 || (other[axis] - side) * s >= 0) return undefined
  const [c0, c1] = extent(frame.face, across)
  if (m[across] + width / 2 <= c0 || m[across] - width / 2 >= c1) return undefined
  // the tool centre past the frame side, as past an open pocket's, short of the other parts
  let run = openReach(R, allowance) - R
  const half = Math.max(R, width / 2)
  for (const o of frame.others) {
    const [a0, a1] = extent(o, across)
    if (m[across] + half <= a0 || m[across] - half >= a1) continue
    const [b0, b1] = extent(o, axis)
    const [near, far] = s > 0 ? [b0 - side, b1 - side] : [side - b1, side - b0]
    if (far > past - R) run = Math.min(run, near - R)
  }
  if (run < 0) return undefined
  const end = side + s * run
  return axis === 0 ? [end, m[1]] : [m[0], end]
}

/**
 * The slot pieces of `region` for a tool of `diameter` (with the pocket's finishing `allowance`,
 * which sets how far past an open end the centre runs and how much wider than the tool a narrow
 * slot may be), and the rest of the region, unchanged in order. Without `face` every end is
 * closed; with `face` and `port` a piece that is no slot is tried again clipped to the face
 * (DF164; a port failure keeps the piece). With `frame` (DF943) ends on it run into the waste.
 */
export function slotSplit(
  region: Region,
  diameter: number,
  allowance: number,
  face?: Pick<StockGeometry, 'length' | 'width'>,
  port?: Region2dPort,
  frame?: SlotFrame,
): { region: Region; slots: SlotPass[] } {
  const R = diameter / 2
  const rest: RegionPiece[] = []
  const slots: SlotPass[] = []
  for (const piece of region.pieces) {
    const s =
      slotOf(piece, R, allowance, face, frame) ??
      clippedSlot(piece, R, allowance, face, port, frame)
    if (s === undefined) rest.push(piece)
    else slots.push(s)
  }
  return slots.length === 0 ? { region, slots } : { region: { pieces: rest }, slots }
}

/** DF164: the slot the piece's part within the stock face is, when it reaches past the face. */
function clippedSlot(
  piece: RegionPiece,
  R: number,
  allowance: number,
  face: Pick<StockGeometry, 'length' | 'width'> | undefined,
  port: Region2dPort | undefined,
  frame: SlotFrame | undefined,
): SlotPass | undefined {
  if (face === undefined || port === undefined) return undefined
  const inside = port.intersect({ pieces: [piece] }, faceRectangle(face))
  if (inside.isErr() || inside.unwrap().pieces.length !== 1) return undefined
  const s = slotOf(inside.unwrap().pieces[0]!, R, allowance, face, frame)
  // a piece wholly inside comes back unchanged (and was no slot); the clip must open an end
  return s !== undefined && (s.openA || s.openB) ? s : undefined
}

function slotOf(
  piece: RegionPiece,
  R: number,
  allowance: number,
  face: Pick<StockGeometry, 'length' | 'width'> | undefined,
  frame: SlotFrame | undefined,
): SlotPass | undefined {
  // the short sides (round ends: the arcs) are the slot's ends
  const shape = rectangleEnds(piece) ?? roundEnds(piece)
  if (shape === undefined) return undefined
  const { e1, e2, m1, m2, width, round } = shape
  const length = len(sub(m2, m1))
  if (length <= width || width < 2 * R - 2 * SLOT_FIT_TOLERANCE - 1e-9) return undefined
  // as wide as the tool (H1), or narrow: wider by at most twice the allowance (DF164)
  const exact = width <= 2 * R + 2 * SLOT_FIT_TOLERANCE + 1e-9
  if (!exact && width > 2 * R + 2 * allowance + 1e-9) return undefined
  const d: Vec2 = [(m2[0] - m1[0]) / length, (m2[1] - m1[1]) / length]
  const open = (e: readonly [Vec2, Vec2]) =>
    face !== undefined && onOrBeyond(e[0], face) && onOrBeyond(e[1], face)
  const openA = open(e1)
  const openB = open(e2)
  // open: past the edge as an open pocket's tool centre (r √½ + allowance), a narrow slot's
  // wholly in air (its levels step down there); closed: R inside
  const past = exact ? openReach(R, allowance) - R : R + SLOT_AIR
  const intoWaste = (isOpen: boolean, m: Vec2, out: Vec2, other: Vec2) =>
    frame === undefined || isOpen || round
      ? undefined
      : wasteEnd(m, out, other, width, R, allowance, frame)
  const wasteA = intoWaste(openA, m1, [-d[0], -d[1]], m2)
  const wasteB = intoWaste(openB, m2, d, m1)
  const a: Vec2 =
    wasteA ??
    (openA ? [m1[0] - d[0] * past, m1[1] - d[1] * past] : [m1[0] + d[0] * R, m1[1] + d[1] * R])
  const b: Vec2 =
    wasteB ??
    (openB ? [m2[0] + d[0] * past, m2[1] + d[1] * past] : [m2[0] - d[0] * R, m2[1] - d[1] * R])
  // a closed slot no longer than the tool is a hole: the rings cut it
  if ((b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1] <= 1e-9) return undefined
  const ends = {
    openA,
    openB,
    ...(wasteA === undefined ? {} : { wasteA: true as const }),
    ...(wasteB === undefined ? {} : { wasteB: true as const }),
  }
  if (exact) return { a, b, ...ends }
  const finish = { offset: width / 2 - R, roundA: round && !openA, roundB: round && !openB }
  return { a, b, ...ends, finish }
}
