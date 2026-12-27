// The calculator's feeds for a cut without a plan's operation (quick cuts, the scratch outline):
// the machine whose limits it keeps to, and the question itself.
// Doc: docs/modes/run-quick-cuts.md#tool-and-feeds
import type { z } from 'zod'
import {
  lockedInputs,
  suggestionToDTO,
  type LockedSchema,
} from '../../../../core/feeds-speeds/commands'
import {
  machineLimits,
  suggestCutting,
  type Engagement,
} from '../../../../core/feeds-speeds/suggest'
import type { LibraryItemApiDTO } from '../../../../core/library/tool-api'
import type { MaterialClass } from '../../../../core/library/item'
import { Machine } from '../../../../core/library/machine'
import type { MachineValuesDTO } from '../../../../core/library/machine.dto'
import { Tool } from '../../../../core/library/tool'
import type { ToolValuesDTO } from '../../../../core/library/tool.dto'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { Err, Ok, Some, type Result } from '../../../../shared/result'
import { itemValues } from '../../library/form'
import type { useShell } from '../../shell/ShellContext'

type Bridge = ReturnType<typeof useShell>['bridge']

/** The machine that cuts: its library item, the plan's own copy of its values, or both. */
export interface CuttingMachine {
  /** Tells two machines apart (feeds belong to one). */
  readonly key: string
  readonly libraryId?: string
  readonly copy?: MachineValuesDTO
}

/**
 * The plan's machine (its library item, and its copy for when there is none, DF1509); without a
 * plan the library machine chosen in the navigator.
 */
export function cuttingMachine(
  plan: PlanDTO | undefined,
  chosen: string | undefined,
): CuttingMachine | undefined {
  if (plan === undefined)
    return chosen === undefined ? undefined : { key: chosen, libraryId: chosen }
  const copy = plan.snapshots.find((s) => s.id === plan.machine)
  if (copy?.kind !== 'machine') return undefined
  const { libraryItemId: libraryId } = copy
  return libraryId === undefined
    ? { key: `copy ${copy.id}`, copy: copy.values }
    : { key: libraryId, libraryId, copy: copy.values }
}

type Value = { readonly value: number } | null
/** What `feedsSpeeds.suggest` answers, as far as the panels read it (rpm, mm/min, mm). */
export interface SuggestedFeeds {
  readonly spindleSpeed: Value
  readonly feedRate: Value
  readonly plungeRate: Value
  readonly stepdown: Value
}

/** The library no longer has the machine asked for. */
const machineGone = (e: AppErrorData): boolean =>
  e.issues.some((i) => i.rule === 'unknownItem' && i.path[0] === 'machineLibraryItemId')

/**
 * The calculator's answer within the machine's limits: `feedsSpeeds.suggest` with the library
 * machine; from the plan's copy when that has no library item, or the library no longer has it.
 */
export async function suggestFeeds(
  bridge: Bridge,
  ask: {
    readonly toolId: string
    readonly materialClass: MaterialClass
    readonly engagement: Engagement
    readonly locked?: z.input<typeof LockedSchema> | undefined
    readonly machine: CuttingMachine
  },
): Promise<Result<SuggestedFeeds, AppErrorData>> {
  const { toolId, materialClass, engagement, locked, machine } = ask
  if (machine.libraryId !== undefined) {
    const r = await bridge.call('feedsSpeeds.suggest', {
      toolLibraryItemId: toolId,
      materialClass,
      engagement,
      ...(locked === undefined ? {} : { locked }),
      machineLibraryItemId: machine.libraryId,
    })
    if (r.ok) return Ok(r.value as SuggestedFeeds)
    if (machine.copy === undefined || !machineGone(r.error)) return Err(r.error)
  }
  const got = await bridge.call('library.tool.get', { id: toolId })
  if (!got.ok) return Err(got.error)
  const tool = Tool.fromDTO(itemValues(got.value as LibraryItemApiDTO) as ToolValuesDTO)
  if (tool.isErr()) return Err(tool.unwrapErr().toJSON())
  const limits = Machine.fromDTO(machine.copy!).map(machineLimits)
  if (limits.isErr()) return Err(limits.unwrapErr().toJSON())
  return Ok(
    suggestionToDTO(
      suggestCutting({
        tool: tool.unwrap(),
        materialClass,
        engagement,
        machine: Some(limits.unwrap()),
        locked: lockedInputs(locked ?? {}),
      }),
    ),
  )
}
