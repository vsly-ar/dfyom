// Hardening DF292: Start run?'s "Plan checks": the plan's open errors and warnings for the setup
// about to run (`plan.warning.list`, read when the dialog opens and at each revision), counted in
// the facts with "Show in Plan", and listed by title (the sentence behind each (i)); a finding's
// subject opens Plan with its operation selected, "Show in Plan" with the setup selected.
// Notes (info) are left out: they never warn. DF343: one card per cause (Plan's DF300 grouping). The run is not refused here: the soft-limit check
// and the export's own refusals stay the gates.
// Doc: docs/modes/run.md#plan-checks-before-a-run-df292
import { useEffect, useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import { useReplica, useShell } from '../../shell/ShellContext'
import { Button, Icon, WarningList } from '../../ui'
import { usePlanStore } from '../plan/plan-store'
import { planWarningLabels, planWarningViews } from '../plan/plan-warnings'
import { useRunStore } from './run-store'
import styles from './Run.module.css'

const m = runMessages.preflight

/**
 * The setup's errors and warnings, errors first: about one of its operations, about the setup
 * (`params.setupId`), or about the plan as a whole (neither).
 */
export function setupFindings(
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  setupId: string,
): PlanWarning[] {
  const setup = plan.setups.find((s) => s.id === setupId)
  const ops = new Set(setup?.operations.map((o) => o.id) ?? [])
  return warnings
    .filter((w) => w.severity !== 'info')
    .filter((w) =>
      w.planOperationId !== undefined
        ? ops.has(w.planOperationId)
        : w.params['setupId'] === undefined || w.params['setupId'] === setupId,
    )
    .sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
}

/** The plan's findings while `open` (re-read at each revision); undefined while reading. */
export function usePlanFindings(
  planId: string | undefined,
  open: boolean,
): readonly PlanWarning[] | undefined {
  const { bridge } = useShell()
  const replica = useReplica()
  const revision = replica.status === 'open' ? `${replica.key}:${replica.revision}` : ''
  const [read, setRead] = useState<{ key: string; warnings: readonly PlanWarning[] }>()
  const key = `${planId ?? ''}|${revision}`
  useEffect(() => {
    if (!open || planId === undefined) return
    let live = true
    void bridge.call('plan.warning.list', { planId }).then((r) => {
      if (!live) return
      setRead({ key, warnings: r.ok ? (r.value as { warnings: PlanWarning[] }).warnings : [] })
    })
    return () => {
      live = false
    }
  }, [bridge, open, planId, key])
  return read?.key === key ? read.warnings : undefined
}

/** Opens Plan on the run's plan with `id` (an operation or the setup) selected. */
function useShowInPlan(planId: string): (id: string) => void {
  const { ui } = useShell()
  const plan = usePlanStore()
  const run = useRunStore()
  return (id) => {
    run.getState().setPreflightOpen(false)
    if (plan.getState().planId !== planId) plan.getState().choose(planId)
    ui.getState().select('plan', id)
    plan.getState().remember(id)
    ui.getState().setMode('plan')
  }
}

/** The facts row: the count by tier and "Show in Plan" (the setup selected). */
export function PlanChecksRow({
  plan,
  setupId,
  findings,
}: {
  plan: PlanDTO
  setupId: string
  findings: readonly PlanWarning[] | undefined
}): React.JSX.Element {
  const show = useShowInPlan(plan.id)
  const errors = findings?.filter((w) => w.severity === 'error').length ?? 0
  const warnings = (findings?.length ?? 0) - errors
  return (
    <>
      <dt>{m.planChecks}</dt>
      <dd data-plan-checks={findings === undefined ? 'reading' : String(findings.length)}>
        <span className={styles['planChecks']}>
          {findings === undefined ? (
            <span className={styles['hint']}>{m.planChecksReading}</span>
          ) : findings.length === 0 ? (
            m.planChecksNone
          ) : (
            <span data-tone={errors > 0 ? 'error' : 'warning'}>
              <Icon name={errors > 0 ? 'error' : 'warning'} /> {m.planChecksCount(errors, warnings)}
            </span>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="arrow-right" />}
            onClick={() => show(setupId)}
          >
            {m.showInPlan}
          </Button>
        </span>
      </dd>
    </>
  )
}

/**
 * The findings by title; a subject opens Plan with its operation selected. DF343: one card per
 * cause, as Plan's summary (DF300's `planWarningViews`): "Tool rubs" on four passes is one card
 * naming them. No fixes here: the plan is changed in Plan.
 */
export function PlanChecksList({
  plan,
  findings,
  units,
}: {
  plan: PlanDTO
  findings: readonly PlanWarning[]
  units: UnitSystem
}): React.JSX.Element | null {
  const show = useShowInPlan(plan.id)
  if (findings.length === 0) return null
  return (
    <section
      className={styles['planChecksList']}
      aria-label={m.planChecksList}
      data-plan-checks-list=""
    >
      <WarningList
        labels={planWarningLabels}
        items={planWarningViews(findings, plan, { onSelect: (id) => show(id), units })}
      />
    </section>
  )
}
