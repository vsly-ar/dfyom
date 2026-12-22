/**
 * Facing: parallel rows over the whole stock top, the cut `overshoot` past every edge (DF176).
 * Doc: docs/modes/plan-v0.1.md#facing and #toolpath-generators-task-210
 */
import { EPSILON, type Vec2 } from '../geometry/model'
import { Err, Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import {
  commonIssues,
  cutLevels,
  cutTop,
  passSteps,
  rowDepths,
  toolpath,
  unboundedCutting,
} from './common'
import type { CuttingParams, FacingInput, Toolpath } from './model'
import { MoveBuilder, type Seg } from './path'
import { BESIDE_MARGIN } from './beside-stock'
import { TRAVEL_MARGIN } from './material-check'

/**
 * Ramp angle of a facing row that starts over the stock (degrees): a whole facing (DF176), a
 * region facing (DF145) and the WH-D facing around workholding use the same angle.
 */
export const FACING_RAMP_ANGLE = 3
/** A row shorter than this (mm) enters by a plunge: too short to ramp along. */
export const MIN_RAMP_SPAN = 0.5
/**
 * DF1003: how far a One way row's tool edge stays from the stock's side where it comes down beside
 * it (mm): DF987's `BESIDE_MARGIN` for a rapid, plus 0.5 for rounding and stock a little oversize.
 * Doc: docs/modes/plan-v0.1.md#one-way-rows-enter-beside-the-stock-df1003
 */
export const FACING_SIDE_CLEAR = BESIDE_MARGIN + 0.5

/**
 * Where a facing's rows end along themselves at an open stock edge (hardening DF176): how far the
 * tool centre stops inside the edge (negative: past it). The cut reaches `overshoot` past the
 * edge between neighbouring rows at most `step` apart (`h` = the half chord of the flat at half
 * the step), and while `overshoot` < the flat radius the outer rows (their flat edge `overshoot`
 * past the stock across the rows) still cover the stock corners.
 * Doc: docs/modes/plan-v0.1.md#facing
 */
export function facingRowInset(overshoot: number, flatRadius: number, step: number): number {
  const r = flatRadius
  const h = Math.sqrt(Math.max(0, r * r - (Math.min(step, 2 * r) / 2) ** 2))
  return overshoot < r
    ? Math.min(h - overshoot, Math.sqrt(overshoot * (2 * r - overshoot)))
    : h - overshoot
}

/** A facing's row geometry: what its span along and across the rows depends on (DF176). */
export interface FacingRows {
  readonly overshoot: number
  readonly flatRadius: number
  /** The row spacing limit: the stepover, at most the flat diameter. */
  readonly step: number
}

/**
 * The largest overshoot that makes a facing's tool-centre span `excess` mm shorter along or
 * across its rows (hardening DF176, the travel hint); undefined when no overshoot ≥ 0 does.
 * Across the rows the span is `size − 2r + 2·overshoot`. Along them it is `size − 2e`
 * (`facingRowInset`), and `e` peaks at the overshoot where its two branches meet: below that a
 * smaller overshoot makes the span longer again. Doc: docs/architecture/grbl.md#export-checks
 */
export function facingOvershootFor(
  f: FacingRows,
  alongRows: boolean,
  excess: number,
): number | undefined {
  if (!alongRows) {
    const o = f.overshoot - excess / 2
    return o >= 0 ? o : undefined
  }
  const r = f.flatRadius
  const h = Math.sqrt(Math.max(0, r * r - (Math.min(f.step, 2 * r) / 2) ** 2))
  // h − o = √(o (2r − o)): 2o² − 2(h + r) o + h² = 0
  const peak = (h + r - Math.sqrt((h + r) ** 2 - 2 * h * h)) / 2
  const need = facingRowInset(f.overshoot, r, f.step) + excess / 2
  return need <= h - peak + 1e-9 ? h - need : undefined
}

/**
 * The overshoot hint of a facing whose tool-centre span is `excess` mm longer than a limit on an
 * axis (`alongRows`: the axis its rows run along): the export's travel check (DF176) and Plan's
 * span check (DF255) say it the same way. `text` starts with "; ".
 */
export function overshootHint(
  f: FacingRows,
  alongRows: boolean,
  excess: number,
): { text: string; params: Record<string, number> } {
  const found = facingOvershootFor(f, alongRows, excess)
  // rounded down to 0.01 mm, so the overshoot named fits
  const o = found === undefined ? undefined : Math.floor(found * 100 + 1e-6) / 100
  const now = String(Math.round(f.overshoot * 100) / 100)
  return {
    text:
      o === undefined
        ? `; no overshoot fits it (now ${now} mm): clip it to the work area or face with a larger tool`
        : `; an overshoot of ${o} mm (now ${now} mm) fits it, or clip it to the work area`,
    params: { overshoot: f.overshoot, ...(o === undefined ? {} : { overshootFits: o }) },
  }
}

/**
 * From above `from` down to `z` (the material at most at `top`), then at `from` at `z`: a plunge
 * when the tool is `clear` of the stock there, the row is shorter than `MIN_RAMP_SPAN` or the
 * level cuts nothing new; otherwise a `FACING_RAMP_ANGLE` ramp along the row towards `along`,
 * back and forth when the row is short, then back to `from`.
 */
export function enterRow(
  b: MoveBuilder,
  from: Vec2,
  along: Vec2,
  z: number,
  top: number,
  clear: boolean,
  cutting: Pick<CuttingParams, 'feedRate' | 'plungeRate'>,
  heights: { readonly clearanceHeight: number; readonly retractHeight: number },
): void {
  const at = (p: Vec2, h: number): [number, number, number] => [p[0], p[1], h]
  const first = b.position === undefined
  if (first) b.rapid(at(from, heights.clearanceHeight), 'traverse')
  b.rapid(at(from, heights.retractHeight), first ? 'approach' : 'traverse')
  const span = Math.hypot(along[0] - from[0], along[1] - from[1])
  if (clear || span < MIN_RAMP_SPAN || top - z <= EPSILON) {
    b.line(at(from, z), cutting.plungeRate, 'plunge')
    return
  }
  const slope = Math.tan((FACING_RAMP_ANGLE * Math.PI) / 180)
  b.line(at(from, top), cutting.plungeRate, 'approach')
  const lerp = (t: number): Vec2 => [
    from[0] + ((along[0] - from[0]) * t) / span,
    from[1] + ((along[1] - from[1]) * t) / span,
  ]
  let s = 0
  let h = top
  let out = true
  while (h > z + EPSILON) {
    const d = Math.min(out ? span - s : s, (h - z) / slope)
    s += out ? d : -d
    h = Math.max(z, h - d * slope)
    b.line(at(lerp(s), h), cutting.feedRate, 'ramp')
    out = !out
  }
  b.line(at(from, z), cutting.feedRate, 'cut')
}

/**
 * DF220 A2 (AQ5): the semicircle U-turn from the end of one row (`a`) to the start of the next
 * (`b`), bulging half the row step further `out` (the way the row ran), tangent to both rows.
 */
export function uTurn(a: Vec2, b: Vec2, out: Vec2): Seg {
  const c: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const ra: Vec2 = [a[0] - c[0], a[1] - c[1]]
  const ccw = ra[0] * out[1] - ra[1] * out[0] > 0
  return {
    kind: 'arc',
    center: c,
    radius: Math.hypot(ra[0], ra[1]),
    start: Math.atan2(ra[1], ra[0]),
    sweep: ccw ? Math.PI : -Math.PI,
  }
}

/**
 * DF220 A2 (AQ5): whether U-turns may bulge past rows spanning `span` along themselves, a row
 * step `step` apart: the span plus half a step at each end stays within the usable travel along
 * the rows (`limit`; undefined: no machine copy, no limit), as the export's travel and work-area
 * checks measure it. Else the rows step straight, as before.
 */
export function uTurnsFit(span: number, step: number, limit: number | undefined): boolean {
  return limit === undefined || span + step <= limit + 1e-9
}

/**
 * DF256: whether U-turns a row `step` apart, bulging half a step past the row ends `lo`, `hi`,
 * stay in the window along the rows (none: no window).
 */
export function bulgeFits(
  lo: number,
  hi: number,
  step: number,
  window: readonly [number, number] | undefined,
): boolean {
  return (
    window === undefined || (lo - step / 2 >= window[0] - 1e-9 && hi + step / 2 <= window[1] + 1e-9)
  )
}

/**
 * The rows from `a` to `b` (`rowPositions`) within the window across them (DF256): the span cut
 * to it, a single middle row moved into it; undefined when the window misses the rows.
 */
export function clipRows(
  a: number,
  b: number,
  step: number,
  window: readonly [number, number] | undefined,
): number[] | undefined {
  if (window === undefined) return rowPositions(a, b, step)
  if (b - a <= EPSILON) {
    const mid = (a + b) / 2
    return window[1] < window[0] ? undefined : [Math.min(window[1], Math.max(window[0], mid))]
  }
  const lo = Math.max(a, window[0])
  const hi = Math.min(b, window[1])
  return hi < lo - EPSILON ? undefined : rowPositions(lo, hi, step)
}

/** Row positions from `a` to `b` in equal steps of at most `step` (one row if `b` < `a`). */
export function rowPositions(a: number, b: number, step: number): number[] {
  if (b - a <= EPSILON) return [(a + b) / 2]
  const n = Math.ceil((b - a) / step - 1e-9) + 1
  return Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1))
}

