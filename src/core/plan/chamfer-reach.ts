/**
 * What a chamfer's tool leaves sharp (DF1122, RE7): `plan.chamferPartly`, or `plan.chamferNone`
 * when it reaches nothing of the edge and the operation has no moves, read from its current
 * toolpath. Each names the V-bit of the library that reaches more, if there is one.
 * Doc: docs/modes/edge-chamfers.md#stretches
 */
import type { Region2dPort } from '../geometry/2d/port'
import { CHAMFER_ANGLE_TOLERANCE } from '../geometry/tool-fit'
import type { LibraryItem } from '../library/library-item'
import { Tool } from '../library/tool'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { generateRequest } from '../toolpath/request'
import { Ok } from '../../shared/result'
import type { PlanWarning } from './checks'
import type { PlanOperationInput } from './inputs'

/** A tool that leaves this much less sharp (mm) is worth naming. */
const BETTER = 1
/** So many V-bits are tried, the widest first. */
const TRIED = 4

const sharpOf = (tp: Toolpath): { length: number; of: number } =>
  (tp.sharp ?? []).reduce((a, x) => ({ length: a.length + x.length, of: a.of + x.of }), {
    length: 0,
    of: 0,
  })

/** What was found for a toolpath: its request with another tool is generated once per library. */
const found = new WeakMap<Toolpath, { readonly key: string; readonly name: string | undefined }>()

function betterTool(
  input: PlanOperationInput,
  toolpath: Toolpath,
  library: readonly LibraryItem[],
  port: Region2dPort,
): string | undefined {
  const angle = input.tool.angle.mapOr(0, (q) => q.canonical)
  const others = library
    .flatMap((item) => (item.values instanceof Tool ? [{ item, tool: item.values }] : []))
    .filter(
      ({ tool }) =>
        tool.type === 'chamferMill' &&
        Math.abs(tool.angle.mapOr(0, (q) => q.canonical) - angle) <= CHAMFER_ANGLE_TOLERANCE &&
        tool.diameter.canonical < input.tool.diameter.canonical - 1e-6,
    )
    .sort(
      (a, b) =>
        b.tool.diameter.canonical - a.tool.diameter.canonical || a.item.id.localeCompare(b.item.id),
    )
    .slice(0, TRIED)
  const key = others.map(({ item }) => `${item.id}:${item.revision}`).join()
  const known = found.get(toolpath)
  if (known?.key === key) return known.name
  let least = sharpOf(toolpath).length - BETTER
  let name: string | undefined
  for (const { tool } of others) {
    const tp = toGeneratorInputs({ ...input, tool }, port).andThen((r) =>
      generateRequest(r, undefined, () => Ok(port)),
    )
    if (tp.isErr()) continue
    const { length } = sharpOf(tp.unwrap())
    if (length > least) continue
    least = length - BETTER
    name = tool.name
  }
  found.set(toolpath, { key, name })
  return name
}

export function chamferReachFindings(
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
  library: readonly LibraryItem[],
  port: Region2dPort | undefined,
): PlanWarning[] {
  return inputs.flatMap((input): PlanWarning[] => {
    if (input.kind !== 'chamfer') return []
    const tp = current(input)
    if (tp?.sharp === undefined) return []
    const { length, of } = sharpOf(tp)
    const none = !tp.passes.some((p) => p.moves.length > 0)
    const round = (v: number) => Math.round(v * 10) / 10
    const better =
      port === undefined || input.tool.type !== 'chamferMill'
        ? undefined
        : betterTool(input, tp, library, port)
    return [
      {
        code: none ? 'plan.chamferNone' : 'plan.chamferPartly',
        severity: 'warning',
        message:
          (none
            ? 'the tool reaches nothing of this edge beside the walls around it: nothing is cut'
            : `${round(length)} of ${round(of)} mm of this edge stay sharp: a wall is in the tool's way there`) +
          (better === undefined ? '' : `; ${better} reaches more`),
        planOperationId: input.planOperationId,
        rule: 'wall',
        params: {
          sharp: round(length),
          of: round(of),
          ...(better === undefined ? {} : { better }),
        },
      },
    ]
  })
}
