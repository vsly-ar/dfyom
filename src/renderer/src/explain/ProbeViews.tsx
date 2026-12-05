// Hardening DF228 RL5: the Probe Z (i)'s views. `PlateSketch` (`sketch`): the bit over the touch
// plate on the stock, Z0 on the stock top, the plate's thickness and the retract from the machine
// profile and the probe defaults, drawn in mm (the plate and the retract to scale with each other).
// `ProbeCycleAnim` (`anim`): seek down to the plate, back off, the slow touch that measures, retract;
// with the feeds the probe command uses (`PROBE_DEFAULTS`, the same numbers it sends).
// Doc: docs/conventions/info-tips.md#adoption (Probe Z), docs/modes/run-probing.md
import type { UnitSystem } from '../../../core/project/document'
import { PROBE_DEFAULTS } from '../../../core/run/host/protocol'
import { explainMessages } from '../messages/explain'
import { Anim, Diagram, DimChain, Label, usePx } from '../ui/explain'
import { ease, feed, feedUnit, len, lenUnit, mix, within } from './format'
import styles from './views.module.css'

const m = explainMessages.probe

/** The probe cycle the Z touch plate runs (mm, mm/min): the probe command's defaults. */
export interface ProbeCycle {
  readonly seek: number
  readonly slow: number
  readonly backOff: number
  readonly retract: number
}

export const PROBE_CYCLE: ProbeCycle = {
  seek: PROBE_DEFAULTS.feed,
  slow: PROBE_DEFAULTS.slowFeed,
  backOff: PROBE_DEFAULTS.backOff,
  retract: PROBE_DEFAULTS.retract,
}

/** Stock drawn under the plate (mm; not to scale, only a base). */
const STOCK = 10
const BIT_W = 8
const BIT_H = 24
const PLATE = { x: 22, w: 36 }

function Scene({
  thickness,
  tip,
  children,
}: {
  thickness: number
  /** The bit's tip, mm above the stock top. */
  tip: number
  children?: React.ReactNode
}): React.JSX.Element {
  const px = usePx()
  const bitX = PLATE.x + PLATE.w / 2 - BIT_W / 2
  return (
    <g strokeWidth={px}>
      <rect className={styles['stock']} x={0} y={0} width={80} height={STOCK} />
      <Label at={[4, STOCK / 2]} anchor="start" tone="muted">
        {m.stock}
      </Label>
      <rect
        className={styles['plate']}
        x={PLATE.x}
        y={-thickness}
        width={PLATE.w}
        height={thickness}
      />
      <rect className={styles['bit']} x={bitX} y={-tip - BIT_H} width={BIT_W} height={BIT_H} />
      <line className={styles['zero']} x1={-4} y1={0} x2={84} y2={0} strokeWidth={1.5 * px} />
      <Label at={[-6, 0]} anchor="end" tone="highlight">
        {m.z0}
      </Label>
      {children}
    </g>
  )
}

export function PlateSketch({
  thickness,
  units,
  cycle = PROBE_CYCLE,
}: {
  /** The touch plate's thickness (mm, machine profile). */
  thickness: number
  units: UnitSystem
  cycle?: ProbeCycle
}): React.JSX.Element {
  const unit = lenUnit(units)
  const t = len(thickness, units)
  const r = len(cycle.retract, units)
  const top = thickness + cycle.retract + BIT_H + 4
  return (
    <Diagram
      box={{ x: -22, y: -top, width: 160, height: top + STOCK + 2 }}
      label={m.sketchAlt(t, r, unit)}
      maxHeight={180}
    >
      <Scene thickness={thickness} tip={thickness + cycle.retract}>
        <DimChain
          at={PLATE.x + PLATE.w + 8}
          stops={[-thickness - cycle.retract, -thickness, 0]}
          spans={[{ label: m.retract(r, unit), tone: 'muted' }, { label: m.plate(t, unit) }]}
          side="right"
        />
      </Scene>
    </Diagram>
  )
}

/** The bit's tip above the stock top at `t` of one loop (mm), and the phase it is in. */
export function probeTip(
  t: number,
  thickness: number,
  cycle: ProbeCycle,
): { tip: number; phase: 'seek' | 'backOff' | 'slow' | 'retract' } {
  const start = thickness + 10
  const touch = thickness
  if (t < 0.4) return { tip: mix(start, touch, ease(within(t, 0.05, 0.4))), phase: 'seek' }
  if (t < 0.5)
    return { tip: mix(touch, touch + cycle.backOff, ease(within(t, 0.42, 0.5))), phase: 'backOff' }
  if (t < 0.8)
    return { tip: mix(touch + cycle.backOff, touch, within(t, 0.52, 0.8)), phase: 'slow' }
  return { tip: mix(touch, touch + cycle.retract, ease(within(t, 0.84, 0.96))), phase: 'retract' }
}

export function ProbeCycleAnim({
  thickness,
  units,
  cycle = PROBE_CYCLE,
}: {
  thickness: number
  units: UnitSystem
  cycle?: ProbeCycle
}): React.JSX.Element {
  const unit = lenUnit(units)
  const fu = feedUnit(units)
  const words = {
    seek: m.seek(feed(cycle.seek, units), fu),
    backOff: m.backOff(len(cycle.backOff, units), unit),
    slow: m.slow(feed(cycle.slow, units), fu),
    retract: m.retract(len(cycle.retract, units), unit),
  }
  const label = m.cycleAlt({
    seek: feed(cycle.seek, units),
    backOff: len(cycle.backOff, units),
    slow: feed(cycle.slow, units),
    retract: len(cycle.retract, units),
    unit,
    feedUnit: fu,
  })
  const top = thickness + 10 + BIT_H + 4
  return (
    <Anim label={label} seconds={4}>
      {(t) => {
        const { tip, phase } = probeTip(t, thickness, cycle)
        return (
          <Diagram
            box={{ x: -22, y: -top, width: 160, height: top + STOCK + 2 }}
            label={label}
            maxHeight={180}
          >
            <Scene thickness={thickness} tip={tip}>
              <Label at={[PLATE.x + PLATE.w + 6, -thickness - 6]} anchor="start" tone="highlight">
                {words[phase]}
              </Label>
            </Scene>
          </Diagram>
        )
      }}
    </Anim>
  )
}
