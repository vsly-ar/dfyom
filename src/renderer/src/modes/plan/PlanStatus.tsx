// Plan's part of the status bar (task 3.7): "Generating toolpaths…" while this window's job runs
// (after `--delay-indicator`), and the count of the plan's errors and warnings, which opens the
// list (a subject selects its plan operation and reveals the finding's field, DF880). Doc: docs/conventions/ui.md#plan-mode-task-37,
// #warnings-and-dfm, #jobs-and-progress
import { useEffect, useState } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import { applyMessages } from '../../messages/apply'
import { planMessages } from '../../messages/plan'
import { Icon, Popover, StatusChip, WarningList } from '../../ui'
import { DELAY_INDICATOR_MS } from '../../viewport'
import { useShowInDesign, useTravelWays, withShow } from '../design-plan-link'
import { allPlanOperations } from './model'
import { fieldLabel } from './operation-fields'
import { usePlanData, usePlanState, usePlanStore } from './plan-store'
import { bySeverity, planWarningCount, planWarningLabels, planWarningViews } from './plan-warnings'
import { usePlanDismissal } from './usePlanDismissal'
import styles from './Plan.module.css'
import { useChosenPlan, usePlanSelection } from './usePlan'

function useLate(on: boolean): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!on) return
    const t = setTimeout(() => setLate(true), DELAY_INDICATOR_MS)
    return () => {
      clearTimeout(t)
      setLate(false)
    }
  }, [on])
  return on && late
}

export function PlanStatus({ doc }: { doc: ProjectDoc }): React.JSX.Element | null {
  const [plan] = useChosenPlan(doc)
  const data = usePlanData(plan?.id)
  const [, select] = usePlanSelection()
  const store = usePlanStore()
  const generating = useLate(usePlanState((s) => s.generating) !== undefined)
  const [open, setOpen] = useState(false)
  // DF893 PR2: the plan's dismissed findings, behind the disclosure "n dismissed"; out of the count
  const dismissal = usePlanDismissal(plan, undefined, doc.unitSystem)
  const inDesign = useShowInDesign(doc, plan)
  const ways = useTravelWays(doc, plan)
  if (plan === undefined) return null
  const warnings = data?.warnings ?? []
  // DF803: the cards of the list it opens, not the findings
  const { errors, warnings: hard, notes } = planWarningCount(warnings, plan, doc.unitSystem)
  return (
    <>
      <span className={styles['statusSlot']} aria-live="polite">
        {generating ? (
          <StatusChip tone="busy">{planMessages.toolpaths.generating}</StatusChip>
        ) : null}
      </span>
      <Popover
        label={planMessages.warnings.title}
        title={planMessages.warnings.title}
        side="top"
        open={open}
        onOpenChange={setOpen}
        initialFocus="panel"
        content={
          <div className={styles['statusWarnings']}>
            <WarningList
              labels={planWarningLabels}
              // DF300: one cause on several operations is one card
              items={planWarningViews(bySeverity(warnings), plan, {
                onSelect: (id, w) => {
                  select(id)
                  setOpen(false)
                  // DF880: a finding about a field opens it (a pass's: its pass in the dock), as
                  // the plan summary's list does
                  if (w.field !== undefined && fieldLabel(w.field) !== undefined)
                    store.getState().revealField(id, w.field)
                },
                units: doc.unitSystem,
                ways: (w) =>
                  ways(w).map((x) => ({
                    ...x,
                    onApply: () => {
                      setOpen(false)
                      x.onApply()
                    },
                  })),
                link: (v, id) =>
                  withShow(v, 'design', inDesign(allPlanOperations(plan).find((o) => o.id === id))),
              })}
              empty={planMessages.warnings.none}
              dismissal={dismissal}
              outdated={data?.pendingApply === true ? applyMessages.checksOutdated : undefined}
            />
          </div>
        }
      >
        <button type="button" className={styles['statusChipButton']}>
          {errors > 0 ? (
            <Icon name="error" className={styles['statusIcon']} data-error="" />
          ) : (
            <Icon
              name={hard > 0 ? 'warning' : notes > 0 ? 'info' : 'success'}
              className={styles['statusIcon']}
              data-on={hard > 0 || undefined}
            />
          )}
          {planMessages.warnings.count(errors, hard, notes)}
        </button>
      </Popover>
    </>
  )
}
