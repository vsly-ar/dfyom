// "Tool changes" of the setup inspector (hardening DF66): the setup's tool runs in machining order
// (tool with Ø and type, its plan operations, the estimated time less its lowered links' savings,
// DF64 L3, plus its raised runs, and its time and length by move class, DF225 U2) and the count
// of tool changes,
// the one at the setup start included unless the tool stays in the spindle from the setup before
// (DF65). DF979: the runs are the program's (`setupProgram`): a pass with its own tool (a V-bit's
// slope pass) is a run and costs its change; such a run has no place of its own in the operations,
// so it has no grip and says what it moves with (tool-run-moves.ts). In editable plans a run reorders as a block like the plan lists (`ui/Reorder`: grip
// drag, Alt+↑/↓ on the focused row, ↑/↓ between rows), one `plan.operation.move { count }` each;
// a refused move shakes the row back and says why under the list. DF69: each run's "Z from" (its
// Z reference surface and level; a default in the secondary colour, a choice in the primary) opens
// a menu of the eligible surfaces with "Default" on top (`plan.operation.update { zRef }` on the
// run's first operation, DF1131: also a pass's own `<op>_slope`); a `plan.zRef` finding of the run shows its icon beside it. Hovering
// "Z from" or focusing a row shows that run's reference in the viewport (`previewZRef`).
// DF945: each run's tool's stickout in the plan under its operations ("Stickout 27 mm · exact"), what
// decides it under the (i) (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945).
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66,
// docs/modes/z-reference.md#ui
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { ToolType } from '../../../../core/library/tool.dto'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import {
  carriedTool,
  runClassStats,
  runLinkSavings,
  runRaisedSeconds,
  setupToolChanges,
  toolRuns,
  type ToolRun,
} from '../../../../core/plan/tool-runs'
import { cutTest } from '../../../../core/plan/cut'
import { unmilledTest } from '../../../../core/plan/passes/laser'
import { machiningDTO, ownerPlanOperation } from '../../../../core/plan/passes/roughing'
import { separable } from '../../../../core/plan/passes/share'
import { sectionToolpath, type MachiningSection } from '../../../../core/plan/passes/sections'
import { setupProgram, type ProgramStep } from '../../../../core/plan/program-tools'
import type { Machine } from '../../../../core/library/machine'
import type { ClassStats, Toolpath } from '../../../../core/toolpath/model'
import { addClassStats, NO_CLASS_STATS } from '../../../../core/toolpath/stats'
import type { UnitSystem } from '../../../../core/project/document'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { TOOL_TYPE_ICON } from '../../library/toolTypeIcon'
import type { PlanWarning } from '../../../../core/plan/checks'
import { withoutOperationName } from '../../../../core/plan/labels'
import { areaText, lengthSource } from '../../messages/dfm'
import { libraryMessages } from '../../messages/library'
import { planMessages, sentence } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import { useStickout } from './StickoutField'
import {
  DragGrip,
  Icon,
  Menu,
  ReorderStatus,
  useReorder,
  type MenuEntry,
  InspectorGroup,
  LabelInfo,
  Tooltip,
} from '../../ui'
import { quantityOf } from '../design/model'
import {
  allows,
  allPlanOperations,
  laserOperationIds,
  loadedPlanOf,
  planOperationName,
  notCut,
  toolpathState,
  type ToolpathEntry,
} from './model'
import {
  usePlanCommand,
  usePlanState,
  usePlanStore,
  type LoweredLinkView,
  type RaisedRunView,
  type SetupLinksView,
  type ZRefCandidateView,
  type ZRefRunView,
} from './plan-store'
import { ClassBreakdown } from './ClassBreakdown'
import type { Suggestion } from './ToolGroup'
import styles from './ToolChanges.module.css'
import { movesAsBlock, moveIndex, ownerIds, runToolIds, suggestedFor } from './tool-run-moves'
import { unitName } from './workbench/sim/sim-panel-model'
import { ZRefPickDialog } from './ZRefPickDialog'

const m = planMessages.toolChanges

interface ToolFacts {
  readonly name: string
  readonly meta: string
  readonly type: ToolType | undefined
}

