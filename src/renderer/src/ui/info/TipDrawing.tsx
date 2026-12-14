// Small drawings a help tip can show under its text (`HelpTip.drawing`): line art in the tooltip's
// own colour, hidden from speech (the tip's text says the same).
// Doc: docs/conventions/info-tips.md#anatomy
import { cornerReliefMessages } from '../../messages/corner-reliefs'
import type { HelpTip } from './help-tip'
import styles from './HelpTip.module.css'

/**
 * A routed corner with its relief (seen from the top, the pocket below right) and the square mate
 * in it, dashed. Corner reliefs: docs/modes/corner-reliefs.md#ui.
 */
const DRAWINGS: Readonly<
  Record<NonNullable<HelpTip['drawing']>, readonly { label: string; cut: string; mate: string }[]>
> = {
  cornerRelief: [
    // circle of radius 8 through the corner (14, 14), its centre on the bisector
    {
      label: cornerReliefMessages.kinds.dogbone,
      cut: 'M14 42V25.3A8 8 0 0 1 25.3 14H62',
      mate: 'M16 42V16H62',
    },
    // circle of radius 8 centred on the upper wall
    {
      label: cornerReliefMessages.kinds.tbone,
      cut: 'M14 42V14A8 8 0 0 1 30 14H62',
      mate: 'M16 42V16H62',
    },
  ],
}

export function TipDrawing({ name }: { name: NonNullable<HelpTip['drawing']> }): React.JSX.Element {
  return (
    <span className={styles['drawings']} aria-hidden="true" data-tip-drawing={name}>
      {DRAWINGS[name].map((d) => (
        <span key={d.label} className={styles['drawing']}>
          <svg viewBox="0 0 66 44" width="99" height="66" fill="none">
            <path d={d.cut} stroke="currentColor" strokeWidth="1.5" />
            <path d={d.mate} stroke="currentColor" strokeDasharray="2.5 2" opacity="0.6" />
          </svg>
          {d.label}
        </span>
      ))}
    </span>
  )
}
