/**
 * A plan setup's frame (stock model SM-10c, SM-10r): its plane's tilt geometry and its one
 * resolved frame (`resolveSetupFrame`) over the plan's stock. Generation, the truth, links, the
 * export header and Run's pose read the resolved frame.
 * Doc: docs/architecture/stock-model.md#sm-10r-implemented
 *
 * Pure, headless.
 */
import { planeGeometry } from '../design/plane'
import { tiltGeometry, type TiltGeometry } from '../geometry/plane'
import type { Stock } from '../library/stock'
import { resolveSetupFrame, type ResolvedSetupFrame } from '../toolpath/setup-frame'
import { simulateTilt } from '../toolpath/simulate'
import type { WorkZero } from '../toolpath/wcs'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { setupDirection, setupRotation } from './setups'

type PlanFrames = {
  readonly stock: Stock
  readonly part: Pick<LoadedPlan['part'], 'planes'>
}

/**
 * SM-10c: a tilted setup's frame (`tiltGeometry` of its plane over the plan's stock); undefined
 * for an axis setup or a plane the part no longer has (the plan's checks refuse that).
 */
export function setupTilt(
  setup: Pick<SetupDTO, 'plane'>,
  plan: PlanFrames,
): TiltGeometry | undefined {
  const plane = plan.part.planes?.find((p) => p.id === setup.plane)
  if (setup.plane === undefined || plane === undefined) return undefined
  return tiltGeometry(planeGeometry(plane), {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  })
}

/**
 * SM-10r: the setup's one resolved frame: its face, quarter turn, work zero (`zero`, default the
 * corner, Z0 on the face or plane) and, for a tilted setup, its plane's frame and turn.
 */
export function setupFrameOf(
  setup: Pick<SetupDTO, 'plane' | 'direction' | 'rotation'>,
  plan: PlanFrames,
  zero?: WorkZero,
): ResolvedSetupFrame {
  const tilt = setupTilt(setup, plan)
  return resolveSetupFrame(
    {
      direction: setupDirection(setup),
      rotation: setupRotation(setup),
      zero,
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
    },
    {
      length: plan.stock.length.canonical,
      width: plan.stock.width.canonical,
      thickness: plan.stock.thickness.canonical,
    },
  )
}
