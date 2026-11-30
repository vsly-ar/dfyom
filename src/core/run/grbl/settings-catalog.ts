/**
 * GRBL 1.1's settings by number (name and unit from the GRBL v1.1 configuration wiki; the
 * one-sentence descriptions from grbl's `doc/csv/setting_codes_en_US.csv`, GPL-3.0-or-later,
 * © Sungeun K. Jeon / Gnea Research LLC, lightly edited; hardening DF175, gSender research R4) and
 * the read-only controller settings table of the Run inspector (v0.5 RV2): every `$$` line with
 * its name, unit, description, the machine field it maps to and, where the machine differs, the
 * `$n=value` line to copy. DFYOM never writes `$` settings (Q219). Pure.
 * Doc: docs/conventions/ui.md#run-settings-v05-rv2
 */
import { machineSettingsDiff, mappedSetting } from '../../library/grbl-import'
import type { MachineValuesDTO } from '../../library/machine.dto'

export interface GrblSettingInfo {
  readonly name: string
  /** GRBL's unit; `mask` and `boolean` for bit fields and switches. */
  readonly unit: string
  /** What the setting does, one sentence or two (grbl's CSV, DF175). */
  readonly description: string
}

const entry = (name: string, unit: string, description: string): GrblSettingInfo => ({
  name,
  unit,
  description,
})

const axes = (
  first: number,
  what: string,
  unit: string,
  description: (axis: string) => string,
): [number, GrblSettingInfo][] =>
  ['X', 'Y', 'Z'].map((a, i) => [first + i, entry(`${a} ${what}`, unit, description(a))])

/** GRBL 1.1 (`$0`–`$32`, `$100`–`$132`). */
export const GRBL_SETTINGS: ReadonlyMap<number, GrblSettingInfo> = new Map([
  [0, entry('Step pulse time', 'µs', 'Length of each step pulse. Minimum 3 µs.')],
  [
    1,
    entry(
      'Step idle delay',
      'ms',
      'How long the steppers stay enabled after motion stops, to let the machine settle. 255 keeps them always enabled.',
    ),
  ],
  [2, entry('Step pulse invert', 'mask', 'Inverts the step signal per axis (bits 00000ZYX).')],
  [
    3,
    entry(
      'Step direction invert',
      'mask',
      'Inverts the direction signal per axis (bits 00000ZYX).',
    ),
  ],
  [4, entry('Invert step enable pin', 'boolean', 'Inverts the stepper driver enable pin signal.')],
  [5, entry('Invert limit pins', 'boolean', 'Inverts all limit switch input pins.')],
  [6, entry('Invert probe pin', 'boolean', 'Inverts the probe input pin signal.')],
  [10, entry('Status report options', 'mask', 'Chooses the data included in status reports.')],
  [
    11,
    entry(
      'Junction deviation',
      'mm',
      'How fast the machine travels through consecutive moves; a lower value slows corners down.',
    ),
  ],
  [
    12,
    entry(
      'Arc tolerance',
      'mm',
      'Accuracy of G2/G3 arcs as radial error; a very small value may affect performance.',
    ),
  ],
  [
    13,
    entry(
      'Report in inches',
      'boolean',
      'Reports positions and rates in inches (settings stay in mm).',
    ),
  ],
  [
    20,
    entry(
      'Soft limits enable',
      'boolean',
      'Checks every target against the machine travel and alarms when it is exceeded. Needs homing.',
    ),
  ],
  [
    21,
    entry(
      'Hard limits enable',
      'boolean',
      'Stops all motion at once and alarms when a limit switch triggers.',
    ),
  ],
  [22, entry('Homing cycle enable', 'boolean', 'Enables the homing cycle. Needs limit switches.')],
  [
    23,
    entry(
      'Homing direction invert',
      'mask',
      'Homing searches in the positive direction; a set axis bit (00000ZYX) searches in the negative direction.',
    ),
  ],
  [
    24,
    entry(
      'Homing locate feed rate',
      'mm/min',
      'Slow feed to touch the limit switch again and locate it accurately.',
    ),
  ],
  [
    25,
    entry(
      'Homing search seek rate',
      'mm/min',
      'Fast rate to find the limit switch before the slow locating pass.',
    ),
  ],
  [
    26,
    entry(
      'Homing switch debounce delay',
      'ms',
      'A short pause between the homing phases to let a switch settle.',
    ),
  ],
  [
    27,
    entry(
      'Homing switch pull-off distance',
      'mm',
      'How far homing backs off after the switch triggers; homing fails if the switch is not cleared.',
    ),
  ],
  [30, entry('Maximum spindle speed', 'rpm', 'Spindle speed at 100 % PWM duty cycle.')],
  [31, entry('Minimum spindle speed', 'rpm', 'Spindle speed at the lowest PWM duty cycle.')],
  [
    32,
    entry(
      'Laser-mode enable',
      'boolean',
      'Laser mode: consecutive G1/G2/G3 moves do not stop when the spindle speed changes.',
    ),
  ],
  ...axes(100, 'steps per mm', 'steps/mm', (a) => `${a} travel resolution in steps per mm.`),
  ...axes(110, 'max rate', 'mm/min', (a) => `${a} maximum rate, also the G0 rapid rate.`),
  ...axes(
    120,
    'acceleration',
    'mm/s²',
    (a) => `${a} acceleration for motion planning, kept low enough not to lose steps.`,
  ),
  ...axes(
    130,
    'max travel',
    'mm',
    (a) =>
      `${a} travel from the homing switch: the machine space for soft limits and the homing search distance.`,
  ),
])

