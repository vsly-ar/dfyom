// The toolpaths the plan scene draws for the window's setup (pure): its operations' toolpaths in
// machining order, outdated ones (stale or waiting for Apply, task P3) flagged to be dimmed;
// DF64 L3: with every toolpath of the setup current, the exported moves (the lowered links
// between operations as rapids, docs/modes/safe-links.md#where-it-runs, and since DF225 the
// travel pass's raised runs, docs/modes/safe-links.md#travel-pass-df225-t2); DF135: an already-cut
// operation's toolpath is left out unless "Show cut toolpaths" is on (docs/modes/cut-state.md).
// PW15b: a decorated floor's clearing lines left out while its decorative pass is shown or cut
// (`decoratedFloors`, `withoutFloorLines`); DF280 slice 3: a finished sloped floor's too, its
// walls' level rings (they cross the slope at each step) and its roughing operation's with them.
import { isDecorType, type PassType } from '../../../../core/plan/passes/model'
import {
  decoratedPlanOperation,
  decorPlanOperationId,
  ownerPlanOperation,
  roughPlanOperationId,
} from '../../../../core/plan/passes/roughing'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { cutIds } from '../../../../core/plan/cut'
import { machiningDTO } from '../../../../core/plan/passes/roughing'
import { namedProgram } from '../../../../core/toolpath/links'
import type { Toolpath } from '../../../../core/toolpath/model'
import { simOwner } from '../../../../core/plan/sim/job'
import { machinedOperations, notCut } from './model'
import type { PlanData } from './plan-store'

export interface SceneToolpaths {
  /** The drawn toolpaths, in machining order. */
  readonly toolpaths: Toolpath[]
  /** Per drawn toolpath: outdated (dimmed). */
  readonly outdated: boolean[]
  /** Per drawn toolpath: its machining operation's id (`<op>_rough` for a pass's own tool). */
  readonly ids: string[]
  /** Per drawn toolpath: the plan operation it belongs to (v0.7 PW5: focus, click-to-select). */
  readonly owners: string[]
}

type ProgramArgs = Parameters<typeof namedProgram>

/** DF1212: the last linked toolpaths per setup, the same objects for the same links. */
const programs = new Map<
  string,
  { readonly of: ProgramArgs[0]; readonly edits: string; readonly made: Toolpath[] }
>()

function keptProgram(setupId: string, ...[of, lowered, raised]: ProgramArgs): Toolpath[] {
  const edits = JSON.stringify([lowered, raised])
  const last = programs.get(setupId)
  if (
    last !== undefined &&
    last.edits === edits &&
    last.of.length === of.length &&
    last.of.every((o, i) => o.id === of[i]?.id && o.toolpath === of[i].toolpath)
  )
    return last.made
  const made = namedProgram(of, lowered, raised)
  programs.delete(setupId)
  programs.set(setupId, { of, edits, made })
  // a few setups are enough: the window shows one
  for (const id of programs.keys()) if (programs.size > 4) programs.delete(id)
  return made
}

/** DF1212: a toolpath without its floor's lines, or without any, once per toolpath. */
const floorless = new WeakMap<Toolpath, Toolpath>()
const lineless = new WeakMap<Toolpath, Toolpath>()

function kept(
  memo: WeakMap<Toolpath, Toolpath>,
  tp: Toolpath,
  passes: () => Toolpath['passes'],
): Toolpath {
  let made = memo.get(tp)
  if (made === undefined) memo.set(tp, (made = { ...tp, passes: passes() }))
  return made
}

