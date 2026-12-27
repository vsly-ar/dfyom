// The texts of the operation drawing's paths, kept with their moves (DF1501): selecting an
// operation again makes none. One text per layer of a pass, for the scale it was last drawn at.
// Doc: docs/plans/proposal-plan-workbench.md#large-operations-alpha-pf2. No DOM, no React.
import {
  engagementBand,
  ENGAGEMENT_BANDS,
  oncePer,
  type DrawingView,
  type DrawSegment,
  type EngagementBand,
  type PassMoves,
} from './drawing-model'
import { segmentsPath, type PathScale } from './segments-path'

/** Which moves a path draws: a role group, an engagement band, or all that touch the material. */
export type PathOf = DrawSegment['group'] | EngagementBand | 'touching'

const ALL = (): boolean => true

/** The segments of each role group, and those that touch the material, in the order they run. */
const byGroup = oncePer((moves) => {
  const out = new Map<PathOf, DrawSegment[]>()
  const add = (of: PathOf, s: DrawSegment) => {
    const list = out.get(of)
    if (list === undefined) out.set(of, [s])
    else list.push(s)
  }
  for (const s of moves.segments) {
    add(s.group, s)
    if (s.group !== 'nonCutting') add('touching', s)
  }
  return out
})

interface Text {
  readonly x: number
  readonly y: number
  readonly d: string
}
const texts = oncePer(() => new Map<string, Text>())

/** One path of a pass's moves; `limit`: the pass's engagement limit, for a band. */
export function movesPath(
  moves: PassMoves,
  of: PathOf,
  limit: number,
  view: DrawingView,
  scale: PathScale,
): string {
  const kept = texts(moves)
  const key = `${view} ${of} ${limit}`
  const known = kept.get(key)
  if (known !== undefined && known.x === scale.x && known.y === scale.y) return known.d
  const band = (ENGAGEMENT_BANDS as readonly PathOf[]).includes(of)
  const d = band
    ? segmentsPath(
        moves.segments,
        (s) => s.engagement !== undefined && engagementBand(s.engagement, limit) === of,
        view,
        scale,
      )
    : // (dashed)
      segmentsPath(byGroup(moves).get(of) ?? [], ALL, view, scale, of === 'nonCutting')
  kept.set(key, { ...scale, d })
  return d
}
