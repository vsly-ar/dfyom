// The live clearance chip under the Position table (hardening DF133 RW5, Q192): "Clear: 14 mm to
// Toe clamp 2 (collet nut)", the nearest item to the tool and holder at the current position,
// neutral, amber under 2 × margin ("Close: …", RW6), red at or within the margin ("Within the margin: …"); updated
// with each status report. The chip itself is not live: a visually hidden polite status says the
// item and its colour only, so a screen reader hears a change of item or colour, not every report.
// Absent while the guard cannot vouch for the items (the status line above says why). DF213:
// amber or red with the guard on, "Turn the guard off" beside it (the Jog menu's switch as a
// deliberate click, no hotkey): a tool kept inside the margin on purpose has a way out here.
// Doc: docs/modes/run-workholding.md#live-clearance, #implementation-rw5, #implementation-df213
import { useId } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import { lengthSource } from '../../messages/dfm'
import { runMessages } from '../../messages/run'
import { Button } from '../../ui'
import { useRunStore } from './run-store'
import { useLiveClearance } from './useLiveClearance'
import styles from './Run.module.css'

const g = runMessages.guard

export function ClearanceChip({
  units,
  warnOnly = false,
}: {
  units: UnitSystem
  /** DF1674: in the active run only a clearance to look at (amber, red) shows. */
  warnOnly?: boolean
}): React.JSX.Element | null {
  const live = useLiveClearance()
  const store = useRunStore()
  const hintId = useId()
  if (live === undefined) return null
  const n = live.clearance.nearest
  if (warnOnly && n.tone === 'clear') return null
  // to 0.1 mm: the status reports 0.001 mm, the chip is a glance
  const gap = lengthSource(Math.round(n.gap * 10) / 10, units)
  const part = g.part[n.part]
  const offered = live.on && n.tone !== 'clear'
  return (
    <>
      <div className={styles['guardRow']}>
        <p className={styles['clearance']} data-clearance={n.tone} data-item={n.itemId}>
          {n.tone === 'inside'
            ? g.clearanceInside(gap, n.item, part)
            : n.tone === 'close'
              ? g.clearanceClose(gap, n.item, part)
              : g.clearance(gap, n.item, part)}
        </p>
        {offered ? (
          <>
            <Button
              size="sm"
              aria-describedby={hintId}
              onClick={() => store.getState().setGuardOff(true)}
            >
              {g.turnOff}
            </Button>
            <span id={hintId} hidden>
              {g.turnOffHint}
            </span>
          </>
        ) : null}
      </div>
      <p className={styles['srOnly']} role="status">
        {g.clearanceSays[n.tone](n.item)}
      </p>
    </>
  )
}
