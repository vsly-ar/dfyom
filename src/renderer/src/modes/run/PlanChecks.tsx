// Hardening DF292: Start run?'s "Plan checks": the plan's open errors and warnings for the setup
// about to run (`plan.warning.list`, read when the dialog opens and at each revision), counted in
// the facts with "Show in Plan", and listed by title (the sentence behind each (i)); a finding's
// subject opens Plan with its operation selected, "Show in Plan" with the setup selected.
// Notes (info) are left out: they never warn. DF343: one card per cause (Plan's DF300 grouping). The run is not refused here: the soft-limit check
// and the export's own refusals stay the gates.
// Hardening DF550 (UX audit 3 H5): the errors of the setups after the one about to run, each
// setup's by its number and name (`laterSetupErrors`, `LaterSetupChecks`), so a plan that can't
// finish is known before setup 1 is cut; the setup change gates its Start on its own errors, and
// a run refused for a plan error lists them (`PlanErrorsList`).
// Hardening DF702: a plan that cuts another stock than its part now has says so apart, its
// sentence visible (`StockChangedCheck`); the setup change too.
// Hardening DF622: the findings are read again after a toolpath job too (the toolpath checks).
// Doc: docs/modes/run.md#plan-checks-before-a-run-df292
import { comparePending, OVERCUT_REREAD_MS } from '../plan/plan-store'
import { useEffect, useState } from 'react'
import type { ZRefRunView } from '../plan/plan-store'
import type { PlanWarning } from '../../../../core/plan/checks'
import { cutPassMarkedFinding } from '../../../../core/plan/passes/cut-pass'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import { useCall } from '../../shell/hooks'
import { useReplica, useShell } from '../../shell/ShellContext'
import { Button, Icon, WarningList } from '../../ui'
import { usePlanStore } from '../plan/plan-store'
import { planWarningCount, planWarningLabels, planWarningViews } from '../plan/plan-warnings'
import { useRunStore } from './run-store'
import styles from './Run.module.css'
import { findingsMade } from '../../state/generation'

const m = runMessages.preflight

/** One later setup's errors (DF550): its number in the plan (1-based) and its findings. */
export interface LaterSetupErrors {
  readonly setupId: string
  readonly n: number
  readonly name: string
  readonly findings: readonly PlanWarning[]
}

/**
 * DF550: the error findings of each setup after `setupId` (plan order), only those about that
 * setup or one of its operations (the plan-wide ones are in the current setup's list already).
 * Setups without errors are left out.
 */
export function laterSetupErrors(
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  setupId: string,
): LaterSetupErrors[] {
  const at = plan.setups.findIndex((s) => s.id === setupId)
  if (at < 0) return []
  return plan.setups.slice(at + 1).flatMap((s, i): LaterSetupErrors[] => {
    const ops = new Set(s.operations.map((o) => o.id))
    const findings = warnings.filter(
      (w) =>
        w.severity === 'error' &&
        (w.planOperationId !== undefined
          ? ops.has(w.planOperationId)
          : w.params['setupId'] === s.id),
    )
    return findings.length === 0 ? [] : [{ setupId: s.id, n: at + i + 2, name: s.name, findings }]
  })
}

/** DF550: a setup's error findings only (what refuses its program). */
export function setupErrors(
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  setupId: string,
): PlanWarning[] {
  return setupFindings(warnings, plan, setupId).filter((w) => w.severity === 'error')
}

/** The findings about one of the setup's operations, the setup, or the plan as a whole. */
function ofSetup(warnings: readonly PlanWarning[], plan: PlanDTO, setupId: string): PlanWarning[] {
  const setup = plan.setups.find((s) => s.id === setupId)
  const ops = new Set(setup?.operations.map((o) => o.id) ?? [])
  return warnings.filter((w) =>
    w.planOperationId !== undefined
      ? ops.has(w.planOperationId)
      : w.params['setupId'] === undefined || w.params['setupId'] === setupId,
  )
}

/** DF1616: the setup's notes; only counted beside the errors and warnings. */
export const setupNotes = (
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  setupId: string,
): PlanWarning[] => ofSetup(warnings, plan, setupId).filter((w) => w.severity === 'info')

/**
 * The setup's errors and warnings, errors first: about one of its operations, about the setup
 * (`params.setupId`), or about the plan as a whole (neither).
 */
export function setupFindings(
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  setupId: string,
): PlanWarning[] {
  return ofSetup(warnings, plan, setupId)
    .filter((w) => w.severity !== 'info')
    .sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
}

/**
 * The plan's findings while `open` (re-read at each revision and, hardening DF622, after each
 * finished toolpath job: the reach and travel checks read the current toolpaths, which change
 * without a revision); undefined while reading.
 */
export const usePlanFindings = (
  planId: string | undefined,
  open: boolean,
): readonly PlanWarning[] | undefined => usePlanCheck(planId, open)?.warnings

