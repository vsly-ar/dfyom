// The bed hole pattern's 2D preview (hardening DF198 BH1): the travel rectangle seen from above
// (front at the bottom, X to the right), the marked work area dashed, every hole with its label on
// hover, left-out holes as dashed rings. A click on a grid hole leaves it out or brings it back
// (the Left out field is the keyboard way). The caption names the hovered hole, else a short
// label whose (i) explains the preview (hardening DF228 RL10, labels not sentences).
// Doc: docs/modes/bed-hole-pattern.md#ui-sketch
import { useState } from 'react'
import type { BedHole } from '../../../core/library/bed'
import type { UnitSystem } from '../../../core/project/document'
import { lengthSource } from '../messages/dfm'
import { libraryMessages } from '../messages/library'
import { Info } from '../ui'
import styles from './BedHoles.module.css'

const B = libraryMessages.machine.bed

export interface PreviewHole extends BedHole {
  /** A grid hole (it can be left out). */
  readonly grid: boolean
  readonly omitted: boolean
}

export function BedPreview({
  travel,
  workArea,
  holes,
  holeDiameter,
  units,
  onToggle,
}: {
  /** The travel's X and Y lengths (mm). */
  travel: readonly [number, number]
  /** The usable stretch per axis from the travel's left/front ends, when marked (mm). */
  workArea?: { x: readonly [number, number]; y: readonly [number, number] } | undefined
  holes: readonly PreviewHole[]
  /** Drawn size (mm); small holes still show. */
  holeDiameter: number | undefined
  units: UnitSystem
  onToggle: (label: string) => void
}): React.JSX.Element {
  const [hover, setHover] = useState<PreviewHole | undefined>(undefined)
  const [tx, ty] = travel
  const xs = [0, tx, ...holes.map((h) => h.x)]
  const ys = [0, ty, ...holes.map((h) => h.y)]
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const span = Math.max(maxX - minX, maxY - minY, 1)
  const pad = span * 0.04
  const w = maxX - minX + 2 * pad
  const h = maxY - minY + 2 * pad
  // the front (Y min) at the bottom: SVG y grows downward
  const sx = (x: number) => x - minX + pad
  const sy = (y: number) => maxY - y + pad
  const r = Math.max((holeDiameter ?? 0) / 2, span * 0.006)
  const stroke = span * 0.003
  const shown = holes.filter((x) => !x.omitted).length
  const len = (mm: number) => lengthSource(mm, units)
  return (
    <figure className={styles['preview']}>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={B.previewLabel(shown, len(tx), len(ty))}
        className={styles['svg']}
        style={{ strokeWidth: stroke }}
        onMouseLeave={() => setHover(undefined)}
      >
        <rect
          x={sx(0)}
          y={sy(ty)}
          width={tx}
          height={ty}
          className={styles['travel']}
          data-bed-travel=""
        />
        {workArea === undefined ? null : (
          <rect
            x={sx(workArea.x[0])}
            y={sy(workArea.y[1])}
            width={Math.max(0, workArea.x[1] - workArea.x[0])}
            height={Math.max(0, workArea.y[1] - workArea.y[0])}
            className={styles['workArea']}
            style={{ strokeDasharray: `${stroke * 4} ${stroke * 3}` }}
            data-bed-work-area=""
          />
        )}
        {holes.map((x) => (
          <circle
            key={x.label}
            cx={sx(x.x)}
            cy={sy(x.y)}
            r={r}
            className={styles['hole']}
            data-hole={x.label}
            data-omitted={x.omitted || undefined}
            data-hover={hover?.label === x.label || undefined}
            style={x.omitted ? { strokeDasharray: `${stroke * 2} ${stroke * 2}` } : undefined}
            onMouseEnter={() => setHover(x)}
            onClick={x.grid ? () => onToggle(x.label) : undefined}
          >
            <title>{x.label}</title>
          </circle>
        ))}
      </svg>
      <figcaption className={styles['caption']}>
        <span aria-live="polite">
          {hover === undefined
            ? B.previewShort
            : B.previewHole(hover.label, len(hover.x), len(hover.y), hover.omitted)}
        </span>
        <Info label={B.previewAbout} align="start">
          {B.previewHint}
        </Info>
      </figcaption>
    </figure>
  )
}
