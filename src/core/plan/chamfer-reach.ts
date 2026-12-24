/**
 * What a chamfer's tool leaves sharp (DF1122, RE7): `plan.chamferPartly`, or `plan.chamferNone`
 * when it reaches nothing of the edge and the operation has no moves, read from its current
 * toolpath. Each names the V-bit of the library that reaches more, if there is one. RE8: and where it
 * cuts into an offcut beside the edge (`plan.chamferOffcut`).
 * Doc: docs/modes/edge-chamfers.md#stretches, #offcuts-beside-the-edge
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
import { findingScope, nameToken, placeToken } from './finding-key'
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
  // (the input too: DF1351 keeps a toolpath across edits its own tool does not read)
  const key = [input.inputHash, ...others.map(({ item }) => `${item.id}:${item.revision}`)].join()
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
    const into = tp?.intoOffcut
    const offcut: PlanWarning[] =
      into === undefined
        ? []
        : [
            {
              code: 'plan.chamferOffcut',
              severity: 'warning',
              message: `the ${input.tool.type === 'chamferMill' ? 'V-bit' : 'tool'} cuts up to ${+into.toFixed(1)} mm deep into the offcut beside this edge: a smaller ${input.tool.type === 'chamferMill' ? 'V-bit or tip offset' : 'one'} keeps out of it`,
              planOperationId: input.planOperationId,
              rule: 'offcut',
              params: { depth: +into.toFixed(1) },
            },
          ]
    if (tp?.sharp === undefined) return offcut
    const { length, of } = sharpOf(tp)
    // RE8: most of it climbs too steeply: no other V-bit of this angle reaches it
    const steep = tp.sharp.reduce((n, x) => n + (x.steep ?? 0), 0) > length / 2
    const mill = input.tool.type === 'chamferMill'
    const none = !tp.passes.some((p) => p.moves.length > 0)
    const round = (v: number) => Math.round(v * 10) / 10
    const better =
      steep || port === undefined || input.tool.type !== 'chamferMill'
        ? undefined
        : betterTool(input, tp, library, port)
    return [
      ...offcut,
      {
        code: none ? 'plan.chamferNone' : 'plan.chamferPartly',
        severity: 'warning',
        message:
          (none
            ? steep
              ? mill
                ? 'this edge climbs too steeply for a V-bit of this angle: nothing is cut'
                : 'the face beside this edge slopes too much for a corner rounding end mill: nothing is cut; a ball end mill follows it'
              : 'the tool reaches nothing of this edge beside the walls and floors around it: nothing is cut'
            : `${round(length)} of ${round(of)} mm of this edge stay sharp: ${
                !steep
                  ? "a wall or floor is in the tool's way there"
                  : mill
                    ? 'it climbs too steeply there for a V-bit of this angle'
                    : 'the face slopes too much there for a corner rounding end mill; a ball end mill follows it'
              }`) + (better === undefined ? '' : `; ${better} reaches more`),
        planOperationId: input.planOperationId,
        rule: steep ? 'steep' : 'wall',
        params: {
          sharp: round(length),
          of: round(of),
          scope: findingScope(
            tp.sharp.flatMap((x) => x.places.map((at) => nameToken(x.operation, placeToken(at)))),
          ),
          ...(better === undefined ? {} : { better }),
        },
      },
    ]
  })
}