export function sceneToolpaths(
  plan: PlanDTO,
  setup: SetupDTO,
  data: Pick<PlanData, 'toolpaths' | 'links' | 'pendingApply'> &
    Partial<Pick<PlanData, 'operations'>>,
  /** "Show cut toolpaths" (DF135). */
  showCut: boolean,
): SceneToolpaths {
  // per-setup preview (task F6): only the window's setup, placed on the part by its WCS
  // LZ6: what the laser draws instead of a cut is shown by its lines on the stock (laser-scene.ts):
  // the spindle axis runs beside them
  // DF1374: the operations as machined, the passes with their own tool among them (a later tile's
  // copies too): the links join exactly these
  const operations = machinedOperations(plan, setup).filter(
    (o) => o.laser === undefined && !notCut(data.toolpaths[o.id]),
  )
  const drawn = operations.flatMap((o) => {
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
  const drawnIds = operations.flatMap((o) => (data.toolpaths[o.id]?.toolpath ? [o.id] : []))
  const generated = drawn.map((e) => e.toolpath as Toolpath)
  // (after a reorder the plan is newer than its data until that is read again)
  const listed = data.operations?.map((o) => o.id)
  const at = operations.map((o) => listed?.indexOf(o.id) ?? 0)
  const linked =
    lowered.length + raised.length > 0 &&
    drawn.length === operations.length &&
    at.every((n, i) => n >= 0 && (i === 0 || n >= at[i - 1]!)) &&
    !outdated.some(Boolean)
      ? keptProgram(
          setup.id,
          generated.map((toolpath, i) => ({ id: drawnIds[i]!, toolpath })),
          lowered,
          raised,
        )
      : generated
  // DF135: a cut operation's toolpath is hidden unless "Show cut toolpaths" is on
  const cut = cutIds(machiningDTO(plan))
  // a decorated floor shows its pattern as a relief (PW14b), not as lines; an operation that is
  // only its finish (DF1359) shows the pass's toolpath
  const machined = new Set(operations.map((o) => o.id))
  const asRelief = (id: string) => {
    const owner = decoratedPlanOperation(id)
    return owner !== undefined && machined.has(owner)
  }
  const shown = (_: unknown, i: number) =>
    (showCut || !cut.has(drawnIds[i]!)) && !asRelief(drawnIds[i]!)
  const ids = drawnIds.filter(shown)
  return {
    toolpaths: linked.filter(shown),
    outdated: outdated.filter(shown),
    ids,
    owners: ids.map((id) => ownerPlanOperation(id) ?? id),
  }
}

/**
 * PW15b: the plan operations whose decorated floor the scene shows without its clearing lines
 * (they would hide the pattern): the targets of an enabled decorative pass of `setup` that is
 * the dock's shown pass of the selected operation (`passChoice`), or whose decorative operation
 * (`<op>_<type>`) `cut` says the playhead has passed; DF280 slice 3: with their roughing
 * operations (`<op>_rough`, a `rough` pass of its own tool). `only`: the pass types counted (all
 * the decorative ones by default; `slopedFloors` the slope finish).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw15b
 */
export function decoratedFloors(
  setup: { readonly passes: readonly SetupDTO['passes'][number][] },
  selected: string | null,
  passChoice: Readonly<Record<string, string>>,
  cut: (decorOperationId: string) => boolean,
  only: (type: PassType) => boolean = isDecorType,
): ReadonlySet<string> {
  const out = new Set<string>()
  for (const p of setup.passes) {
    if (!isDecorType(p.type) || !only(p.type) || !p.enabled) continue
    const type = p.type
    const shown = selected !== null && passChoice[selected] === p.id
    for (const t of p.targets)
      if ((shown && t.op === selected) || cut(decorPlanOperationId(t.op, type))) {
        out.add(t.op)
        out.add(roughPlanOperationId(t.op))
      }
  }
  return out
}

/**
 * Simulation: whether the playhead has cut machining operation `id` of `setup`: its units all
 * ended by `time`; DF280 slice 3: an operation the job plays none of (an Operation or Pass scope
 * starts from the stock the operations before it left) counts as cut when it comes before the
 * job's first operation in the setup's order.
 */
export function simCut(
  units: readonly { readonly planOperationId: string; readonly end: number }[],
  setup: Pick<SetupDTO, 'operations'>,
  time: number,
): (id: string) => boolean {
  const order = new Map(setup.operations.map((o, i) => [o.id, i]))
  const first = units[0] === undefined ? undefined : order.get(simOwner(units[0].planOperationId))
  return (id) => {
    const own = units.filter((u) => u.planOperationId === id)
    if (own.length > 0) return own.every((u) => u.end <= time + 1e-6)
    const at = order.get(simOwner(id))
    return first !== undefined && at !== undefined && at < first
  }
}

/**
 * DF280 slice 3: the sloped floors finished (or their slope finish shown), as `decoratedFloors`
 * for the slope pass: the scene leaves out their walls' lines too (`withoutFloorLines`).
 * Doc: docs/modes/sloped-floor.md#implementation-notes-df280-slice-3
 */
export const slopedFloors = (
  setup: { readonly passes: readonly SetupDTO['passes'][number][] },
  selected: string | null,
  passChoice: Readonly<Record<string, string>>,
  cut: (decorOperationId: string) => boolean,
): ReadonlySet<string> => decoratedFloors(setup, selected, passChoice, cut, (t) => t === 'slope')

/**
 * The scene's toolpaths with the floor's clearing (`rough`) and floor finishing (`floor`) passes
 * of the `floors` operations left out (their walls stay; DF280 slice 3: not those of `walls`, a
 * sloped floor's level rings); the others as they are.
 */
export function withoutFloorLines(
  st: SceneToolpaths,
  floors: ReadonlySet<string>,
  walls: ReadonlySet<string> = new Set(),
): SceneToolpaths {
  if (floors.size === 0 && walls.size === 0) return st
  return {
    ...st,
    toolpaths: st.toolpaths.map((tp, i) => {
      const id = st.ids[i]!
      if (walls.has(id)) return kept(lineless, tp, () => [])
      return floors.has(id)
        ? kept(floorless, tp, () =>
            tp.passes.filter((p) => p.kind !== 'rough' && p.kind !== 'floor'),
          )
        : tp
    }),
  }
}
