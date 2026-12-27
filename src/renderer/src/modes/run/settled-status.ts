// Hardening DF906: the machine's status without what changes with every report while it moves or
// cuts (the position, the feed, the line, the times). The Run panels show and gate on the rest,
// so they render when that changes, not ten times a second; the few read-outs that show a live
// value (the DRO, the progress) read it themselves.
//
// It is computed from the status itself on every read and only compared with the last one, so it
// is never older than the status: a state, an alarm, a gate, a lost connection comes with the same
// push. The type leaves the live fields out, so what is given a `SettledStatus` cannot read one by
// mistake. A field added to `RunStatus` is settled until it is named here: it renders too often
// then, never too late.
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import { deepEqual } from '../../../../core/library/snapshot'
import type { RunStatus } from '../../../../core/run/service'
import { useRun } from './run-store'

type Job = NonNullable<RunStatus['job']>
type Simulation = NonNullable<RunStatus['simulation']>

export type SettledJob = Omit<
  Job,
  'line' | 'sent' | 'executing' | 'elapsedSeconds' | 'secondsLeft' | 'programmed' | 'operation'
>

export type SettledStatus = Omit<
  RunStatus,
  'mpos' | 'wpos' | 'feed' | 'buffer' | 'job' | 'simulation'
> & {
  readonly job?: SettledJob
  readonly simulation?: Omit<Simulation, 'removedVolume' | 'revision'>
}

function settledJob(job: Job): SettledJob {
  const {
    line: _line,
    sent: _sent,
    executing: _executing,
    elapsedSeconds: _elapsed,
    secondsLeft: _left,
    programmed: _programmed,
    operation: _operation,
    ...rest
  } = job
  return rest
}

function settle(status: RunStatus): SettledStatus {
  const { mpos: _m, wpos: _w, feed: _f, buffer: _b, job, simulation, ...rest } = status
  if (simulation === undefined) return job === undefined ? rest : { ...rest, job: settledJob(job) }
  const { removedVolume: _removed, revision: _revision, ...sim } = simulation
  return {
    ...rest,
    ...(job === undefined ? {} : { job: settledJob(job) }),
    simulation: sim,
  }
}

const known = new WeakMap<RunStatus, SettledStatus>()
let last: SettledStatus | undefined

/** `status` without its live fields; the same object as long as it says the same. */
export function settledOf(status: RunStatus): SettledStatus {
  const seen = known.get(status)
  if (seen !== undefined) return seen
  const now = settle(status)
  const kept = last !== undefined && deepEqual(last, now) ? last : now
  last = kept
  known.set(status, kept)
  return kept
}

/** The settled status, rendered again only when it says something else. */
export const useSettledStatus = (): SettledStatus => useRun((s) => settledOf(s.status))
