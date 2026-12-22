// Hardening DF228 RL5: the Go to work zero (i)'s `show`: the path "Go to work zero" would take
// from where the tool is now, planned by the same core functions as the Go to dialog it opens
// (`goToSafeZ`, `goToZeroTarget` with `xy`, `goToMoves`; the lift as the dialog's "Lift to the top
// first"), so the highlight cannot disagree with the move (docs/conventions/info-tips.md#adoption,
// docs/modes/run-goto.md#go-to-work-zero-per-axis-df140).
import {
  goToLimits,
  goToMoves,
  goToSafeZ,
  goToZeroTarget,
  machineTopZ,
  type GoToLift,
  type Vec3,
} from '../../../../core/run/goto'
import type { RunStatus } from '../../../../core/run/service'
import { wcoOf } from './GoToDialog'

/**
 * The tool tip, then each step's end (machine mm), or undefined when no move is planned (the tool
 * is there already, or the move is refused).
 */
export function workZeroPath(
  status: RunStatus,
  opts: {
    readonly clearance?: number | undefined
    readonly liftTop: boolean
    /** DF1199: the work Z is another tool's or setup's (`workZStale`). */
    readonly workZUnset?: boolean | undefined
  },
): Vec3[] | undefined {
  const unhomed = !status.homed
  const envelope = goToLimits(status)
  const wco = wcoOf(status)
  const safeZ = goToSafeZ({
    wcoZ: wco[2],
    zeroLevel: status.zeroLevel,
    clearance: opts.clearance,
    envelope,
    unhomed,
    workZUnset: opts.workZUnset,
  })
  const lift: GoToLift = !opts.liftTop ? 'none' : unhomed ? 'safe' : 'top'
  const target = goToZeroTarget({
    wpos: [status.wpos[0], status.wpos[1], status.wpos[2]],
    wco,
    axis: 'xy',
    safeZ,
  })
  const from: Vec3 = [status.mpos[0], status.mpos[1], status.mpos[2]]
  const steps = goToMoves({
    from,
    wco,
    target,
    frame: 'work',
    mode: 'absolute',
    safeZ,
    lift,
    workZUnset: opts.workZUnset,
    top: unhomed ? undefined : machineTopZ(envelope),
    envelope,
  })
  if (steps.isErr() || steps.unwrap().length === 0) return undefined
  return [from, ...steps.unwrap().map((s) => s.to)]
}
