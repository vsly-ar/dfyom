// Small drawings a help tip can show under its text (`HelpTip.drawing`): line art in the tooltip's
// own colour, hidden from speech (the tip's text says the same).
// Doc: docs/conventions/info-tips.md#anatomy
import { cornerReliefMessages } from '../../messages/corner-reliefs'
import { reliefDrawing } from '../icons/field/cornerRelief'
import type { HelpTip } from './help-tip'
import styles from './HelpTip.module.css'

const CORNER = { c: 14, r: 8, right: 62, bottom: 42, gap: 2 }

/** Corner reliefs (the mate dashed): docs/modes/corner-reliefs.md#ui. */
const DRAWINGS: Readonly<
  Record<NonNullable<HelpTip['drawing']>, readonly { label: string; cut: string; mate: string }[]>
> = {
  cornerRelief: [
    { label: cornerReliefMessages.kinds.dogbone, ...reliefDrawing('dogbone', CORNER) },
    { label: cornerReliefMessages.kinds.tbone, ...reliefDrawing('tbone', CORNER) },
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
