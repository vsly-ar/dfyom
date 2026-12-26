/**
 * The toolpath an operation of a run was cut by, for its proof (hardening DF1121): the run record
 * keeps a key of the plan's own toolpath beside the key of its inputs (`cutKeys`), and a later start
 * makes that toolpath again. Another one from the same inputs is another version of the app: what
 * the old one cut is not known to be what the plan counts on. Headless.
 * Doc: docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
 */
import type { Services } from '../commands/context'
import { awaitMachinedDoc } from '../plan/left-out'
import { planOperationInputs, type PlanOperationInput } from '../plan/inputs'
import type { ProjectDoc } from '../project/document'
import { withoutClampsMark, type ToolpathCache } from '../toolpath/cache'
import { cutPath, generatedCutPath } from '../toolpath/cut-path'
import { cacheOf, ensureToolpath, planUpstream, trustedInput } from '../toolpath/generate'
import type { Toolpath } from '../toolpath/model'
import { Err, Ok, type AsyncAppResult } from '../../shared/result'
import type { RanMoves, SameMoves } from './ran-moves'

/** What a run keeps of the plan's toolpath of `input`, as `cache`'s mode made it. */
export const ranMoves = (
  cache: Pick<ToolpathCache, 'trustSetup'>,
  input: PlanOperationInput,
  toolpath: Toolpath,
): RanMoves => ({
  path: generatedCutPath(toolpath),
  served: cutPath(toolpath),
  from: withoutClampsMark(input.inputHash),
  ...(trustedInput(cache, input) ? { trusted: true as const } : {}),
})

/**
 * Whether what ran is what the plan has now, both made in the same mode. With an equal `cutKeys` key
 * `from` may still differ: after a change of what an earlier run cut (a profile's `truthKey`), or of
 * a chamfer the plan leaves out since. Its air is then trimmed after other cuts, and only the path
 * before that tells.
 */
const sameCut = (ran: RanMoves, now: RanMoves): boolean =>
  ran.path === now.path && (ran.from !== now.from || ran.served === now.served)

/**
 * `SameMoves` for the operations in `recorded` (what the record keeps of each): their toolpaths now,
 * each in the mode it ran in. One that cannot be generated any more is not the same.
 */
export async function sameMovesNow(
  doc: ProjectDoc,
  planId: string,
  recorded: ReadonlyMap<string, readonly RanMoves[]>,
  services: Pick<Services, 'workers' | 'toolpaths' | 'region2d' | 'evaluations'>,
  signal: AbortSignal,
): AsyncAppResult<SameMoves> {
  const where = 'sameMovesNow'
  if (recorded.size === 0) return Ok(() => true)
  const cache = cacheOf(services, where)
  if (cache.isErr()) return cache
  // as the export makes them (`exportPlan`)
  const machined = await awaitMachinedDoc(doc, planId, services, signal)
  if (machined.isErr()) return Err(machined.unwrapErr().withContext(where, { planId }))
  const own = machined.unwrap()
  const port = services.region2d
  const upstream = planUpstream(own, planId, port)
  const ids = [...recorded.keys()]
  const of = (some: string[]) => planOperationInputs(own, planId, some, port)
  // one with an error fails the list: each alone then
  const inputs = of(ids).unwrapOrElse(() => ids.flatMap((id) => of([id]).unwrapOr([])))
  const now = new Map<string, RanMoves>()
  const key = (id: string, trusted: boolean) => `${id}\0${trusted}`
  for (const input of inputs) {
    const id = input.planOperationId
    const modes = new Set((recorded.get(id) ?? []).map((r) => r.trusted === true))
    for (const trusted of modes) {
      const aside = cache.unwrap().aside(trusted)
      // a clamp height stated since takes the trust away; what ran had it
      const as = trusted ? unmarked(input) : input
      const tp = await ensureToolpath(
        aside,
        services.workers,
        as,
        { signal, progress: () => undefined },
        port,
        upstream,
      )
      if (tp.isOk()) now.set(key(id, trusted), ranMoves(aside, as, tp.unwrap().toolpath))
      else if (tp.unwrapErr().code === 'op.aborted' || signal.aborted)
        return Err(tp.unwrapErr().withContext(where, { planId, planOperationId: id }))
    }
  }
  return Ok((id, ran) => {
    if (ran === undefined) return true
    const today = now.get(key(id, ran.trusted === true))
    return today !== undefined && sameCut(ran, today)
  })
}

const unmarked = (input: PlanOperationInput): PlanOperationInput => ({
  ...input,
  inputHash: withoutClampsMark(input.inputHash),
  generationHash: withoutClampsMark(input.generationHash),
})
