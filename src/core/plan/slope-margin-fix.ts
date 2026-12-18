/**
 * DF891 PM2: **Add margin**, the fix of a slope finish's `cutIntoMaterial` hit: the least pass
 * margin (a multiple of `MARGIN_STEP`) on the fewest sides for which the pass's moves pass the
 * cutting-height check over the field as the program leaves it just before the pass (the pass
 * alone re-checked). The sides are searched, not taken from the hit: on the 40_clamp the first
 * hit is a row's end, but the whole row is under the clearing's floor and only the foot's margin
 * clears it. The pass's own margin and sides are kept (a fix only adds).
 * Pure, headless, deterministic.
 * Doc: docs/modes/sloped-floor.md#add-margin-df891, docs/plans/proposal-pass-margins.md#add-margin
 */
import { Ok } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import type { DecorInput } from '../toolpath/decorative'
import { toGeneratorInputs } from '../toolpath/inputs'
import { materialCheck } from '../toolpath/material-check'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { generateRequest, type GeneratorRequest } from '../toolpath/request'
import { MARGIN_SIDES, type MarginSide } from '../toolpath/slope-finish'
import type { StockHeights } from '../toolpath/stock-heights'
import type { PlanOperationInput } from './inputs'

/** The fix: the margin (mm) and the sides it applies to (the pass's own included). */
export interface SlopeMarginFix {
  readonly margin: number
  readonly sides: readonly MarginSide[]
}

/** The margins Add margin tries: multiples of this (mm). */
export const MARGIN_STEP = 0.5

/**
 * The fix of the slope finish `input` (its tool `tool`) over `field` (the material just before it;
 * copied per try, not changed), undefined when none clears it: each side alone first, then both
 * ends of an axis (Left and Right, Front and Back), each margin up to the tool-centre region's
 * extent across the sides (half of it for both ends); the least margin wins, ties in
 * `MARGIN_SIDES` order.
 */
export function slopeMarginFix(
  input: PlanOperationInput,
  tool: ToolpathTool,
  field: StockHeights,
  port: Region2dPort,
): SlopeMarginFix | undefined {
  const decor = input.decor
  if (decor?.type !== 'slope') return undefined
  const own = decor.params.marginSides ?? []
  const least = decor.params.margin ?? 0
  // the request with every side on and no margin: its bounds; each try sets the margin only
  const all = toGeneratorInputs(
    {
      ...input,
      decor: { ...decor, params: { ...decor.params, margin: 0, marginSides: MARGIN_SIDES } },
    },
    port,
  )
  if (all.isErr()) return undefined
  const request = all.unwrap()
  if (request.kind !== 'decor') return undefined
  const base = request.inputs[0]
  const bounds = base?.operation.bounds
  if (base === undefined || bounds === undefined) return undefined
  const extent = { u: bounds[2] - bounds[0], v: bounds[3] - bounds[1] }
  const axis = (x: MarginSide) => (x === 'uMin' || x === 'uMax' ? 'u' : 'v')
  const sorted = (xs: readonly MarginSide[]) => MARGIN_SIDES.filter((x) => xs.includes(x))
  const tiers: (readonly MarginSide[])[][] = [
    MARGIN_SIDES.map((x) => sorted([...own, x])),
    [sorted([...own, 'uMin', 'uMax']), sorted([...own, 'vMin', 'vMax'])],
  ]
  const tried = new Set<string>()
  for (const tier of tiers) {
    const sets = tier.filter((x) => {
      const k = x.join(',')
      if (tried.has(k)) return false
      tried.add(k)
      return true
    })
    // how far each set may go: the region's extent across its sides (half when both ends)
    const reach = sets.map((set) =>
      Math.min(
        ...set.map((x) => {
          const both = set.includes(opposite(x))
          return extent[axis(x)] / (both ? 2 : 1)
        }),
      ),
    )
    const open = sets.map(() => true)
    const first = Math.max(MARGIN_STEP, Math.ceil(least / MARGIN_STEP - 1e-9) * MARGIN_STEP)
    for (let m = first; open.some((o) => o); m += MARGIN_STEP)
      for (const [i, set] of sets.entries()) {
        if (!open[i]) continue
        if (m > reach[i]! + 1e-9) {
          open[i] = false
          continue
        }
        const tp = tryMargin(request, base, m, set, port)
        // nothing left to finish: this set goes no further
        if (tp === undefined || !cuts(tp)) {
          open[i] = false
          continue
        }
        const check = materialCheck(field.copy(), [{ tool, toolpath: tp }])
        if (check.isOk() && check.unwrap().hits.every((h) => h.kind !== 'cut'))
          return { margin: m, sides: set }
      }
  }
  return undefined
}

const OPPOSITE: Readonly<Record<MarginSide, MarginSide>> = {
  uMin: 'uMax',
  uMax: 'uMin',
  vMin: 'vMax',
  vMax: 'vMin',
}
const opposite = (x: MarginSide): MarginSide => OPPOSITE[x]

const cuts = (tp: Toolpath): boolean =>
  tp.passes.some((p) => p.moves.some((m) => m.kind === 'line' && m.role === 'cut'))

/** The slope finish with margin `m` on `sides`; undefined when it fails. */
function tryMargin(
  request: Extract<GeneratorRequest, { kind: 'decor' }>,
  base: DecorInput,
  m: number,
  sides: readonly MarginSide[],
  port: Region2dPort,
): Toolpath | undefined {
  const r = generateRequest(
    {
      ...request,
      inputs: [{ ...base, strategy: { ...base.strategy, margin: m, marginSides: sides } }],
    },
    undefined,
    () => Ok(port),
  )
  return r.isOk() ? r.unwrap() : undefined
}
