// The coordinate tool's on-canvas pieces (hardening DF616–DF618), shared by the 3D view (inside
// drei `Html` overlays, which render outside the app's providers: plain DOM, no Tooltip) and the
// Shape Editor's flat view: the live readout beside the point under the pointer, and a pin, a
// small cross on the point with a leader to its label. The label is a button: a click copies its
// reading ("X 12.500 Y -3.000 Z 0.000", ASCII minus) and selects the pin. Run adds the machine
// coordinates as a second, muted line. Doc: docs/conventions/ui.md#coordinates-df616df619
import {
  pointCoordinates,
  type CoordinateContext,
  type CoordinateFrameKind,
} from '../../../core/geometry/coordinates'
import type { Vec3 } from '../../../core/geometry/model'
import type { UnitSystem } from '../../../core/project/document'
import { snapMessages } from '../messages/snap'
import styles from './CoordinateTool.module.css'

const cm = snapMessages.coordinates

/** What a point reads: its frame's name and values, the copied text, maybe machine coordinates. */
export interface CoordReading {
  /** "Work", "Part" or, in the Shape Editor, the shape frame's name. */
  readonly frame: string
  readonly units: string
  /** "X 12.500 Y −3.000 Z 0.000" */
  readonly text: string
  /** "X 12.500 Y -3.000 Z 0.000", what a click on the pin copies. */
  readonly copy: string
  /** Run, the work offset known: "X −387.500 Y …" in machine coordinates. */
  readonly machine?: string
}

/** A part-frame point of the 3D view read in its context (Design: part; Plan, Run: work). */
export function reading3d(part: Vec3, ctx: CoordinateContext, units: UnitSystem): CoordReading {
  const r = pointCoordinates(part, ctx)
  const frame: CoordinateFrameKind = r.frame
  return {
    frame: cm.frame[frame],
    units: cm.units[units],
    text: cm.values(r.at, units),
    copy: cm.copy(r.at, units),
    ...(r.machine ? { machine: cm.values(r.machine, units) } : {}),
  }
}

/** A flat view's point (2D: X Y) in its frame. */
export function reading2d(
  at: readonly [number, number],
  units: UnitSystem,
  frame: string,
  axes: readonly [string, string] = ['x', 'y'],
): CoordReading {
  return {
    frame,
    units: cm.units[units],
    text: cm.values(at, units, axes),
    copy: cm.copy(at, units, axes),
  }
}

function Lines({ r }: { r: CoordReading }): React.JSX.Element {
  return (
    <>
      <span className={styles['line']}>
        <span className={styles['tag']}>
          {r.frame} · {r.units}
        </span>
        <span data-testid="coord-text">{r.text}</span>
      </span>
      {r.machine !== undefined ? (
        <span className={styles['line']} data-testid="coord-machine">
          <span className={styles['tag']}>{cm.machine}</span>
          <span>{r.machine}</span>
        </span>
      ) : null}
    </>
  )
}

/** The live reading beside the point under the pointer; `at` its screen position (px). */
export function CoordReadout({
  reading,
  at = [0, 0],
  flip = false,
}: {
  reading: CoordReading
  at?: readonly [number, number]
  /** Left of the point (near the view's right edge). */
  flip?: boolean
}): React.JSX.Element {
  return (
    <div
      className={flip ? `${styles['readout']} ${styles['flip']}` : styles['readout']}
      style={{ transform: `translate(${at[0]}px, ${at[1]}px)` }}
      data-testid="coord-readout"
      aria-hidden="true"
    >
      <Lines r={reading} />
    </div>
  )
}

/** A pin at screen point `at`: its cross, the leader and the label button. */
export function CoordPinView({
  reading,
  selected,
  copied,
  at = [0, 0],
  onCopy,
}: {
  reading: CoordReading
  selected: boolean
  /** The label just copied (a short flash). */
  copied: boolean
  at?: readonly [number, number]
  onCopy(): void
}): React.JSX.Element {
  return (
    <div
      className={styles['pin']}
      style={{ transform: `translate(${at[0]}px, ${at[1]}px)` }}
      data-testid="coord-pin"
      data-selected={selected ? '' : undefined}
    >
      <svg className={styles['leader']} width={30} height={30} viewBox="-4 -26 30 30" aria-hidden>
        <path d="M0 0L18 -18" />
        <path className={styles['cross']} d="M-3.5 0H3.5M0 -3.5V3.5" />
      </svg>
      <button
        type="button"
        className={styles['label']}
        aria-label={cm.pinName(reading.frame, reading.text)}
        aria-pressed={selected}
        data-copied={copied ? '' : undefined}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onCopy()
        }}
      >
        <Lines r={reading} />
      </button>
    </div>
  )
}

/**
 * Copies a pin's reading to the clipboard; resolves false when there is none or it refused (the
 * caller announces either, as Connect an agent's Copy does).
 */
export function copyReading(r: CoordReading): Promise<boolean> {
  return (navigator.clipboard?.writeText(r.copy) ?? Promise.reject(new Error('no clipboard'))).then(
    () => true,
    () => false,
  )
}
