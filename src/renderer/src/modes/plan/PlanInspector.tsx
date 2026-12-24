// Plan inspector (task 3.7): routes the selection to its inspector. Without a selection, the plan
// summary (PlanSummary.tsx: name, status, machine, all checks with a link to their operation, the
// deviation panel); a selected setup: SetupInspector.tsx (v0.2 F6); a selected plan operation:
// OperationInspector.tsx (tabs Cut / Feeds / Design: the tool picker and cutting preset in
// ToolGroup.tsx, the strategy in StrategyGroup.tsx, stickout and Z reference in ToolSetupGroup.tsx,
// the feeds-and-speeds card in FeedsGroup.tsx with one FeedField.tsx per field, the plan copy of the
// part in PlanCopyGroup.tsx). Findings as warning-list rows: plan-warnings.ts. Read-only
// (desaturated, with the reason) in finalized, in-use and archived plans.
// Docs: docs/conventions/ui.md#plan-mode-task-37, docs/modes/plan-v0.1.md#tool-assignment-and-checks,
// docs/modes/plan-v0.1.md#feeds-and-speeds
import type { ProjectDoc } from '../../../../core/project/document'
import { planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { LabelInfo, PanelHeader, StepScaleProvider } from '../../ui'
import { planStepScale } from './machine-limits'
import { allPlanOperations, machinedIn, pieceBlank } from './model'
import { OperationInspector } from './OperationInspector'
import styles from './Plan.module.css'
import { usePlanData } from './plan-store'
import { PlanSummary } from './PlanSummary'
import { SetupInspector } from './SetupInspector'
import { findingsOf, useChosenPlan, usePlanSelection } from './usePlan'

const m = planMessages
const t = m.inspector

/**
 * The Plan inspector; value fields scale their adjust steps to the plan's stock and machine
 * (docs/conventions/inspector-layout.md#field-step-model-df104 rule 5).
 */
export function PlanInspector({ doc }: { doc: ProjectDoc }): React.JSX.Element {
  const [plan] = useChosenPlan(doc)
  return (
    <StepScaleProvider scale={plan === undefined ? undefined : planStepScale(doc, plan)}>
      <PlanInspectorBody doc={doc} />
    </StepScaleProvider>
  )
}

function PlanInspectorBody({ doc }: { doc: ProjectDoc }): React.JSX.Element {
  const [plan] = useChosenPlan(doc)
  const [selected] = usePlanSelection()
  const data = usePlanData(plan?.id)
  if (plan === undefined)
    return (
      <>
        <PanelHeader title={t.plan} />
        <LabelInfo
          className={styles['note']}
          label={m.about(t.plan)}
          info={planTip('plan', t.noPlanHint)}
        >
          {t.noPlan}
        </LabelInfo>
      </>
    )
  const op = allPlanOperations(plan).find((o) => o.id === selected)
  const machined = op === undefined ? undefined : machinedIn(plan, op).id
  const view = data?.operations?.find((o) => o.id === machined)
  // a setup selected in the setup panel (task F6)
  const setup = plan.setups.find((s) => s.id === selected)
  if (setup !== undefined)
    return (
      <SetupInspector
        key={setup.id}
        doc={doc}
        plan={plan}
        setup={setup}
        warnings={data?.warnings ?? []}
        toolpaths={data?.toolpaths ?? {}}
      />
    )
  return op === undefined ? (
    <PlanSummary
      doc={doc}
      plan={plan}
      blank={pieceBlank(doc, plan)}
      units={doc.unitSystem}
      warnings={data?.warnings ?? []}
      error={data?.error}
      outdated={data?.pendingApply === true}
    />
  ) : (
    <OperationInspector
      key={op.id}
      plan={plan}
      doc={doc}
      op={op}
      view={view}
      units={doc.unitSystem}
      findings={findingsOf(data?.warnings ?? [], op.id)}
      planFindings={data?.warnings ?? []}
      operations={data?.operations}
      designToolChanged={
        data?.stale?.operations.some(
          (s) => s.designToolChanged === true && op.designOperationIds.includes(s.operationId),
        ) ?? false
      }
    />
  )
}
