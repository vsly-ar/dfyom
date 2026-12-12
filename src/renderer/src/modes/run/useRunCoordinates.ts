// Hardening DF617: what the coordinate tool reads in Run from the controller: the work zero's
// level below the setup's stock top (DF69, the host's `zeroLevel`: the scene is in the setup frame,
// the controller's work Z that much higher) and, while connected, the work offset `MPos − WPos`
// for the machine coordinates line. Kept by value, so a status report that moves only the tool
// renders nothing new. `null` outside Run.
// Doc: docs/conventions/ui.md#coordinates-df616df619
import { useMemo } from 'react'
import type { AppMode } from '../../../../core/modes'
import type { Vec3 } from '../../../../core/geometry/model'
import { isConnected } from './machine-state'
import { useRun } from './run-store'

/** Offsets are compared at this resolution (mm): float dust of `MPos − WPos` is not a change. */
const STEP = 1e-6
const q = (v: number) => Math.round(v / STEP) * STEP

export function useRunCoordinates(
  mode: AppMode,
): { readonly zeroLevel: number; readonly offset: Vec3 | null } | null {
  const status = useRun((s) => s.status)
  const connected = isConnected(status)
  const level = connected ? (status.zeroLevel ?? 0) : 0
  const ox = connected ? q(status.mpos[0] - status.wpos[0]) : NaN
  const oy = connected ? q(status.mpos[1] - status.wpos[1]) : NaN
  const oz = connected ? q(status.mpos[2] - status.wpos[2]) : NaN
  const active = mode === 'run'
  return useMemo(
    () =>
      active
        ? { zeroLevel: level, offset: Number.isNaN(ox) ? null : ([ox, oy, oz] as Vec3) }
        : null,
    [active, level, ox, oy, oz],
  )
}
