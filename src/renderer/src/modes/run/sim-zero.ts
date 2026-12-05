// "Zero at stock corner" (hardening DF227 SM4b): in a simulation only, G54 X, Y and Z set where
// the setup's work zero lies on the simulated stock (the tile header's `workZero`, MPos: the
// laid corner plus the setup's zero, the same `prepareWorkZero` the stock's pose comes from).
// UI-only: it reuses `run.workZero.set` with the work coordinates the current position gets
// (MPos − the target), so no new command or agent tool. The Simulation tab and the pre-flight's
// soft-limit refusal offer it. Doc: docs/modes/run-simulation.md#implementation-sm4b
import { useState } from 'react'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { useShell } from '../../shell/ShellContext'
import { runGates } from './machine-state'
import { useRun } from './run-store'
import { useSimStock, useSimStockStore } from './sim-stock-store'

type Vec3 = readonly [number, number, number]

/** How close (mm) G54 must be to the stock corner to count as zeroed there. */
export const AT_CORNER_TOLERANCE = 1e-3

/** The work coordinates the current position gets so that G54 lands on `target` (both MPos). */
export function cornerValues(mpos: Vec3, target: Vec3): [number, number, number] {
  return [mpos[0] - target[0], mpos[1] - target[1], mpos[2] - target[2]]
}

/** G54 already lies on `target` (within `AT_CORNER_TOLERANCE` per axis). */
export function atCorner(workZero: Vec3, target: Vec3): boolean {
  return workZero.every((v, i) => Math.abs(v - target[i]!) <= AT_CORNER_TOLERANCE)
}

export interface ZeroAtStockCorner {
  /** A simulation whose laid stock knows the setup's work zero: the action is offered. */
  readonly offered: boolean
  /** Why it can't run now (the work-zero gate: homing, a run, motion); null: it can. */
  readonly gate: string | null
  /** G54 lies on the stock corner already. */
  readonly done: boolean
  readonly busy: boolean
  readonly error: AppErrorData | undefined
  run(): Promise<void>
}

export function useZeroAtStockCorner(): ZeroAtStockCorner {
  const { bridge } = useShell()
  const status = useRun((s) => s.status)
  const store = useSimStockStore()
  // re-render on a new laid stock (the header is read from the copy)
  useSimStock((s) => s.id)
  const target = store.source.get()?.header.workZero
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  // the open simulated connection only (never a serial one)
  const offered = status.connection.target === 'virtual' && target !== undefined
  return {
    offered,
    gate: runGates(status, { planChosen: true }).workZero,
    done: target !== undefined && atCorner(status.workZero, target),
    busy,
    error,
    async run() {
      if (target === undefined) return
      setBusy(true)
      setError(undefined)
      const r = await bridge.call('run.workZero.set', {
        axes: ['x', 'y', 'z'],
        values: cornerValues(status.mpos, target),
      })
      setBusy(false)
      if (!r.ok) setError(r.error)
    },
  }
}
