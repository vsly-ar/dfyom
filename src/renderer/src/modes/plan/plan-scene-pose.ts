// DF560 (UX audit 3 M7): the plan scene's pose for the window's setup (pure): any setup that is not
// an unrotated top one (bottom up, a side, a quarter turn, a plane) is shown as it sits on the
// machine, the scene drawn in the setup's frame (DF306's `RunScene.pose`, viewport/pose.ts), with
// a chip naming the setup and its up face. The pose is the frame at the setup's default zero, so
// moving the work zero moves the zero glyph on the stock, never the stock.
// Docs: docs/modes/plan-v0.2.md#the-setup-as-it-sits-on-the-machine-df560,
// docs/architecture/stock-model.md#sm-10e-implemented
import { DIRECTION_LABEL, type StockSize } from '../../../../core/geometry/face'
import type { Placement } from '../../../../core/geometry/model'
import type { PlanDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { setupDirection } from '../../../../core/plan/setups'
import { planMessages as m } from '../../messages/plan'
import { isLevelFrame } from '../../viewport/pose'
import { angleText, planeAngle } from '../design/plane-view'
import { setupPlacement } from './model'

export interface SetupPose {
  /** The scene's frame (part frame), `RunScene.pose`. */
  readonly pose: Placement
  /** "Setup 2 · Bottom up" (`RunScene.poseLabel`). */
  readonly label: string
}

/** The setup's pose and chip; undefined for an unrotated top setup (the part frame, as Design). */
export function setupPose(
  plan: PlanDTO,
  setup: SetupDTO,
  stock: StockSize | undefined,
): SetupPose | undefined {
  if (stock === undefined) return undefined
  const planes = plan.design.part.planes
  const pose = setupPlacement(setup, stock, undefined, planes)
  if (isLevelFrame(pose)) return undefined
  const index = plan.setups.findIndex((s) => s.id === setup.id) + 1
  const plane = setup.plane === undefined ? undefined : planes?.find((p) => p.id === setup.plane)
  const label =
    plane === undefined
      ? m.setup.poseChip(index, DIRECTION_LABEL[setupDirection(setup)], {
          rotation: setup.rotation ?? 0,
        })
      : m.setup.poseChip(index, DIRECTION_LABEL[plane.face], {
          tilt: angleText(planeAngle(plane)),
        })
  return { pose, label }
}
