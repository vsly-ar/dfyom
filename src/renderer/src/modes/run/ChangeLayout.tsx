// Hardening DF206/DF207: the layout of the tool-change dialog and the setup-change prompt: jog and
// Z zero controls in the left column, the steps as cards on the right (each with its important part
// bold), the last card also holding what continuing does and a short note (e.g. where DFYOM saved
// the run). One column below 640 px. Doc: docs/modes/run.md#tool-and-setup-change-dialogs-df206
import type { ReactNode } from 'react'
import type { StepCard } from '../../messages/run'
import styles from './Run.module.css'

export function ChangeLayout({
  controls,
  controlsLabel,
  children,
}: {
  /** The left column: jog pad, touch-off spot, Z zero, Probe Z. */
  controls: ReactNode
  controlsLabel: string
  /** The right column: notices, the picture, the cards. */
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className={styles['changeLayout']}>
      <section className={styles['changeControls']} aria-label={controlsLabel}>
        {controls}
      </section>
      <div className={styles['changeSteps']}>{children}</div>
    </div>
  )
}

/**
 * A card: its words, and (SO5) controls under them; `optional` marks a step that may be skipped
 * (its number dashed).
 */
export type StepCardView = StepCard & { readonly extra?: ReactNode; readonly optional?: boolean }

/**
 * The steps as cards, numbered by the list; `last` is put under the last card (an inline warning,
 * the start's reason) and `note` is the last card's short note line.
 */
export function StepCards({
  cards,
  label,
  last,
  note,
}: {
  cards: readonly StepCardView[]
  label: string
  last?: ReactNode
  note?: ReactNode
}): React.JSX.Element {
  return (
    <ol className={styles['stepCards']} aria-label={label}>
      {cards.map((c, i) => {
        const isLast = i === cards.length - 1
        return (
          <li
            key={c.bold}
            className={styles['stepCard']}
            data-last={isLast || undefined}
            data-optional={c.optional === true || undefined}
          >
            <span className={styles['stepNo']} aria-hidden="true">
              {i + 1}
            </span>
            <div className={styles['stepBody']}>
              <p>
                <strong>{c.bold}</strong>
                {c.rest}
              </p>
              {c.extra}
              {isLast ? last : null}
              {isLast && note !== undefined && note !== null ? (
                <p className={styles['stepNote']} data-step-note="">
                  {note}
                </p>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