/** What `usePlanFindings` reads, with the tool runs' Z references (DF978). */
export function usePlanCheck(
  planId: string | undefined,
  open: boolean,
):
  | { readonly warnings: readonly PlanWarning[]; readonly zRefs: readonly ZRefRunView[] }
  | undefined {
  const { bridge, replica: events } = useShell()
  const replica = useReplica()
  const revision = replica.status === 'open' ? `${replica.key}:${replica.revision}` : ''
  const [read, setRead] = useState<{
    key: string
    warnings: readonly PlanWarning[]
    zRefs: readonly ZRefRunView[]
  }>()
  const [generated, setGenerated] = useState(0)
  useEffect(
    () =>
      events.onEvent((e) => {
        if (findingsMade(e)) setGenerated((n) => n + 1)
      }),
    [events],
  )
  const [again, setAgain] = useState(0)
  const key = `${planId ?? ''}|${revision}|${generated}|${again}`
  useEffect(() => {
    if (!open || planId === undefined) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    void bridge.call('plan.warning.list', { planId }).then((r) => {
      if (!live) return
      const v = r.ok
        ? (r.value as { warnings: PlanWarning[]; zRefs?: ZRefRunView[] })
        : { warnings: [] }
      if (comparePending(v.warnings))
        timer = setTimeout(() => setAgain((n) => n + 1), OVERCUT_REREAD_MS)
      setRead({ key, warnings: v.warnings, zRefs: v.zRefs ?? [] })
    })
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [bridge, open, planId, key])
  return read?.key === key ? read : undefined
}

/**
 * Opens Plan on the run's plan with `id` (an operation or the setup) selected; the run dialog it
 * was asked from closes (Start run?, the setup change: "start later", the failure).
 */
export function useShowInPlan(planId: string): (id: string) => void {
  const { ui } = useShell()
  const plan = usePlanStore()
  const run = useRunStore()
  return (id) => {
    const r = run.getState()
    r.setPreflightOpen(false)
    if (r.setupChangeOpen) r.setSetupChangeOpen(false)
    if (r.failureOpen) r.closeFailure()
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
  notes: info = [],
}: {
  plan: PlanDTO
  setupId: string
  findings: readonly PlanWarning[] | undefined
  /** DF1616: named when there is nothing else, as Plan shows them ("None open" beside them). */
  notes?: readonly PlanWarning[]
}): React.JSX.Element {
  const show = useShowInPlan(plan.id)
  // DF803: the cards of the list below, not the findings
  const { errors, warnings, notes } = planWarningCount([...(findings ?? []), ...info], plan)
  const tone = errors > 0 ? 'error' : warnings > 0 ? 'warning' : 'info'
  return (
    <>
      <dt>{m.planChecks}</dt>
      <dd data-plan-checks={findings === undefined ? 'reading' : String(findings.length)}>
        <span className={styles['planChecks']}>
          {findings === undefined ? (
            <span className={styles['hint']}>{m.planChecksReading}</span>
          ) : errors + warnings + notes === 0 ? (
            m.planChecksNone
          ) : (
            <span data-tone={tone}>
              <Icon name={tone} /> {m.planChecksCount(errors, warnings, notes)}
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
  label = m.planChecksList,
}: {
  plan: PlanDTO
  findings: readonly PlanWarning[]
  units: UnitSystem
  /** The section's accessible name (DF655: the Spindle tab's own). */
  label?: string
}): React.JSX.Element | null {
  const show = useShowInPlan(plan.id)
  if (findings.length === 0) return null
  return (
    <section className={styles['planChecksList']} aria-label={label} data-plan-checks-list="">
      <WarningList
        labels={planWarningLabels}
        items={planWarningViews(findings, plan, { onSelect: (id) => show(id), units })}
      />
    </section>
  )
}

/**
 * DF1235, DF1236, DF1237: whether a finding is about an uneven raw top that a followed surface map
 * makes up for: every move below the clearance height follows the measured top. The clearance height does
 * not, so one that is too low stays.
 * Doc: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
 */
export function surfaceMapCovers(w: PlanWarning): boolean {
  // (the map does not move the laser, DF1237)
  if (w.code !== 'plan.rawTop' || w.rule === 'laserUneven') return false
  const { clearanceHeight, needed } = w.params
  return !(
    typeof clearanceHeight === 'number' &&
    typeof needed === 'number' &&
    clearanceHeight < needed - 1e-6
  )
}

/** Hardening DF702: the plan cuts another stock than its part now has. */
export const isStockChanged = (w: PlanWarning): boolean => w.code === 'plan.stockChanged'

/**
 * Hardening DF702: "Stock changed" where a run starts (Start run?, the setup change), its sentence
 * visible (both sizes and the way out) with Show in Plan, above the facts whatever else is open.
 * A warning, never a gate: the block on the machine may well be the one the plan was made for.
 * Doc: docs/modes/run.md#plan-checks-before-a-run-df292
 */
export function StockChangedCheck({
  plan,
  setupId,
  findings,
  units,
}: {
  plan: PlanDTO
  setupId: string
  findings: readonly PlanWarning[] | undefined
  units: UnitSystem
}): React.JSX.Element | null {
  const show = useShowInPlan(plan.id)
  const own = findings?.filter(isStockChanged) ?? []
  if (own.length === 0) return null
  return (
    <section
      className={styles['planChecksList']}
      aria-label={m.stockCheck}
      data-stock-changed={own[0]!.rule}
    >
      <WarningList
        labels={{ ...planWarningLabels, list: m.stockCheck }}
        sentence="visible"
        items={planWarningViews(own, plan, { units }).map((v) => ({
          ...v,
          fix: { label: m.showInPlan, onApply: () => show(setupId) },
        }))}
      />
    </section>
  )
}

/**
 * Hardening DF1187: the passes marked as cut in the plan, by name with the sentence visible, where
 * a run starts (Start run?, the setup change): only the operator sees whether they are cut in the
 * piece that is clamped. A warning, never dismissed. DF1238: with Clear marks, for a new blank: every
 * pass mark of the plan, in one undo step, in a finalized plan too; a start on a new piece is
 * refused until then (`run.job.check`).
 * Doc: docs/modes/cut-state.md#pass-marks-on-a-new-piece-hardening-df1238
 */
export function CutPassCheck({
  plan,
  setupId,
  units,
}: {
  plan: PlanDTO
  setupId: string
  units: UnitSystem
}): React.JSX.Element | null {
  const call = useCall()
  const at = plan.setups.findIndex((s) => s.id === setupId)
  const marked = cutPassMarkedFinding(
    plan,
    plan.setups.slice(0, at + 1).map((s) => s.id),
  )
  if (marked.length === 0) return null
  return (
    <section
      className={styles['planChecksList']}
      aria-label={m.cutPassCheck}
      data-cut-pass-check=""
    >
      <WarningList
        labels={{ ...planWarningLabels, list: m.cutPassCheck }}
        sentence="visible"
        items={planWarningViews(marked, plan, { units }).map((v) => ({
          ...v,
          fix: {
            label: m.clearMarks,
            onApply: () => void call('plan.cutMarks.clear', { planId: plan.id }),
          },
        }))}
      />
    </section>
  )
}

/**
 * DF550: the later setups' errors, one group per setup ("Setup 2 · Top" over its findings); a
 * subject opens Plan with its operation selected. Above the facts: they refuse that setup's run.
 */
export function LaterSetupChecks({
  plan,
  groups,
  units,
}: {
  plan: PlanDTO
  groups: readonly LaterSetupErrors[]
  units: UnitSystem
}): React.JSX.Element | null {
  const show = useShowInPlan(plan.id)
  if (groups.length === 0) return null
  return (
    <section
      className={styles['planChecksList']}
      aria-label={m.laterSetupsList}
      data-later-setup-checks=""
    >
      {groups.map((g) => (
        <div key={g.setupId} data-later-setup={g.setupId}>
          <h3 className={styles['laterSetup']}>
            <Icon name="error" /> {m.laterSetup(g.n, g.name)}
          </h3>
          <WarningList
            labels={planWarningLabels}
            items={planWarningViews(g.findings, plan, { onSelect: (id) => show(id), units })}
          />
        </div>
      ))}
    </section>
  )
}

/** DF550: the facts row of the later setups' errors ("Setup 2: 2 errors") with Show in Plan. */
export function LaterSetupsRow({
  plan,
  groups,
}: {
  plan: PlanDTO
  groups: readonly LaterSetupErrors[] | undefined
}): React.JSX.Element {
  const show = useShowInPlan(plan.id)
  const first = groups?.[0]
  return (
    <>
      <dt>{m.laterSetups}</dt>
      <dd data-later-setups={groups === undefined ? 'reading' : String(groups.length)}>
        <span className={styles['planChecks']}>
          {groups === undefined ? (
            <span className={styles['hint']}>{m.planChecksReading}</span>
          ) : first === undefined ? (
            m.laterSetupsNone
          ) : (
            <>
              <span data-tone="error">
                <Icon name="error" />{' '}
                {groups.map((g) => m.laterSetupCount(g.n, g.findings.length)).join(' · ')}
              </span>
              <Button
                size="sm"
                variant="ghost"
                icon={<Icon name="arrow-right" />}
                onClick={() => show(first.setupId)}
              >
                {m.showInPlan}
              </Button>
            </>
          )}
        </span>
      </dd>
    </>
  )
}

/**
 * DF550: a setup's errors in a dialog they refuse (the setup change's Start, a run that failed on
 * a plan error): by title, a subject opening Plan on its operation.
 */
export function PlanErrorsList({
  plan,
  findings,
  units,
  label,
}: {
  plan: PlanDTO
  findings: readonly PlanWarning[]
  units: UnitSystem
  label: string
}): React.JSX.Element | null {
  const show = useShowInPlan(plan.id)
  if (findings.length === 0) return null
  return (
    <section className={styles['planChecksList']} aria-label={label} data-plan-errors="">
      <WarningList
        labels={planWarningLabels}
        items={planWarningViews(findings, plan, { onSelect: (id) => show(id), units })}
      />
    </section>
  )
}
