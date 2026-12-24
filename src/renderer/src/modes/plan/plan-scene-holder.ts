// DF132 H5: the plan scene's holder ghost (pure): which operation's holder is shown (a hovered
// tool-change row's run, else the selected operation) and its ghost (`RunScene.holder`,
// holder-ghost.ts) with the tool's own holder, else the machine's (H6).
// Docs: docs/modes/tool-holder.md#implementation-h5, docs/modes/tool-holder.md#viewport
import { machinedOperation } from '../../../../core/plan/passes/roughing'
import { resolveHolder } from '../../../../core/library/holder'
import { setupProgram } from '../../../../core/plan/program-tools'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { runStickoutNeeded, type ToolRun } from '../../../../core/plan/tool-runs'
import { holderSizes, stickoutReason } from '../../../../core/plan/workholding/findings'
import { operationNeeds } from '../../../../core/plan/stickout'
import type { LoadedPlan } from '../../../../core/plan/plan'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { Toolpath } from '../../../../core/toolpath/model'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import type { RunScene } from '../../viewport'
import { holderGhost, type HolderGhostInput } from './holder-ghost'
import { loadedPlanOf } from './model'
import type { PlanData } from './plan-store'

/**
 * The operation whose holder ghost the plan scene shows (DF132 H5, tool-holder.md § Viewport): the
 * tool run whose tool-change row is hovered or focused (`preview`, its first operation's id) by
 * the operation with the run's largest stickout need (one with a `holder` collision first);
 * else the selected plan operation; only in the scene's setup.
 */
export function shownHolderOperation(
  setup: SetupDTO,
  selected: string | null,
  preview: string | undefined,
  data: Pick<PlanData, 'operations' | 'warnings'>,
  /** The setup's program's tool runs (DF979: own-tool passes are operations of theirs). */
  runs: readonly ToolRun[],
): PlanOperationDTO | undefined {
  const run = preview === undefined ? undefined : runs.find((r) => r.operations[0]?.id === preview)
  if (run === undefined) {
    const op = setup.operations.find((o) => o.id === selected)
    return op === undefined ? undefined : machinedOperation(setup, op)
  }
  const colliding = run.operations.find((o) =>
    data.warnings.some(
      (w) =>
        w.code === 'plan.workholding.collision' &&
        w.rule === 'holder' &&
        w.planOperationId === o.id,
    ),
  )
  if (colliding !== undefined) return colliding
  const rows = run.operations.map((o) => data.operations?.find((r) => r.id === o.id))
  const needed = runStickoutNeeded(rows.map((r) => r?.stickoutNeeded))
  return run.operations.find((_, i) => needed !== undefined && rows[i]?.stickoutNeeded === needed)
}

/**
 * What decides the operation's own need in this setup: the list's reason is the tool's over the
 * whole plan, whose point may lie in another operation or setup.
 */
function ownReason(
  loaded: LoadedPlan,
  setup: SetupDTO,
  op: PlanOperationDTO,
  port: Region2dPort | undefined,
): HolderGhostInput['reason'] {
  const need = operationNeeds(loaded, port).get(op.tileOf ?? op.id)
  if (need === undefined) return undefined
  return need.cause.setupId === undefined || need.cause.setupId === setup.id
    ? stickoutReason(loaded, op, { limit: 'need', need }, port)
    : { kind: 'cut' }
}

/** The shown operation's holder ghost in the window's setup, or undefined. */
export function holderOverlay({
  doc,
  plan,
  setup,
  selected,
  preview,
  data,
  units,
  port,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  setup: SetupDTO
  selected: string | null
  /** A hovered or focused tool-change row's run (`zRefPreview`). */
  preview: string | undefined
  data: PlanData
  units: UnitSystem
  port?: Region2dPort | undefined
}): RunScene['holder'] {
  const ghostOp = shownHolderOperation(
    setup,
    selected,
    preview,
    data,
    setupProgram(plan, setup.id)?.runs ?? [],
  )
  const loaded = ghostOp === undefined ? undefined : loadedPlanOf(doc, plan)
  const tool = ghostOp?.tool === undefined ? undefined : loaded?.tools.get(ghostOp.tool)
  // H6: the tool's own holder, else the machine's
  const holder =
    loaded === undefined
      ? undefined
      : resolveHolder(tool, loaded.machine).mapOr(undefined, holderSizes)
  const entry = ghostOp === undefined ? undefined : data.toolpaths[ghostOp.id]
  const current =
    entry?.toolpath != null && !entry.stale && entry.pendingApply !== true && !data.pendingApply
      ? (entry.toolpath as Toolpath)
      : undefined
  return holderGhost({
    op: data.operations?.find((o) => o.id === ghostOp?.id),
    holder,
    tool:
      tool === undefined
        ? undefined
        : {
            diameter: tool.diameter.canonical,
            ...tool.shankDiameter.mapOr<{ shankDiameter?: number }>({}, (q) => ({
              shankDiameter: q.canonical,
            })),
          },
    toolpath: current,
    warnings: data.warnings,
    reason:
      loaded === undefined || ghostOp === undefined
        ? undefined
        : ownReason(loaded, setup, ghostOp, port),
    label: (stickout) => stickoutMessages.text(stickoutValue(stickout, units)),
  })
}
