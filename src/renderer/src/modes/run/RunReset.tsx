// Reset (immediate): `0x18` at once, in every connected state, never confirmed (docs/modes/run.md#safety).
// It sits in the navigator's Connection row, outside what folds and scrolls, and in the main toolbar
// beside Stop while Run's navigator is closed (hardening DF1674 RS1): one of the two always shows it.
// Doc: docs/modes/run-layout.md#connection-row-df1674
import { useId } from 'react'
import { runMessages } from '../../messages/run'
import { Button, Tooltip } from '../../ui'
import { isConnected } from './machine-state'
import { useRun, useRunStore } from './run-store'
import styles from './Run.module.css'

/** Shows nothing without a connection: no reset reaches the machine. `large`: the toolbar's. */
export function RunReset({ large = false }: { large?: boolean }): React.JSX.Element | null {
  const store = useRunStore()
  const connected = useRun((s) => isConnected(s.status))
  const why = useId()
  if (!connected) return null
  const c = runMessages.controls
  return (
    <>
      <Tooltip
        content={c.reset}
        line={runMessages.controlTips.reset}
        side={large ? 'bottom' : 'top'}
      >
        <Button
          size={large ? 'lg' : 'sm'}
          variant="danger"
          // above every overlay like Stop: a tool change's window never takes it out of reach
          className={`${styles['resetButton']} ${styles['aboveOverlays']}`}
          data-safety=""
          aria-label={c.reset}
          aria-describedby={why}
          onClick={() => void store.getState().reset()}
        >
          {c.resetShort}
        </Button>
      </Tooltip>
      <span id={why} hidden>
        {c.resetHint}
      </span>
    </>
  )
}
