// Hardening DF694: "Piece: Same as the last run · New piece" in the pre-flight and the setup-change
// prompt. Shown when `run.job.check` refused the start for want of it (rule `pieceUnknown`), with
// what the last run's record holds under it. DF1223: "Same as the last run" is chosen at first after
// a run that did not finish, else neither (DF1692, run-store `checkRun`); "New piece" stays chosen until the dialog closes (`newPiece`). The
// explanation is behind the (i).
// Doc: docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694,
// docs/conventions/ui.md#run-mode-safety-ui
import { useId } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages, runTip } from '../../messages/run'
import { Button, Checkbox, Icon, LabelInfo, SegmentedControl, TruncatedText } from '../../ui'
import { formatLength, hhmm, withMinus } from './machine-state'
import { pieceAskOf, useRun, useRunStore, type PreflightCheck } from './run-store'
import styles from './Run.module.css'

const m = runMessages.piece

/** "15:02", with the date when it is not today's. */
function endedAt(ms: number, now = new Date()): string {
  const d = new Date(ms)
  return d.toDateString() === now.toDateString()
    ? hhmm(ms)
    : `${d.toLocaleDateString()} ${hhmm(ms)}`
}

/** What Start waits for here: the word on cuts not known to be made (SF6), or changed (DF1629). */
export function pieceGate(check: PreflightCheck | undefined): string | null {
  if (check?.state === 'failed' && pieceAskOf(check.error) !== undefined) return m.pieceGate
  if (check?.state !== 'done') return null
  if (check.uncut !== undefined) return m.uncutGate
  return (check.edited?.length ?? 0) > 0 ? m.editedGate : null
}

/** Which question `pieceGate` asks. */
export const pieceAskOfCheck = (check: PreflightCheck | undefined): 'uncut' | 'piece' =>
  check?.state === 'done' && check.uncut !== undefined ? 'uncut' : 'piece'

/** `startIn`: the setup whose changed operation can be started at from here (DF1629). */
export function PieceChoice({
  units,
  startIn,
}: {
  units: UnitSystem
  startIn?: string | undefined
}): React.JSX.Element {
  return (
    <>
      <Piece />
      <EarlierCut units={units} startIn={startIn} />
    </>
  )
}

/**
 * DF1186: "Everything before this start is cut": the operator's word where the record cannot tell
 * (shown when the start is refused for it, never ticked at first, for this start only). DF1121:
 * also where the start is allowed, but counts an operation of an earlier app version as not cut.
 * Doc: docs/modes/run-operations.md#start-anyway-hardening-df1186
 */
function EarlierCut({
  units,
  startIn,
}: {
  units: UnitSystem
  startIn: string | undefined
}): React.JSX.Element | null {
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
  // DF1629: finished by the last run, and the plan cuts it otherwise now: Start waits for the word
  const edited =
    useRun((s) => (s.preflightCheck.state === 'done' ? s.preflightCheck.edited : undefined)) ?? []
  const said = piece === 'cut'
  const names = changed === undefined || changed.length === 0 ? undefined : changed.join(', ')
  // (named once: a changed one is not known to be finished either)
  const rest = unfinished?.split(', ').filter((n) => !edited.some((e) => e.label === n))
  const open = rest === undefined || rest.join('') === '' ? undefined : rest.join(', ')
  const restart = edited.find((e) => e.setupId === startIn)
  const openLine =
    open === undefined ? null : (
      <div className={styles['notice']} data-tone="warning" role="note" data-earlier-unfinished="">
        <Icon name="warning" />
        <span>{m.unfinished(open)}</span>
      </div>
    )
  // a new piece has nothing cut in it
  if (piece === 'new') return openLine
  if (
    !said &&
    !refused &&
    names === undefined &&
    open === undefined &&
    uncut === undefined &&
    edited.length === 0
  )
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
            {uncut.since === undefined ? null : ` · ${uncut.since}`}
          </span>
        </div>
      )}
      {edited.length === 0 ? null : (
        <div className={styles['notice']} data-tone="warning" role="note" data-edited-cut="">
          <Icon name="warning" />
          <div>
            <p className={styles['why']}>{m.edited(edited.map((e) => e.label).join(', '))}</p>
            {restart === undefined ? null : (
              <div>
                <Button size="sm" onClick={() => store.getState().openResume(restart.id)}>
                  {m.startAt(restart.label)}
                </Button>
              </div>
            )}
          </div>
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
      {ask.finished === '' && ask.stopped === '' ? null : (
        <p id={factsId} className={`${styles['hint']} ${styles['startAtHint']}`}>
          <TruncatedText>
            {m.facts(ask.finished, ask.stopped, ask.at === undefined ? undefined : endedAt(ask.at))}
          </TruncatedText>
        </p>
      )}
    </div>
  )
}