/** The tool copy's name, "Ø 6 mm · Flat end mill" and type, from the plan's snapshot. */
export function toolFacts(
  plan: PlanDTO,
  snapshotId: string | undefined,
  units: UnitSystem,
): ToolFacts {
  const v = plan.snapshots.find((s) => s.id === snapshotId)?.values as
    { name?: unknown; type?: unknown; diameter?: QuantityDTO } | undefined
  if (snapshotId === undefined || v === undefined)
    return { name: m.noTool, meta: '', type: undefined }
  const type =
    typeof v.type === 'string' && v.type in TOOL_TYPE_ICON ? (v.type as ToolType) : undefined
  const dc = v.diameter === undefined ? undefined : quantityOf(v.diameter)
  return {
    name: typeof v.name === 'string' ? v.name : m.noTool,
    meta: m.toolMeta(
      dc === undefined ? undefined : lengthSource(dc.canonical, units),
      type === undefined ? undefined : libraryMessages.tool.types[type],
    ),
    type,
  }
}

/** A tool run's estimated time (s) and its time and length per move class (DF225 U2). */
export interface RunTotals {
  readonly seconds: number
  readonly classes: ClassStats
}

/**
 * The run's totals, or undefined while a toolpath is missing or outdated: its toolpaths'
 * estimates less what its lowered links save (DF64 L3) plus what the travel pass's raised runs
 * add (DF225 U2), per class with `runClassStats`, as `plan_get`'s tool runs. `setup` is the plan's
 * as machined (the links' positions count its operations). An operation cut in parts (`section`)
 * counts the passes of its part, and the links are then left out: they join whole operations.
 */
export function runTotals(
  all: readonly { readonly id: string; readonly section?: MachiningSection }[],
  setup: SetupDTO,
  toolpaths: Readonly<Record<string, ToolpathEntry>>,
  links: SetupLinksView['links'] | undefined,
  machine?: Machine,
): RunTotals | undefined {
  // RE4: chamfers that are not cut are in no program, and no link counts them
  const cut = (o: { readonly id: string }) => !notCut(toolpaths[o.id])
  const ops = all.filter(cut)
  let sum = 0
  const stats: ClassStats[] = []
  for (const op of ops) {
    const e = toolpaths[op.id]
    if (e === undefined || e.toolpath === null || toolpathState(e, undefined) !== 'ready')
      return undefined
    const own =
      op.section === undefined || op.section.whole
        ? e.toolpath.stats
        : sectionToolpath(e.toolpath as Toolpath, op.section, machine).stats
    sum += own.estimatedSeconds
    stats.push(own.byClass)
  }
  const ids = ops.map((o) => o.id)
  const lowered = links?.lowered ?? NO_LINKS
  const raised = links?.raisedRuns ?? NO_RAISED
  const rows =
    links === undefined || links === null
      ? undefined
      : {
          lowered: lowered.map((l) => ({ ...l, savedLength: l.savedLength ?? 0 })),
          raisedRuns: raised,
        }
  return {
    seconds: Math.max(0, sum - runLinkSavings(lowered, ids)) + runRaisedSeconds(raised, ids),
    classes: runClassStats(stats, rows, ids),
  }
}

/**
 * The setup's totals (DF225 U2): the sum of its tool runs' (links never cross a tool change), the
 * own-tool passes' included (DF979), and of its laser work, or undefined while one is unknown.
 */
export function setupTotals(
  plan: PlanDTO,
  setup: SetupDTO,
  toolpaths: Readonly<Record<string, ToolpathEntry>>,
  links: SetupLinksView['links'] | undefined,
): RunTotals | undefined {
  let seconds = 0
  let classes = NO_CLASS_STATS
  const view = machiningDTO(plan)
  const machined = view.setups.find((s) => s.id === setup.id) ?? setup
  for (const r of toolRuns(machined.operations, cutTest(view.design.part))) {
    const t = runTotals(r.operations, machined, toolpaths, links)
    if (t === undefined) return undefined
    seconds += t.seconds
    classes = addClassStats(classes, t.classes)
  }
  // LZ6: the laser comes after them
  for (const id of laserOperationIds(plan, setup)) {
    const e = toolpaths[id]
    if (e === undefined || e.toolpath === null) return undefined
    seconds += e.toolpath.stats.estimatedSeconds
    classes = addClassStats(classes, e.toolpath.stats.byClass)
  }
  return { seconds, classes }
}