export interface ControllerSettingRow {
  /** `$110` */
  readonly setting: string
  readonly n: number
  /** GRBL's name; undefined for a setting GRBL 1.1 does not define (a fork's own). */
  readonly name: string | undefined
  readonly unit: string | undefined
  /** DF175: what the setting does (grbl's CSV); absent for a setting GRBL 1.1 does not define. */
  readonly description?: string
  /** The controller's value as a number text (no unit). */
  readonly controller: string
  /** The machine field it maps to (`maxFeedRate.x`), when mapped. */
  readonly field?: string
  /** The machine's value with its unit, when mapped and set. */
  readonly machine?: string
  /** The machine sets another value (a difference of the settings check). */
  readonly differs: boolean
  /** `$130=300`: the machine's value in GRBL's unit, to copy, when it differs. */
  readonly copy?: string
}

/** A GRBL number: at most 3 decimals, no trailing zeros. */
const numberText = (v: number): string =>
  Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/\.?0+$/, '')

/** `$23` keeps the controller's bits from 2 up (Z homing direction): the machine sets X and Y. */
const homingMask = (controller: number, corner: number): number =>
  Math.trunc(controller) - (Math.trunc(controller) % 4) + corner

/**
 * Every setting of `settings` (by number, ascending) with GRBL's name and unit; with a machine,
 * the mapped field, its value and the differences of the settings check (`machineSettingsDiff`:
 * travel only with soft limits on, `$30`/`$31` only for a gCode spindle).
 */
export function controllerSettingsTable(
  settings: Readonly<Record<string, number>>,
  machine?: MachineValuesDTO,
): ControllerSettingRow[] {
  const map = new Map<number, number>()
  for (const [k, v] of Object.entries(settings)) map.set(Number(k), v)
  const diff = machine === undefined ? undefined : machineSettingsDiff(machine, map)
  const differing = new Set(
    (diff?.changes ?? []).filter((c) => c.from !== null).map((c) => c.setting),
  )
  return [...map.entries()]
    .sort(([a], [b]) => a - b)
    .map(([n, value]): ControllerSettingRow => {
      const info = GRBL_SETTINGS.get(n)
      const setting = `$${n}`
      const base = {
        setting,
        n,
        name: info?.name,
        unit: info?.unit,
        ...(info === undefined ? {} : { description: info.description }),
        controller: numberText(value),
      }
      const mapped = machine === undefined ? undefined : mappedSetting(machine, n)
      if (mapped === undefined) return { ...base, differs: false }
      const differs = differing.has(setting)
      const copyValue =
        mapped.value === undefined
          ? undefined
          : n === 23
            ? homingMask(value, mapped.value)
            : mapped.value
      return {
        ...base,
        field: mapped.field,
        ...(mapped.text === undefined ? {} : { machine: mapped.text }),
        differs,
        ...(differs && copyValue !== undefined
          ? { copy: `${setting}=${numberText(copyValue)}` }
          : {}),
      }
    })
}
