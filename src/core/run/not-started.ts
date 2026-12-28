/**
 * A run job that failed before anything reached the machine says so in its error (DF1572), so Run
 * says "did not start" instead of "failed".
 * Doc: docs/modes/z-reference.md#before-start-is-pressed-df1572
 */
import type { AppErrorData } from '../../shared/errors/app-error'

/** The frame data `RunPause.result` adds. */
export const NOT_STARTED = { notStarted: true } as const

/** Nothing moved: certain, never a guess. */
export const notStarted = (e: Pick<AppErrorData, 'frames'>): boolean =>
  e.frames.some((f) => f.data?.['notStarted'] === true)