/**
 * Hardening DF301 (UX audit 2026-12-08 #8): the whole plan's time, the sum of its setups'
 * (`setupTotals`), each setup's, and how many tools it uses; undefined while a setup's is unknown.
 */
export function planTotals(
  plan: PlanDTO,
  toolpaths: Readonly<Record<string, ToolpathEntry>>,
  links: readonly SetupLinksView[],
):
  | {
      readonly seconds: number
      readonly setups: readonly { readonly name: string; readonly seconds: number }[]
      readonly tools: number
    }
  | undefined {
  const setups: { name: string; seconds: number }[] = []
  for (const s of plan.setups) {
    const t = setupTotals(plan, s, toolpaths, links.find((l) => l.setupId === s.id)?.links)
    if (t === undefined) return undefined
    setups.push({ name: s.name, seconds: t.seconds })
  }
  const unmilled = unmilledTest(plan)
  const tools = new Set(
    plan.setups.flatMap((s) => [
      ...s.operations.flatMap((o) => (o.tool === undefined || unmilled(o) ? [] : [o.tool])),
      ...s.passes.flatMap((p) => (p.tool === undefined ? [] : [p.tool])),
    ]),
  )
  return { seconds: setups.reduce((a, s) => a + s.seconds, 0), setups, tools: tools.size }
}

/** "Facing 1 floor · −0.5 mm" (a typographic minus, as the plan lists write levels). */
const zValue = (c: ZRefCandidateView, units: UnitSystem): string =>
  m.zValue(c.label, lengthSource(c.level, units).replace(/^-/, '−'))

const NO_RUNS: readonly ToolRun<ProgramStep>[] = []
const NO_LINKS: readonly LoweredLinkView[] = []
const NO_RAISED: readonly RaisedRunView[] = []

const SEVERITY_RANK: Readonly<Record<string, number>> = { error: 3, warning: 2, info: 1 }

/**
 * DF69: the run's Z reference as a button opening the menu of its eligible surfaces ("Default" on
 * top), or as text when it cannot change. Shared by the tool-change row and the operation
 * inspector. `storedSurface`: the surface stored on the run's first operation (checked).
 */
export function ZRefButton({
  planId,
  run,
  tool,
  units,
  editable,
  storedSurface,
  stored = storedSurface !== undefined,
  onRefused,
  readOnly: _readOnly,
  ...control
}: {
  planId: string
  run: ZRefRunView
  tool: string
  units: UnitSystem
  editable: boolean
  storedSurface: string | undefined
  /** Some choice is stored, a spot alone too: it can be taken back (DF1562). */
  stored?: boolean
  onRefused: (message: string | undefined) => void
  /** Field-injected (FieldControlProps): `readOnly` is `editable`'s business here. */
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  readOnly?: boolean
}): React.JSX.Element {
  const call = usePlanCommand()
  const [picking, setPicking] = useState(false)
  const z = run.zRef
  const value =
    z !== null
      ? zValue(z, units)
      : run.unusable !== undefined
        ? m.zUnusable(run.unusable.label, run.unusable.rule)
        : run.onPlane === undefined
          ? m.zNone
          : m.zOnPlane
  const chosen = z?.chosen === true
  // DF670: the surfaces to pick and confirm when none qualifies
  const pickable = run.pickable ?? []
  const choose = async (zRef: { surface: string } | null) => {
    const r = await call('plan.operation.update', {
      planId,
      planOperationId: run.planOperationId,
      zRef,
    })
    onRefused(r.ok ? undefined : m.zRefused(sentence(r.error.message)))
  }
  const spot = (c: ZRefCandidateView) =>
    `(${lengthSource(c.at[0], units)}, ${lengthSource(c.at[1], units)})`
  const items: MenuEntry[] = [
    {
      label: m.zDefault(chosen ? undefined : z === null ? undefined : zValue(z, units)),
      description: m.zDefaultHint,
      icon: storedSurface !== undefined ? undefined : <Icon name="check" />,
      onSelect: () => void choose(null),
    },
    ...(run.candidates.length > 0
      ? [
          {
            group: m.zSurfaces,
            items: run.candidates.map((c) => ({
              label: zValue(c, units),
              description: m.zCandidate(
                areaText(c.area, units),
                spot(c),
                c.small,
                c.bridged === true,
              ),
              icon: storedSurface === c.surface ? <Icon name="check" /> : undefined,
              onSelect: () => void choose({ surface: c.surface }),
            })),
          },
        ]
      : []),
    ...(pickable.length > 0 ? [{ label: m.zPick, onSelect: () => setPicking(true) }] : []),
  ]
  return editable && (run.candidates.length > 0 || chosen || stored || pickable.length > 0) ? (
    <>
      <Menu items={items}>
        <button
          type="button"
          {...control}
          className={styles['zValue']}
          data-chosen={chosen ? '' : undefined}
          aria-label={m.zButton(tool, value, chosen)}
        >
          {value}
        </button>
      </Menu>
      <ZRefPickDialog
        open={picking}
        onOpenChange={setPicking}
        planId={planId}
        run={run}
        units={units}
      />
    </>
  ) : (
    <span {...control} className={styles['zValue']} data-chosen={chosen ? '' : undefined}>
      {value}
    </span>
  )
}

