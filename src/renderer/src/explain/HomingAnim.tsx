// Hardening DF228 RL5: the Homing (i)'s `anim` view: the homing cycle from the controller's own
// settings. Z rises to its switch first, then X and Y move together to the corner `$23` names,
// touch their switches and pull off `$27`; the top view keeps the travel's proportions and the
// seek and locate rates (`$25`, `$24`) are written under it when the controller reported them.
// Doc: docs/conventions/info-tips.md#adoption (Homing)
import type { UnitSystem } from '../../../core/project/document'
import { homesNegative } from '../../../core/run/grbl/envelope'
import { explainMessages, type Corner } from '../messages/explain'
import { Anim, Diagram, Label, usePx } from '../ui/explain'
import { ease, feed, feedUnit, len, lenUnit, mix, within } from './format'
import styles from './views.module.css'

const m = explainMessages.homing

export interface HomingInput {
  /** The machine travel X, Y, Z (mm). */
  readonly travel: readonly [number, number, number]
  /** `$23`: a set bit homes towards − (bit 0 X, bit 1 Y). */
  readonly homingMask: number
  /** `$27`, mm. */
  readonly pullOff: number
  /** `$25` seek and `$24` locate (mm/min), when the controller reported them. */
  readonly seek?: number | undefined
  readonly feed?: number | undefined
}

/** The corner `$23` homes X and Y to (Z always homes up). */
export function homingCornerOf(mask: number): Corner {
  const left = homesNegative(mask, 0)
  const front = homesNegative(mask, 1)
  return front ? (left ? 'frontLeft' : 'frontRight') : left ? 'backLeft' : 'backRight'
}

/** The phases of one loop (0–1): Z up, X/Y to the corner, at the switches, the pull-off. */
export const HOMING_PHASES = { zUp: [0, 0.28], xy: [0.32, 0.68], touch: [0.68, 0.8] } as const

/** The tool's place at `t`: X/Y as 0–1 of the travel (Y 1 = back), Z as 0–1 below the top. */
export function homingPose(
  t: number,
  corner: Corner,
  pullOff: { x: number; y: number; z: number },
): { x: number; y: number; z: number; zSwitch: boolean; xySwitch: boolean } {
  const cx = corner.endsWith('Left') ? 0 : 1
  const cy = corner.startsWith('front') ? 0 : 1
  const start = { x: 0.55, y: 0.45, z: 0.6 }
  const zUp = ease(within(t, ...HOMING_PHASES.zUp))
  const xy = ease(within(t, ...HOMING_PHASES.xy))
  const off = ease(within(t, HOMING_PHASES.touch[1], 1))
  const inX = cx === 0 ? pullOff.x : -pullOff.x
  const inY = cy === 0 ? pullOff.y : -pullOff.y
  return {
    x: mix(start.x, cx, xy) + inX * off,
    y: mix(start.y, cy, xy) + inY * off,
    z: mix(start.z, 0, zUp) + pullOff.z * off,
    zSwitch: t >= HOMING_PHASES.zUp[1] && t < HOMING_PHASES.touch[1],
    xySwitch: t >= HOMING_PHASES.touch[0] && t < HOMING_PHASES.touch[1],
  }
}

const W = 260
const H = 160
const TOP = { x: 8, y: 22, w: 176 }
const ZCOL = { x: 220, y: 22, w: 16, h: 108 }

