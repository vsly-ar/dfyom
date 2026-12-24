/**
 * Toolpath passes tagged with the derived pass that cut them (proposal PW2, `Pass.passId`).
 * Today one generator call cuts an operation's passes and emits `Pass.kind`: `rough` belongs to
 * the generating pass, `finish` to an enabled `walls` pass (else to the generating pass, e.g. a
 * chamfer's ring), `through` with it (DF1213: a profile is cut through after its walls, also when
 * the setup's order puts them apart), `drill` to the `drill` pass.
 * Doc: docs/plans/proposal-plan-workbench.md#pass-model-core-headless
 */
import type { OperationKind } from '../../design/part.dto'
import type { PassKind, Toolpath } from '../../toolpath/model'
import type { DerivedPass } from './model'
import { isFinishType } from './fields'
import { generatorOf } from './registry'

/** The derived pass id of each toolpath pass kind; undefined where no pass matches. */
export function passIdsByKind(
  passes: readonly DerivedPass[],
  kind: OperationKind,
): Readonly<Partial<Record<PassKind, string>>> {
  const lead = passes.find((p) => p.enabled && generatorOf(p, kind) !== undefined)
  const walls = passes.find((p) => p.type === 'walls' && p.enabled)
  const floor = passes.find((p) => p.type === 'floor' && p.enabled)
  const drill = passes.find((p) => p.type === 'drill')
  return {
    ...(lead === undefined ? {} : { rough: lead.id }),
    ...((walls ?? lead) === undefined
      ? {}
      : { finish: (walls ?? lead)!.id, through: (walls ?? lead)!.id }),
    ...(floor === undefined ? {} : { floor: floor.id }),
    ...(drill === undefined ? {} : { drill: drill.id }),
  }
}

/** What a toolpath pass of one kind is tagged with. */
export interface PassTag {
  readonly passId: string
  /** A finishing pass's own spindle speed (PW6). */
  readonly spindleSpeed?: number
}

/** The tag of each toolpath pass kind, plain data: all `tagPasses` reads of the derived passes. */
export function passTags(
  passes: readonly DerivedPass[],
  kind: OperationKind,
): Readonly<Partial<Record<PassKind, PassTag>>> {
  return Object.fromEntries(
    Object.entries(passIdsByKind(passes, kind)).map(([k, passId]): [string, PassTag] => {
      const own = passes.find((x) => x.id === passId)
      const rpm =
        // a cut through the floor is the cutting pass's load: its speed (DF1213)
        own !== undefined && isFinishType(own.type) && k !== 'through'
          ? own.feeds.fields.spindleSpeed.mapOr<number | undefined>(undefined, (v) => v.value)
          : undefined
      return [k, { passId, ...(rpm === undefined ? {} : { spindleSpeed: rpm }) }]
    }),
  )
}

/**
 * `toolpath` with each pass's `passId` (passes no derived pass matches stay untagged) and (PW6)
 * a finishing pass's own spindle speed where it differs from the toolpath's (the export writes
 * `M3 S…` before it).
 */
export function tagPasses(
  toolpath: Toolpath,
  passes: readonly DerivedPass[],
  kind: OperationKind,
): Toolpath {
  const tags = passTags(passes, kind)
  return {
    ...toolpath,
    passes: toolpath.passes.map((p) => {
      const tag = tags[p.kind]
      if (tag === undefined) return p
      const { passId, spindleSpeed: rpm } = tag
      return rpm === undefined || rpm === toolpath.spindleSpeed
        ? { ...p, passId }
        : { ...p, passId, spindleSpeed: rpm }
    }),
  }
}
