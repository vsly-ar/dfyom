/**
 * What an open connection takes from its machine, and how it follows the machine's edits in the
 * library (DF1229). Pure and headless; nothing here writes to a controller.
 * Doc: docs/modes/run-machine.md#edits-of-the-connected-machine-df1229
 */
import type { Library } from '../library/library'
import { Machine } from '../library/machine'
import type { MachineValuesDTO } from '../library/machine.dto'
import type { MachineService } from './service'
import { machineWorkArea, type WorkAreaSetting } from './work-area'

/** What the commands keep from the connection's machine (`MachineService.connect`). */
export interface ConnectProfile {
  /** The spindle override's floor (rpm, docs/modes/run-machine.md#overrides-m6). */
  readonly spindleMinSpeed?: number | undefined
  /** DF93: the machine's values, for a file run's settings check on a real connection. */
  readonly machine?: MachineValuesDTO | undefined
  /** v0.5 RV7: the library machine the connection was made for, and its work area. */
  readonly libraryMachineId?: string | undefined
  readonly workArea?: WorkAreaSetting | undefined
  /** DF1682: the `$$` the library machine kept from the connection before this one. */
  readonly lastSettings?: Readonly<Record<string, number>> | undefined
}

/**
 * `machine` as a connection keeps it; `shop`: the library machine the work area is taken from
 * (the shop's measurement, RV7) when `machine` is a plan's older copy of it.
 */
export function connectProfile(
  machine: Machine,
  libraryMachineId: string | undefined,
  shop: Machine = machine,
): ConnectProfile {
  const workArea = machineWorkArea(shop)
  // a manual spindle ignores S and has no spindle override
  const spindleMinSpeed =
    machine.spindle.control === 'gcode'
      ? machine.spindle.minSpeed.mapOr(undefined, (q) => q.canonical)
      : undefined
  return {
    machine: machine.toDTO() as MachineValuesDTO,
    ...(spindleMinSpeed === undefined ? {} : { spindleMinSpeed }),
    ...(libraryMachineId === undefined ? {} : { libraryMachineId }),
    ...(workArea === undefined ? {} : { workArea }),
  }
}

/**
 * Hands every edit of a library machine to the connection, which takes its own machine's when
 * nothing is under way. A removed or unreadable machine changes nothing. Returns the unsubscribe.
 */
export function followLibrary(library: Library, machine: MachineService): () => void {
  return library.subscribe((c) => {
    if (c.kind !== 'machine' || c.change !== 'updated') return
    const found = library.lookup('machine', c.id)
    if (found.state === 'found' && found.item.values instanceof Machine)
      machine.machineEdited?.(connectProfile(found.item.values, c.id))
  })
}
