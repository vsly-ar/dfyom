// DF614, DF888: the Simulation view's tool marker shape (pure): the job unit the playhead is in
// (the last of the scope's units started by then; the first at 0) and the shape of the tool that
// unit cuts with (a roughing or decorative pass's own tool) at its machining operation's
// stickout, with the collet nut of its holder (the tool's own, else the machine's; neither: no
// nut, SVQ3). SV3: the same facts for the Simulation panel's Tool row (`unitTool`); SV4: the nut
// only with the Show group's Holder switch, which adds the spindle body stub (`unitHolderGhost`).
// Docs: docs/conventions/ui.md#tool-shape-df614-df615, docs/plans/proposal-plan-simulation.md#the-panel
import { resolveHolder } from '../../../../core/library/holder'
import type { Tool } from '../../../../core/library/tool'
import { toolShapeOf, type ToolShape } from '../../../../core/library/tool-shape'
import type { HolderSizes } from '../../../../core/plan/workholding/envelope'
import { holderSizes } from '../../../../core/plan/workholding/findings'
import type { HolderGhostOverlay } from '../../viewport'
import { bodyShown } from './holder-ghost'
import { stickoutOf } from '../../../../core/plan/evaluate'
import { machiningDTO } from '../../../../core/plan/passes/roughing'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { PlanSimUnit } from '../../../../core/plan/sim/job'
import type { ProjectDoc } from '../../../../core/project/document'
import { loadedPlanOf } from './model'

/** What the marker needs of a unit. */
export type SimToolUnit = Pick<PlanSimUnit, 'planOperationId' | 'toolId'>

/** The scope's unit at time `t` (s); undefined without one. */
export function playheadUnit<U extends Pick<PlanSimUnit, 'inScope' | 'start'>>(
  units: readonly U[],
  t: number,
): U | undefined {
  let hit: U | undefined
  for (const u of units) {
    if (!u.inScope) continue
    if (hit === undefined || u.start <= t + 1e-6) hit = u
    else break
  }
  return hit
}

/** The machining view of each stored plan (`<op>_rough` and decorative operations added). */
const machiningCache = new WeakMap<PlanDTO, PlanDTO>()
function machiningOf(plan: PlanDTO): PlanDTO {
  let hit = machiningCache.get(plan)
  if (hit === undefined) machiningCache.set(plan, (hit = machiningDTO(plan)))
  return hit
}

/** What the marker and the panel's Tool row know of a unit's tool. */
export interface UnitTool {
  readonly tool: Tool
  /** The stickout planned for the unit's machining operation (mm). */
  readonly stickout: number
  /** Its holder (the tool's own, else the machine's); absent: none known anywhere (SVQ3). */
  readonly holder: HolderSizes | undefined
}

/** The tool `unit` cuts with, its stickout and holder; undefined when none or it does not load. */
export function unitTool(
  doc: Pick<ProjectDoc, 'unitSystem'>,
  plan: PlanDTO,
  unit: SimToolUnit | undefined,
): UnitTool | undefined {
  if (unit === undefined || unit.toolId === '') return undefined
  const loaded = loadedPlanOf(doc, plan)
  const tool = loaded?.tools.get(unit.toolId)
  if (loaded === undefined || tool === undefined) return undefined
  const op = machiningOf(plan)
    .setups.flatMap((s) => s.operations)
    .find((o) => o.id === unit.planOperationId)
  const stickout =
    op === undefined
      ? tool.stickout.mapOr(tool.fluteLength.canonical, (q) => q.canonical)
      : stickoutOf(op, tool)
  const holder = resolveHolder(tool, loaded.machine).mapOr(undefined, holderSizes)
  return { tool, stickout, holder }
}

/**
 * The shape of the tool `unit` cuts with, at its machining operation's stickout; undefined when
 * the unit is none or its tool does not load (the generic marker). With `nut` (SV4: the Holder
 * switch) its holder's collet nut stub.
 */
export function unitToolShape(
  doc: Pick<ProjectDoc, 'unitSystem'>,
  plan: PlanDTO,
  unit: SimToolUnit | undefined,
  nut = true,
): ToolShape | undefined {
  const t = unitTool(doc, plan, unit)
  if (t === undefined) return undefined
  const stub =
    !nut || t.holder === undefined
      ? undefined
      : { diameter: t.holder.nutDiameter, length: t.holder.nutLength }
  return toolShapeOf(t.tool, t.stickout, stub)
}

/**
 * SV4: the Holder switch's spindle body stub over the marker's nut (DF132's translucent body,
 * broken off), no chip; undefined without a holder or a tip.
 */
export function unitHolderGhost(
  t: UnitTool | undefined,
  tip: readonly [number, number, number] | null,
): HolderGhostOverlay | undefined {
  if (t === undefined || t.holder === undefined || tip === null) return undefined
  const from = t.stickout + t.holder.nutLength
  return {
    key: `sim:${tip.join(',')}`,
    tip,
    parts: [
      {
        part: 'body',
        radius: t.holder.bodyDiameter / 2,
        zFrom: from,
        zTo: from + bodyShown(t.holder),
      },
    ],
    colliding: false,
    label: '',
  }
}