/** `steps.step()` before every level. */
export function generateFacing(input: FacingInput, steps: Steps = noSteps): AppResult<Toolpath> {
  const { tool, heights, stock, operation: op, strategy: st } = input
  // DF1178: a zigzag's rows are not rated deeper
  const cutting = st.pattern === 'oneWay' ? input.cutting : unboundedCutting(input.cutting)
  const issues = commonIssues(input)
  issues.positive('operation.depth', op.depth)
  issues.nonNegative('strategy.overshoot', st.overshoot)
  const R = tool.diameter / 2
  if (cutting.stepover > 0.9 * tool.diameter + EPSILON)
    issues.rule(
      'invariant',
      'cutting.stepover',
      'atMost',
      'stepover must be ≤ 0.9 × tool diameter',
      {
        stepover: cutting.stepover,
        max: 0.9 * tool.diameter,
      },
    )
  const flatRadius = R - tool.cornerRadius
  if (tool.diameter > 0 && flatRadius <= EPSILON)
    issues.rule('check', 'tool', 'noFlat', 'the tool has no flat bottom to face with', {
      cornerRadius: tool.cornerRadius,
    })
  const ok = issues.result('generateFacing', input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())

  // Rows run along `axis` and step across it; (u, v) = (along, across). The cut reaches
  // `overshoot` past every stock edge (DF176): the outer rows put the flat edge there, and each
  // row ends `e` inside the edge along itself (`facingRowInset`).
  const [along, across] =
    st.axis === 'x' ? [stock.length, stock.width] : [stock.width, stock.length]
  const xy = (u: number, v: number): Vec2 => (st.axis === 'x' ? [u, v] : [v, u])
  const rowStep = Math.min(cutting.stepover, 2 * flatRadius)
  const e = Math.min(facingRowInset(st.overshoot, flatRadius, rowStep), along / 2)
  // DF256: the tool centre clipped to the work area's window (face frame)
  const wAlong = st.window?.[st.axis === 'x' ? 'u' : 'v']
  const wAcross = st.window?.[st.axis === 'x' ? 'v' : 'u']
  const lo = wAlong === undefined ? e : Math.max(e, wAlong[0])
  const hi = wAlong === undefined ? along - e : Math.min(along - e, wAlong[1])
  const rows = clipRows(
    -st.overshoot + flatRadius,
    across + st.overshoot - flatRadius,
    rowStep,
    wAcross,
  )
  if (hi < lo - EPSILON || rows === undefined) {
    issues.rule(
      'check',
      'strategy.workAreaClip',
      'outsideWorkArea',
      'the work area does not reach the stock: place the stock on the machine or clip fewer axes',
      {},
    )
    return Err(issues.result('generateFacing', input.planOperationId).unwrapErr())
  }
  // the row ends have the tool clear of the stock: a plunge there, else a ramp along the row
  const clearLo = lo <= -R - EPSILON
  const clearHi = hi >= along + R + EPSILON
  // Rows step towards +across, so uncut material lies on that side. With M3 (clockwise) climb
  // milling keeps the material on the right: axis x rows run −X, axis y rows run +Y.
  const climbForward = st.axis === 'y'
  const forward = st.direction === 'climb' ? climbForward : !climbForward
  const rowForward = (i: number) => (st.pattern === 'oneWay' || i % 2 === 0 ? forward : !forward)
  const rowStart = (i: number) => (rowForward(i) ? lo : hi)
  const rowEnd = (i: number) => (rowForward(i) ? hi : lo)

  // DF220 A2 (AQ5): zigzag rows turn on semicircles where the bulge fits the travel (DF256:
  // and the window)
  const turns =
    st.pattern === 'zigzag' &&
    rows.length > 1 &&
    uTurnsFit(hi - lo, Math.abs(rows[1]! - rows[0]!), input.travel?.[st.axis === 'x' ? 0 : 1]) &&
    bulgeFits(lo, hi, Math.abs(rows[1]! - rows[0]!), wAlong)

  const retract = heights.retractHeight
  const b = new MoveBuilder()
  const at = (u: number, v: number, z: number): [number, number, number] => [...xy(u, v), z]
  const zs = cutLevels(0, -op.depth, cutting.stepdown, input.material)
  const firstTop = cutTop(0, -op.depth, input.material)
  const pass = passSteps(steps, zs.length)

  // DF1003: One way rows start and end beside the stock where both ends fit the reach (and the
  // clip window): down at rapid in the air, in at depth, back low over the level's top
  const besideAt = R + FACING_SIDE_CLEAR
  const sLo = Math.min(lo, -besideAt)
  const sHi = Math.max(hi, along + besideAt)
  const rAlong = st.reach?.[st.axis === 'x' ? 'u' : 'v']
  const fits = (u: number) =>
    [wAlong, rAlong].every((w) => w === undefined || (u >= w[0] - 1e-9 && u <= w[1] + 1e-9))
  if (st.pattern === 'oneWay' && fits(sLo) && fits(sHi)) {
    const start = (i: number) => (rowForward(i) ? sLo : sHi)
    const end = (i: number) => (rowForward(i) ? sHi : sLo)
    for (const [k, z] of zs.entries()) {
      const step = pass(k)
      if (step.isErr()) return Err(step.unwrapErr())
      const top = k === 0 ? firstTop : zs[k - 1]!
      // over everything the level still meets by the travel margin, never above the retract plane
      const low = Math.min(retract, top + TRAVEL_MARGIN)
      b.pass(st.floorPass === true ? 'floor' : 'rough')
      rows.forEach((v, i) => {
        for (const d of rowDepths(i, top, z, cutting)) {
          const p = b.position
          if (p === undefined) b.rapid(at(start(i), v, heights.clearanceHeight), 'traverse')
          else {
            b.rapid([p[0], p[1], low], 'retract')
            b.rapid(at(start(i), v, low), 'traverse')
          }
          b.rapid(at(start(i), v, d), 'approach')
          b.line(at(end(i), v, d), cutting.feedRate, 'cut')
        }
      })
    }
    const last = b.position!
    b.rapid([last[0], last[1], retract], 'retract')
    b.rapid([last[0], last[1], heights.clearanceHeight], 'retract')
    return Ok(toolpath(input, b.build()))
  }

  for (const [k, z] of zs.entries()) {
    const step = pass(k)
    if (step.isErr()) return Err(step.unwrapErr())
    const top = k === 0 ? firstTop : zs[k - 1]!
    b.pass(st.floorPass === true ? 'floor' : 'rough')
    rows.forEach((v, i) => {
      if (i > 0 && turns) {
        const out = xy(rowForward(i - 1) ? 1 : -1, 0)
        const turn = uTurn(xy(rowEnd(i - 1), rows[i - 1]!), xy(rowStart(i), v), out)
        b.seg({ seg: turn, z0: z, z1: z }, cutting.feedRate, 'link')
      } else if (i > 0 && st.pattern === 'zigzag')
        b.line(at(rowStart(i), v, z), cutting.feedRate, 'link')
      else {
        if (i > 0) b.rapid(at(rowEnd(i - 1), rows[i - 1]!, retract), 'retract')
        const clear = rowForward(i) ? clearLo : clearHi
        let above = top
        for (const d of rowDepths(i, top, z, cutting)) {
          enterRow(b, xy(rowStart(i), v), xy(rowEnd(i), v), d, above, clear, cutting, heights)
          above = d
          if (d <= z + EPSILON) continue
          b.line(at(rowEnd(i), v, d), cutting.feedRate, 'cut')
          b.rapid(at(rowEnd(i), v, retract), 'retract')
        }
      }
      b.line(at(rowEnd(i), v, z), cutting.feedRate, 'cut')
    })
    b.rapid(at(rowEnd(rows.length - 1), rows.at(-1)!, retract), 'retract')
  }
  const end = b.position!
  b.rapid([end[0], end[1], heights.clearanceHeight], 'retract')
  return Ok(toolpath(input, b.build()))
}
