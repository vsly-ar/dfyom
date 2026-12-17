// The Plan dock (v0.7 PW5, proposal § The dock in Plan): Run's `ViewportDock` with Plan's tab
// registry (`PLAN_DOCK_TABS`: Passes, Feeds, Presets) and its own layouts (`dockLayouts['plan.*']`),
// shown while a plan operation is selected. Passes: the operation's pass list and the shown pass's
// params (PassesTab.tsx); Feeds: today's feeds-and-speeds card of the operation's cutting pass
// (FeedsGroup.tsx), a decorative pass's own when it is the shown pass (DecorFeeds.tsx, PW14b); Presets: the shown pass's ranked presets, the applied one and Save as preset
// (PresetsTab.tsx, PW12). A finding about one of these fields (the inspector's Checks, the plan's list)
// shows its tab (the dock's `reveal`, a user's action), selects its pass and focuses the field.
// Doc: docs/plans/proposal-plan-workbench.md#the-dock-in-plan, #implementation-pw5,
// docs/modes/run-layout.md#311-implementation-notes
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import { isDecorType } from '../../../../../core/plan/passes/model'
import { flatOperation, operationPasses } from '../../../../../core/plan/passes/persisted'
import type { PlanDTO, PlanOperationDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { planTip } from '../../../messages/plan-help'
import { useCancelGesture } from '../../../shell/hooks'
import { ViewportDock, type DockTab } from '../../../shell/ViewportDock'
import { ErrorMessage, InspectorGroup, LabelInfo, useFieldLabelWidth } from '../../../ui'
import { laserPlanOperationId } from '../../../../../core/plan/passes/laser'
import { skinPlanOperationId } from '../../../../../core/plan/passes/skin'
import { engagementFeedApplies } from '../../../../../core/toolpath/engagement-feed'
import { FeedsGroup } from '../FeedsGroup'
import { revealPlanField, severityOf } from '../field-slot'
import {
  editable,
  feedFields,
  laserDrawn,
  machineFeedsLevel,
  type PlanOperationView,
} from '../model'
import { machineValues } from '../snapshot-values'
import type { AdaptiveInput } from '../../../explain'
import { FeedsLevel } from '../FeedsLevel'
import { FEED_FIELDS, passField } from '../operation-fields'
import { usePlanData, usePlanState, usePlanStore } from '../plan-store'
import { useOperationUpdate } from '../useOperationUpdate'
import { DecorFeeds } from './DecorFeeds'
import { FinishFeeds } from './FinishFeeds'
import { PassesTab } from './PassesTab'
import { PresetsTab } from './PresetsTab'
import {
  addablePassTypes,
  dockSlotOfField,
  dockTabOfField,
  passOfField,
  passRows,
  PLAN_DOCK_TABS,
  shownPass,
  type PlanDockTab,
} from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench
const t = planMessages.inspector
/** Passes that do not carry the operation's cutting feeds (PW11: the level's pass time). */
const NOT_CUTTING = new Set(['walls', 'floor', 'rough', 'skin', 'laserLine', 'laserFill'])

export function PlanDock({
  plan,
  op,
  view,
  units,
  findings,
  insetRight = 0,
  toolDiameter,
}: {
  plan: PlanDTO
  op: PlanOperationDTO
  view: PlanOperationView | undefined
  units: UnitSystem
  findings: readonly PlanWarning[]
  /** Px covered by the narrow-window inspector overlay: the dock ends beside it. */
  insetRight?: number
  /** AC6: the operation's tool Ø (mm), for an adaptive pass's optimal load line. */
  toolDiameter?: number | undefined
}): React.JSX.Element {
  const store = usePlanStore()
  const cancelGesture = useCancelGesture()
  const kind = view?.kind
  const { failed, update, passes } = useOperationUpdate(plan, op, kind)
  const readOnly = !editable(plan)
  const flat = flatOperation(plan, op)
  const rows = passRows(plan, op)
  const chosen = usePlanState((s) => s.passChoice[op.id])
  const shown = shownPass(rows, chosen)
  // PW14b: a decorative pass shown: the Feeds tab shows its own feeds
  // (a skin pass with a tool or feeds of its own likewise; else it cuts with the profile's)
  const ownType =
    shown !== undefined && (isDecorType(shown.type) || shown.type === 'skin')
      ? shown.type
      : undefined
  const ownPass =
    ownType === undefined ? undefined : operationPasses(plan, op).find((p) => p.id === shown?.id)
  const decorPass =
    ownType === 'skin' && ownPass?.tool === undefined && ownPass?.feeds === undefined
      ? undefined
      : ownPass
  const hasTool = view?.tool != null
  // PW11: the operation's toolpath, for the cutting pass's time at each feeds level
  const entries = usePlanData(plan.id)?.toolpaths
  const toolpathEntry = entries?.[op.id]
  // a laser mark, or a line or area the laser draws instead of the cut, has no tool
  const drawn = laserDrawn(plan, op)
  const toolpath = toolpathEntry?.toolpath
  // a skin pass's numbers are its own operation's (docs/modes/onion-skin.md#plan)
  const passEntry =
    shown?.type === 'skin'
      ? entries?.[skinPlanOperationId(op.tileOf ?? op.id)]
      : // LZ6: a fill beside the cut is an operation of its own too
        shown?.type === 'laserFill' && !drawn
        ? entries?.[laserPlanOperationId(op.id, 'laserFill')]
        : toolpathEntry
  const toolpathOutdated =
    toolpathEntry !== undefined && (toolpathEntry.stale || toolpathEntry.pendingApply === true)

  // a finding's field in the dock (the inspector forwards what it does not hold): its tab shows
  // (a user-initiated reveal), its pass is chosen, then the field is focused once it is there
  const fieldRequest = usePlanState((s) => s.fieldRequest)
  const [reveal, setReveal] = useState<{ tab: PlanDockTab; seq: number } | undefined>(undefined)
  const roots = useRef<Partial<Record<PlanDockTab, HTMLDivElement | null>>>({})
  const requestTab =
    fieldRequest?.planOperationId === op.id && kind !== undefined
      ? dockTabOfField(fieldRequest.field, FEED_FIELDS)
      : undefined
  // the tab once per request (state adjusted while rendering, not in an effect)
  // (DF880: once its tab is known: the operation's view may arrive a render after the request)
  const [seen, setSeen] = useState<typeof fieldRequest>(undefined)
  if (seen !== fieldRequest && requestTab !== undefined) {
    setSeen(fieldRequest)
    const tab = requestTab
    setReveal((r) => ({ tab, seq: (r?.seq ?? 0) + 1 }))
  }
  // its pass chosen (the plan store lives outside React state); DF880: an own-tool pass's
  // feeds too (`passes.<type>.feedRate` on the Feeds tab)
  useEffect(() => {
    if (requestTab === undefined || kind === undefined || fieldRequest === undefined) return
    const pass = passOfField(rows, kind, fieldRequest.field)
    if (pass !== undefined) store.getState().choosePass(op.id, pass)
    // once per request (rows are recomputed each render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldRequest, requestTab, op.id, kind, store])
  useEffect(() => {
    if (reveal === undefined || fieldRequest?.planOperationId !== op.id) return
    // DF880: an own-tool pass's field by its slot in the pass's groups, once its pass shows (the
    // cutting pass's own field of that name is not it)
    const pass =
      kind !== undefined && passField(fieldRequest.field) !== undefined
        ? passOfField(rows, kind, fieldRequest.field)
        : undefined
    if (pass !== undefined && shown?.id !== pass) return
    const field = dockSlotOfField(fieldRequest.field, FEED_FIELDS)
    let tries = 0
    let frame = 0
    const attempt = () => {
      if (revealPlanField(roots.current[reveal.tab] ?? null, field)) {
        store.getState().fieldShown()
        return
      }
      if (++tries < 10) frame = requestAnimationFrame(attempt)
    }
    attempt()
    return () => cancelAnimationFrame(frame)
    // the field once its tab was revealed (and after each render until it is there)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, view, shown?.id])

  const onRoot = useCallback((id: PlanDockTab, el: HTMLDivElement | null) => {
    roots.current[id] = el
  }, [])
  const failure = failed ? <ErrorMessage error={failed} title={t.commandFailed} /> : null
  const tab = (id: PlanDockTab, body: React.ReactNode) => (
    <DockTabRoot id={id} onRoot={onRoot}>
      {failure}
      {body}
    </DockTabRoot>
  )
  const noTool = (
    <LabelInfo
      className={styles['muted']}
      label={planMessages.about(w.noTool)}
      info={planTip('preset', w.noToolHint)}
    >
      {w.noTool}
    </LabelInfo>
  )
  const content: Record<PlanDockTab, React.ReactNode> = {
    passes: tab(
      'passes',
      <PassesTab
        plan={plan}
        op={flat}
        view={view}
        rows={rows}
        shown={shown}
        addable={addablePassTypes(plan, op, machineValues(plan)?.laser !== undefined)}
        units={units}
        readOnly={readOnly}
        findings={findings}
        onChoose={(id) => store.getState().choosePass(op.id, id)}
        onPasses={passes}
        onUpdate={update}
        onCancelGesture={cancelGesture}
        toolpath={passEntry?.toolpath}
        toolpathOutdated={passEntry?.stale === true || passEntry?.pendingApply === true}
      />,
    ),
    feeds: tab(
      'feeds',
      decorPass !== undefined && ownType !== undefined ? (
        <DecorFeeds
          plan={plan}
          op={flat}
          view={view}
          pass={decorPass}
          type={ownType}
          units={units}
          readOnly={readOnly}
          findings={findings}
          onPasses={passes}
          onCancelGesture={cancelGesture}
        />
      ) : (
        <>
          <FeedsGroup
            plan={plan}
            op={flat}
            view={view}
            fields={kind === undefined ? [] : feedFields(kind)}
            hasTool={hasTool}
            units={units}
            readOnly={readOnly}
            findings={findings}
            onUpdate={update}
            onCancelGesture={cancelGesture}
            level={
              hasTool && view !== undefined ? (
                <FeedsLevel
                  view={view}
                  ownLevel={flat.level}
                  machineLevel={machineFeedsLevel(plan)}
                  toolpath={toolpath}
                  outdated={toolpathOutdated}
                  passType={rows.find((r) => r.enabled && !NOT_CUTTING.has(r.type))?.type}
                  units={units}
                  readOnly={readOnly}
                  onLevel={(level) => update({ level })}
                  onLoad={(load) => update({ load })}
                  adaptive={adaptiveInput(view, toolDiameter)}
                  byEngagement={byEngagement(plan, view)}
                />
              ) : undefined
            }
          />
          {/* PW6: each finishing pass's own feeds */}
          {hasTool && view !== undefined ? (
            <FinishFeeds
              plan={plan}
              planOp={op}
              op={flat}
              view={view}
              units={units}
              readOnly={readOnly}
              onPasses={passes}
              onCancelGesture={cancelGesture}
            />
          ) : null}
        </>
      ),
    ),
    presets: tab(
      'presets',
      hasTool ? (
        <PresetsTab
          plan={plan}
          op={op}
          flat={flat}
          view={view}
          shown={shown}
          units={units}
          readOnly={readOnly}
          findings={findings}
          onUpdate={update}
          onPasses={passes}
        />
      ) : (
        <InspectorGroup title={w.presets}>{noTool}</InspectorGroup>
      ),
    ),
  }
  // a tab with a finding about one of its fields shows its severity (S5's tab dots)
  const severity = (id: PlanDockTab) =>
    severityOf(
      findings.filter((f) => f.field !== undefined && dockTabOfField(f.field, FEED_FIELDS) === id),
    )
  // no tool: no feeds, no cutting presets
  const specs = PLAN_DOCK_TABS.filter((spec) => !drawn || spec.id === 'passes')
  const tabs: DockTab[] = specs.map((spec) => ({
    ...spec,
    label: w.tabs[spec.id],
    severity: severity(spec.id),
    content: content[spec.id],
  }))
  // DF880: a finding's subject mounts this dock and asks for its field's tab in one render
  return (
    <ViewportDock mode="plan" tabs={tabs} reveal={reveal} revealOnMount insetRight={insetRight} />
  )
}

/** A dock tab's scroll root; its fields' label column fits their labels (PW11). */
function DockTabRoot({
  id,
  onRoot,
  children,
}: {
  id: PlanDockTab
  onRoot: (id: PlanDockTab, el: HTMLDivElement | null) => void
  children: React.ReactNode
}): React.JSX.Element {
  const fit = useFieldLabelWidth()
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      onRoot(id, el)
      fit(el)
    },
    [id, onRoot, fit],
  )
  return (
    <div ref={ref} className={styles['dockTab']} data-plan-tab={id}>
      {children}
    </div>
  )
}

/** AC6: an adaptive clearing pass's optimal load inputs (Ø, a_e, chip load); else undefined. */
/** DF165: whether the cutting pass feeds by its measured engagement. */
function byEngagement(plan: PlanDTO, view: PlanOperationView): boolean {
  const tool = plan.snapshots.find((x) => x.id === view.tool?.snapshotId)?.values as
    { type?: string } | undefined
  const feed = view.feeds.feedRate
  return engagementFeedApplies({
    kind: view.kind,
    clearing: view.strategy['clearing'] === 'adaptive' ? 'adaptive' : 'offset',
    toolType: tool?.type,
    feedSource: feed?.source,
    locked: feed?.locked === true,
  })
}

function adaptiveInput(
  view: PlanOperationView,
  diameter: number | undefined,
): AdaptiveInput | undefined {
  const ae = view.feeds.stepover?.value
  if (view.strategy['clearing'] !== 'adaptive' || diameter === undefined || !(diameter > 0))
    return undefined
  if (ae === undefined || !(ae > 0)) return undefined
  return { diameter, ae, ...(view.chipLoad != null ? { chipLoad: view.chipLoad } : {}) }
}
