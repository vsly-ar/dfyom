/**
 * Open sides of a pocket (hardening DF61): where a pocket's region reaches the stock edge, the
 * walls on or beyond that edge are air, so they must not bound the tool. The **open region** is
 * the pocket region within the stock face plus a band of `reach` outside the stock round that
 * part; the tool-centre region of it lets the tool run past the stock edge along open sides while
 * every real wall (inside the stock) keeps its offset. Pure; the 2D port is passed in.
 * Doc: docs/modes/plan-v0.3.md#open-sides-df61
 */
import type { AppResult } from '../../shared/result'
import { Ok } from '../../shared/result'
import { line, regionArea, type Region } from './2d/model'
import type { Region2dPort } from './2d/port'
import type { StockGeometry, Vec2 } from './model'

/** A wall this close to the stock edge (mm) lies on it: the side is open. */
export const ON_EDGE = 1e-3

/**
 * The rectangle whose sides are the open edges: the stock face (`at` absent, its corner at the
 * origin) or, on a framed part's top or bottom (stock and part PF3), the part frame there: the
 * waste beyond it is free to cut (docs/plans/proposal-stock-and-part.md#implementation-pf3).
 */
export type FaceRect = Pick<StockGeometry, 'length' | 'width'> & {
  /** The rectangle's low corner in the face frame; absent = the origin (the stock face). */
  readonly at?: Vec2
  /**
   * DF943: on a part frame, the slot rule's ends stay closed there though the sides are open
   * (`slotFrameOf`, toolpath/requests/waste.ts: what holds the part is too near).
   */
  readonly slotsClosed?: true
}

/** The face rectangle `[lo, lo] … [length − lo, width − lo]` (from `at`) as a region. */
export function faceRectangle(face: FaceRect, lo = 0): Region {
  const [x, y] = face.at ?? [0, 0]
  const [a, b, c, d] = [
    [x + lo, y + lo],
    [x + face.length - lo, y + lo],
    [x + face.length - lo, y + face.width - lo],
    [x + lo, y + face.width - lo],
  ] as const
  return {
    pieces: [
      {
        outer: {
          elements: [
            line([...a], [...b]),
            line([...b], [...c]),
            line([...c], [...d]),
            line([...d], [...a]),
          ],
        },
        holes: [],
      },
    ],
  }
}

/**
 * Whether `region` (in the face frame of `face`) reaches the stock edge: some of it lies on the
 * edge (within `ON_EDGE`) or beyond it. A port failure answers no (the closed pocket, as before).
 */
export function opensStock(port: Region2dPort, region: Region, face: FaceRect): boolean {
  if (face.length <= 2 * ON_EDGE || face.width <= 2 * ON_EDGE) return false
  return port
    .difference(region, faceRectangle(face, ON_EDGE))
    .mapOr(false, (out) => regionArea(out) > ON_EDGE * ON_EDGE)
}

/**
 * How far outside the stock the open region reaches for a tool of radius `r` with a finishing
 * allowance (mm): r (1 + √½) + allowance. The tool centre then runs up to r √½ + allowance past
 * the edge, which is what clears the corner where a real wall meets an open side (the tool
 * touching that corner from 45° below the edge); a wider band only cuts more air.
 */
export function openReach(r: number, allowance: number): number {
  return r * (1 + Math.SQRT1_2) + allowance + ON_EDGE
}

/**
 * The open region of a pocket that `opensStock`: its part within the stock face plus the band
 * within `reach` of that part outside the stock. Its tool-centre region (offset by the tool
 * radius) keeps every point of the tool inside the stock within the pocket (the band lies wholly
 * outside the stock), and with `reach` ≥ `openReach` reaches every point of the pocket along an
 * open side and its corners with the real walls. A region wholly outside the stock is
 * returned unchanged (it cuts only air; DFM warns `dfm.shapeOutsideFace`). On a part frame
 * (`face.at`, PF3) the band lies in the waste, and the region's own part there is kept.
 */
export function openRegion(
  port: Region2dPort,
  region: Region,
  face: FaceRect,
  reach: number,
): AppResult<Region> {
  const stock = faceRectangle(face)
  return port.intersect(region, stock).andThen((inside) => {
    if (inside.pieces.length === 0) return Ok(region)
    return (
      port
        .offset(inside, -reach)
        .andThen((grown) => port.difference(grown, stock))
        .andThen((band) => port.union(inside, band))
        // PF3: past a part frame lies the waste (material): what the region itself has there
        // is cut too (past the stock edge it is air, left out as before)
        .andThen((open) => (face.at === undefined ? Ok(open) : port.union(open, region)))
    )
  })
}

