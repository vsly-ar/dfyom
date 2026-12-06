// The Plan inspector for a selected plan operation (task 3.7): header, read-only note, the Checks
// block with all of the operation's findings (DF67; a navigator row's error or warning count
// focuses it), alignment-aid fields (AidFields.tsx) and the remembered tabs Cut / Feeds / Design
// (S5): Cut holds the Tool group (ToolGroup.tsx), the strategy (StrategyGroup.tsx) and the Tool
// setup accordion (ToolSetupGroup.tsx); Feeds the feeds-and-speeds card (FeedsGroup.tsx); Design
// the plan copy of the part (PlanCopyGroup.tsx). Commits are one command each.
// Docs: docs/conventions/ui.md#plan-mode-task-37, docs/conventions/inspector-layout.md#per-inspector-target-layout
import { useEffect, useRef, useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO, PlanOperationDTO } from '../../../../core/plan/plan.dto'
import { passArgsFor, type FlatEdit } from '../../../../core/plan/passes/edit'
import { flatOperation } from '../../../../core/plan/passes/persisted'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { planMessages } from '../../messages/plan'
import { useCancelGesture } from '../../shell/hooks'
import { ErrorMessage, InspectorGroup, LabelInfo, PanelHeader, Tabs, WarningList } from '../../ui'
import { AidFields } from './AidFields'
import { FeedsGroup } from './FeedsGroup'
import { revealPlanField, severityOf } from './field-slot'
import { editable, feedFields, planOperationName, type PlanOperationView } from './model'
import { FEED_FIELDS, fieldLabel } from './operation-fields'
import styles from './Plan.module.css'
import { PlanCopyGroup } from './PlanCopyGroup'
import { usePlanCommand, usePlanState, usePlanStore } from './plan-store'
import { planWarningLabels, planWarningView } from './plan-warnings'
import { StrategyGroup } from './StrategyGroup'
import { ToolGroup, useSuggestions } from './ToolGroup'
import { ToolSetupGroup } from './ToolSetupGroup'

const m = planMessages
const t = m.inspector

const SEVERITY_ORDER: Record<PlanWarning['severity'], number> = { error: 0, warning: 1, info: 2 }

type OperationTab = 'cut' | 'feeds' | 'design'

