/**
 * DF1365 Outline: the pattern's cells as lines in place of a pocket. The same lattice, pitch,
 * origin and area as `resolvePattern` (so switching moves no cell), with the cell's outline (every
 * loop of a closed shape, or its one open path) placed at each node: whole cells only, or cut at
 * the area (`fit: 'clip'`, runs under `PATTERN_SLIVER` dropped). Cells may touch or cross: an edge
 * two cells share is kept once and lines meeting end to end run on.
 * Doc: docs/modes/patterns.md#custom-shapes-df1365
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import { pushAll } from '../../../shared/long-arrays'
import { ClipBoundary, clipLine } from '../../geometry/2d/clip-lines'
import {
  arc,
  chainBounds,
  elementLength,
  line,
  regionLoops,
  type Bounds2,
  type Element,
  type Path,
  type Region,
} from '../../geometry/2d/model'
import { orientRegion, translateRegion } from '../../geometry/2d/place'
import type { Region2dPort } from '../../geometry/2d/port'
import { chainOpen, dropCoincident, type RawLine } from '../../geometry/line'
import type { Vec2 } from '../../geometry/model'
import {
  areaOf,
  circumRadius,
  invalid,
  issue,
  latticeNodes,
  latticePitch,
  PATTERN_CELLS_MAX,
  PATTERN_GHOSTS_MAX,
  PATTERN_SLIVER,
  radialTurn,
  type CellDefinition,
  type PatternDefinition,
  type PatternFacts,
} from './layout'

/** Most lines and arcs of the outlines of one pattern (`patternTooMany`; the engraving limit). */
export const OUTLINE_ELEMENTS_MAX = 20_000
const SLACK = 1e-9

/** The outlines, face frame, with the pattern's facts (no web: `dfm.lineMerge` measures grooves). */
export interface PatternOutlines {
  readonly lines: readonly RawLine[]
  readonly facts: PatternFacts
  /** Edges shared by two cells, cut once. */
  readonly coincident: number
}

/** A cell as resolved: closed, or its open path(s). */
type OutlineCell =
  | { readonly kind: 'region'; readonly region: Region }
  | { readonly kind: 'path'; readonly path: Path }
  | { readonly kind: 'paths'; readonly paths: readonly Path[] }

interface CellLine {
  readonly elements: readonly Element[]
  readonly closed: boolean
}

/** Turned by `deg` about the origin, then moved by `to`. */
function moved(l: CellLine, deg: number, to: Vec2): CellLine {
  const r = (deg * Math.PI) / 180
  const [c, s] = [Math.cos(r), Math.sin(r)]
  const at = (p: Vec2): Vec2 => [c * p[0] - s * p[1] + to[0] + 0, s * p[0] + c * p[1] + to[1] + 0]
  return {
    closed: l.closed,
    elements: l.elements.map((e) =>
      e.kind === 'line' ? line(at(e.a), at(e.b)) : arc(at(e.a), at(e.b), at(e.centre), e.ccw),
    ),
  }
}

const raw = (elements: readonly Element[], closed: boolean): RawLine => {
  const L = elements.reduce((n, e) => n + elementLength(e), 0)
  return { elements, closed, profile: { s: [0, L], d: [1, 1] } }
}

const tooMany = (what: 'cells' | 'lines and arcs', max: number) =>
  invalid([
    issue(
      ['spacing'],
      'patternTooMany',
      `more than ${max} ${what}: widen the spacing, enlarge the cell or the margin`,
      { max, ...(what === 'cells' ? {} : { lines: true }) },
    ),
  ])

/**
 * The outlines of a pattern's cells. Issues as `resolvePattern` at the feature's fields, less the
 * overlap and closure of the cell; `patternThroughOutline` at `through` for a closed cell.
 */
