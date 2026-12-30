// Hardening DF217/DF218: the Position panel's quick slots, pure: the settings key per project, a
// project's slot rows (padded to `QUICK_SLOT_COUNT`), setting and clearing one slot, the slots'
// labels, what may store or use them, and the hover targets of "→0" (`goToZeroTarget`) and of a
// position slot (DF242: X and Y only, `goToXYTarget`).
// Doc: docs/modes/run-goto.md#quick-slots-df217, #hover-preview-df218
import {
  goToSafeZ,
  goToLimits,
  goToXYTarget,
  goToZeroTarget,
  type Vec3,
} from '../../../../core/run/goto'
import type { UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import type { SettledStatus } from './settled-status'
import { QUICK_SLOT_COUNT, type QuickSlotsRecord } from '../../../../shared/settings'
import { runMessages } from '../../messages/run'
import { formatLength, isConnected } from './machine-state'
import type { Axis } from './run-store'

export type QuickSlotKind = 'zero' | 'position'
export interface QuickSlot {
  /** Machine mm: the G54 offset (`zero`) or the machine position (`position`). */
  readonly at: readonly [number, number, number]
  readonly date: string
}

/** The `quickSlots` key while no project is open. */
export const NO_PROJECT_SLOTS_KEY = '*'

/** The settings key: the project id (its folder key without a `~n` copy suffix), else `*`. */
export function quickSlotsKey(projectKey: string | undefined): string {
  if (projectKey === undefined || projectKey === '') return NO_PROJECT_SLOTS_KEY
  return projectKey.replace(/~\d+$/, '')
}

/** One row of a project's slots, always `QUICK_SLOT_COUNT` long (null: empty). */
export function slotRow(
  record: QuickSlotsRecord | undefined,
  kind: QuickSlotKind,
): (QuickSlot | null)[] {
  const row = record?.[kind] ?? []
  return Array.from({ length: QUICK_SLOT_COUNT }, (_, i) => row[i] ?? null)
}

/** The record with slot `index` of `kind` set (or cleared with null); the other row kept. */
export function withSlot(
  record: QuickSlotsRecord | undefined,
  kind: QuickSlotKind,
  index: number,
  slot: QuickSlot | null,
): QuickSlotsRecord {
  const copy = (r: (QuickSlot | null)[]) =>
    r.map((s) => (s === null ? null : { at: [s.at[0], s.at[1], s.at[2]] as Vec3, date: s.date }))
  const zero = copy(slotRow(record, 'zero'))
  const position = copy(slotRow(record, 'position'))
  const row = kind === 'zero' ? zero : position
  if (index >= 0 && index < QUICK_SLOT_COUNT)
    row[index] =
      slot === null ? null : { at: [slot.at[0], slot.at[1], slot.at[2]], date: slot.date }
  return { zero, position } as QuickSlotsRecord
}

/** What a slot of `kind` stores now (machine mm): the live G54 or the machine position. */
export function currentValue(status: RunStatus, kind: QuickSlotKind): Vec3 {
  const v = kind === 'zero' ? status.workZero : status.mpos
  return [v[0], v[1], v[2]]
}

/** Why nothing may be stored (or a work zero slot used) now: connected and homed (decided). */
export function storeGate(status: SettledStatus): string | null {
  if (!isConnected(status)) return runMessages.why.notConnected
  return status.homed ? null : runMessages.quickSlots.notHomedHint
}

/**
 * DF1676: why the position slots cannot show work coordinates now (they show machine ones then):
 * without a homed machine or a work zero there are none.
 */
export function workFrameGate(status: SettledStatus): string | null {
  const why = storeGate(status)
  if (why !== null) return why
  return status.workZero.some((v) => v !== 0) ? null : runMessages.goTo.noZero
}

/** DF1676: what turns machine into work coordinates, as the Position table counts it (mm). */
export function workOffsetOf(status: Pick<RunStatus, 'mpos' | 'wpos'>): Vec3 {
  const at = (i: 0 | 1 | 2) => Math.round((status.mpos[i] - status.wpos[i]) * 1000) / 1000
  return [at(0), at(1), at(2)]
}

/** DF1676: a stored machine position in work coordinates. */
export const inWork = (at: QuickSlot['at'], offset: Vec3): Vec3 => [
  at[0] - offset[0],
  at[1] - offset[1],
  at[2] - offset[2],
]

const minus = (s: string) => s.replace(/^-/, '−')

/** The slot's short visible label: X and Y in whole project units ("−412 −233"). */
export function shortLabel(at: readonly number[], units: UnitSystem): string {
  const whole = (mm: number) => {
    const v = Math.round(units === 'inch' ? mm / 25.4 : mm)
    return minus(String(Object.is(v, -0) ? 0 : v))
  }
  return `${whole(at[0]!)} ${whole(at[1]!)}`
}

/** The full coordinates in the project unit ("X −412.300 Y −233.000 Z −5.000"). */
export function fullCoords(at: readonly number[], units: UnitSystem): string {
  return (['X', 'Y', 'Z'] as const)
    .map((a, i) => `${a} ${minus(formatLength(at[i]!, units))}`)
    .join(' ')
}

/** The work offset and the safe height (machine Z) a hover target needs; undefined before homing. */
function hoverFrame(
  status: RunStatus,
  clearance: number | undefined,
  workZUnset: boolean,
): { wco: Vec3; wpos: Vec3; safeZ: number } | undefined {
  if (!isConnected(status) || !status.homed) return undefined
  const wco: Vec3 = [
    status.mpos[0] - status.wpos[0],
    status.mpos[1] - status.wpos[1],
    status.mpos[2] - status.wpos[2],
  ]
  const safeZ = goToSafeZ({
    wcoZ: wco[2],
    zeroLevel: status.zeroLevel,
    clearance,
    envelope: goToLimits(status),
    workZUnset,
  })
  return { wco, wpos: [status.wpos[0], status.wpos[1], status.wpos[2]], safeZ }
}

const toMachine = (t: Vec3, wco: Vec3): Vec3 => [t[0] + wco[0], t[1] + wco[1], t[2] + wco[2]]

/**
 * DF218: where the DRO's "→0" of `axis` would go (machine mm), as the Go to dialog fills it
 * (`goToZeroTarget` with the safe height); undefined before homing.
 */
export function zeroHoverTarget(
  status: RunStatus,
  axis: Axis,
  clearance: number | undefined,
  workZUnset = false,
): Vec3 | undefined {
  const f = hoverFrame(status, clearance, workZUnset)
  if (f === undefined) return undefined
  return toMachine(goToZeroTarget({ ...f, axis }), f.wco)
}

/**
 * DF218/DF242: where a position slot's Go would go (machine mm): its X and Y, Z as the dialog
 * fills it (`goToXYTarget`: the current Z, or the safe height when below it); the stored Z is not
 * a target. Undefined before homing.
 */
export function slotHoverTarget(
  status: RunStatus,
  at: QuickSlot['at'],
  clearance: number | undefined,
  workZUnset = false,
): Vec3 | undefined {
  const f = hoverFrame(status, clearance, workZUnset)
  if (f === undefined) return undefined
  return toMachine(goToXYTarget({ ...f, xy: [at[0], at[1]] }), f.wco)
}
