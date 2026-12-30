/**
 * A run is prepared in slices with commands in between (DF1435): what changed since the start of
 * its preparation, so it never streams a program that is no longer the plan's.
 * Doc: docs/architecture/workers.md#changes-during-an-export
 *
 * Headless.
 */
import type { JobContext } from '../commands/context'
import type { AppResult } from '../../shared/result'
import { fail } from '../../shared/result'
import type { ProjectDoc } from '../project/document'
import type { MachineService } from './service'

const SAID = {
  plan: 'the plan or its design was changed',
  mode: 'the Advanced user setting was switched',
  machine: 'the machine or its work zero was changed',
} as const
export type Changed = keyof typeof SAID

export function changedMeanwhile(what: Changed, where: string, planId: string): AppResult<never> {
  const message = `${SAID[what]} while the program was being made: try again`
  return fail('run.state', message, {
    where,
    data: { planId },
    issues: [{ path: ['planId'], rule: 'changedMeanwhile', message, params: { what } }],
  })
}

/** By value too: an edit and its undo are no change. */
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Whether an export of the plan reads the same in both: all but other plans and references. */
export function sameForPlan(a: ProjectDoc, b: ProjectDoc, planId: string): boolean {
  const of = ({ plans, references: _, ...rest }: ProjectDoc): Record<string, unknown> => ({
    ...rest,
    plan: plans[planId],
  })
  const [x, y] = [of(a), of(b)]
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]))
}

/**
 * Follows the document, the app's mode and what the machine says of its last run from here on;
 * the answer is what a program made for `doc` missed, undefined: nothing.
 */
export function watchChanges(
  doc: ProjectDoc,
  planId: string,
  m: MachineService,
  ctx: JobContext,
): () => Changed | undefined {
  let now = doc
  ctx.onDocument((d) => (now = d))
  // (the export reads both: what counts as cut, and whether it waits at the first tool)
  const record = () => {
    const { operationRecord, planRecord, toolInSpindle } = m.status()
    return JSON.stringify([operationRecord, planRecord, toolInSpindle])
  }
  const [mode, ran] = [ctx.services.toolpaths?.trustSetup, record()]
  return () =>
    !sameForPlan(doc, now, planId)
      ? 'plan'
      : ctx.services.toolpaths?.trustSetup !== mode
        ? 'mode'
        : record() !== ran
          ? 'machine'
          : undefined
}
