/**
 * The settings check of a real-machine connection: the controller's `$$` against the machine copy
 * the connection was opened with, through the `$$` import's diff. A difference does not refuse the
 * connection but refuses real runs. Pure. Doc: docs/modes/run-machine.md#settings-check
 */
import { z } from 'zod'
import { machineSettingsDiff } from '../library/grbl-import'
import type { MachineValuesDTO } from '../library/machine.dto'

export const SettingsCheckSchema = z.object({
  /** The plan's machine copy, or the library machine (manual control). */
  against: z.enum(['plan', 'machine']),
  /** `$32`: in laser mode a spindle loses its speed at every `G0` (DF234 LZ1). */
  mode: z.enum(['spindle', 'laser']),
  /** No difference, homing enabled and not in laser mode: a real run may start. */
  matches: z.boolean(),
  /** Settings the machine copy sets to another value than the controller: they block real runs. */
  differences: z.array(
    z.object({
      setting: z.string().describe('e.g. $130'),
      field: z.string().describe('Machine field path, e.g. travel.x'),
      controller: z.string().describe("The controller's value, with unit"),
      machine: z.string().describe("The machine copy's value"),
    }),
  ),
  /**
   * Mapped settings the machine copy leaves unset (e.g. acceleration): the controller's value
   * applies; informational, they do not block (`$$` import fills them).
   */
  notInMachine: z.array(z.string().describe('e.g. $120')),
  /** `$22 = 1`: DFYOM runs only on a homed machine. */
  homingEnabled: z.boolean(),
})
export type SettingsCheck = z.output<typeof SettingsCheckSchema>

/** Why a start is refused in laser mode (docs/modes/run-machine.md#settings-check). */
export const LASER_MODE_REFUSAL =
  'the controller is in laser mode ($32=1): a spindle loses its speed at every rapid move; write $32=0 first'

/** Whether the controller's `$$` say laser mode (`$32`). */
export const isLaserMode = (settings: Readonly<Record<string, number>>): boolean =>
  (settings['32'] ?? 0) !== 0

/** `settings`: the handshake's `$$` by setting number (`ControllerInfo.settings`). */
export function settingsCheck(
  machine: MachineValuesDTO,
  settings: Readonly<Record<string, number>>,
  against: SettingsCheck['against'],
): SettingsCheck {
  const map = new Map<number, number>()
  for (const [k, v] of Object.entries(settings)) map.set(Number(k), v)
  const diff = machineSettingsDiff(machine, map)
  const differences: SettingsCheck['differences'] = []
  const notInMachine: string[] = []
  // hardening DF263: the import maps travel whatever `$20` says, but only with soft limits on does
  // GRBL stop at it, so only then does a travel difference refuse runs (the library prompt still
  // offers it, docs/modes/run-machine.md#settings-check)
  const softLimits = (settings['20'] ?? 0) !== 0
  for (const c of diff.changes)
    if (!softLimits && c.field.startsWith('travel.')) continue
    else if (c.from === null) notInMachine.push(c.setting)
    else differences.push({ setting: c.setting, field: c.field, controller: c.to, machine: c.from })
  const homingEnabled = (settings['22'] ?? 0) !== 0
  // DF234: laser mode never matches, whatever the machine says: every run starts with the spindle
  const mode = isLaserMode(settings) ? 'laser' : 'spindle'
  if (mode === 'laser')
    differences.unshift({ setting: '$32', field: 'laserMode', controller: 'on', machine: 'off' })
  return {
    against,
    mode,
    matches: differences.length === 0 && homingEnabled,
    differences,
    notInMachine,
    homingEnabled,
  }
}
