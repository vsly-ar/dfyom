/**
 * Setup instructions for a program's header (hardening DF58): how the stock sits for a setup,
 * the move from setup 1 (flip, tip, turn), the part corner at the work zero and the face Z0 is
 * on. Also the corner name the setup panel shows. Pure, headless; words, not numbers in units.
 * Doc: docs/architecture/grbl.md#setup-header-hardening-df58
 */
import { DIRECTION_LABEL, oppositeDirection, type StockSize } from '../geometry/face'
import type { TiltGeometry } from '../geometry/plane'
import type { UserPlane } from '../design/plane'
import type { Vec3 } from '../geometry/model'
import type { SetupHeader } from '../post/program'
import type { Overreach } from '../toolpath/overreach'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { setupOrientation, setupZeroCorner } from '../toolpath/wcs'
import type { LoadedPlan } from './plan'
import type { SetupDTO, TiltFixture } from './plan.dto'
import { setupFrameOf, setupTilt } from './setup-frame'
import { setupDirection, setupRotation } from './setups'

type Mat = readonly [Vec3, Vec3, Vec3]

/** The setup's machine axes X, Y, Z as part-frame unit vectors (rows; its resolved frame, SM-10r). */
function machineAxes(setup: Pick<SetupDTO, 'direction' | 'rotation'>, stock: StockSize): Mat {
  const f = resolveSetupFrame(
    { direction: setupDirection(setup), rotation: setupRotation(setup) },
    stock,
  ).part
  return [f.u, f.v, f.n]
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const round = (x: number) => Math.round(x) || 0

/** `a · bᵀ` of two rotation matrices given as rows. */
const mulT = (a: Mat, b: Mat): Mat =>
  a.map((r) => b.map((c) => round(dot(r, c))) as unknown as Vec3) as unknown as Mat

/**
 * The part corner at a setup's work zero, named by the part faces that meet there besides the up
 * face: "front left" for an unrotated top setup, "back left" for the bottom. On the machine it is
 * always the front-left corner of the up face.
 */
export function setupCorner(
  setup: Pick<SetupDTO, 'direction' | 'rotation'>,
  stock: StockSize,
): string {
  return setupZeroCorner(setupDirection(setup), setupRotation(setup), stock)
}

const FIXTURE_WORD: Readonly<Record<TiltFixture, string>> = {
  sineVise: 'sine vise',
  anglePlate: 'angle plate',
  wedge: 'wedge',
}

/**
 * SM-10c: the header's tilt of a tilted setup (`SetupHeader.tilt`): the plane's name and angle,
 * the base face's edge it turns about (named as the face sits unturned: "front edge of the top
 * face"), the fixture (STQ8: a wedge unless the setup names one) and how far Z0 lies below the
 * stock's highest point; hardening DF291: where the hinge edge lies on the machine and whether
 * the zero corner is its end (`hingeOnMachine`). Undefined for an axis setup.
 */
export function setupTiltHeader(
  setup: Pick<SetupDTO, 'plane' | 'fixture'>,
  plane: Pick<UserPlane, 'name' | 'face' | 'hinge'> & { readonly angle: number },
  tilt: Pick<TiltGeometry, 'top'>,
  stock: StockSize,
  hinge: HingeOnMachine,
): SetupHeader['tilt'] {
  if (setup.plane === undefined) return undefined
  const o = setupOrientation(plane.face, 0, stock)
  const edge: Readonly<Record<UserPlane['hinge'], string>> = {
    uMin: DIRECTION_LABEL[oppositeDirection(o.right)],
    uMax: DIRECTION_LABEL[o.right],
    vMin: DIRECTION_LABEL[o.front],
    vMax: DIRECTION_LABEL[oppositeDirection(o.front)],
  }
  return {
    plane: plane.name,
    angle: plane.angle,
    hinge: `${edge[plane.hinge]} edge of the ${DIRECTION_LABEL[plane.face]} face`,
    fixture: FIXTURE_WORD[setup.fixture ?? 'wedge'],
    top: tilt.top,
    side: hinge.side,
    ...(hinge.zeroEnd === undefined ? {} : { zeroEnd: hinge.zeroEnd }),
  }
}

/** Hardening DF291: a tilted setup's hinge edge on the machine (`SetupHeader.tilt`). */
export interface HingeOnMachine {
  /** The footprint's side the hinge edge lies on, seen from the operator. */
  readonly side: 'front' | 'back' | 'left' | 'right'
  /** The zero corner (X0 Y0 Z0 without an offset) is this end of the hinge edge; absent: not on it. */
  readonly zeroEnd?: 'left' | 'front'
}

/**
 * Hardening DF291: where a tilted setup's hinge edge lies on the machine, from its resolved frame
 * (SM-10r, the zero at the corner) and its plane's turn: the edge's line taken into the WCS, its
 * side of the footprint, and whether the corner lies on it (a `uMin`/`vMin` hinge unturned: the
 * corner is the hinge's left or front end, at Z0 since the hinge lies in the plane).
 */
export function hingeOnMachine(
  setup: Pick<SetupDTO, 'plane' | 'direction' | 'rotation'>,
  plan: Pick<LoadedPlan, 'stock' | 'part'>,
  tilt: Pick<TiltGeometry, 'turn' | 'stock'>,
): HingeOnMachine {
  const f = setupFrameOf(setup, plan, [0, 0]).part
  const toWcs = (p: Vec3): Vec3 => {
    const d: Vec3 = [p[0] - f.origin[0], p[1] - f.origin[1], p[2] - f.origin[2]]
    return [dot(d, f.u), dot(d, f.v), dot(d, f.n)]
  }
  const pivot = toWcs(tilt.turn.pivot)
  const along = (a: Vec3) => [Math.abs(dot(a, f.u)), Math.abs(dot(a, f.v))] as const
  const [ax, ay] = along(tilt.turn.axis)
  const turned = setupRotation(setup) % 180 !== 0
  const sx = turned ? tilt.stock.width : tilt.stock.length
  const sy = turned ? tilt.stock.length : tilt.stock.width
  const eps = 1e-6
  if (ax >= ay)
    return {
      side: pivot[1] < sy / 2 ? 'front' : 'back',
      ...(Math.abs(pivot[1]) < eps && Math.abs(pivot[2]) < eps ? { zeroEnd: 'left' } : {}),
    }
  return {
    side: pivot[0] < sx / 2 ? 'left' : 'right',
    ...(Math.abs(pivot[0]) < eps && Math.abs(pivot[2]) < eps ? { zeroEnd: 'front' } : {}),
  }
}

/**
 * SM-10c: a tilted setup's header: the tilt line (plane, angle, hinge edge, fixture, DF291 the
 * hinge on the machine) and the stock as it sits on the machine (its footprint turned as the
 * WCS, the plane's material below Z0 and the stock above it); `onPlane`: its first tool's Z0, for
 * the height earlier cuts left (DF1562). Empty for an axis setup.
 */
export function setupTiltLines(
  plan: Pick<LoadedPlan, 'stock' | 'part'>,
  setup: SetupDTO,
  tilt: TiltGeometry | undefined,
  onPlane?: { readonly below?: number },
): Partial<Pick<SetupHeader, 'tilt' | 'stock'>> {
  const plane = plan.part.planes?.find((p) => p.id === setup.plane)
  if (tilt === undefined || plane === undefined) return {}
  const size = {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  }
  const header = setupTiltHeader(
    setup,
    { ...plane, angle: plane.angle.canonical },
    tilt,
    size,
    hingeOnMachine(setup, plan, tilt),
  )
  const { length: L, width: W, thickness: T } = tilt.stock
  const turned = setupRotation(setup) % 180 !== 0
  return {
    ...(header === undefined
      ? {}
      : { tilt: { ...header, ...(onPlane === undefined ? {} : heightLeftOf(onPlane, tilt.top)) } }),
    stock: [turned ? W : L, turned ? L : W, T + tilt.top],
  }
}

/**
 * DF1562: `SetupHeader.tilt.left`: the height above the plane where earlier cuts took the stock's
 * highest point away, `unknown` where none is known; empty while the whole height stands.
 */
export const heightLeftOf = (
  onPlane: { readonly below?: number },
  top: number,
): Pick<NonNullable<SetupHeader['tilt']>, 'left'> =>
  onPlane.below === undefined
    ? { left: 'unknown' }
    : onPlane.below < top - 1e-6
      ? { left: onPlane.below }
      : {}

/**
 * Hardening DF291: a setup's header as the export writes it, without the program's own lines
 * (reach, clamps, workholding items): the faces, the corner, the zero (`alignment`: its offset or
 * point, as `setupAlignment` gives it) and a tilted setup's tilt. Run's setup-change prompt reads
 * it, so its cards say what the program's header says.
 */
export function planSetupHeader(
  plan: Pick<LoadedPlan, 'stock' | 'part' | 'setups'>,
  setup: SetupDTO,
  alignment?: Pick<SetupHeader, 'zero' | 'zeroOn' | 'zeroPart' | 'alignment'>,
): SetupHeader {
  const index = Math.max(
    0,
    plan.setups.findIndex((s) => s.id === setup.id),
  )
  const setups = plan.setups.some((s) => s.id === setup.id) ? plan.setups : [setup]
  return {
    ...setupHeader(
      setups,
      index,
      {
        length: plan.stock.length.canonical,
        width: plan.stock.width.canonical,
        thickness: plan.stock.thickness.canonical,
      },
      undefined,
      alignment,
    ),
    ...setupTiltLines(plan, setup, setupTilt(setup, plan)),
  }
}

/** The side, as it lay on the machine before, that comes up. */
export type SetupTurnUp = 'bottom' | 'front' | 'back' | 'left' | 'right'

/**
 * How the operator turns the stock from one setup's orientation to another's, seen from the
 * front of the machine (front = towards the operator): first the side that comes `up`, over the
 * edge `over` (the edge or side it leaves goes there), then a turn about the spindle axis
 * (degrees, CCW seen from above). Empty: the stock stays as it lies. The one source of the
 * header's words (`setupMotion`), Run's setup-change prompt and the setup in Plan.
 * Doc: docs/modes/alignment.md#how-to-turn-the-stock-df1604
 */
export interface SetupTurn {
  readonly up?: SetupTurnUp
  /** The way the top of the stock goes: over to the back, the front, the left or the right. */
  readonly over?: 'back' | 'front' | 'left' | 'right'
  readonly turn?: 90 | 180 | 270
}

/** Tips that bring a setup-1 machine side up (old machine direction → T, a rotation). */
const TIPS: readonly { readonly from: Vec3; readonly t: Mat; readonly up?: SetupTurnUp }[] = [
  {
    from: [0, 0, 1],
    t: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  },
  {
    from: [0, 0, -1],
    t: [
      [1, 0, 0],
      [0, -1, 0],
      [0, 0, -1],
    ],
    up: 'bottom',
  },
  {
    from: [0, -1, 0],
    t: [
      [1, 0, 0],
      [0, 0, 1],
      [0, -1, 0],
    ],
    up: 'front',
  },
  {
    from: [0, 1, 0],
    t: [
      [1, 0, 0],
      [0, 0, -1],
      [0, 1, 0],
    ],
    up: 'back',
  },
  {
    from: [1, 0, 0],
    t: [
      [0, 0, -1],
      [0, 1, 0],
      [1, 0, 0],
    ],
    up: 'right',
  },
  {
    from: [-1, 0, 0],
    t: [
      [0, 0, 1],
      [0, 1, 0],
      [-1, 0, 0],
    ],
    up: 'left',
  },
]

const TURN: Readonly<Record<number, string>> = {
  90: 'turn 90 deg CCW',
  180: 'turn 180 deg',
  270: 'turn 90 deg CW',
}

const TIP_OVER = {
  bottom: 'back',
  front: 'back',
  back: 'front',
  left: 'right',
  right: 'left',
} as const

/** `SetupTurn` from `first`'s orientation on the machine to `setup`'s, from their frames. */
export function setupTurn(
  first: Pick<SetupDTO, 'direction' | 'rotation'>,
  setup: Pick<SetupDTO, 'direction' | 'rotation'>,
  stock: StockSize,
): SetupTurn {
  // R maps a part direction's machine coordinates in `first` to those in `setup`
  const r = mulT(machineAxes(setup, stock), machineAxes(first, stock))
  // the `first` machine direction that is up now: Rᵀ·ez
  const up: Vec3 = [r[2][0], r[2][1], r[2][2]]
  const tip = TIPS.find((t) => t.from.every((c, i) => c === up[i]))!
  // the remaining turn about Z: R·Tᵀ
  const z = mulT(r, tip.t)
  const deg = ((Math.round((Math.atan2(z[1][0], z[0][0]) * 180) / Math.PI) % 360) + 360) % 360
  // over front to back and half round is over left to right
  if (tip.up === 'bottom' && deg === 180) return { up: 'bottom', over: 'right' }
  return {
    ...(tip.up === undefined ? {} : { up: tip.up, over: TIP_OVER[tip.up] }),
    ...(deg === 0 ? {} : { turn: deg as 90 | 180 | 270 }),
  }
}

/**
 * `setupTurn` in the header's words: a flip or tip (sides as they sat in `first`: front = towards
 * the operator), then a turn about the spindle axis (CCW seen from above). "same orientation"
 * when nothing changes.
 */
export function setupMotion(
  first: Pick<SetupDTO, 'direction' | 'rotation'>,
  setup: Pick<SetupDTO, 'direction' | 'rotation'>,
  stock: StockSize,
): string {
  const t = setupTurn(first, setup, stock)
  const tip =
    t.up === undefined
      ? undefined
      : t.up === 'bottom'
        ? `flip about ${t.over === 'back' ? 'X' : 'Y'}`
        : `tip its ${t.up} side up`
  const turn = t.turn === undefined ? undefined : TURN[t.turn]
  if (tip === undefined) return turn ?? 'same orientation'
  return turn === undefined ? tip : `${tip}, then ${turn}`
}

/** One step of a turn as a picture shows it: the stock before it (machine X, Y, Z) and the move. */
export interface SetupTurnStep {
  readonly size: Vec3
  readonly turn: SetupTurn
}

/**
 * How the stock is turned from the setup before `setupId` (it lies as that one left it): the
 * setup's number (1-based), the turn, and a picture's steps (the side that comes up, then the turn
 * about the spindle axis). Undefined for the first setup and for a tile's copy (it is pushed).
 */
export function turnFromPrevious(
  setups: readonly Pick<SetupDTO, 'id' | 'direction' | 'rotation' | 'tile'>[],
  setupId: string,
  stock: StockSize,
):
  | { readonly from: number; readonly turn: SetupTurn; readonly steps: readonly SetupTurnStep[] }
  | undefined {
  const i = setups.findIndex((s) => s.id === setupId)
  const [before, setup] = [setups[i - 1], setups[i]]
  if (before === undefined || setup === undefined || (setup.tile?.index ?? 0) > 0) return undefined
  const turn = setupTurn(before, setup, stock)
  const size = setupOrientation(setupDirection(before), setupRotation(before), stock).size
  const [x, y, z] = size
  const steps: SetupTurnStep[] = []
  const { turn: about, ...tip } = turn
  if (tip.up !== undefined) steps.push({ size: [x, y, z], turn: tip })
  if (about !== undefined)
    steps.push({
      size:
        tip.up === undefined || tip.up === 'bottom'
          ? [x, y, z]
          : tip.up === 'front' || tip.up === 'back'
            ? [x, z, y]
            : [z, y, x],
      turn: { turn: about },
    })
  return { from: i, turn, steps }
}

/**
 * The header's setup instructions for `setups[index]` (machining order): its number, the part
 * faces up, in front and on the right, the move from setup 1, the work-zero corner and the stock;
 * with `overreach` the tool's reach past the stock (DF59); with `alignment` the moved zero and
 * the alignment points (alignment phase 1, docs/modes/alignment.md#export); with `workholding`
 * its items (WH-E).
 */
export function setupHeader(
  setups: readonly Pick<SetupDTO, 'direction' | 'rotation' | 'tile'>[],
  index: number,
  stock: StockSize,
  overreach?: Overreach,
  alignment?: Pick<SetupHeader, 'zero' | 'zeroOn' | 'zeroPart' | 'alignment'>,
  workholding?: SetupHeader['workholding'],
  tilt?: SetupHeader['tilt'],
): SetupHeader {
  const setup = setups[index]!
  const o = setupOrientation(setupDirection(setup), setupRotation(setup), stock)
  return {
    number: index + 1,
    count: setups.length,
    up: DIRECTION_LABEL[o.up],
    front: DIRECTION_LABEL[o.front],
    right: DIRECTION_LABEL[o.right],
    ...(index === 0 ? {} : { fromFirst: setupMotion(setups[0]!, setup, stock) }),
    corner: setupCorner(setup, stock),
    stock: o.size,
    ...(overreach === undefined ? {} : { overreach }),
    ...(alignment?.zero === undefined || (alignment.zero[0] === 0 && alignment.zero[1] === 0)
      ? {}
      : { zero: alignment.zero }),
    ...(alignment?.zeroOn === undefined ? {} : { zeroOn: alignment.zeroOn }),
    ...(alignment?.zeroPart === undefined ? {} : { zeroPart: alignment.zeroPart }),
    ...(alignment?.alignment === undefined || alignment.alignment.length === 0
      ? {}
      : { alignment: alignment.alignment }),
    ...(workholding === undefined ? {} : { workholding }),
    ...(tilt === undefined ? {} : { tilt }),
    ...(setup.tile === undefined
      ? {}
      : {
          tile: {
            index: setup.tile.index,
            count: setup.tile.count,
            axis: setup.tile.axis,
            push: setup.tile.window - setup.tile.overlap,
          },
        }),
  }
}