/** Material the split of a partly cleared pocket may leave uncut (mm²): boolean slivers only. */
export const SPLIT_SLIVER = 1e-2

/**
 * The region a partly cleared pocket still cuts above the cleared level (DF61 follow-up,
 * `PartialCover`): the part of `region` (the pocket's region or open region) outside `covered`,
 * grown by `reach` into the covered part (clipped to `region`), so the cleared part acts as an
 * open side – its tool-centre region keeps every real wall's offset while the tool runs into the
 * cleared part, which clears the corners where a real wall meets it. An empty region when
 * `covered` covers `region`. Undefined (no split: cut the whole region from the top) unless the
 * check holds that nothing is skipped: every point of the uncovered part a tool of radius `r`
 * reaches in the whole region (its opening) it also reaches in the grown one, up to
 * `SPLIT_SLIVER`. Port failures answer undefined (the conservative side).
 */
export function uncoveredRegion(
  port: Region2dPort,
  region: Region,
  covered: Region,
  reach: number,
  r: number,
): Region | undefined {
  const opening = (x: Region) => port.offset(x, r).andThen((c) => port.offset(c, -r))
  const split = port.difference(region, covered).andThen((left): AppResult<Region | undefined> => {
    if (regionArea(left) <= SPLIT_SLIVER) return Ok({ pieces: [] })
    return port
      .offset(left, -reach)
      .andThen((grown) => port.intersect(grown, region))
      .andThen((grown) =>
        opening(region).andThen((all) =>
          port.intersect(left, all).andThen((needed) =>
            opening(grown)
              .andThen((reached) => port.difference(needed, reached))
              .map((missed) => (regionArea(missed) <= SPLIT_SLIVER ? grown : undefined)),
          ),
        ),
      )
  })
  return split.mapOr(undefined, (x) => x)
}

/**
 * Whether the part of `region` outside `covered` lies within `allowance` of the region's boundary
 * (DF246): the band a clearing leaves for the walls pass, so above the cleared level the clearing
 * has nothing to cut there (a recut pocket widened by less than the finishing allowance per side:
 * the walls pass takes the added ring, at most its allowance's worth). Up to `SPLIT_SLIVER`; port
 * failures answer false (the clearing then cuts as before).
 * Doc: docs/modes/cut-state.md#rework-margin-df246
 */
export function withinAllowance(
  port: Region2dPort,
  region: Region,
  covered: Region,
  allowance: number,
): boolean {
  return port
    .difference(region, covered)
    .andThen((left) =>
      port.offset(region, allowance).andThen((inner) => port.intersect(left, inner)),
    )
    .mapOr(false, (reached) => regionArea(reached) <= SPLIT_SLIVER)
}

/**
 * Whether a v0.1 rectangle pocket (centre and size in the face frame of `face`) has a corner
 * that is a wall: the middle of its corner arc (the vertex when sharp) lies inside the stock face,
 * more than `ON_EDGE` from its edge. A corner on the stock edge or beyond it is reached from
 * outside the stock (open sides, DF61 follow-up), so it does not constrain the tool – the same
 * rule as a general shape's corners (`shapeMeasure` with the face).
 */
export function rectangleWallCorner(
  center: readonly [number, number],
  rect: { readonly length: number; readonly width: number; readonly cornerRadius: number },
  face: FaceRect,
  onPart: (p: Vec2) => boolean = () => true,
): boolean {
  const [x, y] = face.at ?? [0, 0]
  return rectangleCorners(center, rect).some(
    ([u, v]) =>
      Math.min(u - x, v - y, x + face.length - u, y + face.width - v) > ON_EDGE && onPart([u, v]),
  )
}

/**
 * The four corner points of a v0.1 rectangle in the face frame: the middle of each corner arc,
 * the vertex when sharp. `onPart` of `rectangleWallCorner` (D4: corners in waste do not count).
 */
export function rectangleCorners(
  center: readonly [number, number],
  rect: { readonly length: number; readonly width: number; readonly cornerRadius: number },
): Vec2[] {
  const inset = rect.cornerRadius * (1 - Math.SQRT1_2)
  const du = rect.length / 2 - inset
  const dv = rect.width / 2 - inset
  return [-1, 1].flatMap((su) =>
    [-1, 1].map((sv): Vec2 => [center[0] + su * du, center[1] + sv * dv]),
  )
}
