// The operation editor (DF893 PR8, user TG #1055/#1057; was the Plan dock of v0.7 PW5): the pass
// level of a selected plan operation, one column in the Plan inspector under its Tool group, so the
// canvas (Drawing, Simulation, 3D, Split) keeps the viewport's full height. In order: Passes (the
// operation's pass list with Add pass, PassesTab.tsx), the shown pass's params, its Stats (closed),
// Feeds and speeds of the operation's cutting pass (FeedsGroup.tsx; a roughing, decorative or skin
// pass's own when it is the shown pass, DecorFeeds.tsx) with each finishing pass's own (FinishFeeds.tsx), then
// Presets, closed (PresetsTab.tsx, PW12). A finding about one of these fields (the inspector's
// Checks, the plan's list) chooses its pass and focuses the field (its closed group opens).
// Doc: docs/plans/proposal-plan-ui-revamp.md#layout-pr8, docs/plans/proposal-plan-workbench.md#the-dock-in-plan
import { useEffect, type RefObject } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import { isDecorType } from '../../../../../core/plan/passes/model'
import { flatOperation, operationPasses } from '../../../../../core/plan/passes/persisted'
import type { PlanDTO, PlanOperationDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { passRefusal, planMessages } from '../../../messages/plan'
import { planTip } from '../../../messages/plan-help'
import { useCancelGesture } from '../../../shell/hooks'
import { ErrorMessage, InspectorGroup, LabelInfo } from '../../../ui'
import { hasOwnTool } from '../../../../../core/plan/passes/fields'
import { laserPlanOperationId } from '../../../../../core/plan/passes/laser'
import { passPlanOperationId } from '../../../../../core/plan/passes/roughing'
import { cutPassIds } from '../cut-pass-menu'
import { FeedsGroup } from '../FeedsGroup'
import { revealPlanField, severityOf } from '../field-slot'
import {
  editable,
  feedFields,
  laserDrawn,
  machineFeedsLevel,
  type PlanOperationView,
  machinedIn,
} from '../model'
import { machineValues } from '../snapshot-values'
import { FeedsLevel } from '../FeedsLevel'
import { FEED_FIELDS, passField } from '../operation-fields'
import { usePlanData, usePlanState, usePlanStore } from '../plan-store'
import { useOperationUpdate } from '../useOperationUpdate'
import { DecorFeeds } from './DecorFeeds'
import { FinishFeeds } from './FinishFeeds'
import { adaptiveInput, byEngagement } from './level-inputs'
import { OptimizeRow } from './OptimizeRow'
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
  // (a skin pass with a tool or feeds of its own likewise; else it cuts with the profile's);
  // DF959: a roughing pass its own too
  const ownType =
    shown !== undefined &&
    (isDecorType(shown.type) || shown.type === 'skin' || shown.type === 'rough')
      ? shown.type
      : undefined
  const ownPass =
    ownType === undefined ? undefined : operationPasses(plan, op).find((p) => p.id === shown?.id)
  const decorPass =
    ownType === 'skin' && ownPass?.tool === undefined && ownPass?.feeds === undefined
      ? undefined
      : ownPass
  // DF1187: the feeds of a pass marked as cut are locked with it
  const marked = cutPassIds(plan, op.id).valid
  const feedsReadOnly =
    readOnly ||
    (decorPass !== undefined
      ? marked.has(decorPass.id)
      : operationPasses(plan, op).some((p) => !hasOwnTool(p) && marked.has(p.id)))
  const hasTool = view?.tool != null
  // PW11: the operation's toolpath, for the cutting pass's time at each feeds level
  const entries = usePlanData(plan.id)?.toolpaths
  const toolpathEntry = entries?.[machinedIn(plan, op).id]
  // a laser mark, or a line or area the laser draws instead of the cut, has no tool
  const drawn = laserDrawn(plan, op)
  const toolpath = toolpathEntry?.toolpath
  // the numbers of a pass with a tool of its own (or a skin pass) are its own operation's, a tile
  // copy's its own tile's (DF1374)
  const shownDto = operationPasses(plan, op).find((p) => p.id === shown?.id)
  const ownId = shownDto === undefined ? undefined : passPlanOperationId(op.id, shownDto)
  const passEntry =
    ownId !== undefined
      ? entries?.[ownId]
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

  const failure = failed ? (
    <ErrorMessage error={failed} title={t.commandFailed} {...passRefusal(failed)} />
  ) : null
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
        toolpathOwn={passEntry !== toolpathEntry}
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
          readOnly={feedsReadOnly}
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
            fields={
              kind === undefined ? [] : feedFields(kind, undefined, view?.feeds.stepdown != null)
            }
            hasTool={hasTool}
            units={units}
            readOnly={feedsReadOnly}
            findings={findings}
            onUpdate={update}
            onCancelGesture={cancelGesture}
            severity={severity('feeds')}
            level={
              hasTool && view !== undefined ? (
                <>
                  <FeedsLevel
                    view={view}
                    ownLevel={flat.level}
                    machineLevel={machineFeedsLevel(plan)}
                    toolpath={toolpath}
                    outdated={toolpathOutdated}
                    passType={rows.find((r) => r.enabled && !NOT_CUTTING.has(r.type))?.type}
                    units={units}
                    readOnly={feedsReadOnly}
                    onLevel={(level) => update({ level })}
                    onLoad={(load) => update({ load })}
                    adaptive={adaptiveInput(view, toolDiameter)}
                    byEngagement={byEngagement(plan, view)}
                  />
                  <OptimizeRow plan={plan} op={op} units={units} readOnly={feedsReadOnly} />
                </>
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
              readOnly={feedsReadOnly}
              findings={findings}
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
          readOnly={feedsReadOnly}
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
