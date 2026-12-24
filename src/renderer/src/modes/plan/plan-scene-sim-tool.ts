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
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { focusCountsFrom } from '../../../../core/plan/laser-marks'
import { toolStickout } from '../../../../core/plan/stickout'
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

/** What the marker and the panel's Tool row know of a unit's tool. */
export interface UnitTool {
  readonly tool: Tool
  /** The tool's stickout in the plan (mm). */
  readonly stickout: number
  /** A laser's focus counts from its tip: no longer and no shorter. */
  readonly exact: boolean
  /** Its holder (the tool's own, else the machine's); absent: none known anywhere (SVQ3). */
  readonly holder: HolderSizes | undefined
}

/** DF1366: the laser's name when `unit` draws with no tool in the spindle (a laser-only setup). */
export const bareLaser = (
  doc: Pick<ProjectDoc, 'unitSystem'>,
  plan: PlanDTO,
  unit: SimToolUnit | undefined,
): string | undefined =>
  unit?.toolId !== ''
    ? undefined
    : loadedPlanOf(doc, plan)
        ?.machine.andThen((m) => m.laser)
        .mapOr<string | undefined>(undefined, (l) => l.name)

/** The tool `unit` cuts with, its stickout and holder; undefined when none or it does not load. */
export function unitTool(
  doc: Pick<ProjectDoc, 'unitSystem'>,
  plan: PlanDTO,
  unit: SimToolUnit | undefined,
  port?: Region2dPort,
): UnitTool | undefined {
  if (unit === undefined || unit.toolId === '') return undefined
  const loaded = loadedPlanOf(doc, plan)
  const tool = loaded?.tools.get(unit.toolId)
  if (loaded === undefined || tool === undefined) return undefined
  const stickout = toolStickout(loaded, unit.toolId, port).mapOr(0, (s) => s.stickout)
  const holder = resolveHolder(tool, loaded.machine).mapOr(undefined, holderSizes)
  const exact = focusCountsFrom(loaded, unit.toolId, stickout, port)
  return { tool, stickout, exact, holder }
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
  port?: Region2dPort,
): ToolShape | undefined {
  const t = unitTool(doc, plan, unit, port)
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
    key: 'sim-holder',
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
