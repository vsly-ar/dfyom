// The pre-flight's question when the present work zero is not this setup's (hardening DF1484): the
// same tick as at a setup change (UXR3), per axis, and the way to that dialog's steps.
// Doc: docs/modes/run.md#the-work-zero-of-another-setup-df1484
import { useMemo } from 'react'
import { runMessages, runTip } from '../../messages/run'
import { Button, Checkbox, Icon, LabelInfo } from '../../ui'
import { useRun, useRunStore, type PreflightCheck } from './run-store'
import { foreignZero, type ZeroAxis } from './zero-owner'
import styles from './Run.module.css'

export interface OtherZero {
  readonly axes: readonly ZeroAxis[]
  /** Another setup's (or file's); else it is not known whose. */
  readonly known: boolean
  readonly gate: string | null
}

/** The axes to ask about for a start of this setup; Z only where the run does not wait for it. */
export function useOtherZero(
  planId: string | undefined,
  setupId: string | undefined,
  check: Exclude<PreflightCheck, { state: 'idle' }> | undefined,
): OtherZero {
  const owners = useRun((s) => s.zeroOwners)
  const status = useRun((s) => s.status)
  const kept = useRun((s) => s.zeroKept)
  // Z is touched off at tool change 1 when the run waits there (UXR3)
  const asksZ = check?.state === 'done' && check.waitsForTool === undefined
  return useMemo(() => {
    if (planId === undefined || setupId === undefined) return { axes: [], known: false, gate: null }
    const got = foreignZero(owners, status, { planId, setupId })
    const axes = got.axes.filter((a) => a !== 'z' || asksZ)
    return {
      axes,
      known: got.known,
      gate: axes.length === 0 || kept ? null : runMessages.setupChange.lastZero.gate,
    }
  }, [owners, status, planId, setupId, asksZ, kept])
}

export function OtherZeroCheck({
  other,
  onSetupChange,
}: {
  other: OtherZero
  /** Opens the setup change's steps (turn the stock, zero again) instead. */
  onSetupChange?: () => void
}): React.JSX.Element | null {
  const store = useRunStore()
  const kept = useRun((s) => s.zeroKept)
  const m = runMessages.setupChange
  if (other.axes.length === 0) return null
  const title = (other.known ? m.otherZero.title : m.otherZero.unknown)(other.axes)
  return (
    <div
      className={styles['notice']}
      data-tone="warning"
      role="group"
      aria-label={title}
      data-other-zero=""
    >
      <Icon name="warning" />
      <div>
        <LabelInfo
          label={runMessages.about(title)}
          info={runTip('workZero', other.known ? m.otherZero.hint : m.otherZero.unknownHint)}
        >
          <strong>{title}</strong>
        </LabelInfo>
        <Checkbox
          label={m.lastZero.tick}
          checked={kept}
          onCheckedChange={(c) => store.getState().setZeroKept(c === true)}
        />
        {onSetupChange === undefined ? null : (
          <Button size="sm" onClick={onSetupChange}>
            {m.otherZero.steps}
          </Button>
        )}
      </div>
    </div>
  )
}
