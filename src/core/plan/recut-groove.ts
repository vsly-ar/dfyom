/**
 * The groove a run already cut, for the material check of a Line cut again for the difference
 * (DF1315): the as-cut Line's centrelines and depths under its cutter, as heights per field cell,
 * once what is surely gone and once what may be.
 * Doc: docs/modes/safe-links.md#material-check-df224 (Recut units)
 */
import { flattenLine, lineChains } from '../geometry/line'
import type { LineCutter, LineGeometry } from '../geometry/model'
import type { Region2dPort } from '../geometry/2d/port'
import { toolpathTool } from '../toolpath/inputs'
import { cutterTool, isCutter } from '../toolpath/line'
import { STOCK_CELL } from '../toolpath/stock-heights'
import { toolProfile } from '../toolpath/tool-profile'
import { toWcs, zeroZ, type SetupWcs } from '../toolpath/wcs'
import { asCutTwin } from './as-cut'
import type { PlanOperationInput } from './inputs'
import { cutterBefore } from './line-tools'
import type { LoadedPlan } from './plan'
import { Cells, HALF, type OldCut } from './recut-bevel'
import { planEarlierCuts } from './through'

/** A sloped piece of a centreline is read in pieces of at most this fall (mm). */
const FALL = 0.1

/**
 * The as-cut Line that `input`, a Line cut again, is cut on from (its material top); undefined for
 * a new Line, one cut in full again and one held by tabs (cut as a profile).
 */
export function grooveBefore(
  plan: LoadedPlan,
  input: PlanOperationInput,
  port: Region2dPort,
): LineGeometry | undefined {
  const id = input.operations[0]?.id
  if (input.kind !== 'line' || input.material === undefined || id === undefined) return undefined
  const old = asCutTwin(planEarlierCuts(plan, port).cuts, id)
  // as the generator: another tool takes no account of the old groove (`lineRequest`)
  return old?.kind === 'line' &&
    isCutter(toolpathTool(input.tool, input.toolSnapshotId), old.cutter)
    ? old
    : undefined
}

/** What of `input`'s Line a run already cut; undefined when nothing is counted as gone. */
export function recutGroove(
  plan: LoadedPlan,
  input: PlanOperationInput,
  wcs: SetupWcs,
  port: Region2dPort,
): Exclude<OldCut, 'unknown'> | undefined {
  const old = grooveBefore(plan, input, port)
  if (old === undefined) return undefined
  const known = cutterBefore(plan.dto.design.part, input.operations[0]!.id) !== undefined
  return grooveClaims(old, known, { wcs, z0: zeroZ(input.setup.zero) })
}

/**
 * Line `old` as cells of the field of a setup (`wcs`, its zero's Z `z0`); nothing is sure when the
 * tool that cut it is not `known`.
 */
export function grooveClaims(
  old: Pick<LineGeometry, 'onZ' | 'paths' | 'depth' | 'levels' | 'blend' | 'within'> & {
    readonly cutter: LineCutter
  },
  known: boolean,
  { wcs, z0 }: { readonly wcs: SetupWcs; readonly z0: number },
): Exclude<OldCut, 'unknown'> {
  const sure = new Cells()
  const perhaps = new Cells()
  const { radius, surface } = toolProfile(cutterTool(old.cutter))
  const on = old.onZ - z0
  const c = STOCK_CELL
  const reach = radius + HALF
  const piece = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    const [dx, dy] = [bx - ax, by - ay]
    const l2 = dx * dx + dy * dy
    const i1 = Math.floor((Math.max(ax, bx) + reach) / c)
    const j1 = Math.floor((Math.max(ay, by) + reach) / c)
    for (let j = Math.floor((Math.min(ay, by) - reach) / c); j <= j1; j++)
      for (let i = Math.floor((Math.min(ax, bx) - reach) / c); i <= i1; i++) {
        const [px, py] = [(i + 0.5) * c - ax, (j + 0.5) * c - ay]
        const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / l2))
        const d = Math.hypot(px - t * dx, py - t * dy)
        if (d >= reach) continue
        const low = Math.min(az, bz) + surface(Math.max(0, d - HALF))
        if (low < on) perhaps.add(i, j, low, on)
        const high = d + HALF > radius ? on : az + t * (bz - az) + surface(d + HALF)
        if (known && high < on) sure.add(i, j, high, on)
      }
  }
  for (const line of lineChains(old).lines) {
    const at = flattenLine(line).map(
      ([x, y, depth]) => [...toWcs([x, y], wcs), on - depth] as const,
    )
    for (let k = 0; k + 1 < at.length; k++) {
      const [a, b] = [at[k]!, at[k + 1]!]
      const n = Math.max(1, Math.ceil(Math.abs(b[2] - a[2]) / FALL))
      const p = (q: number, m: 0 | 1 | 2) => a[m] + ((b[m] - a[m]) * q) / n
      for (let q = 0; q < n; q++)
        piece(p(q, 0), p(q, 1), p(q, 2), p(q + 1, 0), p(q + 1, 1), p(q + 1, 2))
    }
  }
  return { sure: sure.claim(), perhaps: perhaps.claim() }
}
