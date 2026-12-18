// The operation editor (DF893 PR8, user TG #1055/#1057; was the Plan dock of v0.7 PW5): the pass
// level of a selected plan operation, one column in the Plan inspector under its Tool group, so the
// canvas (Drawing, Simulation, 3D, Split) keeps the viewport's full height. In order: Passes (the
// operation's pass list with Add pass, PassesTab.tsx), the shown pass's params, its Stats (closed),
// Feeds and speeds of the operation's cutting pass (FeedsGroup.tsx; a decorative or skin pass's own
// when it is the shown pass, DecorFeeds.tsx) with each finishing pass's own (FinishFeeds.tsx), then
// Presets, closed (PresetsTab.tsx, PW12). A finding about one of these fields (the inspector's
// Checks, the plan's list) chooses its pass and focuses the field (its closed group opens).
// Doc: docs/plans/proposal-plan-ui-revamp.md#layout-pr8, docs/plans/proposal-plan-workbench.md#the-dock-in-plan
import { useEffect, type RefObject } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import { isDecorType } from '../../../../../core/plan/passes/model'
import { flatOperation, operationPasses } from '../../../../../core/plan/passes/persisted'
import type { PlanDTO, PlanOperationDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { planTip } from '../../../messages/plan-help'
import { useCancelGesture } from '../../../shell/hooks'
import { ErrorMessage, InspectorGroup, LabelInfo } from '../../../ui'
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
  shownPass,
} from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench
const t = planMessages.inspector
/** Passes that do not carry the operation's cutting feeds (PW11: the level's pass time). */
const NOT_CUTTING = new Set(['walls', 'floor', 'rough', 'skin', 'laserLine', 'laserFill'])

export function OperationEditor({
  plan,
  op,
  view,
  units,
  findings,
  toolDiameter,
  root,
}: {
  plan: PlanDTO
  op: PlanOperationDTO
  view: PlanOperationView | undefined
  units: UnitSystem
  findings: readonly PlanWarning[]
  /** The inspector's root: a field to reveal is looked for in it. */
  root: RefObject<HTMLElement | null>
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

  // a finding's field here (the inspector forwards the pass level's): its pass is chosen, then the
  // field is focused once it is there (its closed group opens)
  const fieldRequest = usePlanState((s) => s.fieldRequest)
  const requested =
    fieldRequest?.planOperationId === op.id &&
    kind !== undefined &&
    dockTabOfField(fieldRequest.field, FEED_FIELDS) !== undefined
      ? fieldRequest.field
      : undefined
  // its pass chosen (the plan store lives outside React state); DF880: an own-tool pass's
  // feeds too (`passes.<type>.feedRate`)
  useEffect(() => {
    if (requested === undefined || kind === undefined) return
    const pass = passOfField(rows, kind, requested)
    if (pass !== undefined) store.getState().choosePass(op.id, pass)
    // once per request (rows are recomputed each render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldRequest, requested, op.id, kind, store])
  useEffect(() => {
    if (requested === undefined) return
    // DF880: an own-tool pass's field by its slot in the pass's groups, once its pass shows (the
    // cutting pass's own field of that name is not it)
    const pass =
      kind !== undefined && passField(requested) !== undefined
        ? passOfField(rows, kind, requested)
        : undefined
    if (pass !== undefined && shown?.id !== pass) return
    const field = dockSlotOfField(requested, FEED_FIELDS)
    let tries = 0
    let frame = 0
    const attempt = () => {
      if (revealPlanField(root.current, field)) {
        store.getState().fieldShown()
        return
      }
      if (++tries < 10) frame = requestAnimationFrame(attempt)
    }
    attempt()
    return () => cancelAnimationFrame(frame)
    // the field once its pass shows (and after each render until it is there)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldRequest, view, shown?.id])

  const failure = failed ? <ErrorMessage error={failed} title={t.commandFailed} /> : null
  const noTool = (
    <LabelInfo
      className={styles['muted']}
      label={planMessages.about(w.noTool)}
      info={planTip('preset', w.noToolHint)}
    >
      {w.noTool}
    </LabelInfo>
  )
  // a group with a finding about one of its fields shows its severity (as the dock's tab dots did)
  const severity = (id: 'passes' | 'feeds' | 'presets') =>
    severityOf(
      findings.filter((f) => f.field !== undefined && dockTabOfField(f.field, FEED_FIELDS) === id),
    )
  return (
    <>
      {failure}
      <PassesTab
        stacked
        severity={severity('passes')}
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
      />
      {/* no tool (a laser mark, a drawn line or area): no feeds, no cutting presets */}
      {drawn ? null : decorPass !== undefined && ownType !== undefined ? (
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
            severity={severity('feeds')}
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
      )}
      {drawn ? null : hasTool ? (
        <PresetsTab
          collapsible
          severity={severity('presets')}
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
      )}
    </>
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
