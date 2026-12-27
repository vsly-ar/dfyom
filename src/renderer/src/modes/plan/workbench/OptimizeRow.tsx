// OP6 (DF1155): Optimize under a pocket's time: the button (off with its reason as a label), the
// search's progress with Cancel, then "2 min 54 s → 2 min 31 s" with Apply and Discard. What
// changes, the trials and what the times are stand in the row's (i). The result belongs to the
// plan record it was searched on: once the plan is another one, the button is back.
// Doc: docs/plans/proposal-optimal-paths.md#in-the-app
import { useMemo } from 'react'
import type { PlanDTO, PlanOperationDTO } from '../../../../../core/plan/plan.dto'
import type { OptimizeResult } from '../../../../../core/plan/optimize-job'
import {
  anyToTry,
  optimizeSpace,
  type OptimizeRefusal,
} from '../../../../../core/plan/optimize-space'
import type { UnitSystem } from '../../../../../core/project/document'
import { formatDuration, planMessages } from '../../../messages/plan'
import { planTip } from '../../../messages/plan-help'
import { useReplica } from '../../../shell/ShellContext'
import { Button, ErrorMessage, Info, Progress } from '../../../ui'
import { lengthText, loadedPlanOf } from '../model'
import { usePlanState, usePlanStore } from '../plan-store'
import styles from './Workbench.module.css'

const m = planMessages.inspector.level.optimize

type Off = keyof typeof m.off
/** The refusals that are said; without a pocket or a tool there is no row. */
const OFF: Readonly<Partial<Record<OptimizeRefusal, Off>>> = {
  optimizeCut: 'cut',
  optimizePass: 'pass',
  optimizeShared: 'shared',
}

/** What Apply changes, in words: "the ramp entry, stepover 3.9 mm". */
function changes(apply: NonNullable<OptimizeResult['apply']>, units: UnitSystem): string {
  const pass = apply.passes[0]
  const { clearing, entry } = pass?.params ?? {}
  const { stepover, stepdown } = pass?.feeds?.overrides ?? {}
  // the job writes them as "<n> mm"
  const length = (text: string) => lengthText(Number.parseFloat(text), units)
  return [
    clearing === undefined ? [] : m.clearing(clearing),
    entry === undefined ? [] : m.entry(entry),
    stepover === undefined ? [] : m.stepover(length(stepover)),
    stepdown === undefined ? [] : m.stepdown(length(stepdown)),
  ]
    .flat()
    .join(', ')
}

export function OptimizeRow({
  plan,
  op,
  units,
  readOnly,
}: {
  plan: PlanDTO
  op: PlanOperationDTO
  units: UnitSystem
  readOnly: boolean
}): React.JSX.Element | null {
  const store = usePlanStore()
  const replica = useReplica()
  const last = usePlanState((s) => s.optimize)
  // the record main holds: `plan` may be a view of it
  const doc = replica.status === 'open' ? replica.doc : undefined
  const record = doc?.plans[plan.id]
  const space = useMemo(() => {
    const loaded = doc === undefined || record === undefined ? undefined : loadedPlanOf(doc, record)
    return loaded === undefined ? undefined : optimizeSpace(loaded, op.id)
  }, [doc, record, op.id])
  if (replica.status !== 'open' || record === undefined || space === undefined) return null
  const why = typeof space === 'string' ? OFF[space] : undefined
  if (typeof space === 'string' && why === undefined) return null

  const own = last?.basis.id === plan.id && last.planOperationId === op.id ? last : undefined
  const running = own?.running
  const fits = own?.basis === record
  const result = fits ? own.result : undefined
  const apply = result?.apply
  const edited = own?.result?.state === 'edited'
  const off: Off | undefined =
    why ??
    (readOnly
      ? 'readOnly'
      : typeof space !== 'string' && !anyToTry(space.space)
        ? 'entered'
        : last?.running !== undefined && running === undefined
          ? 'busy'
          : undefined)

  const { runOptimize, cancelOptimize, applyOptimize, discardOptimize } = store.getState()
  const note =
    off !== undefined
      ? m.off[off].label
      : edited
        ? m.edited
        : result !== undefined
          ? m.none(result.trials)
          : undefined
  const hint = (
    off !== undefined
      ? [m.off[off].hint]
      : edited
        ? [m.editedHint]
        : result === undefined
          ? [m.hint, m.modelHint]
          : [
              ...(apply == null ? [] : [m.changesHint(changes(apply, units))]),
              m.triedHint(result.trials, result.refused),
              m.modelHint,
            ]
  ).join(' ')
  const progress = running?.progress
  return (
    <div className={styles['optimize']} data-testid="optimize">
      <div className={styles['optimizeLine']}>
        {running !== undefined ? (
          <>
            <span className={styles['optimizeText']}>{progress?.label ?? m.starting}</span>
            <Button size="sm" variant="ghost" onClick={cancelOptimize}>
              {m.cancel}
            </Button>
          </>
        ) : result !== undefined && apply != null && off === undefined ? (
          <>
            <span className={styles['optimizeText']} role="status">
              {m.gain(formatDuration(result.before), formatDuration(result.seconds))}
            </span>
            <Button size="sm" onClick={() => void applyOptimize(replica.revision)}>
              {m.apply}
            </Button>
            <Button size="sm" variant="ghost" onClick={discardOptimize}>
              {m.discard}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              disabled={off !== undefined}
              onClick={() => void runOptimize(record, op.id)}
            >
              {m.action}
            </Button>
            {note === undefined ? null : (
              <span className={styles['muted']} role="status">
                {note}
              </span>
            )}
          </>
        )}
        <Info
          label={planMessages.about(m.about)}
          align="end"
          infoId="plan.optimize"
          testId="optimize-info"
        >
          {planTip('optimize', hint)}
        </Info>
      </div>
      {running === undefined ? null : (
        <Progress
          label={m.progress}
          value={progress?.total === undefined ? null : progress.done}
          {...(progress?.total === undefined ? {} : { max: progress.total })}
        />
      )}
      {own?.error === undefined ? null : <ErrorMessage error={own.error} title={m.failed} />}
    </div>
  )
}
