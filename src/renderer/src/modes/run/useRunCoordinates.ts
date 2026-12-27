// Hardening DF617: what the coordinate tool reads in Run from the controller: the work zero's
// level below the setup's stock top (DF69, the host's `zeroLevel`: the scene is in the setup frame,
// the controller's work Z that much higher) and, while connected, the work offset `MPos − WPos`
// for the machine coordinates line. Kept by value, so a status report that moves only the tool
// renders nothing new. `null` outside Run.
// Doc: docs/conventions/ui.md#coordinates-df616df619
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AppMode } from '../../../../core/modes'
import type { Vec3 } from '../../../../core/geometry/model'
import { isConnected } from './machine-state'
import { useRun } from './run-store'

/** Per mm: offsets are compared at 1e-6 mm: float dust of `MPos − WPos` is not a change. */
const STEPS = 1e6
const q = (v: number) => Math.round(v * STEPS) / STEPS || 0

/** The work offset `MPos − WPos` of the last report while connected, by value (DF906). */
export function useWorkOffset(): Vec3 | undefined {
  return useRun(
    useShallow(({ status }): Vec3 | undefined =>
      isConnected(status)
        ? [
            q(status.mpos[0] - status.wpos[0]),
            q(status.mpos[1] - status.wpos[1]),
            q(status.mpos[2] - status.wpos[2]),
          ]
        : undefined,
    ),
  )
}

export function useRunCoordinates(
  mode: AppMode,
): { readonly zeroLevel: number; readonly offset: Vec3 | null } | null {
  const level = useRun((s) => (isConnected(s.status) ? (s.status.zeroLevel ?? 0) : 0))
  const offset = useWorkOffset()
  const active = mode === 'run'
  return useMemo(
    () => (active ? { zeroLevel: level, offset: offset ?? null } : null),
    [active, level, offset],
  )
}