/**
 * QoL DF369: the run's tool name as a menu of the library tools that suit its first operation and
 * (DF1133) each pass with its own tool in it (`plan.tool.suggest`, read when the menu opens); a
 * choice assigns it to every operation and such pass of the run in one `plan.tool.assign { also }`
 * (one undo step). Text when the plan cannot change.
 */
function RunToolMenu({
  planId,
  setupId,
  shared,
  operationIds,
  tool,
  units,
  editable,
  onRefused,
}: {
  planId: string
  setupId: string
  /** DF1207: the run's shared passes. */
  shared: readonly string[]
  operationIds: readonly string[]
  tool: ToolFacts
  units: UnitSystem
  editable: boolean
  onRefused: (message: string | undefined) => void
}): React.JSX.Element {
  const call = usePlanCommand()
  const [tools, setTools] = useState<readonly Suggestion[] | undefined>(undefined)
  const first = operationIds[0]
  if (!editable || first === undefined) return <span className={styles['tool']}>{tool.name}</span>
  const load = (open: boolean) => {
    if (!open) return
    void Promise.all(
      suggestedFor(operationIds).map((id) =>
        call('plan.tool.suggest', { planId, planOperationId: id }),
      ),
    ).then((replies) => {
      const [ranked = [], ...others] = replies.map((r) =>
        r.ok ? (r.value as { tools: Suggestion[] }).tools : [],
      )
      const id = (t: Suggestion) => t.toolLibraryItemId
      setTools(ranked.filter((t) => others.every((o) => o.some((x) => id(x) === id(t)))))
    })
  }
  const assign = async (id: string) => {
    const r = await call('plan.tool.assign', {
      planId,
      planOperationId: first,
      toolLibraryItemId: id,
      ...(operationIds.length > 1 ? { also: operationIds.slice(1) } : {}),
    })
    onRefused(r.ok ? undefined : m.refused(sentence(r.error.message)))
  }
  const separate = async () => {
    const r = await call('plan.setup.update', { planId, setupId, separate: shared })
    onRefused(r.ok ? undefined : m.refused(sentence(r.error.message)))
  }
  const choices: MenuEntry[] =
    tools === undefined
      ? [{ label: m.toolsLoading, disabledReason: m.toolsLoading, onSelect: () => {} }]
      : tools.length === 0
        ? [{ label: m.noTools, disabledReason: m.noTools, onSelect: () => {} }]
        : [
            {
              group: m.replaceTool,
              items: tools.map((t) => ({
                label: planMessages.inspector.suggestion(t.name, lengthSource(t.diameter, units)),
                icon: t.name === tool.name ? <Icon name="check" /> : undefined,
                onSelect: () => void assign(t.toolLibraryItemId),
              })),
            },
          ]
  const items: MenuEntry[] =
    shared.length === 0
      ? choices
      : [
          ...choices,
          'separator',
          { label: m.separate, icon: <Icon name="split" />, onSelect: () => void separate() },
        ]
  return (
    <Menu items={items} onOpenChange={load}>
      <button
        type="button"
        className={`${styles['tool']} ${styles['toolButton']}`}
        aria-label={m.replaceToolOf(
          tool.name,
          new Set(operationIds.map((id) => ownerPlanOperation(id) ?? id)).size,
        )}
      >
        {tool.name}
        <Icon name="chevron-down" />
      </button>
    </Menu>
  )
}