export function HomingAnim({
  input,
  units,
}: {
  input: HomingInput
  units: UnitSystem
}): React.JSX.Element {
  const corner = homingCornerOf(input.homingMask)
  const [tx, ty, tz] = input.travel
  const h = Math.min(108, Math.max(64, (TOP.w * ty) / Math.max(tx, 1)))
  // the pull-off drawn at least 5 px so it shows, as a share of each axis
  const pull = {
    x: Math.max(5 / TOP.w, input.pullOff / Math.max(tx, 1)),
    y: Math.max(5 / h, input.pullOff / Math.max(ty, 1)),
    z: Math.max(5 / ZCOL.h, input.pullOff / Math.max(tz, 1)),
  }
  const unit = lenUnit(units)
  const rates =
    input.seek === undefined || input.feed === undefined
      ? undefined
      : { seek: feed(input.seek, units), feed: feed(input.feed, units) }
  const label = m.alt({
    corner,
    pullOff: len(input.pullOff, units),
    unit,
    seek: rates?.seek,
    feed: rates?.feed,
    feedUnit: feedUnit(units),
  })
  return (
    <Anim label={label} seconds={4}>
      {(t) => (
        <Diagram box={{ x: 0, y: 0, width: W, height: H }} label={label}>
          <Frame
            t={t}
            corner={corner}
            pull={pull}
            h={h}
            pullOff={m.pullOff(len(input.pullOff, units), unit)}
            rates={
              rates === undefined ? undefined : m.rates(rates.seek, rates.feed, feedUnit(units))
            }
          />
        </Diagram>
      )}
    </Anim>
  )
}

function Frame({
  t,
  corner,
  pull,
  h,
  pullOff,
  rates,
}: {
  t: number
  corner: Corner
  pull: { x: number; y: number; z: number }
  h: number
  pullOff: string
  rates: string | undefined
}): React.JSX.Element {
  const px = usePx()
  const pose = homingPose(t, corner, pull)
  const left = corner.endsWith('Left')
  const front = corner.startsWith('front')
  const toX = (f: number) => TOP.x + f * TOP.w
  // top view: Y 1 (back) at the top
  const toY = (f: number) => TOP.y + (1 - f) * h
  const cornerX = toX(left ? 0 : 1)
  const cornerY = toY(front ? 0 : 1)
  const tick = 8
  const zY = ZCOL.y + pose.z * ZCOL.h
  return (
    <g strokeWidth={px}>
      <Label at={[TOP.x, 9]} anchor="start" tone="muted">
        {m.top}
      </Label>
      <rect className={styles['travel']} x={TOP.x} y={TOP.y} width={TOP.w} height={h} />
      {/* the X and Y switches at the homing corner */}
      <path
        className={styles['switch']}
        data-on={pose.xySwitch || undefined}
        strokeWidth={3 * px}
        d={`M${cornerX} ${cornerY + (front ? -tick : tick)}V${cornerY}M${cornerX + (left ? tick : -tick)} ${cornerY}H${cornerX}`}
      />
      <Label
        at={[cornerX + (left ? 6 : -6), cornerY + (front ? -14 : 14)]}
        anchor={left ? 'start' : 'end'}
        tone="highlight"
      >
        {m.corner(corner)}
      </Label>
      <circle className={styles['tool']} cx={toX(pose.x)} cy={toY(pose.y)} r={4 * px} />
      {/* Z: the column, its switch at the top */}
      <Label at={[ZCOL.x + ZCOL.w / 2, 9]} tone="muted">
        {m.z}
      </Label>
      <rect className={styles['travel']} x={ZCOL.x} y={ZCOL.y} width={ZCOL.w} height={ZCOL.h} />
      <path
        className={styles['switch']}
        data-on={pose.zSwitch || undefined}
        strokeWidth={3 * px}
        d={`M${ZCOL.x} ${ZCOL.y}H${ZCOL.x + ZCOL.w}`}
      />
      <rect
        className={styles['tool']}
        x={ZCOL.x + 3}
        y={zY - 3 * px}
        width={ZCOL.w - 6}
        height={6 * px}
      />
      {t < HOMING_PHASES.zUp[1] ? (
        <Label at={[ZCOL.x - 6, ZCOL.y + ZCOL.h / 2]} anchor="end" tone="highlight">
          {m.zFirst}
        </Label>
      ) : null}
      <Label
        at={[TOP.x, H - 16]}
        anchor="start"
        tone={t >= HOMING_PHASES.touch[1] ? 'highlight' : 'muted'}
      >
        {pullOff}
      </Label>
      {rates === undefined ? null : (
        <Label at={[TOP.x, H - 3]} anchor="start" tone="muted">
          {rates}
        </Label>
      )}
    </g>
  )
}
