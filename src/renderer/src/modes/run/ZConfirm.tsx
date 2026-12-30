// Hardening DF1675 (RS7): under the current tool: the operator confirms that the tip of the tool
// shown is at the live Z zero, and takes it back with the same button. Main keeps and clears it;
// here it is only shown, and asked for with the values on the screen, so main refuses it when they
// are not live any more. Disabled, it says what is missing.
// Doc: docs/modes/run.md#z0-confirmed-df1675
import { useId } from 'react'
import { spindleToolKey } from '../../../../core/run/spindle-tool'
import { zRefusal } from '../../../../core/run/z-confirmed'
import { runMessages, runTips } from '../../messages/run'
import { Button, Icon, LabelInfo, Tooltip } from '../../ui'
import { activeJob } from './machine-state'
import { useRun, useRunStore, type RunState } from './run-store'
import type { RunWorkholding } from './useRunWorkholding'
import styles from './Run.module.css'

const m = runMessages.zConfirm

/** Why Z0 of the tool shown (`key`) cannot be confirmed now, as main will say. */
function refusalNow(s: RunState, key: string | undefined) {
  const { status } = s
  const job = activeJob(status)
  const waits = job?.phase === 'toolChange'
  const known = waits || status.toolInSpindle?.tool?.key === key
  return zRefusal(
    status,
    key === undefined || !known ? undefined : { key, name: '' },
    job === undefined ? undefined : { waits, zUnset: job.zUnset !== undefined },
  )
}

export function ZConfirm({
  plan,
  setup,
  tool,
}: Pick<RunWorkholding, 'plan' | 'setup'> & {
  tool: NonNullable<RunWorkholding['tool']>
}): React.JSX.Element {
  const store = useRunStore()
  const reasonId = useId()
  const copy = plan.dto.snapshots.find((s) => s.id === tool.toolId)
  const key = copy === undefined ? undefined : spindleToolKey(copy, [tool.stickout])
  const confirmed = useRun(({ status: { zConfirmed: z } }) => {
    return (
      z !== undefined && z.planId === plan.dto.id && z.setupId === setup.id && z.tool.key === key
    )
  })
  const why = useRun((s) => refusalNow(s, key))
  const reason = confirmed || why === undefined ? undefined : m.why[why]
  return (
    <LabelInfo
      as="span"
      className={styles['zConfirm']}
      label={runMessages.about(m.confirmed)}
      info={runTips.zConfirm}
    >
      <span data-run-target="">
        <Tooltip content={confirmed ? m.takeBack : m.confirm} line={reason}>
          <Button
            size="sm"
            data-z-confirmed={confirmed ? '' : undefined}
            icon={confirmed ? <Icon name="check" /> : undefined}
            aria-disabled={reason === undefined ? undefined : true}
            {...(reason === undefined ? {} : { 'aria-describedby': reasonId })}
            onClick={() => {
              const s = store.getState()
              if (confirmed) return void s.unconfirmZ()
              // asked again: the status may be newer than the screen
              if (key === undefined || refusalNow(s, key) !== undefined) return
              void s.confirmZ({ planId: plan.dto.id, setupId: setup.id, tool: key })
            }}
          >
            {confirmed ? m.confirmed : m.confirm}
          </Button>
        </Tooltip>
        {reason === undefined ? null : (
          <span id={reasonId} className={styles['srOnly']}>
            {reason}
          </span>
        )}
      </span>
    </LabelInfo>
  )
}
