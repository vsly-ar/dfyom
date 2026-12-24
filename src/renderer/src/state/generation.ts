// What a `plan.toolpath.generate` event means for what a window shows (DF1352). A generation is
// `ready` with its toolpaths and their checks, then compares other cuts for the notes and is
// `finished`; one that fails or is cancelled before that is only `finished`.
// Doc: docs/architecture/workers.md#the-trials-after-the-toolpaths-df1352
import type { ActionEvent } from '../../../core/commands/action-log'

type JobEvent = Extract<ActionEvent, { type: 'job' }>

const generation = (e: ActionEvent): e is JobEvent =>
  e.type === 'job' && e.name === 'plan.toolpath.generate'

/** Toolpaths may have changed (without a revision): what draws or times them reads again. */
export const toolpathsMade = (e: ActionEvent): boolean =>
  generation(e) && (e.state === 'ready' || (e.state === 'finished' && e.outcome?.ok !== true))

/** The findings may have changed too: with the toolpaths, and with the compared cuts' notes. */
export const findingsMade = (e: ActionEvent): boolean =>
  generation(e) && (e.state === 'ready' || e.state === 'finished')