/**
 * The Z reference findings of the run that `first` starts. A pass's own tool run (DF1131): the core
 * names its operation and the pass's field (`passes.slope.zRef`), so neither run shows the other's.
 */
function zRunFindings(warnings: readonly PlanWarning[], first: string): PlanWarning[] {
  const owner = ownerPlanOperation(first)
  const field = owner === undefined ? 'zRef' : `passes.${first.slice(owner.length + 1)}.zRef`
  return warnings.filter((w) => w.planOperationId === (owner ?? first) && w.field === field)
}

/** DF69: the run's "Z from" with the menu of its eligible surfaces and its worst finding. */
function ZFrom({
  findings,
  ...props
}: Parameters<typeof ZRefButton>[0] & { findings: readonly PlanWarning[] }): React.JSX.Element {
  const store = usePlanStore()
  const worst = findings.reduce<PlanWarning | undefined>(
    (w, f) => ((SEVERITY_RANK[f.severity] ?? 0) > (SEVERITY_RANK[w?.severity ?? ''] ?? 0) ? f : w),
    undefined,
  )
  const id = props.run.planOperationId
  const icon =
    worst === undefined ? null : (
      <Tooltip content={sentence(withoutOperationName(worst.message, worst.planOperationId))}>
        <span className={styles['zFinding']} data-severity={worst.severity}>
          <Icon
            name={
              worst.severity === 'error'
                ? 'error'
                : worst.severity === 'warning'
                  ? 'warning'
                  : 'info'
            }
            label={sentence(withoutOperationName(worst.message, worst.planOperationId))}
          />
        </span>
      </Tooltip>
    )
  return (
    <span
      className={styles['zFrom']}
      onPointerEnter={() => store.getState().previewZRef(id)}
      onPointerLeave={() => {
        if (store.getState().zRefPreview === id) store.getState().previewZRef(undefined)
      }}
    >
      <span className={styles['zLabel']}>{m.zFrom}</span>
      <ZRefButton {...props} />
      {icon}
    </span>
  )
}

