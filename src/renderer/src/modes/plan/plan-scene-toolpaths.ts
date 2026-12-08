// The toolpaths the plan scene draws for the window's setup (pure): its operations' toolpaths in
// machining order, outdated ones (stale or waiting for Apply, task P3) flagged to be dimmed;
// DF64 L3: with every toolpath of the setup current, the exported moves (the lowered links
// between operations as rapids, docs/modes/safe-links.md#where-it-runs, and since DF225 the
// travel pass's raised runs, docs/modes/safe-links.md#travel-pass-df225-t2); DF135: an already-cut
// operation's toolpath is left out unless "Show cut toolpaths" is on (docs/modes/cut-state.md).
// PW15b: a decorated floor's clearing lines left out while its decorative pass is shown or cut
// (`decoratedFloors`, `withoutFloorLines`).
import { isDecorType } from '../../../../core/plan/passes/model'
import { decorPlanOperationId } from '../../../../core/plan/passes/roughing'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { cutIds } from '../../../../core/plan/cut'
import { programToolpaths } from '../../../../core/toolpath/links'
import type { Toolpath } from '../../../../core/toolpath/model'
import type { PlanData } from './plan-store'

export interface SceneToolpaths {
  /** The drawn toolpaths, in machining order. */
  readonly toolpaths: Toolpath[]
  /** Per drawn toolpath: outdated (dimmed). */
  readonly outdated: boolean[]
  /** Per drawn toolpath: its plan operation's id (v0.7 PW5: focus and click-to-select). */
  readonly ids: string[]
}

export function sceneToolpaths(
  plan: PlanDTO,
  setup: SetupDTO,
  data: Pick<PlanData, 'toolpaths' | 'links' | 'pendingApply'>,
  /** "Show cut toolpaths" (DF135). */
  showCut: boolean,
): SceneToolpaths {
  // per-setup preview (task F6): only the window's setup, placed on the part by its WCS
  const drawn = setup.operations.flatMap((o) => {
    const entry = data.toolpaths[o.id]
    return entry?.toolpath ? [entry] : []
  })
  // outdated (stale, or the plan waits for Apply): dimmed until regenerated (P3)
  const outdated = drawn.map((e) => e.stale || e.pendingApply === true || data.pendingApply)
  // DF64 L3: the exported moves, the lowered links between operations as rapids and (DF225) the
  // travel pass's raised runs, once every toolpath of the setup is current (the edits are
  // computed from exactly those)
  const links = data.links.find((l) => l.setupId === setup.id)?.links
  const lowered = links?.lowered ?? []
  const raised = links?.raisedRuns ?? []
  const generated = drawn.map((e) => e.toolpath as Toolpath)
  const linked =
    lowered.length + raised.length > 0 &&
    drawn.length === setup.operations.length &&
    !outdated.some(Boolean)
      ? programToolpaths(generated, lowered, raised)
      : generated
  // DF135: a cut operation's toolpath is hidden unless "Show cut toolpaths" is on
  const cut = cutIds(plan)
  const drawnIds = setup.operations.flatMap((o) => (data.toolpaths[o.id]?.toolpath ? [o.id] : []))
  const shown = (_: unknown, i: number) => showCut || !cut.has(drawnIds[i]!)
  return {
    toolpaths: linked.filter(shown),
    outdated: outdated.filter(shown),
    ids: drawnIds.filter(shown),
  }
}

/**
 * PW15b: the plan operations whose decorated floor the scene shows without its clearing lines
 * (they would hide the pattern): the targets of an enabled decorative pass of `setup` that is
 * the dock's shown pass of the selected operation (`passChoice`), or whose decorative operation
 * (`<op>_<type>`) `cut` says the playhead has passed.
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw15b
 */
export function decoratedFloors(
  setup: Pick<SetupDTO, 'passes'>,
  selected: string | null,
  passChoice: Readonly<Record<string, string>>,
  cut: (decorOperationId: string) => boolean,
): ReadonlySet<string> {
  const out = new Set<string>()
  for (const p of setup.passes) {
    if (!isDecorType(p.type) || !p.enabled) continue
    const type = p.type
    const shown = selected !== null && passChoice[selected] === p.id
    for (const t of p.targets)
      if ((shown && t.op === selected) || cut(decorPlanOperationId(t.op, type))) out.add(t.op)
  }
  return out
}

/**
 * The scene's toolpaths with the floor's clearing (`rough`) and floor finishing (`floor`) passes
 * of the `floors` operations left out (their walls stay); the others as they are.
 */
export function withoutFloorLines(st: SceneToolpaths, floors: ReadonlySet<string>): SceneToolpaths {
  if (floors.size === 0) return st
  return {
    ...st,
    toolpaths: st.toolpaths.map((tp, i) =>
      floors.has(st.ids[i]!)
        ? { ...tp, passes: tp.passes.filter((p) => p.kind !== 'rough' && p.kind !== 'floor') }
        : tp,
    ),
  }
}
