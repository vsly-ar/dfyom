// AC6 (proposal-adaptive-clearing.md § Simulation and drawing, Learning): the adaptive pass's
// views behind the Feeds tab's Optimal load (i), from the pass's own values through the core
// functions the program uses: the `sketch` of the optimal load (the tool disc over the cut, the
// crescent it takes, the engaged arc, a_e and φ from `engagementAngle`) and the `chart` of chip
// thinning (the chip along the engaged arc at the programmed chip load against a slot's at the
// chip load: the feed raised by `rctf` so the thickest chip is the slot's).
// Doc: docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
import { rctf } from '../../../core/feeds-speeds/formulas'
import type { UnitSystem } from '../../../core/project/document'
import { engagementAngle } from '../../../core/toolpath/wall-engagement'
import { explainMessages } from '../messages/explain'
import { Chart, Diagram, DimArrow, Label, usePx, type ChartMark } from '../ui/explain'
import { len, lenUnit } from './format'
import styles from './views.module.css'

const m = explainMessages.adaptive
const DEG = 180 / Math.PI

export interface AdaptiveInput {
  /** The tool's cutting diameter D (mm). */
  readonly diameter: number
  /** The optimal load a_e (mm): the pass's stepover. */
  readonly ae: number
  /** The programmed chip load (mm per tooth: feed ÷ (rpm × flutes)); absent: unknown. */
  readonly chipLoad?: number
}

/** The engagement angle φ (degrees) of a straight cut at the optimal load (the generator's limit). */
export const optimalLoadAngle = (p: Pick<AdaptiveInput, 'diameter' | 'ae'>): number =>
  engagementAngle(Math.min(p.ae, p.diameter), p.diameter / 2) * DEG

/** The chip-thinning factor at the optimal load (F3: 1 at a_e ≥ D/2). */
export const thinning = (p: Pick<AdaptiveInput, 'diameter' | 'ae'>): number =>
  rctf(p.ae, p.diameter)

/**
 * The optimal load sketch: the tool from the top moving up, the earlier wall a_e inside its edge,
 * the crescent it cuts, the engaged arc (amber), a_e and Ø dimensioned, φ at the centre.
 */
export function OptimalLoadSketch({
  input,
  units,
}: {
  input: AdaptiveInput
  units: UnitSystem
}): React.JSX.Element {
  const D = input.diameter
  const R = D / 2
  const ae = Math.min(input.ae, D)
  const phi = optimalLoadAngle(input)
  const unit = lenUnit(units)
  const box = {
    x: -R - 0.55 * D,
    y: -R - 0.5 * D,
    width: 2 * R + 1.4 * D,
    height: 2 * R + 0.95 * D,
  }
  return (
    <Diagram
      box={box}
      label={m.loadAlt({
        ae: len(ae, units),
        share: Math.round((100 * ae) / D),
        phi: Math.round(phi),
        d: len(D, units),
        unit,
      })}
      maxHeight={200}
    >
      <LoadBody D={D} ae={ae} phi={phi} aeText={m.ae(len(ae, units))} dText={m.d(len(D, units))} />
    </Diagram>
  )
}