export function ToolChanges({
  plan,
  setup,
  units,
  toolpaths,
}: {
  plan: PlanDTO
  setup: SetupDTO
  units: UnitSystem
  toolpaths: Readonly<Record<string, ToolpathEntry>>
}): React.JSX.Element | null {
  const call = usePlanCommand()
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  // DF979: the program's runs, an own-tool pass's too; DF135: already-cut operations are in none
  const program = setupProgram(plan, setup.id)
  const runs = program?.runs ?? NO_RUNS
  const setups = program?.plan.setups ?? plan.setups
  const isCut = cutTest((program?.plan ?? plan).design.part)
  const carried = carriedTool(setups, index, isCut)
  const before = plan.setups[index - 1]
  const order = setup.operations.map((o) => o.id)
  const canMove =
    allows(plan, 'plan.operation.move') &&
    runs.length > 1 &&
    runs.some((r) => movesAsBlock(r, order))
  const [announcement, setAnnouncement] = useState('')
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const rows = useRef(new Map<number, HTMLLIElement>())
  const store = usePlanStore()
  const zRefs = usePlanState((s) => s.data?.zRefs)
  const warnings = usePlanState((s) => s.data?.warnings)
  const stickoutOf = useStickout(plan, units)
  const links = usePlanState((s) => s.data?.links.find((l) => l.setupId === setup.id)?.links)
  const canZ = allows(plan, 'plan.operation.update')
  const canAssign = allows(plan, 'plan.tool.assign')

  const totalsOf = useMemo(() => {
    const p = setupProgram(plan, setup.id)
    if (p === undefined) return []
    const machine = loadedPlanOf({ unitSystem: units }, plan)?.machine.mapOr<Machine | undefined>(
      undefined,
      (x) => x,
    )
    const apart = p.runs.some((r) => r.operations.some((o) => !o.section.whole))
    return p.runs.map((r) =>
      runTotals(r.operations, p.setup, toolpaths, apart ? undefined : links, machine),
    )
  }, [plan, setup.id, units, toolpaths, links])

  // the moved run, until the new order is on screen: then its row takes the focus and its place is
  // said (the runs beside it may have joined, or a pass's run come along)
  const moved = useRef<{ readonly id: string; readonly name: string } | null>(null)
  const runOrder = runs.map((r) => r.operations.map((o) => o.id).join('+')).join(' ')
  useEffect(() => {
    const m0 = moved.current
    if (m0 === null) return
    const at = runs.findIndex((r) => r.operations.some((o) => o.id === m0.id))
    moved.current = null
    if (at < 0) return
    setAnnouncement(planMessages.reorder.moved(m0.name, at + 1, runs.length))
    rows.current.get(at)?.focus()
    // only a new order places the moved run
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runOrder])

  /** Run `from` to run position `to` (after the move): one block move; false: refused. */
  const runTo = async (from: number, to: number) => {
    const run = runs[from]
    const toIndex = moveIndex(runs, from, to, order)
    if (run === undefined || toIndex === undefined) return false
    moved.current = { id: run.operations[0]!.id, name: toolFacts(plan, run.tool, units).name }
    const r = await call('plan.operation.move', {
      planId: plan.id,
      planOperationId: run.operations[0]!.id,
      count: run.operations.length,
      toIndex,
    })
    if (!r.ok) {
      moved.current = null
      setRefusal(m.refused(sentence(r.error.message)))
      return false
    }
    setRefusal(undefined)
    return true
  }
  const reorder = useReorder({
    count: runs.length,
    order: runOrder,
    onMove: runTo,
    refusal: (from, to) =>
      moveIndex(runs, from, to, order) === undefined ? m.staysWith : undefined,
    onRefused: setRefusal,
  })
  const { attachList } = reorder
  const rowRef = (i: number) => (el: HTMLLIElement | null) => {
    if (el) rows.current.set(i, el)
    else rows.current.delete(i)
  }
  const step = async (i: number, by: -1 | 1) => {
    // past a run that follows its operation: the next place that changes the order
    let to = i + by
    while (to >= 0 && to < runs.length && moveIndex(runs, i, to, order) === undefined) to += by
    if (to < 0 || to >= runs.length) return
    reorder.glide(i, to)
    if (!(await runTo(i, to))) reorder.shake(i)
  }
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.target !== e.currentTarget) return
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const by = e.key === 'ArrowUp' ? -1 : 1
    if (e.altKey) {
      if (movesAsBlock(runs[i]!, order)) void step(i, by)
    } else rows.current.get(i + by)?.focus()
  }

  const zRun = (id: string) =>
    zRefs?.find((r) => r.setupId === setup.id && r.planOperationId === id)
  if (runs.length === 0) return null
  const count = setupToolChanges(setups, index, isCut)
  const nameOf = (o: ProgramStep) => {
    const name = unitName(plan, { planOperationId: o.id })
    return o.section.whole
      ? name
      : m.part(
          name,
          o.section.passes.map((p) => planMessages.workbench.passTypes[p.type]),
        )
  }
  // the stored shared passes the run cuts (a roughing pass's ids name its operation's)
  const sharedOf = (run: ToolRun<ProgramStep>): string[] => {
    const ids = new Set(run.operations.flatMap((o) => o.section.passes.map((p) => p.id)))
    return setup.passes.filter((p) => separable(p) && ids.has(p.id)).map((p) => p.id)
  }
  const ownerNames = (run: ToolRun<ProgramStep>) =>
    ownerIds(run).flatMap((id) => {
      const op = allPlanOperations(plan).find((o) => o.id === id)
      return op === undefined ? [] : [planOperationName(plan, op)]
    })
  return (
    <InspectorGroup title={m.title} meta={m.count(count)} className={styles['section']}>
      <ol
        ref={attachList}
        className={`${styles['runs']} ${canMove ? styles['gripped'] : ''} ${reorder.listClass}`}
        aria-label={m.listLabel(setup.name)}
        {...reorder.listProps}
      >
        {runs.map((run, i) => {
          const tool = toolFacts(plan, run.tool, units)
          const totals = totalsOf[i]
          const seconds = totals?.seconds
          const names = run.operations.map(nameOf)
          const first = run.operations[0]!.id
          const movable = canMove && movesAsBlock(run, order)
          // a run cut again after another tool: its reference is set on its first one
          const again = runs.slice(0, i).some((r) => r.operations[0]!.id === first)
          const isCarried = i === 0 && carried !== undefined && before !== undefined
          const stickout = stickoutOf(run.tool)
          return (
            <li
              key={`${first}:${run.operations[0]!.section.passes[0]?.id ?? ''}`}
              {...reorder.itemProps(i)}
              ref={rowRef(i)}
              className={styles['run']}
              tabIndex={canMove ? 0 : undefined}
              aria-keyshortcuts={movable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
              onKeyDown={canMove ? (e) => onKey(e, i) : undefined}
              onFocus={() => store.getState().previewZRef(first)}
              onBlur={(e) => {
                // focus left for nothing (a press in the viewport, to drag the spot): keep it
                if (e.relatedTarget === null) return
                if (e.currentTarget.contains(e.relatedTarget as Node)) return
                if (store.getState().zRefPreview === first) store.getState().previewZRef(undefined)
              }}
            >
              {movable ? (
                <DragGrip
                  title={planMessages.reorder.grip}
                  className={styles['grip']}
                  {...reorder.gripProps(i)}
                />
              ) : null}
              <span className={styles['number']}>{i + 1}</span>
              <span className={styles['icon']} aria-hidden="true">
                {tool.type !== undefined ? <Icon name={TOOL_TYPE_ICON[tool.type]} /> : null}
              </span>
              <span className={styles['body']}>
                <span className={styles['toolLine']}>
                  <RunToolMenu
                    planId={plan.id}
                    setupId={setup.id}
                    shared={canAssign ? sharedOf(run) : []}
                    operationIds={runToolIds(run)}
                    tool={tool}
                    units={units}
                    editable={canAssign && run.tool !== undefined}
                    onRefused={setRefusal}
                  />
                  {tool.meta !== '' ? <span className={styles['meta']}>{tool.meta}</span> : null}
                </span>
                <span className={styles['ops']}>{names.join(', ')}</span>
                {stickout === undefined ? null : (
                  <LabelInfo
                    as="span"
                    className={styles['stickout']}
                    label={planMessages.about(stickoutMessages.label)}
                    info={stickout.info}
                  >
                    {stickoutMessages.text(
                      stickoutValue(stickout.planned.stickout, units),
                      stickout.exact,
                    )}
                  </LabelInfo>
                )}
                {zRun(first) === undefined ? null : (
                  // DF1131: a run that a pass's own tool starts has its own choice too
                  <ZFrom
                    planId={plan.id}
                    run={zRun(first)!}
                    tool={tool.name}
                    units={units}
                    editable={canZ && !again}
                    storedSurface={run.operations[0]!.zRef?.surface}
                    stored={run.operations[0]!.zRef !== undefined}
                    findings={zRunFindings(warnings ?? [], first)}
                    onRefused={setRefusal}
                  />
                )}
                {canMove && !movable ? (
                  <LabelInfo
                    as="span"
                    className={styles['carried']}
                    label={planMessages.about(m.movesWith(ownerNames(run)))}
                    info={planTip('toolRuns', m.movesWithHint)}
                  >
                    {m.movesWith(ownerNames(run))}
                  </LabelInfo>
                ) : null}
                {isCarried ? (
                  // RL10: the label, its sentence behind the (i)
                  <LabelInfo
                    as="span"
                    className={styles['carried']}
                    label={planMessages.about(m.carried(before.name))}
                    info={planTip('toolRuns', m.carriedHint)}
                  >
                    {m.carried(before.name)}
                  </LabelInfo>
                ) : null}
                {totals === undefined ? null : (
                  <ClassBreakdown classes={totals.classes} units={units} layout="inline" />
                )}
              </span>
              <Tooltip content={seconds === undefined ? m.noTimeHint : m.timeTitle}>
                <span
                  className={styles['time']}
                  data-unknown={seconds === undefined ? '' : undefined}
                >
                  {seconds === undefined ? (
                    <>
                      <span aria-hidden="true">–</span>
                      <span className={styles['srOnly']}>{m.noTimeHint}</span>
                    </>
                  ) : (
                    m.time(seconds)
                  )}
                </span>
              </Tooltip>
            </li>
          )
        })}
      </ol>
      <ReorderStatus refusal={refusal} announcement={announcement} />
    </InspectorGroup>
  )
}
