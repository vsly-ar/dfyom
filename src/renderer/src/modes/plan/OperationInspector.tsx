// The Plan inspector for a selected plan operation (task 3.7), at the operation level since v0.7
// PW5: header, read-only note, the Checks block with all of the operation's findings (DF67; a
// navigator row's error or warning count focuses it), alignment-aid fields (AidFields.tsx), the
// Tool group (ToolGroup.tsx), then the pass level (DF893 PR8: the operation editor,
// workbench/OperationEditor.tsx: passes, the shown pass's params, feeds, presets; it reveals a
// finding about one of those fields itself), the Tool setup accordion (ToolSetupGroup.tsx) and
// the Design accordion (the plan copy of the part, PlanCopyGroup.tsx). Commits are one command
// each.
// Docs: docs/conventions/ui.md#plan-mode-task-37, docs/conventions/inspector-layout.md#per-inspector-target-layout,
// docs/plans/proposal-plan-workbench.md#inspector-versus-dock
import { finishOf } from '../../../../core/plan/passes/finish'
import { useEffect, useRef } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO, PlanOperationDTO } from '../../../../core/plan/plan.dto'
import { isLaserWorkType } from '../../../../core/plan/passes/model'
import { flatOperation, operationPasses } from '../../../../core/plan/passes/persisted'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { passRefusal, planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { useCancelGesture } from '../../shell/hooks'
import { ShowInDesign } from '../design-plan-link'
import { usePlanDismissal } from './usePlanDismissal'
import {
  ErrorMessage,
  InspectorGroup,
  KeepStill,
  LabelInfo,
  PanelHeader,
  WarningList,
} from '../../ui'
import { PlanNote } from '../../notes/Note'
import { AidFields } from './AidFields'
import { NotesFromDesign } from './NotesFromDesign'
import { revealPlanField } from './field-slot'
import {
  editable,
  laserDrawn,
  loadedPlanOf,
  planOperationName,
  type PlanOperationView,
} from './model'
import { FEED_FIELDS, fieldLabel } from './operation-fields'
import { OperationEditor } from './workbench/OperationEditor'
import { dockTabOfField } from './workbench/workbench-model'
import styles from './Plan.module.css'
import { PlanCopyGroup } from './PlanCopyGroup'
import { usePlanCommand, usePlanState, usePlanStore } from './plan-store'
import { bySeverity, planWarningLabels, operationWarningViews } from './plan-warnings'
import { findingFix, fixForAll, presetCapTarget } from './finding-fixes'
import { useShell } from '../../shell/ShellContext'
import type { MoreFix } from '../../ui'
import { useFindingFixes } from './useFindingFixes'
import { ToolGroup, useSuggestions } from './ToolGroup'
import { ToolSetupGroup } from './ToolSetupGroup'
import { useOperationUpdate } from './useOperationUpdate'

const m = planMessages
const t = m.inspector
const fixes = m.warnings.fixes

export function OperationInspector({
  doc,
  plan,
  op,
  view,
  units,
  findings,
  designToolChanged = false,
  planFindings = findings,
  operations = view === undefined ? [] : [view],
}: {
  doc: ProjectDoc
  plan: PlanDTO
  op: PlanOperationDTO
  view: PlanOperationView | undefined
  units: UnitSystem
  findings: readonly PlanWarning[]
  /** The design's tool field differs from the plan's (`plan.stale.list`, E4). */
  designToolChanged?: boolean
  /** DF653: every finding of the plan and every operation's view, for a fix on all ("All 6"). */
  planFindings?: readonly PlanWarning[]
  operations?: readonly PlanOperationView[] | undefined
}): React.JSX.Element {
  const { bridge } = useShell()
  const call = usePlanCommand()
  const cancelGesture = useCancelGesture()
  const suggestions = useSuggestions(plan.id, op.id)
  const readOnly = !editable(plan)
  const name = planOperationName(plan, op)
  const kind = view?.kind
  const { failed, send, update, passes } = useOperationUpdate(plan, op, kind)
  const laserPass = operationPasses(plan, op).find((p) => p.enabled && isLaserWorkType(p.type))
  // DF300: the findings' one-click fixes (spindle range, recommended feed, slope finish)
  const apply = useFindingFixes(plan)
  // DF893 PR2: this operation's dismissed findings, behind the disclosure "n dismissed"
  const dismissal = usePlanDismissal(plan, (w) => w.planOperationId === op.id, units)

  // a navigator row's error or warning count was clicked (DF67): focus the Checks block, once
  const store = usePlanStore()
  const request = usePlanState((s) => s.findingsRequest)
  const checksRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (request !== op.id) return
    const block = checksRef.current
    block?.focus()
    block?.scrollIntoView?.({ block: 'nearest' })
    store.getState().findingsShown()
  }, [request, op.id, store])
  // a plan finding with a field was chosen (S5): reveal and focus it once it is there; a pass
  // field (params, feeds, the preset) is the operation editor's to reveal (its pass first)
  const rootRef = useRef<HTMLDivElement>(null)
  const fieldRequest = usePlanState((s) => s.fieldRequest)
  useEffect(() => {
    if (fieldRequest?.planOperationId !== op.id) return
    if (dockTabOfField(fieldRequest.field, FEED_FIELDS) !== undefined) return
    if (revealPlanField(rootRef.current, fieldRequest.field)) store.getState().fieldShown()
  }, [fieldRequest, op.id, store, view])
  /** A finding's field: by a request, so the editor chooses a pass field's pass first. */
  const reveal = (field: string) => {
    if (
      dockTabOfField(field, FEED_FIELDS) !== undefined ||
      !revealPlanField(rootRef.current, field)
    )
      store.getState().revealField(op.id, field)
  }

  const flat = flatOperation(plan, op)

  const current = view?.tool ?? null

  // the Checks block (DF67): every finding, errors first; "Unlock" on an inactive lock
  const sorted = bySeverity(findings)
  // (DF761: one cause in many places is one card; the navigator row's counts are these cards)
  const views = operationWarningViews(sorted, plan, units)
  const checks = sorted.map((w, i) => {
    // the header names the operation: no subject
    const { subject: _, ...card } = views[i]!
    const field = w.field
    // a finding about a field names it and reveals it (its tab, accordion, More row; S5)
    const label = field === undefined ? undefined : fieldLabel(field)
    // (DF182: a collapsed row without its own selection takes this one, WarningList)
    const item =
      label === undefined || field === undefined
        ? card
        : {
            ...card,
            subject: label,
            onSelect: () => reveal(field),
          }
    if (w.code === 'feeds.lockInactive' && field !== undefined && !readOnly)
      return {
        ...item,
        fix: { label: t.unlock, onApply: () => update({ locks: { [field]: false } }) },
      }
    // DF234 LZ4, LZ6: the tool comes out before the laser draws
    if (w.code === 'plan.laser' && w.rule === 'toolInTheWay' && !readOnly)
      return {
        ...item,
        fix: {
          label: planMessages.aid.takeToolOut,
          onApply: () =>
            laserPass === undefined
              ? void send('plan.aid.set', { aid: { toolOut: true } })
              : void passes([{ id: laserPass.id, params: { toolOut: 'on' } }]),
        },
      }
    // DF832: the operator states that the module is off while this setup is milled
    const setupId = w.params['setupId']
    if (
      (w.rule === 'moduleStock' || w.rule === 'moduleClamp') &&
      typeof setupId === 'string' &&
      !readOnly
    )
      return {
        ...item,
        fix: {
          label: planMessages.setup.moduleOffFix,
          onApply: () =>
            void call('plan.setup.update', { planId: plan.id, setupId, moduleOff: true }),
        },
      }
    const fix =
      readOnly || apply === undefined
        ? undefined
        : findingFix(w, view === undefined ? [] : [view], units)
    if (fix === undefined || apply === undefined) return item
    // DF653 (QoL 2026-12-12 Q1): the same fix for every operation with the finding ("All 6",
    // one undo step), and a preset above the machine capped where it comes from
    const all = fixForAll(w, planFindings, operations, units)
    const cap = presetCapTarget(w, view)
    const more: MoreFix[] = [
      ...(all === undefined
        ? []
        : [
            {
              label: fixes.all(all.operations),
              tip: fixes.allTip(fix.label, all.operations),
              onApply: () => apply(all.fix.edits),
            },
          ]),
      ...(cap === undefined
        ? []
        : [
            {
              label: fixes.capPreset,
              tip: fixes.capPresetTip(cap.preset, view?.tool?.name ?? ''),
              link: { icon: 'library' as const },
              onApply: () =>
                void bridge.library.open({
                  kind: 'tool',
                  itemId: cap.itemId,
                  preset: { name: cap.preset, field: cap.field },
                }),
            },
          ]),
    ]
    return {
      ...item,
      fix: {
        label: fix.label,
        onApply: () => apply(fix.edits),
        ...(fix.tip === undefined ? {} : { tip: fix.tip }),
      },
      ...(more.length === 0 ? {} : { moreFixes: more }),
    }
  })

  // what the laser makes has no tool (DF234 LZ4, LZ6)
  const laser = laserDrawn(plan, op)
  // DF1359: a surface finish's tool is its pass's, chosen there
  const ownTool = finishOf(plan, op) !== undefined
  const hasDesign = op.aid === undefined && op.designOperationIds.length > 0

  return (
    <div className={styles['inspector']} ref={rootRef}>
      {/* the design operations' ids (as the design inspector shows them), not the internal plan id */}
      <PanelHeader
        title={name}
        itemId={op.aid === undefined ? op.designOperationIds.join(', ') : planMessages.aid.title}
        actions={<ShowInDesign doc={doc} plan={plan} op={op} />}
      />
      {/* DF1352: a compared cut's note arrives late: the fields under the Checks stay put */}
      <KeepStill
        className={styles['fields']}
        subject={op.id}
        content={findings.map((f) => f.message).join('\n')}
        after="[data-checks]"
      >
        {readOnly ? (
          <LabelInfo
            label={m.about(m.readOnly(plan.status))}
            info={planTip('readOnly', m.readOnlyHint(plan.status))}
          >
            {m.readOnly(plan.status)}
          </LabelInfo>
        ) : null}
        {/* DF1374: an edit here is an edit of tile 1's operation, and so of every tile's */}
        {op.tileOf === undefined ? null : (
          <LabelInfo
            label={m.about(m.tiling.copy)}
            info={planTip('tileCopies', m.tiling.operationHint)}
          >
            {m.tiling.copy}
          </LabelInfo>
        )}
        {failed ? (
          <ErrorMessage error={failed} title={t.commandFailed} {...passRefusal(failed)} />
        ) : null}

        <NotesFromDesign doc={doc} plan={plan} op={op} />
        <PlanNote plan={plan} id={op.id} name={name} />

        {checks.length > 0 || (dismissal?.items.length ?? 0) > 0 ? (
          <InspectorGroup
            ref={checksRef}
            tabIndex={-1}
            data-checks=""
            className={styles['checks']}
            title={t.checks}
          >
            <WarningList labels={planWarningLabels} items={checks} dismissal={dismissal} />
          </InspectorGroup>
        ) : null}

        {op.aid === undefined ? null : (
          <AidFields
            plan={plan}
            op={op}
            aid={op.aid}
            units={units}
            readOnly={readOnly}
            findings={[
              ...findings,
              // DF812: a cut into this hole's dowel stands at the cutting operation
              ...planFindings.filter((f) => f.rule === 'pinInCut' && f.params['aidId'] === op.id),
            ]}
            onSet={(aid) => void send('plan.aid.set', aid === undefined ? {} : { aid })}
          />
        )}

        {laser || ownTool ? null : (
          <ToolGroup
            plan={plan}
            op={flat}
            view={view}
            units={units}
            readOnly={readOnly}
            findings={findings}
            suggestions={suggestions}
            designToolChanged={designToolChanged}
            onAssign={(id) => void send('plan.tool.assign', { toolLibraryItemId: id })}
            onAdded={async (id) => {
              const r = await call('plan.tool.assign', {
                planId: plan.id,
                planOperationId: op.id,
                toolLibraryItemId: id,
              })
              return r.ok ? undefined : r.error
            }}
          />
        )}

        {/* DF893 PR8: the pass level, one column under the tool */}
        <OperationEditor
          plan={plan}
          op={op}
          view={view}
          units={units}
          findings={findings}
          root={rootRef}
          toolDiameter={
            op.tool === undefined
              ? undefined
              : loadedPlanOf(doc, plan)?.tools.get(op.tool)?.diameter.canonical
          }
        />

        {current !== null && !ownTool ? (
          <ToolSetupGroup
            plan={plan}
            op={flat}
            view={view}
            tool={current.name}
            units={units}
            readOnly={readOnly}
            findings={findings}
            onUpdate={update}
            onCancelGesture={cancelGesture}
          />
        ) : null}

        {hasDesign ? <PlanCopyGroup doc={doc} plan={plan} op={op} /> : null}
      </KeepStill>
    </div>
  )
}
