// "Tool changes" of the setup inspector (hardening DF66): the setup's tool runs in machining order
// (tool with Ø and type, its plan operations, the estimated time less its lowered links' savings,
// DF64 L3, plus its raised runs, and its time and length by move class, DF225 U2) and the count
// of tool changes,
// the one at the setup start included unless the tool stays in the spindle from the setup before
// (DF65). In editable plans a run reorders as a block like the plan lists (`ui/Reorder`: grip
// drag, Alt+↑/↓ on the focused row, ↑/↓ between rows), one `plan.operation.move { count }` each;
// a refused move shakes the row back and says why under the list. DF69: each run's "Z from" (its
// Z reference surface and level; a default in the secondary colour, a choice in the primary) opens
// a menu of the eligible surfaces with "Default" on top (`plan.operation.update { zRef }` on the
// run's first operation); a `plan.zRef` finding of the run shows its icon beside it. Hovering
// "Z from" or focusing a row shows that run's reference in the viewport (`previewZRef`).
// DF130: each run's minimum stickout under its operations ("Needs ≥ 25.5 mm stickout"); DF132 H3:
// the clamp under the collet nut that decides it, or "Clamps not yet checked" while a toolpath is
// not current (docs/modes/tool-holder.md#minimum-stickout-gains-the-clamp-term).
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/plan-v0.4.md#tool-changes-per-setup-hardening-df66,
// docs/modes/z-reference.md#ui
import { useRef, useState, type KeyboardEvent } from 'react'
import type { ToolType } from '../../../../core/library/tool.dto'
import type { PlanDTO, PlanOperationDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import {
  carriedTool,
  runClassStats,
  runLinkSavings,
  runRaisedSeconds,
  runStickoutNeeded,
  setupToolChanges,
  shownStickout,
  toolRuns,
} from '../../../../core/plan/tool-runs'
import { unmilledTest } from '../../../../core/plan/passes/laser'
import type { ClassStats } from '../../../../core/toolpath/model'
import { addClassStats, NO_CLASS_STATS } from '../../../../core/toolpath/stats'
import type { UnitSystem } from '../../../../core/project/document'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { TOOL_TYPE_ICON } from '../../library/toolTypeIcon'
import type { PlanWarning } from '../../../../core/plan/checks'
import { withoutOperationName } from '../../../../core/plan/labels'
import { lengthSource } from '../../messages/dfm'
import { libraryMessages } from '../../messages/library'
import { areaText, planMessages, sentence } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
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
  laserOperationIds,
  planOperationName,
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
import { ZRefPickDialog } from './ZRefPickDialog'

const m = planMessages.toolChanges

interface ToolFacts {
  readonly name: string
  readonly meta: string
  readonly type: ToolType | undefined
}

/** The tool copy's name, "Ø 6 mm · Flat end mill" and type, from the plan's snapshot. */
function toolFacts(plan: PlanDTO, snapshotId: string | undefined, units: UnitSystem): ToolFacts {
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
 * add (DF225 U2), per class with `runClassStats`, as `plan_get`'s tool runs.
 */
export function runTotals(
  ops: readonly PlanOperationDTO[],
  setup: SetupDTO,
  toolpaths: Readonly<Record<string, ToolpathEntry>>,
  links: SetupLinksView['links'] | undefined,
): RunTotals | undefined {
  let sum = 0
  const stats: ClassStats[] = []
  for (const op of ops) {
    const e = toolpaths[op.id]
    if (e === undefined || e.toolpath === null || toolpathState(e, undefined) !== 'ready')
      return undefined
    sum += e.toolpath.stats.estimatedSeconds
    stats.push(e.toolpath.stats.byClass)
  }
  const indices = ops.map((o) => setup.operations.findIndex((x) => x.id === o.id))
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
    seconds:
      Math.max(0, sum - runLinkSavings(lowered, indices)) + runRaisedSeconds(raised, indices),
    classes: runClassStats(stats, rows, indices),
  }
}

/**
 * The setup's totals (DF225 U2): the sum of its tool runs' (links never cross a tool change) and of
 * its laser work, or undefined while one is unknown.
 */
export function setupTotals(
  plan: PlanDTO,
  setup: SetupDTO,
  toolpaths: Readonly<Record<string, ToolpathEntry>>,
  links: SetupLinksView['links'] | undefined,
): RunTotals | undefined {
  let seconds = 0
  let classes = NO_CLASS_STATS
  for (const r of toolRuns(setup.operations, unmilledTest(plan))) {
    const t = runTotals(r.operations, setup, toolpaths, links)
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

const NO_LINKS: readonly LoweredLinkView[] = []
const NO_RAISED: readonly RaisedRunView[] = []

/** "25.5 mm" or '1.01"' as `lengthSource` writes lengths (already rounded up, DF130). */
const stickoutText = (v: number, inch: boolean): string => (inch ? `${v}"` : `${v} mm`)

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
  const value = z === null ? m.zNone : zValue(z, units)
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
  return editable && (run.candidates.length > 0 || chosen || pickable.length > 0) ? (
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
 * QoL DF369: the run's tool name as a menu of the library tools that suit its first operation
 * (`plan.tool.suggest`, read when the menu opens); a choice assigns it to every operation of the
 * run in one `plan.tool.assign { also }` (one undo step). Text when the plan cannot change.
 */
function RunToolMenu({
  planId,
  operationIds,
  tool,
  units,
  editable,
  onRefused,
}: {
  planId: string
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
    void call('plan.tool.suggest', { planId, planOperationId: first }).then((r) =>
      setTools(r.ok ? (r.value as { tools: Suggestion[] }).tools : []),
    )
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
  const items: MenuEntry[] =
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
  return (
    <Menu items={items} onOpenChange={load}>
      <button
        type="button"
        className={`${styles['tool']} ${styles['toolButton']}`}
        aria-label={m.replaceToolOf(tool.name, operationIds.length)}
      >
        {tool.name}
        <Icon name="chevron-down" />
      </button>
    </Menu>
  )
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
  // DF135: already-cut operations are in no tool run (not in the program)
  const isCut = unmilledTest(plan)
  const runs = toolRuns(setup.operations, isCut)
  const carried = carriedTool(plan.setups, index, isCut)
  const before = plan.setups[index - 1]
  const canMove = allows(plan, 'plan.operation.move') && runs.length > 1
  const [announcement, setAnnouncement] = useState('')
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const rows = useRef(new Map<number, HTMLLIElement>())
  const store = usePlanStore()
  const zRefs = usePlanState((s) => s.data?.zRefs)
  const warnings = usePlanState((s) => s.data?.warnings)
  const opRows = usePlanState((s) => s.data?.operations)
  const links = usePlanState((s) => s.data?.links.find((l) => l.setupId === setup.id)?.links)
  const canZ = allows(plan, 'plan.operation.update')
  const canAssign = allows(plan, 'plan.tool.assign')

  /** Run `from` to run position `to` (after the move): one block move; false: refused. */
  const runTo = async (from: number, to: number) => {
    const run = runs[from]
    if (run === undefined || to === from || to < 0 || to >= runs.length) return false
    const others = runs.filter((_, i) => i !== from)
    const toIndex = others.slice(0, to).reduce((n, r) => n + r.operations.length, 0)
    const r = await call('plan.operation.move', {
      planId: plan.id,
      planOperationId: run.operations[0]!.id,
      count: run.operations.length,
      toIndex,
    })
    if (!r.ok) {
      setRefusal(m.refused(sentence(r.error.message)))
      return false
    }
    setRefusal(undefined)
    const name = toolFacts(plan, run.tool, units).name
    setAnnouncement(planMessages.reorder.moved(name, to + 1, runs.length))
    rows.current.get(to)?.focus()
    return true
  }
  const reorder = useReorder({
    count: runs.length,
    order: runs.map((r) => r.operations.map((o) => o.id).join('+')).join(' '),
    onMove: runTo,
  })
  const { attachList } = reorder
  const rowRef = (i: number) => (el: HTMLLIElement | null) => {
    if (el) rows.current.set(i, el)
    else rows.current.delete(i)
  }
  const step = async (i: number, by: -1 | 1) => {
    const to = i + by
    if (to < 0 || to >= runs.length) return
    reorder.glide(i, to)
    if (!(await runTo(i, to))) reorder.shake(i)
  }
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.target !== e.currentTarget) return
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const by = e.key === 'ArrowUp' ? -1 : 1
    if (e.altKey) void step(i, by)
    else rows.current.get(i + by)?.focus()
  }

  const zRun = (id: string) =>
    zRefs?.find((r) => r.setupId === setup.id && r.planOperationId === id)
  if (runs.length === 0) return null
  const count = setupToolChanges(plan.setups, index, isCut)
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
          const totals = runTotals(run.operations, setup, toolpaths, links)
          const seconds = totals?.seconds
          const names = run.operations.map((o) => planOperationName(plan, o))
          const isCarried = i === 0 && carried !== undefined && before !== undefined
          // DF130: the run's minimum stickout, rounded up as the program writes it
          const rowsOf = run.operations.map((o) => opRows?.find((r) => r.id === o.id))
          const needed =
            run.tool === undefined
              ? undefined
              : runStickoutNeeded(rowsOf.map((r) => r?.stickoutNeeded))
          // DF132 H3: what decides it (the first operation with the run's number)
          const reason = rowsOf.find(
            (r) => needed !== undefined && r?.stickoutNeeded === needed,
          )?.stickoutReason
          const pending = rowsOf.some((r) => r?.stickoutReason?.clamps === 'pending')
          const shown = (mm: number) =>
            stickoutText(shownStickout(mm, units === 'inch'), units === 'inch')
          const clamp =
            reason?.kind === 'workholding'
              ? { part: reason.part ?? 'nut', item: reason.itemName ?? '' }
              : undefined
          return (
            <li
              key={run.operations.map((o) => o.id).join('+')}
              {...reorder.itemProps(i)}
              ref={rowRef(i)}
              className={styles['run']}
              tabIndex={canMove ? 0 : undefined}
              aria-keyshortcuts={canMove ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
              onKeyDown={canMove ? (e) => onKey(e, i) : undefined}
              onFocus={() => store.getState().previewZRef(run.operations[0]!.id)}
              onBlur={(e) => {
                // focus left for nothing (a press in the viewport, to drag the spot): keep it
                if (e.relatedTarget === null) return
                if (e.currentTarget.contains(e.relatedTarget as Node)) return
                if (store.getState().zRefPreview === run.operations[0]!.id)
                  store.getState().previewZRef(undefined)
              }}
            >
              {canMove ? (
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
                    operationIds={run.operations.map((o) => o.id)}
                    tool={tool}
                    units={units}
                    editable={canAssign && run.tool !== undefined}
                    onRefused={setRefusal}
                  />
                  {tool.meta !== '' ? <span className={styles['meta']}>{tool.meta}</span> : null}
                </span>
                <span className={styles['ops']}>{names.join(', ')}</span>
                {needed === undefined ? null : (
                  <Tooltip
                    content={
                      clamp !== undefined
                        ? m.stickoutClampTip(clamp.part, clamp.item)
                        : pending
                          ? m.stickoutPendingTip
                          : m.stickoutTip
                    }
                  >
                    <span className={styles['stickout']}>
                      {clamp !== undefined
                        ? m.stickoutClamp(shown(needed), clamp.part, clamp.item)
                        : pending
                          ? m.stickoutPending(shown(needed))
                          : m.stickout(shown(needed))}
                    </span>
                  </Tooltip>
                )}
                {zRun(run.operations[0]!.id) === undefined ? null : (
                  <ZFrom
                    planId={plan.id}
                    run={zRun(run.operations[0]!.id)!}
                    tool={tool.name}
                    units={units}
                    editable={canZ}
                    storedSurface={run.operations[0]!.zRef?.surface}
                    findings={(warnings ?? []).filter(
                      (w) => w.code === 'plan.zRef' && w.planOperationId === run.operations[0]!.id,
                    )}
                    onRefused={setRefusal}
                  />
                )}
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
