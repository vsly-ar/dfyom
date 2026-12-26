/**
 * The slow parts of a plan's findings, computed while `plan.toolpath.generate` runs and in slices
 * (hardening DF1430): the touch-off places, the regions and the necks. Afterwards the window's
 * `plan.warning.list` finds them kept; before, it computed them in one go and the window stood
 * still. Nothing is decided here: each step is the query's own computation, kept under its own key.
 * Doc: docs/architecture/workers.md#findings-computed-in-slices
 *
 * Headless.
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { ProjectDoc } from '../project/document'
import type { ToolpathCache } from '../toolpath/cache'
import type { Stepped } from '../workers/steps'
import type { PathOf } from './cleared-elsewhere'
import { planOperationInputs } from './inputs'
import { keptAnswers } from './kept-by-content'
import { loadPlan } from './plan'
import { regionFindings } from './region-uncut'
import { shapeFindings } from './shape-findings'
import { inSlices } from './slices'
import { referenceSteps } from './z-reference'

/** Computes what the findings of `planId` will ask for; 'aborted': the job was. */
export async function warmFindings(
  doc: ProjectDoc,
  planId: string,
  toolpaths: ToolpathCache,
  port: Region2dPort | undefined,
  signal: AbortSignal,
): Promise<'aborted' | undefined> {
  if (!keptAnswers.on || port === undefined) return undefined
  const done = await inSlices(findingSteps(doc, planId, toolpaths, port), () => signal.aborted)
  return done === 'aborted' ? done : undefined
}

function* findingSteps(
  doc: ProjectDoc,
  planId: string,
  toolpaths: ToolpathCache,
  port: Region2dPort,
): Stepped<void> {
  const loaded = loadPlan(doc, planId, 'warmFindings')
  const inputs = planOperationInputs(doc, planId, undefined, port)
  // the findings say what is wrong with the plan
  if (loaded.isErr() || inputs.isErr()) return
  const plan = loaded.unwrap()
  yield
  yield* referenceSteps(plan, port)
  const hashes = new Map(inputs.unwrap().map((i) => [i.planOperationId, i.inputHash]))
  const pathOf: PathOf = (id) => {
    const hash = hashes.get(id)
    return hash === undefined ? undefined : toolpaths.get(hash)
  }
  for (const op of plan.operations) {
    yield
    regionFindings(plan, port, pathOf, undefined, op.id)
    yield
    shapeFindings(plan, port, pathOf, op.id)
  }
}
