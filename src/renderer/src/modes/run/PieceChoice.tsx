// Hardening DF694: "Piece: Same as the last run · New piece" in the pre-flight and the setup-change
// prompt. Shown when `run.job.check` refused the start for want of it (rule `pieceUnknown`), with
// what the last run's record holds under it. DF1223: "Same as the last run" is chosen at first
// (run-store `checkRun`); "New piece" stays chosen until the dialog closes (`newPiece`). The
// explanation is behind the (i).
// Doc: docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694,
// docs/conventions/ui.md#run-mode-safety-ui
import { useId } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages, runTip } from '../../messages/run'
import { Checkbox, Icon, LabelInfo, SegmentedControl, TruncatedText } from '../../ui'
import { formatLength, hhmm, withMinus } from './machine-state'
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

export function PieceChoice({ units }: { units: UnitSystem }): React.JSX.Element {
  return (
    <>
      <Piece />
      <EarlierCut units={units} />
    </>
  )
}

/**
 * DF1186: "Everything before this start is cut": the operator's word where the record cannot tell
 * (shown when the start is refused for it, never ticked at first, for this start only). DF1121:
 * also where the start is allowed, but counts an operation of an earlier app version as not cut.
 * Doc: docs/modes/run-operations.md#start-anyway-hardening-df1186
 */
function EarlierCut({ units }: { units: UnitSystem }): React.JSX.Element | null {
  const store = useRunStore()
  const piece = useRun((s) => s.piece)
  const asked = useRun((s) => s.pieceAsk !== undefined)
  const refused = useRun(
    (s) =>
      s.preflightCheck.state === 'failed' &&
      s.preflightCheck.error.issues.some(
        (i) => i.rule === 'earlierUnfinished' || typeof i.params?.['after'] === 'string',
      ),
  )
  const changed = useRun((s) =>
    s.preflightCheck.state === 'done' ? s.preflightCheck.cutChanged : undefined,
  )
  // DF695: the start is allowed, but an operation it counts on is not known to be finished
  const unfinished = useRun((s) =>
    s.preflightCheck.state === 'done' ? s.preflightCheck.unfinished?.join(', ') : undefined,
  )
  // SF6: the start is in the middle of an operation nothing shows is cut: Start waits for the word
  const uncut = useRun((s) =>
    s.preflightCheck.state === 'done' ? s.preflightCheck.uncut : undefined,
  )
  const said = piece === 'cut'
  const names = changed === undefined || changed.length === 0 ? undefined : changed.join(', ')
  const open = unfinished === undefined || unfinished === '' ? undefined : unfinished
  const openLine =
    open === undefined ? null : (
      <div className={styles['notice']} data-tone="warning" role="note" data-earlier-unfinished="">
        <Icon name="warning" />
        <span>{m.unfinished(open)}</span>
      </div>
    )
  // a new piece has nothing cut in it
  if (piece === 'new') return openLine
  if (!said && !refused && names === undefined && open === undefined && uncut === undefined)
    return null
  return (
    <div data-earlier-cut="">
      {uncut === undefined ? null : (
        <div className={styles['notice']} data-tone="warning" role="note" data-uncut="">
          <Icon name="warning" />
          <span>
            {m.uncut(
              uncut.operation,
              uncut.from,
              uncut.to,
              uncut.z === undefined ? undefined : withMinus(formatLength(uncut.z, units)),
              runMessages.dro.units[units],
            )}
          </span>
        </div>
      )}
      {openLine}
      {names === undefined ? null : (
        <p className={styles['hint']}>
          <TruncatedText>{m.cutChanged(names)}</TruncatedText>
        </p>
      )}
      <LabelInfo label={runMessages.about(m.allCut)} info={runTip('piece', m.allCutHint)}>
        <Checkbox
          label={m.allCut}
          checked={said}
          onCheckedChange={(c) =>
            store.getState().setPiece(c === true ? 'cut' : asked ? 'same' : undefined)
          }
        />
      </LabelInfo>
    </div>
  )
}

function Piece(): React.JSX.Element | null {
  const store = useRunStore()
  const ask = useRun((s) => s.pieceAsk)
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
        // the operator's word (`EarlierCut`) is about the same piece
        value={piece === 'cut' ? 'same' : piece}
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
