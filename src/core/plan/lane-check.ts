/**
 * The checks of new toolpaths on the toolpath lane (hardening DF1261, KE5): `plan.toolpath.generate`
 * ends with one `plan.check` task per setup whose toolpaths are current, and the answers go into the
 * caches the queries read (the links', the material and holder checks', the move check's) under the
 * keys and toolpath objects held since the request was made. So an answer is found only by a query
 * about exactly its inputs: after an edit, an undo or a changed run mark meanwhile the query computes
 * its own, as it does after a failed task or without a Generate (KEQ3).
 * Doc: docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5
 *
 * Headless.
 */
import { ctx, fromWire, tryAsync } from '../../shared/result'
import { systemTimers, type JobContext } from '../commands/context'
import type { Region2dPort } from '../geometry/2d/port'
import { keepable, trapCount } from '../geometry/2d/traps'
import type { ProjectDoc } from '../project/document'
import type { ToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { planCheckTask } from '../workers/tasks'
import { setupZero } from './alignment'
import { holderRequest, keepHolder, keptHolder, linkedHolder, preparedHolder } from './holder-stock'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { keptAnswers } from './kept-by-content'
import {
  currentSetup,
  currentSetupTravel,
  keepMaterial,
  keptMaterial,
  linkedSetup,
  materialRequest,
} from './material-check'
import { loadPlan, type LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import {
  withToolpaths,
  type LinksRequest,
  type MovesRequest,
  type SetupCheckRequest,
  type SetupCheckResult,
} from './setup-check'
import { keepLinks, keptLinks, preparedLinks, type PreparedLinks } from './setup-links'
import { checkOperations, moveCheckInput } from './workholding/findings'
import { isMoveCheckKept, keepMoveCheck, moveCheckKey } from './workholding/kept-check'
import { setupWorkholding, type SetupWorkholding } from './workholding/setup'

/** A setup's checks to run, and where their answers belong. */
interface SetupCheck {
  readonly request: SetupCheckRequest
  readonly keep: (r: SetupCheckResult) => void
}

/**
 * Runs what the findings of `planId` need and is not kept yet, setup by setup. A failed task is
 * logged and ends it: the query computes what is missing. 'aborted': the job was.
 */
export async function checkOnLane(
  doc: ProjectDoc,
  planId: string,
  toolpaths: ToolpathCache,
  job: Pick<JobContext, 'services' | 'signal' | 'checkpoint'>,
  progress: (label: string) => void,
): Promise<'aborted' | undefined> {
  if (!keptAnswers.on) return undefined
  const { workers, region2d, log } = job.services
  const loaded = loadPlan(doc, planId, 'checkOnLane')
  const inputs = planOperationInputs(doc, planId, undefined, region2d)
  // the findings say what is wrong with the plan
  if (loaded.isErr() || inputs.isErr()) return undefined
  const plan = loaded.unwrap()
  for (const setup of plan.setups) {
    // the messages are cloned at once: not in one go with the step before
    await new Promise<void>((r) => systemTimers.set(r, 0))
    const cp = await tryAsync(() => job.checkpoint(), 'op.aborted', 'checkpoint')
    if (cp.isErr()) return 'aborted'
    const check = setupCheck(plan, inputs.unwrap(), toolpaths, setup, region2d)
    if (check === undefined) continue
    progress(`Checks: ${setup.name}`)
    const done = await workers.run(planCheckTask, check.request, {
      signal: job.signal,
      progress: () => undefined,
    })
    if (job.signal.aborted) return 'aborted'
    if (done.isErr()) {
      const err = done.unwrapErr().withContext('checkOnLane', { setupId: setup.id })
      log?.warn({ err: err.toJSON() }, 'checks not made on the lane: the findings compute them')
      return undefined
    }
    check.keep(done.unwrap())
  }
  return undefined
}

/** What is not kept yet of a setup's checks; undefined: nothing, or a trap of the 2D library. */
function setupCheck(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  port: Region2dPort | undefined,
): SetupCheck | undefined {
  const traps = trapCount(port)
  const travel = currentSetupTravel(plan, inputs, toolpaths, setup, port)
  const links = preparedLinks(inputs, toolpaths, setup, plan.stock, plan.machine, travel)
  const kept = links === undefined ? undefined : keptLinks(links)
  const planned = kept === undefined ? links : undefined
  // over the kept links' toolpaths; over the generated ones while the links are still to plan
  const material = currentSetup(plan, inputs, toolpaths, setup, kept, port)
  const holder = preparedHolder(plan, inputs, toolpaths, setup, kept, port)
  const holding = setupWorkholding(setup, plan)
  const moves = setupMoves(plan, inputs, toolpaths, setup, holding, port)
  const request: SetupCheckRequest = {
    ...(planned === undefined ? {} : { links: linksRequest(planned, holding) }),
    ...(material === undefined || (planned === undefined && keptMaterial(material) !== undefined)
      ? {}
      : {
          material: {
            ...materialRequest(
              plan,
              material.own,
              material.paths,
              material.generated,
              material.before,
              material.claims,
              port,
              false,
              travel,
            ),
            program: material.paths.map((p) => p !== undefined),
          },
        }),
    ...(holder === undefined || (planned === undefined && keptHolder(holder) !== undefined)
      ? {}
      : { holder: holderRequest(plan, holder.entries, holder.stamps) }),
    ...(moves === undefined || isMoveCheckKept(moves.key) ? {} : { moves: moves.request }),
  }
  if (Object.keys(request).length === 0 || !keepable(port, traps)) return undefined
  return {
    request,
    keep(r) {
      const made =
        planned === undefined || r.links === undefined
          ? undefined
          : withToolpaths(
              r.links,
              planned.ops.map((o) => o.toolpath),
            )
      if (planned !== undefined && made !== undefined) keepLinks(planned, made)
      if (material !== undefined && r.material !== undefined)
        keepMaterial(
          made === undefined ? material : linkedSetup(material, made),
          fromWire(r.material).mapErr(ctx('checkSetup', { setupId: setup.id })),
        )
      if (holder !== undefined && r.holder !== undefined)
        keepHolder(made === undefined ? holder : linkedHolder(holder, made), r.holder)
      if (moves !== undefined && r.moves !== undefined) keepMoveCheck(moves.key, r.moves)
    },
  }
}

function linksRequest(p: PreparedLinks, holding: SetupWorkholding): LinksRequest {
  const { obstacles, ...settings } = p.settings
  return {
    ops: p.ops,
    settings,
    ...(obstacles === undefined
      ? {}
      : { obstacles: { prisms: holding.prisms, margin: obstacles.margin } }),
    seed: p.travel?.seed ?? [],
    claims: p.travel?.claims?.claims ?? [],
    ...(p.travel?.below === undefined ? {} : { below: p.travel.below }),
  }
}

/** The move check of a setup as `workholdingFindings` asks it, once every toolpath is current. */
function setupMoves(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  holding: SetupWorkholding,
  port: Region2dPort | undefined,
): { readonly key: string; readonly request: MovesRequest } | undefined {
  const pairs: { input: PlanOperationInput; toolpath: Toolpath }[] = []
  for (const input of inputs) {
    if (input.setup.id !== setup.id || input.cut === true) continue
    const toolpath = toolpaths.get(input.inputHash)
    if (toolpath === undefined) return undefined
    pairs.push({ input, toolpath })
  }
  if (pairs.length === 0) return undefined
  const zero = setupZero(plan, setup, port)
  const input = moveCheckInput(holding, checkOperations(pairs, zero))
  if (input === undefined) return undefined
  return {
    key: moveCheckKey(input),
    request: {
      ...input,
      zero: [zero[0], zero[1]],
      operations: input.operations.map(({ moves: _, ...o }, i) => ({
        ...o,
        toolpath: pairs[i]!.toolpath,
      })),
    },
  }
}
