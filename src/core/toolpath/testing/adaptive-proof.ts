/**
 * AC1's proof of an adaptive toolpath with the engagement oracle (`engagement.ts`): the roughing
 * cuts split into the helix bore (its ramp and bottom circle, the documented exception), the
 * boundary loop (on T's boundary: may read over the limit in T's corners until AC5's peeling) and
 * the passes (held at the optimal load). Doc: docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes.
 * Test-only.
 */
import type { Vec2 } from '../../geometry/model'
import { regionLoops, type Region } from '../../geometry/2d/model'
import type { Toolpath } from '../model'
import { flattenLoop, loadAngle } from '../region-adaptive'
import {
  measureEngagement,
  rasterMaterial,
  summarise,
  type EngagementOptions,
  type EngagementResult,
  type EngagementSummary,
  type MoveEngagement,
} from './engagement'
import { steps, type Step } from './oracles'

export interface AdaptiveProof {
  /** The straight-cut engagement at the optimal load (degrees). */
  readonly limit: number
  readonly passes: EngagementSummary
  readonly loop: EngagementSummary
  readonly bore: EngagementSummary
  /** Every roughing cut (bore included), for the comparison with offset clearing. */
  readonly all: EngagementSummary
  readonly links: EngagementSummary
  readonly rapidsInMaterial: number
  readonly result: EngagementResult
  /** Whether a move is a cut of the passes (neither bore nor loop): those `passes` sums up. */
  isPass(m: MoveEngagement): boolean
  /**
   * Names the largest sample of `s` (one of the summaries above): its move, the pass, the move
   * before it and the oracle's own counts, for an assertion's message (DF628: a one-off 360° on a
   * pass could not be told apart from a measuring fault).
   */
  explain(s: EngagementSummary): string
}

const fmtV = (v: readonly number[]): string => `[${v.map((x) => x.toFixed(4)).join(', ')}]`

/** One step of `steps(tp)` in words (the oracle's view of the move). */
function describeStep(tp: Toolpath, list: readonly Step[], i: number): string {
  const s = list[i]
  if (s === undefined) return `step ${i}: none`
  const m = s.move
  const arc = m.kind === 'arc' ? ` centre ${fmtV(m.center)} ${m.cw ? 'cw' : 'ccw'}` : ''
  const role = m.kind === 'rapid' ? 'rapid' : m.role
  return `step ${i} (pass ${s.pass} ${tp.passes[s.pass]?.kind ?? '?'}, ${m.kind} ${role}) ${fmtV(s.from)} → ${fmtV(m.to)}${arc}`
}

const distToPolys = (polys: readonly Vec2[][], p: Vec2): number => {
  let best = Infinity
  for (const pts of polys)
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[j]!
      const b = pts[i]!
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const l2 = dx * dx + dy * dy
      const t =
        l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
      best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy))
    }
  return best
}

/**
 * Measure `tp` (its roughing passes) on a raster of `cell` over `bounds`. `centre` is the
 * tool-centre region of the roughing (T: the region offset by R + the allowance): a cut whose
 * every sample lies on its boundary is the boundary loop.
 */
export function proveAdaptive(
  tp: Toolpath,
  o: {
    readonly radius: number
    readonly optimalLoad: number
    readonly centre: Region
    readonly bounds: { readonly min: Vec2; readonly max: Vec2 }
    readonly cell?: number
    /** The oracle's sampling (default 0.05 mm, 1°; coarser in the check's tests). */
    readonly sampling?: EngagementOptions
    /** SM-8: the material an earlier tool left (`rasterMaterial`'s `heights()`, same grid). */
    readonly initial?: Float32Array
    /**
     * PF7: the entries' lines (a ramp's slot, cut at the level along them): their cuts count as
     * the bore (a slot, as the helix).
     */
    readonly entries?: readonly (readonly [Vec2, Vec2])[]
  },
): AdaptiveProof {
  const r = measureEngagement(
    tp,
    rasterMaterial({
      radius: o.radius,
      bounds: o.bounds,
      cell: o.cell ?? 0.02,
      ...(o.initial === undefined ? {} : { initial: o.initial }),
    }),
    o.sampling,
  )
  const list = steps(tp)
  const polys = regionLoops(o.centre).map((l) => flattenLoop(l, 0.002))
  // the bore: ramps, and the cut arcs round a ramp's centre at its radius
  const bore = new Set<MoveEngagement>()
  const loop = new Set<MoveEngagement>()
  let ramp: { c: Vec2; r: number } | undefined
  for (const m of r.moves) {
    const s = list[m.step]!
    const mv = s.move
    if (m.role === 'ramp' && mv.kind === 'arc') {
      ramp = {
        c: mv.center,
        r: Math.hypot(mv.to[0] - mv.center[0], mv.to[1] - mv.center[1]),
      }
      bore.add(m)
      continue
    }
    if (m.role === 'ramp') bore.add(m)
    if (m.role !== 'cut') continue
    const onEntry = (p: Vec2) => (o.entries ?? []).some(([a, b]) => distToPolys([[a, b]], p) < 1e-6)
    if (mv.kind === 'line' && onEntry([s.from[0], s.from[1]]) && onEntry([mv.to[0], mv.to[1]])) {
      bore.add(m)
      continue
    }
    if (
      mv.kind === 'arc' &&
      ramp !== undefined &&
      Math.hypot(mv.center[0] - ramp.c[0], mv.center[1] - ramp.c[1]) < 1e-6 &&
      Math.abs(Math.hypot(mv.to[0] - ramp.c[0], mv.to[1] - ramp.c[1]) - ramp.r) < 1e-6
    ) {
      bore.add(m)
      continue
    }
    const ends: Vec2[] = [
      [s.from[0], s.from[1]],
      [mv.to[0], mv.to[1]],
      [m.at[0], m.at[1]],
    ]
    if (ends.every((p) => distToPolys(polys, p) < 0.01)) loop.add(m)
  }
  const rough = (m: MoveEngagement) => tp.passes[m.pass]!.kind === 'rough'
  const explain = (s: EngagementSummary): string => {
    const w = s.worst
    if (w === undefined) return `no samples (of ${r.moves.length} moves)`
    const kinds = [bore.has(w) && 'bore', loop.has(w) && 'loop'].filter(Boolean).join(', ')
    return [
      `max ${s.max}° (p99 ${s.p99}°, ${s.samples} samples) at ${fmtV(w.at)} on ${describeStep(tp, list, w.step)}${kinds === '' ? '' : ` [${kinds}]`}`,
      `before it: ${describeStep(tp, list, w.step - 1)}`,
      `moves ${r.moves.length}, steps ${list.length}, samples ${r.samples.count}, bore ${bore.size}, loop ${loop.size}`,
    ].join('; ')
  }
  const isPass = (m: MoveEngagement) => rough(m) && m.role === 'cut' && !bore.has(m) && !loop.has(m)
  return {
    explain,
    isPass,
    limit: loadAngle(o.optimalLoad, o.radius),
    passes: summarise(r, isPass),
    loop: summarise(r, (m) => rough(m) && loop.has(m)),
    bore: summarise(r, (m) => rough(m) && bore.has(m)),
    all: summarise(r, (m) => rough(m) && (m.role === 'cut' || m.role === 'ramp')),
    links: summarise(r, (m) => rough(m) && m.role === 'link'),
    rapidsInMaterial: r.rapidsInMaterial,
    result: r,
  }
}
