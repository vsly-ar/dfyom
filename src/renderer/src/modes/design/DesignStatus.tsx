// Design's part of the status bar (task 3.6): the evaluation status ("Updating…" only after
// `--delay-indicator`, an error chip that selects the failing operation) and the warning count,
// which opens the warning list. Doc: docs/conventions/ui.md#evaluation-status-pending-outdated-failed,
// #warnings-and-dfm, #app-shell
import { useEffect, useState } from 'react'
import { designMessages } from '../../messages/design'
import { dfmMessages } from '../../messages/dfm'
import { Icon, Popover, StatusChip, WarningList } from '../../ui'
import { DELAY_INDICATOR_MS } from '../../viewport'
import { useShowInPlan, withShow } from '../design-plan-link'
import {
  designWarningCount,
  designWarningViews,
  useDesignDismissal,
  useSuggestedFixes,
  warningLabels,
} from './design-warnings'
import { useFixIn } from './FeatureInspector'
import styles from './Design.module.css'
import { failingOperation } from './model'
import {
  useDesignEvaluation,
  useDesignPart,
  useDesignSelection,
  useDesignWarnings,
  useModelMatch,
} from './useDesign'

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

export function DesignStatus(): React.JSX.Element | null {
  const part = useDesignPart()
  const evaluation = useDesignEvaluation(part)
  const warnings = useDesignWarnings(part)
  useModelMatch(part, warnings)
  const dismissal = useDesignDismissal(part, warnings.dismissed)
  const [, select] = useDesignSelection()
  const apply = useSuggestedFixes(part)
  const [open, setOpen] = useState(false)
  const fixIn = useFixIn(part)
  const inPlan = useShowInPlan(part)
  const updating = useLate(evaluation?.status === 'pending')
  if (part === undefined) return null
  const status = evaluation?.status
  const ids = part.dto.operations.map((o) => o.id)
  const failedAt =
    status === 'failed' && evaluation?.error ? failingOperation(evaluation.error, ids) : undefined
  const failedName = part.dto.operations.find((o) => o.id === failedAt)?.name
  // UXD-15: the cards of the list it opens; notes (core `info`) are no warnings and are named only
  // when there is nothing else (ui.md § Warnings and DFM, Severity)
  const { warnings: n, notes } = designWarningCount(warnings.warnings, part)

  return (
    <>
      <span className={styles['statusSlot']} aria-live="polite">
        {status === 'failed' ? (
          <button
            type="button"
            className={styles['statusChipButton']}
            onClick={() => {
              if (failedAt !== undefined) select(failedAt)
            }}
          >
            <StatusChip tone="danger">
              {failedName === undefined
                ? designMessages.evaluation.failed
                : designMessages.evaluation.failedAt(failedName)}
            </StatusChip>
          </button>
        ) : updating ? (
          <StatusChip tone="busy">{designMessages.evaluation.updating}</StatusChip>
        ) : status === 'done' ? (
          <span className={styles['srOnly']}>{designMessages.evaluation.done}</span>
        ) : null}
      </span>
      <Popover
        label={dfmMessages.listTitle}
        title={dfmMessages.listTitle}
        side="top"
        open={open}
        onOpenChange={setOpen}
        initialFocus="panel"
        content={
          <div className={styles['statusWarnings']}>
            <WarningList
              labels={warningLabels}
              items={designWarningViews(warnings.warnings, part, {
                apply,
                onSelect: (id) => {
                  select(id)
                  setOpen(false)
                },
                fixIn: (w) => {
                  const fix = fixIn(w)
                  return fix && { ...fix, onApply: () => (fix.onApply(), setOpen(false)) }
                },
                link: (v, w) => withShow(v, 'plan', inPlan(w.operation)),
              })}
              dismissal={dismissal}
              empty={dfmMessages.none}
              {...(warnings.evaluation === 'pending' ? { note: dfmMessages.checksPending } : {})}
            />
          </div>
        }
      >
        <button type="button" className={styles['statusChipButton']}>
          <Icon
            name={n > 0 ? 'warning' : notes > 0 ? 'info' : 'success'}
            className={styles['statusIcon']}
            data-on={n > 0 || undefined}
          />
          {dfmMessages.count(n, notes)}
        </button>
      </Popover>
    </>
  )
}
