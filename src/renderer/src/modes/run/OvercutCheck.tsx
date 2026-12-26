// The overcuts of the program about to run (`run.job.check`'s `plan.overcut` errors) where a run
// starts (Start run?, the setup change): each with its sentence visible, and Continue anyway, never
// ticked at first, for this start only. The start refuses the program without it.
// Doc: docs/architecture/stock-model.md#continue-anyway
import { useEffect, useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages, runTip } from '../../messages/run'
import { Checkbox, LabelInfo, WarningList } from '../../ui'
import { planWarningLabels, planWarningViews } from '../plan/plan-warnings'
import { useRunStore, type PreflightCheck } from './run-store'
import { useShowInPlan } from './PlanChecks'
import styles from './Run.module.css'

const m = runMessages.preflight

export interface OvercutAnswer {
  readonly overcuts: readonly PlanWarning[]
  readonly accepted: boolean
  accept(on: boolean): void
  /** Why Start waits. */
  readonly gate: string | null
}

/** The answer to `check`'s overcuts: gone with the dialog, and with other overcuts. */
export function useOvercutAnswer(
  check: Exclude<PreflightCheck, { state: 'idle' }> | undefined,
  open: boolean,
): OvercutAnswer {
  const store = useRunStore()
  const overcuts = (open && check?.state === 'done' ? check.overcuts : undefined) ?? []
  const key = JSON.stringify(overcuts.map((w) => [w.planOperationId, w.rule, w.params]))
  const [answered, setAnswered] = useState<string | undefined>(undefined)
  if (!open && answered !== undefined) setAnswered(undefined)
  const accepted = overcuts.length > 0 && answered === key
  useEffect(() => {
    if (!open) return
    store.getState().setAcceptOvercut(accepted)
    return () => store.getState().setAcceptOvercut(false)
  }, [open, accepted, store])
  return {
    overcuts,
    accepted,
    accept: (on) => setAnswered(on ? key : undefined),
    gate: overcuts.length > 0 && !accepted ? m.overcutGate : null,
  }
}

export function OvercutCheck({
  answer,
  plan,
  units,
}: {
  answer: OvercutAnswer
  plan: PlanDTO
  units: UnitSystem
}): React.JSX.Element | null {
  const show = useShowInPlan(plan.id)
  if (answer.overcuts.length === 0) return null
  return (
    <section
      className={styles['planChecksList']}
      aria-label={m.overcut}
      data-overcut={answer.accepted ? 'accepted' : 'open'}
    >
      <WarningList
        labels={{ ...planWarningLabels, list: m.overcut }}
        sentence="visible"
        items={planWarningViews(answer.overcuts, plan, { onSelect: (id) => show(id), units })}
      />
      <LabelInfo
        label={runMessages.about(m.continueAnyway)}
        info={runTip('planChecks', m.continueAnywayHint)}
      >
        <Checkbox
          label={m.continueAnyway}
          checked={answer.accepted}
          onCheckedChange={(c) => answer.accept(c === true)}
        />
      </LabelInfo>
    </section>
  )
}
