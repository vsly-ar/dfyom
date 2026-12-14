// DF132 H5: the plan scene's holder ghost (pure): which operation's holder is shown (a hovered
// tool-change row's run, else the selected operation) and its ghost (`RunScene.holder`,
// holder-ghost.ts) with the tool's own holder, else the machine's (H6).
// Docs: docs/modes/tool-holder.md#implementation-h5, docs/modes/tool-holder.md#viewport
import { resolveHolder } from '../../../../core/library/holder'
import { unmilledTest } from '../../../../core/plan/passes/laser'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { runStickoutNeeded, toolRuns } from '../../../../core/plan/tool-runs'
import { holderSizes } from '../../../../core/plan/workholding/findings'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { Toolpath } from '../../../../core/toolpath/model'
import { lengthSource } from '../../messages/dfm'
import { planMessages } from '../../messages/plan'
import type { RunScene } from '../../viewport'
import { holderGhost } from './holder-ghost'
import { loadedPlanOf } from './model'
import type { PlanData } from './plan-store'

/**
 * The operation whose holder ghost the plan scene shows (DF132 H5, tool-holder.md § Viewport): the
 * tool run whose tool-change row is hovered or focused (`preview`, its first operation's id) by
 * the operation that decides the run's minimum stickout (one with a `holder` collision first);
 * else the selected plan operation; only in the scene's setup.
 */
export function shownHolderOperation(
  setup: SetupDTO,
  selected: string | null,
  preview: string | undefined,
  data: Pick<PlanData, 'operations' | 'warnings'>,
  /** DF135: already-cut operations are in no tool run. */
  isCut: (op: PlanOperationDTO) => boolean = () => false,
): PlanOperationDTO | undefined {
  const run =
    preview === undefined
      ? undefined
      : toolRuns(setup.operations, isCut).find((r) => r.operations[0]?.id === preview)
  if (run === undefined) return setup.operations.find((o) => o.id === selected)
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

/** The shown operation's holder ghost in the window's setup, or undefined. */
export function holderOverlay({
  doc,
  plan,
  setup,
  selected,
  preview,
  data,
  units,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  setup: SetupDTO
  selected: string | null
  /** A hovered or focused tool-change row's run (`zRefPreview`). */
  preview: string | undefined
  data: PlanData
  units: UnitSystem
}): RunScene['holder'] {
  const ghostOp = shownHolderOperation(setup, selected, preview, data, unmilledTest(plan))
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
    label: (stickout, needed) =>
      planMessages.toolChanges.holderGhost(
        lengthSource(stickout, units),
        lengthSource(needed, units, 'up'),
      ),
  })
}