export function OperationInspector({
  doc,
  plan,
  op,
  view,
  units,
  findings,
  designToolChanged = false,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  op: PlanOperationDTO
  view: PlanOperationView | undefined
  units: UnitSystem
  findings: readonly PlanWarning[]
  /** The design's tool field differs from the plan's (`plan.stale.list`, E4). */
  designToolChanged?: boolean
}): React.JSX.Element {
  const call = usePlanCommand()
  const cancelGesture = useCancelGesture()
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const suggestions = useSuggestions(plan.id, op.id)
  const readOnly = !editable(plan)
  const name = planOperationName(plan, op)
  const kind = view?.kind
  const fields = kind === undefined ? [] : feedFields(kind)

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
  // a plan finding with a field was chosen (S5): reveal and focus it once it is there
  const rootRef = useRef<HTMLDivElement>(null)
  const fieldRequest = usePlanState((s) => s.fieldRequest)
  useEffect(() => {
    if (fieldRequest?.planOperationId !== op.id) return
    if (revealPlanField(rootRef.current, fieldRequest.field)) store.getState().fieldShown()
  }, [fieldRequest, op.id, store, view])

  const send = async (cmd: string, args: object, gesture?: string) => {
    const r = await call(
      cmd,
      { planId: plan.id, planOperationId: op.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    setFailed(r.ok ? undefined : r.error)
  }
  // PW4: the values live in the setup's passes; the groups read them flat and their flat edits
  // become pass edits (proposal-plan-workbench.md § Implementation (PW4))
  const flat = flatOperation(plan, op)
  /** `gesture` for a live adjust-panel step (one undo step per panel session). */
  const update = (args: object, gesture?: string) => {
    const { strategy, presetName, auto, overrides, locks, ...rest } = args as FlatEdit &
      Record<string, unknown>
    const passes =
      kind === undefined
        ? []
        : passArgsFor(plan, op, kind, {
            ...(strategy === undefined ? {} : { strategy }),
            ...(presetName === undefined ? {} : { presetName }),
            ...(auto === undefined ? {} : { auto }),
            ...(overrides === undefined ? {} : { overrides }),
            ...(locks === undefined ? {} : { locks }),
          })
    void send('plan.operation.update', passes.length > 0 ? { ...rest, passes } : rest, gesture)
  }

  const current = view?.tool ?? null

  // the Checks block (DF67): every finding, errors first; "Unlock" on an inactive lock
  const checks = [...findings]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .map((w, i) => {
      // the header names the operation: no subject
      const { subject: _, ...view } = planWarningView(w, plan, undefined, i, units)
      const field = w.field
      // a finding about a field names it and reveals it (its tab, accordion, More row; S5)
      const label = field === undefined ? undefined : fieldLabel(field)
      // (DF182: a collapsed row without its own selection takes this one, WarningList)
      const item =
        label === undefined || field === undefined
          ? view
          : {
              ...view,
              subject: label,
              onSelect: () => void revealPlanField(rootRef.current, field),
            }
      return w.code === 'feeds.lockInactive' && field !== undefined && !readOnly
        ? {
            ...item,
            fix: { label: t.unlock, onApply: () => update({ locks: { [field]: false } }) },
          }
        : item
    })

  // S5 (inspector-layout.md § Per-inspector target layout): tabs Cut / Feeds / Design; a tab or
  // closed accordion with a problem inside says so, and a finding's field is revealed on demand
  const withField = (keep: (field: string) => boolean) =>
    findings.filter((w) => w.field !== undefined && keep(w.field))
  const feedsSeverity = severityOf(withField((f) => FEED_FIELDS.has(f)))
  const cutSeverity = severityOf(withField((f) => !FEED_FIELDS.has(f) && f !== 'machine'))
  const hasDesign = op.aid === undefined && op.designOperationIds.length > 0

  const cut = (
    <>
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
        onUpdate={update}
      />

      {/* a witness mark's strategy is fixed (one plunge or line at its depth, S14) */}
      {current !== null && view !== undefined && op.aid?.kind !== 'witnessMark' ? (
        <StrategyGroup
          plan={plan}
          op={flat}
          view={view}
          units={units}
          readOnly={readOnly}
          findings={findings}
          onUpdate={update}
          onCancelGesture={cancelGesture}
        />
      ) : null}

      {current !== null ? (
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
    </>
  )

  const feeds = (
    <FeedsGroup
      plan={plan}
      op={flat}
      view={view}
      fields={fields}
      hasTool={current !== null}
      units={units}
      readOnly={readOnly}
      findings={findings}
      onUpdate={update}
      onCancelGesture={cancelGesture}
    />
  )

  return (
    <div className={styles['inspector']} ref={rootRef}>
      {/* the design operations' ids (as the design inspector shows them), not the internal plan id */}
      <PanelHeader
        title={name}
        itemId={op.aid === undefined ? op.designOperationIds.join(', ') : planMessages.aid.title}
      />
      <div className={styles['fields']}>
        {readOnly ? (
          <LabelInfo label={m.about(m.readOnly(plan.status))} info={m.readOnlyHint(plan.status)}>
            {m.readOnly(plan.status)}
          </LabelInfo>
        ) : null}
        {failed ? <ErrorMessage error={failed} title={t.commandFailed} /> : null}

        {checks.length > 0 ? (
          <InspectorGroup
            ref={checksRef}
            tabIndex={-1}
            className={styles['checks']}
            title={t.checks}
          >
            <WarningList labels={planWarningLabels} items={checks} />
          </InspectorGroup>
        ) : null}

        {op.aid === undefined ? null : (
          <AidFields
            plan={plan}
            op={op}
            aid={op.aid}
            units={units}
            readOnly={readOnly}
            findings={findings}
            onSet={(aid) => void send('plan.aid.set', aid === undefined ? {} : { aid })}
          />
        )}

        <Tabs<OperationTab>
          label={t.tabs.label}
          rememberKey="plan.op"
          sticky
          className={styles['opTabs']}
          items={[
            { value: 'cut', label: t.tabs.cut, content: cut, severity: cutSeverity },
            { value: 'feeds', label: t.tabs.feeds, content: feeds, severity: feedsSeverity },
            ...(hasDesign
              ? [
                  {
                    value: 'design' as const,
                    label: t.tabs.design,
                    content: <PlanCopyGroup doc={doc} plan={plan} op={op} />,
                  },
                ]
              : []),
          ]}
        />
      </div>
    </div>
  )
}
