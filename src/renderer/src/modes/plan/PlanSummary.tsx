// The Plan inspector without a selection (task 3.7): the plan's name, status and machine, a split
// piece's blank, all checks with a link to their operation (a finding about a field opens it in the
// operation's inspector, S5) and the deviation panel (DeviationPanel.tsx, U4).
// Doc: docs/conventions/ui.md#plan-mode-task-37
import { useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { applyMessages } from '../../messages/apply'
import { planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import {
  ErrorMessage,
  InspectorGroup,
  KeepStill,
  LabelInfo,
  PanelHeader,
  StatusChip,
  Tooltip,
  WarningList,
} from '../../ui'
import { NameField } from '../design/NameField'
import { blankText, stockText } from '../../messages/shape'
import { useShowInDesign, useTravelWays, withShow } from '../design-plan-link'
import { DeviationPanel } from './DeviationPanel'
import { PlanMetricsGroup } from './Metrics'
import { allPlanOperations, editable, pieceBlank, planStockSize, snapshotName } from './model'
import { fieldLabel } from './operation-fields'
import styles from './Plan.module.css'
import { usePlanCommand, usePlanData, usePlanStore } from './plan-store'
import { bySeverity, planWarningLabels, planWarningViews } from './plan-warnings'
import { usePlanDismissal } from './usePlanDismissal'
import { useFindingFixes } from './useFindingFixes'
import { usePlanSelection } from './usePlan'

const m = planMessages
const t = m.inspector

export function PlanSummary({
  doc,
  plan,
  blank,
  units,
  warnings,
  error,
  outdated,
}: {
  doc: ProjectDoc
  plan: PlanDTO
  /** A split piece's blank (split parts 4c). */
  blank: ReturnType<typeof pieceBlank>
  units: UnitSystem
  warnings: readonly PlanWarning[]
  error: AppErrorData | undefined
  /** The plan's inputs wait for Apply: its checks are outdated (P3). */
  outdated: boolean
}): React.JSX.Element {
  const call = usePlanCommand()
  const [, select] = usePlanSelection()
  const store = usePlanStore()
  const data = usePlanData(plan.id)
  // DF893 PR2: the plan's dismissed findings, behind the disclosure "n dismissed"
  const dismissal = usePlanDismissal(plan, undefined, units)
  // DF300: one-click fixes of the findings (spindle range, recommended feed, slope finish)
  const apply = useFindingFixes(editable(plan) ? plan : undefined)
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const ops = allPlanOperations(plan)
  const inDesign = useShowInDesign(doc, plan)
  const ways = useTravelWays(doc, plan)
  const machine = snapshotName(plan, plan.machine)
  const stock = planStockSize(doc, plan)
  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={t.plan}
        meta={
          <Tooltip content={t.summaryTip(ops.length, plan.design.part.operations.length)}>
            <span>{t.summary(ops.length)}</span>
          </Tooltip>
        }
      />
      <KeepStill
        className={styles['fields']}
        subject={plan.id}
        content={warnings.map((w) => w.message).join('\n')}
        after="[data-checks]"
      >
        <NameField
          label={t.name}
          name={plan.name}
          readOnly={!editable(plan)}
          onCommit={(name) =>
            void call('plan.update', { planId: plan.id, name }).then((r) =>
              setFailed(r.ok ? undefined : r.error),
            )
          }
        />
        {failed ? <ErrorMessage error={failed} title={t.commandFailed} /> : null}
        {error ? <ErrorMessage error={error} /> : null}
        <p className={styles['muted']}>
          <StatusChip tone={plan.status === 'draft' ? 'neutral' : 'success'}>
            {m.statuses[plan.status]}
          </StatusChip>{' '}
          {machine === undefined ? null : `${m.machine.title}: ${machine}`}
        </p>
        {machine === undefined ? (
          <LabelInfo
            label={m.about(m.machine.title)}
            info={planTip('machine', m.machine.missingHint)}
          >
            {m.machine.missing}
          </LabelInfo>
        ) : null}
        {blank !== undefined || stock === undefined ? null : (
          <p className={styles['muted']}>
            {t.stock(stockText([stock.length, stock.width, stock.thickness], units, stock.shape))}
          </p>
        )}
        {blank === undefined ? null : (
          <p className={styles['muted']}>
            {t.pieceBlank(
              blank.stock,
              blankText([blank.size.length, blank.size.width, blank.size.thickness], units),
            )}
          </p>
        )}
        <LabelInfo label={m.about(t.noSelection)} info={planTip('operations', t.noSelectionHint)}>
          {t.noSelection}
        </LabelInfo>
        <InspectorGroup title={m.warnings.title} data-checks="">
          <WarningList
            labels={planWarningLabels}
            // DF300: one cause on several operations is one card, with one fix for all
            items={planWarningViews(bySeverity(warnings), plan, {
              onSelect: (id, w) => {
                select(id)
                // a finding about a field opens it in the operation's inspector (S5)
                if (w.field !== undefined && fieldLabel(w.field) !== undefined)
                  store.getState().revealField(id, w.field)
              },
              units,
              operations: data?.operations,
              link: (v, id) => withShow(v, 'design', inDesign(ops.find((o) => o.id === id))),
              apply,
              ways,
            })}
            empty={m.warnings.none}
            dismissal={dismissal}
            outdated={outdated ? applyMessages.checksOutdated : undefined}
          />
        </InspectorGroup>
        {/* SM-11: the plan's optimisation metrics */}
        <PlanMetricsGroup plan={plan} units={units} />
        <DeviationPanel doc={doc} plan={plan} units={units} />
      </KeepStill>
    </div>
  )
}