function LoadBody({
  D,
  ae,
  phi,
  aeText,
  dText,
}: {
  D: number
  ae: number
  phi: number
  aeText: string
  dText: string
}): React.JSX.Element {
  const px = usePx()
  const R = D / 2
  const top = -R - 0.35 * D
  const bottom = R + 0.3 * D
  const right = R + 0.75 * D
  const wall = R - ae
  const a = (phi / DEG) as number
  // y down: an angle θ from +X toward the feed (up) is at (R cos θ, −R sin θ)
  const arcEnd: [number, number] = [R * Math.cos(a), -R * Math.sin(a)]
  const large = phi > 180 ? 1 : 0
  // the material: the earlier wall ahead of the tool, the new wall behind it, the crescent
  // between them the tool takes now
  const material =
    `M${wall} ${top}H${right}V${bottom}H${R}V0` +
    `A${R} ${R} 0 ${large} 0 ${arcEnd[0]} ${arcEnd[1]}L${wall} ${top}Z`
  const r = 0.42 * R
  return (
    <g strokeWidth={px}>
      <path className={styles['stock']} d={material} />
      <Label at={[R + 0.05 * D, 0.6 * R]} anchor="start" tone="muted" halo>
        {m.material}
      </Label>
      <circle className={styles['bit']} cx={0} cy={0} r={R} />
      <path
        className={styles['engaged']}
        d={`M${R} 0A${R} ${R} 0 ${large} 0 ${arcEnd[0]} ${arcEnd[1]}`}
        strokeWidth={3 * px}
        data-testid="optimal-load-arc"
      />
      {/* φ at the centre, from the wall's normal (+X) to the arc's end */}
      <path
        className={styles['travel']}
        d={`M0 0L${R} 0M0 0L${arcEnd[0]} ${arcEnd[1]}`}
        strokeDasharray={`${2 * px} ${2 * px}`}
      />
      <path
        className={styles['angle']}
        d={`M${r} 0A${r} ${r} 0 0 0 ${r * Math.cos(a)} ${-r * Math.sin(a)}`}
      />
      <Label
        at={[r * 1.15 * Math.cos(a / 2) + 2 * px, -r * 1.15 * Math.sin(a / 2) - 6 * px]}
        anchor="start"
        tone="highlight"
        halo
      >
        {m.phi(Math.round(phi))}
      </Label>
      {/* the feed: up */}
      <path
        className={styles['travel']}
        d={`M${-R - 0.25 * D} ${0.3 * R}V${-0.6 * R}M${-R - 0.25 * D - 0.06 * D} ${-0.6 * R + 0.1 * D}L${-R - 0.25 * D} ${-0.6 * R}L${-R - 0.25 * D + 0.06 * D} ${-0.6 * R + 0.1 * D}`}
      />
      <Label at={[-R - 0.25 * D, 0.3 * R + 12 * px]} tone="muted">
        {m.feed}
      </Label>
      <DimArrow from={[wall, top + 0.1 * D]} to={[R, top + 0.1 * D]} label={aeText} />
      <DimArrow
        from={[R, bottom - 0.08 * D]}
        to={[-R, bottom - 0.08 * D]}
        label={dText}
        tone="muted"
      />
    </g>
  )
}

/**
 * The chip thinning chart: the chip along the engaged angle θ (0 at the wall's normal) for a slot
 * at the chip load and for the pass at its programmed chip load; the thickest adaptive chip, at φ,
 * is the slot's. Absent a chip load: nothing to draw.
 */
export function ChipThinningChart({
  input,
  units,
}: {
  input: AdaptiveInput
  units: UnitSystem
}): React.JSX.Element | null {
  const fzProg = input.chipLoad
  if (fzProg === undefined || !(fzProg > 0)) return null
  const phi = optimalLoadAngle(input)
  const k = thinning(input)
  const fz = fzProg / k
  const scale = units === 'inch' ? 1 / 25.4 : 1
  const at = (deg: number, h: number) => [deg, h * Math.sin(deg / DEG) * scale] as const
  const slot = Array.from({ length: 37 }, (_, i) => at(i * 5, fz))
  const steps = Math.max(2, Math.ceil(phi / 2))
  const adaptive = Array.from({ length: steps + 1 }, (_, i) => at((phi * i) / steps, fzProg))
  const yMax = Math.max(fz, fzProg * Math.sin(Math.min(90, phi) / DEG)) * scale * 1.35
  const unit = lenUnit(units)
  const marks: ChartMark[] = [
    {
      kind: 'band',
      axis: 'y',
      from: fz * scale * 0.985,
      to: fz * scale * 1.015,
      label: m.chipLoad(chip(fz, units), unit),
      tone: 'muted',
    },
    { kind: 'line', points: slot, label: m.slotLine(chip(fz, units), unit), tone: 'muted' },
    {
      kind: 'line',
      points: adaptive,
      label: m.adaptiveLine(chip(fzProg, units), unit, k),
      tone: 'accent',
    },
    { kind: 'marker', at: Math.round(phi), label: m.phiMarker },
  ]
  return (
    <div className={styles['chipChart']} data-testid="chip-thinning-chart">
      <Chart
        label={m.chipAlt(k)}
        x={{ min: 0, max: 180, unit: '°', title: m.angleAxis }}
        y={{ min: 0, max: yMax, unit, title: m.chipAxis }}
        marks={marks}
      />
      <p className={styles['chipKey']} aria-hidden="true">
        <span data-tone="muted">{m.slotKey}</span>
        <span data-tone="accent">{m.adaptiveKey(k)}</span>
      </p>
    </div>
  )
}

/** A chip thickness in the display unit: mm to 3 decimals, inches to 4. */
const chip = (mm: number, units: UnitSystem): string =>
  units === 'inch' ? explainMessages.num(mm / 25.4, 4) : explainMessages.num(mm, 3)
