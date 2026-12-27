// "Zero at stock corner" (hardening DF227 SM4b): in a simulation only, G54 X, Y and Z set where
// the setup's work zero lies on the simulated stock (the tile header's `workZero`, MPos: the
// laid corner plus the setup's zero, the same `prepareWorkZero` the stock's pose comes from).
// UI-only: it reuses `run.workZero.set` with the work coordinates the current position gets
// (MPos − the target), so no new command or agent tool. The Simulation tab and the pre-flight's
// soft-limit refusal offer it. Hardening DF915: the action is labelled by what that zero is on
// (the header's `zeroOn`, resolved with the work zero itself): "Zero at stock corner", "Zero at
// part front-left corner" or "Zero as planned" (`label`), never a corner it does not set.
// Doc: docs/modes/run-simulation.md#implementation-sm4b
import { useState } from 'react'
import type { SimZeroOn } from '../../../../core/run/sim/tiles'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { simulationMessages } from '../../messages/simulation'
import { useShell } from '../../shell/ShellContext'
import { runGates } from './machine-state'
import { useRunStore } from './run-store'
import { useSettledStatus } from './settled-status'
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

/**
 * DF227 SM4b, hardening DF638: the simulated stock's framing key (`RunScene.simFrame`): the view
 * frames the stock again each time it changes. On the corner: `'corner'`; else the G54 it is seen
 * at (µm), so each new zero off the corner (the stock moves in the work frame) frames it again,
 * as the doc says ("a new G54 fits again"); before, two zeros off the corner kept the old view.
 */
export function simFrameKey(workZero: Vec3, target: Vec3 | undefined): string {
  if (target !== undefined && atCorner(workZero, target)) return 'corner'
  return `laid ${workZero.map((v) => Math.round(v * 1000)).join(' ')}`
}

/** How far (mm) G54 may lie outside the laid stock's box and still count as on it (DF584). */
export const ON_STOCK_TOLERANCE = 0.5

/**
 * DF584 (UX audit 3 L16): G54 (MPos) lies on the laid stock: inside its box, faces included,
 * within `ON_STOCK_TOLERANCE`. `pose` is the header's stock frame → MPos 3 × 4 matrix (row by
 * row, `p = R · s + t`), so the point goes back by `s = Rᵀ (p − t)`.
 */
export function zeroOnStock(
  workZero: Vec3,
  stock: { readonly length: number; readonly width: number; readonly thickness: number },
  pose: readonly number[],
): boolean {
  const d = [0, 1, 2].map((r) => workZero[r]! - pose[r * 4 + 3]!)
  const s = [0, 1, 2].map((c) => pose[c]! * d[0]! + pose[4 + c]! * d[1]! + pose[8 + c]! * d[2]!)
  const size = [stock.length, stock.width, stock.thickness]
  return s.every((v, i) => v >= -ON_STOCK_TOLERANCE && v <= size[i]! + ON_STOCK_TOLERANCE)
}

export interface ZeroAtStockCorner {
  /** A simulation whose laid stock knows the setup's work zero: the action is offered. */
  readonly offered: boolean
  /**
   * DF584: a simulation with a laid stock whose G54 is set but off that stock (Run's Work zero
   * chip warns, with the action beside it).
   */
  readonly offStock: boolean
  /** Why it can't run now (the work-zero gate: homing, a run, motion); null: it can. */
  readonly gate: string | null
  /** G54 lies on the setup's work zero already. */
  readonly done: boolean
  /** DF915: what the setup's work zero is on (undefined: unknown). */
  readonly on: SimZeroOn | undefined
  /** DF915: the action's label, naming what it zeroes on ("Zero at part front-left corner"). */
  readonly label: string
  /** DF915: the chip once G54 is there ("Zero on the part's front-left corner"). */
  readonly doneLabel: string
  readonly busy: boolean
  readonly error: AppErrorData | undefined
  run(): Promise<void>
}

export function useZeroAtStockCorner(): ZeroAtStockCorner {
  const { bridge } = useShell()
  const status = useSettledStatus()
  const runStore = useRunStore()
  const store = useSimStockStore()
  // re-render on a new laid stock (the header is read from the copy)
  useSimStock((s) => s.id)
  const header = store.source.get()?.header
  const target = header?.workZero
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  // the open simulated connection only (never a serial one)
  const offered = status.connection.target === 'virtual' && target !== undefined
  const zeroSet = status.workZero.some((v) => v !== 0)
  return {
    offered,
    offStock:
      offered &&
      header !== undefined &&
      zeroSet &&
      !zeroOnStock(status.workZero, header.stock, header.pose),
    gate: runGates(status, { planChosen: true }).workZero,
    done: target !== undefined && atCorner(status.workZero, target),
    on: header?.zeroOn,
    label: simulationMessages.zeroAt(header?.zeroOn),
    doneLabel: simulationMessages.zeroedAt(header?.zeroOn),
    busy,
    error,
    async run() {
      if (target === undefined) return
      setBusy(true)
      setError(undefined)
      const r = await bridge.call('run.workZero.set', {
        axes: ['x', 'y', 'z'],
        // where the machine is now, not at the last render
        values: cornerValues(runStore.getState().status.mpos, target),
      })
      setBusy(false)
      if (!r.ok) setError(r.error)
      // SO5: a zero set again on the same G54 counts for the setup change's scratch card too
      else runStore.getState().markZeroed(['x', 'y', 'z'])
    },
  }
}