export function resolveOutlines(
  port: Region2dPort,
  p: PatternDefinition,
  resolveCell: (def: CellDefinition) => AppResult<OutlineCell>,
): AppResult<PatternOutlines> {
  const resolved = resolveCell(p.cell)
  if (resolved.isErr()) return Err(resolved.unwrapErr().prefixIssues('cell'))
  const r = resolved.unwrap()
  if (r.kind === 'region' && p.through === true)
    return invalid([
      issue(
        ['through'],
        'patternThroughOutline',
        'cutting closed outlines through would leave every core loose: turn off Through or use Fit to tool',
      ),
    ])
  const own: CellLine[] =
    r.kind === 'region'
      ? regionLoops(r.region).map((l) => ({ elements: l.elements, closed: true }))
      : (r.kind === 'path' ? [r.path] : r.paths).map((x) => ({
          elements: x.elements,
          closed: false,
        }))
  // the cell turned by its own rotation, its box centred on the origin (as `resolvePattern`)
  const turned = own.map((l) => moved(l, p.cellRotation, [0, 0]))
  const tb = chainBounds(turned.flatMap((l) => l.elements))
  if (tb === undefined)
    return invalid([issue(['cell'], 'patternCellEmpty', 'the cell has no line')])
  const mid: Vec2 = [-(tb.min[0] + tb.max[0]) / 2, -(tb.min[1] + tb.max[1]) / 2]
  const centred = turned.map((l) => moved(l, 0, mid))
  const all: Region = {
    pieces: centred.map((l) => ({ outer: { elements: l.elements }, holes: [] })),
  }
  const flip = p.alternate === 'flip'
  // only a closed cell nests by its shape; flipped open paths keep the box rule
  const solid =
    flip && r.kind === 'region'
      ? translateRegion(orientRegion(r.region, { rotation: p.cellRotation, mirror: false }), mid)
      : undefined
  const reach = circumRadius(all)
  const pitch = latticePitch(
    port,
    p,
    { ex: tb.max[0] - tb.min[0], ey: tb.max[1] - tb.min[1], diameter: 2 * reach },
    solid === undefined
      ? undefined
      : [solid, orientRegion(solid, { rotation: 180, mirror: false })],
    true,
  )
  if (pitch.isErr()) return pitch
  const [a, b] = pitch.unwrap()
  const radial = p.lattice === 'radial'
  // an open straight path along an axis has no height for a gap of 0
  if (!radial && !(a > 0 && b > 0))
    return invalid([issue(['spacing'], 'positive', 'must be greater than 0', { actual: [a, b] })])

  const area = areaOf(port, p, resolveCell)
  if (area.isErr()) return area
  const { region, rect } = area.unwrap()
  const ab = chainBounds(regionLoops(region).flatMap((l) => l.elements))
  if (ab === undefined)
    return Ok({ lines: [], coincident: 0, facts: { cells: 0, dropped: 0, area: region } })
  const lo = ab.min
  const hi = ab.max
  const origin: Vec2 = p.origin ?? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2]
  // cells may overlap here, so a far too small pitch is stopped before its nodes are made
  if (!radial && ((hi[0] - lo[0]) / a) * ((hi[1] - lo[1]) / b) > PATTERN_CELLS_MAX * 8)
    return tooMany('cells', PATTERN_CELLS_MAX)

  const clip = p.fit === 'clip'
  const boundary = new ClipBoundary(region)
  const placed: RawLine[] = []
  const ghosts: { outer: { elements: readonly Element[] }; holes: [] }[] = []
  let cells = 0
  let dropped = 0
  let elements = 0
  for (const n of latticeNodes(p, origin, lo, hi, a, b)) {
    const at = n.at
    if (
      at[0] + reach < lo[0] ||
      at[0] - reach > hi[0] ||
      at[1] + reach < lo[1] ||
      at[1] - reach > hi[1]
    )
      continue
    // polar cells keep their orientation (P2), radial ones face out (H3)
    const turn =
      (radial ? radialTurn(origin, at) : p.lattice === 'polar' ? 0 : p.angle) + (n.flip ? 180 : 0)
    const cell = centred.map((l) => moved(l, turn, at))
    const box = chainBounds(cell.flatMap((l) => l.elements))!
    if (outside(box, lo, hi)) continue
    let kept: RawLine[] = []
    let crosses = false
    if (rect && within(box, lo, hi)) kept = cell.map((l) => raw(l.elements, l.closed))
    else
      for (const l of cell) {
        const c = clipLine(l.elements, l.closed, boundary)
        if (c === 'inside') kept.push(raw(l.elements, l.closed))
        else {
          crosses = true
          if (c === 'outside') continue
          for (const run of c)
            if (run.to - run.from >= PATTERN_SLIVER) kept.push(raw(run.elements, false))
            else dropped++
        }
      }
    if (crosses) {
      if (kept.length > 0 && ghosts.length < PATTERN_GHOSTS_MAX)
        ghosts.push(
          ...cell
            .filter((l) => l.closed)
            .map((l) => ({ outer: { elements: l.elements }, holes: [] as [] })),
        )
      if (!clip) continue
    }
    if (kept.length === 0) continue
    cells++
    if (cells > PATTERN_CELLS_MAX) return tooMany('cells', PATTERN_CELLS_MAX)
    for (const l of kept) elements += l.elements.length
    if (elements > OUTLINE_ELEMENTS_MAX) return tooMany('lines and arcs', OUTLINE_ELEMENTS_MAX)
    pushAll(placed, kept)
  }
  const { lines: once, coincident } = dropCoincident(placed)
  return Ok({
    lines: chainOpen(once),
    coincident,
    facts: {
      cells,
      dropped: clip ? dropped : 0,
      area: region,
      ...(ghosts.length === 0 ? {} : { ghosts: { pieces: ghosts } }),
    },
  })
}

const within = (b: Bounds2, lo: Vec2, hi: Vec2) =>
  b.min[0] >= lo[0] - SLACK &&
  b.max[0] <= hi[0] + SLACK &&
  b.min[1] >= lo[1] - SLACK &&
  b.max[1] <= hi[1] + SLACK
const outside = (b: Bounds2, lo: Vec2, hi: Vec2) =>
  b.max[0] < lo[0] - SLACK ||
  b.min[0] > hi[0] + SLACK ||
  b.max[1] < lo[1] - SLACK ||
  b.min[1] > hi[1] + SLACK
