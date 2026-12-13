// Hardening DF694: "Piece: Same as the last run · New piece" in the pre-flight and the setup-change
// prompt. Shown when `run.job.check` refused the start for want of it (rule `pieceUnknown`), with
// what the last run's record holds under it; nothing is chosen at first, and the choice is for
// this start only (run-store `NO_PIECE`). The explanation is behind the (i).
// Doc: docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694,
// docs/conventions/ui.md#run-mode-safety-ui
import { useId } from 'react'
import { runMessages, runTip } from '../../messages/run'
import { LabelInfo, SegmentedControl, TruncatedText } from '../../ui'
import { hhmm } from './machine-state'
import { useRun, useRunStore } from './run-store'
import styles from './Run.module.css'

const m = runMessages.piece

/** "15:02", with the date when it is not today's. */
function endedAt(ms: number, now = new Date()): string {
  const d = new Date(ms)
  return d.toDateString() === now.toDateString()
    ? hhmm(ms)
    : `${d.toLocaleDateString()} ${hhmm(ms)}`
}

export function PieceChoice(): React.JSX.Element | null {
  const store = useRunStore()
  const ask = useRun((s) =>
    s.preflightCheck.state === 'piece' ? s.preflightCheck.ask : s.pieceAsk,
  )
  const piece = useRun((s) => s.piece)
  const factsId = useId()
  if (ask === undefined) return null
  return (
    <div className={styles['startAtThen']} data-piece="">
      <LabelInfo
        as="span"
        className={styles['rowLabel']}
        label={runMessages.about(m.label)}
        info={runTip('piece', m.info)}
      >
        {m.label}
      </LabelInfo>
      <SegmentedControl
        label={m.label}
        size="sm"
        options={[
          { value: 'same', label: m.same },
          { value: 'new', label: m.new },
        ]}
        value={piece}
        onValueChange={(v) => store.getState().setPiece(v)}
        aria-describedby={factsId}
        className={styles['startAtThenChoice']}
      />
      <p id={factsId} className={`${styles['hint']} ${styles['startAtHint']}`}>
        <TruncatedText>
          {m.facts(ask.finished, ask.stopped, ask.at === undefined ? undefined : endedAt(ask.at))}
        </TruncatedText>
      </p>
    </div>
  )
}
