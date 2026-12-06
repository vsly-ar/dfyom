/**
 * Toolpath passes tagged with the derived pass that cut them (proposal PW2, `Pass.passId`).
 * Today one generator call cuts an operation's passes and emits `Pass.kind`: `rough` belongs to
 * the generating pass, `finish` to an enabled `walls` pass (else to the generating pass, e.g. a
 * chamfer's ring), `drill` to the `drill` pass.
 * Doc: docs/plans/proposal-plan-workbench.md#pass-model-core-headless
 */
import type { OperationKind } from '../../design/part.dto'
import type { PassKind, Toolpath } from '../../toolpath/model'
import type { DerivedPass } from './model'
import { generatorOf } from './registry'

/** The derived pass id of each toolpath pass kind; undefined where no pass matches. */
export function passIdsByKind(
  passes: readonly DerivedPass[],
  kind: OperationKind,
): Readonly<Partial<Record<PassKind, string>>> {
  const lead = passes.find((p) => p.enabled && generatorOf(p, kind) !== undefined)
  const walls = passes.find((p) => p.type === 'walls' && p.enabled)
  const drill = passes.find((p) => p.type === 'drill')
  return {
    ...(lead === undefined ? {} : { rough: lead.id }),
    ...((walls ?? lead) === undefined ? {} : { finish: (walls ?? lead)!.id }),
    ...(drill === undefined ? {} : { drill: drill.id }),
  }
}

/** `toolpath` with each pass's `passId` (passes no derived pass matches stay untagged). */
export function tagPasses(
  toolpath: Toolpath,
  passes: readonly DerivedPass[],
  kind: OperationKind,
): Toolpath {
  const ids = passIdsByKind(passes, kind)
  return {
    ...toolpath,
    passes: toolpath.passes.map((p) => {
      const passId = ids[p.kind]
      return passId === undefined ? p : { ...p, passId }
    }),
  }
}
