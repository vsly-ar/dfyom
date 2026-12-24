/**
 * The queue of parts at a step behind the evaluation scheduler's `partAtStep`: one request per
 * subject and viewer (a newer one aborts the older), results by hash of the operations cut (least recently
 * used out), and warm-ups of neighbouring steps when nothing else is wanted. The scheduler owns
 * the order against the normal evaluations (`startNext`, `yieldWarmUp`).
 * Doc: docs/architecture/workers.md#parts-at-a-step
 */
import type { AppError } from '../../shared/errors/app-error'
import type { Logger } from '../../shared/logging'
import { fail, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { WorkerPort } from '../commands/jobs'
import type { PartAtStep, PartEvaluation } from '../geometry/evaluate'
import type { CutLimit, PartGeometryInput } from '../geometry/model'
import { stepInput } from '../geometry/part-at-step'
import { hashJson } from '../plan/snapshot'
import { geometryPartAtStep } from '../workers/tasks'

/** Steps kept over all subjects: a walk up and down a list; ≈ 2 MB each on the stress part. */
export const STEP_LRU_SIZE = 16

/** The operations cut at a step, and how far. */
export interface StepCut {
  readonly operationIds: readonly string[]
  readonly limits?: readonly CutLimit[]
}

export interface StepOptions {
  /** Resolves `op.aborted` and drops the request. */
  readonly signal?: AbortSignal
  /**
   * Who looks (a window): each viewer of a subject has its own request, so two views of one plan
   * at different steps never abort each other. Absent: one shared viewer.
   */
  readonly viewer?: string
  /** Steps to make ready when idle, most likely first (the next and the previous one). */
  readonly warmUp?: readonly StepCut[]
  /** Operations that do not cut all of their shape at this step (DF1401). */
  readonly limits?: readonly CutLimit[]
  /** Read the step's edges too, for the 3D view's picker (`PartAtStep.solidEdges`). */
  readonly edges?: boolean
}

/** The whole part's current input, with its hash. */
export interface WholePart {
  readonly hash: string
  readonly input: PartGeometryInput
}

type Resolve = (r: AppResult<PartAtStep>) => void

interface Job {
  readonly subject: string
  /** The subject and its viewer: one request each. */
  readonly slot: string
  readonly whole: WholePart
  readonly hash: string
  readonly input: PartGeometryInput
  readonly controller: AbortController
  /** Who waits for it; empty = a warm-up. */
  resolvers: Resolve[]
  attempt: number
}

interface Ask {
  readonly subject: string
  readonly slot: string
  readonly whole: WholePart
  readonly operationIds: readonly string[]
  readonly limits?: readonly CutLimit[]
  readonly edges: boolean
}

export interface StepQueueOptions {
  readonly workers: WorkerPort
  readonly log: Logger
  readonly lruSize?: number
  /**
   * The whole part's finished evaluation, which serves the last step and says where its chamfers
   * are (`stepInput`).
   */
  readonly evaluated: (hash: string) => AppResult<PartEvaluation> | undefined
  /** The queue or the worker is free for something else. */
  readonly wake: () => void
}

export interface StepQueue {
  request(
    subject: string,
    whole: WholePart,
    operationIds: readonly string[],
    opts: StepOptions,
  ): AsyncAppResult<PartAtStep>
  /** Whether a step occupies the worker (until it has really stopped, if aborted). */
  busy(): boolean
  /**
   * Starts (or answers from a result) the newest request, else a warm-up, of a subject that is
   * `ready`; false when there is none.
   */
  startNext(ready: (subject: string) => boolean): boolean
  /** Stops a running warm-up for more important work; it is made again later. */
  yieldWarmUp(): void
  /** The subject's input changed or it is gone: its requests answer `op.aborted`. */
  drop(subject: string, why: string): void
  close(): void
}

const WHERE = 'partAtStep'
const aborted = (why: string) => fail('op.aborted', why, { where: WHERE })
/** A crash, a timeout or an abort nobody asked for: not the input's fault (as evaluations). */
const TRANSIENT: ReadonlySet<AppError['code']> = new Set([
  'internal.unexpected',
  'op.timeout',
  'op.aborted',
])

export function createStepQueue(opts: StepQueueOptions): StepQueue {
  const lruSize = opts.lruSize ?? STEP_LRU_SIZE
  const results = new Map<string, AppResult<PartAtStep>>()
  /** The request of each slot, waiting or running; insertion order = age. */
  const wanted = new Map<string, Job>()
  let warmUps: Ask[] = []
  let running: Job | undefined

  function stored(job: Pick<Job, 'hash' | 'input' | 'whole'>): AppResult<PartAtStep> | undefined {
    const r = results.get(job.hash)
    if (r !== undefined) {
      results.delete(job.hash)
      results.set(job.hash, r)
      return r
    }
    // the whole part's evaluation has no edges of its end, and cuts everything whole
    return job.input.readEdges !== true &&
      job.input.limits === undefined &&
      job.input.operations.length === job.whole.input.operations.length
      ? opts.evaluated(job.whole.hash)
      : undefined
  }

  function store(hash: string, r: AppResult<PartAtStep>): void {
    results.delete(hash)
    results.set(hash, r)
    while (results.size > lruSize) results.delete(results.keys().next().value!)
  }

  function jobOf({ subject, slot, whole, operationIds, limits, edges }: Ask): Job {
    const input = stepInput(whole.input, operationIds, [], edges, limits)
    const controller = new AbortController()
    // where a chamfer lies depends on the whole part, not only on the operations of the step
    const breaks = new Set(whole.input.edgeBreaks?.flat().map((e) => e.operation))
    const own = hashJson(input)
    const hash = input.operations.some((o) => breaks.has(o.id)) ? `${own}:${whole.hash}` : own
    return { subject, slot, whole, input, hash, controller, resolvers: [], attempt: 1 }
  }

  function answer(job: Job, r: AppResult<PartAtStep>): void {
    if (wanted.get(job.slot) === job) wanted.delete(job.slot)
    const resolvers = job.resolvers
    job.resolvers = []
    for (const resolve of resolvers) resolve(r)
  }

  /** Ends a job early; `running` stays set until the worker has stopped. */
  function abort(job: Job, why: string): void {
    opts.log.debug({ subject: job.subject, hash: job.hash, why }, 'part at step aborted')
    job.controller.abort()
    answer(job, aborted(why))
  }

  function start(job: Job): void {
    running = job
    const breaks = opts.evaluated(job.whole.hash)?.mapOr([], (e) => e.breaks)
    const input = stepInput(
      job.whole.input,
      job.input.operations.map((o) => o.id),
      breaks,
      job.input.readEdges,
      job.input.limits,
    )
    void opts.workers
      .run(geometryPartAtStep, input, { signal: job.controller.signal, progress: () => {} })
      .then((r) => finished(job, r))
  }

  function finished(job: Job, r: AppResult<PartAtStep>): void {
    // closed meanwhile
    if (running !== job) return
    running = undefined
    if (!job.controller.signal.aborted) {
      if (r.isOk() || !TRANSIENT.has(r.unwrapErr().code)) {
        store(job.hash, r)
        answer(job, r)
      } else if (job.attempt === 1 && job.resolvers.length > 0) job.attempt = 2
      else answer(job, r)
    }
    opts.wake()
  }

  /** Stops a running warm-up for more important work; it is made again later. */
  function yieldWarmUp(why: string): void {
    if (running === undefined || running.resolvers.length > 0) return
    if (running.controller.signal.aborted) return
    const { subject, slot, whole, input } = running
    const operationIds = input.operations.map((o) => o.id)
    const limits = input.limits === undefined ? {} : { limits: input.limits }
    const again = { subject, slot, whole, operationIds, ...limits, edges: input.readEdges === true }
    warmUps = [again, ...warmUps]
    abort(running, why)
  }

  return {
    request(subject, whole, operationIds, asked) {
      const { signal, viewer = '', warmUp = [], limits = [], edges = false } = asked
      if (signal?.aborted === true) return Promise.resolve(aborted('aborted'))
      const slot = `${subject}\u0000${viewer}`
      let job = jobOf({ subject, slot, whole, operationIds, limits, edges })
      warmUps = [
        ...warmUp.map((cut) => ({ subject, slot, whole, ...cut, edges: false })),
        ...warmUps.filter((w) => w.slot !== slot),
      ]
      const older = wanted.get(slot)
      const joins = [older, running].find(
        (j) => j?.slot === slot && j.hash === job.hash && !j.controller.signal.aborted,
      )
      if (joins !== undefined) job = joins
      if (older !== undefined && older !== job) abort(older, 'a newer step was asked for')
      if (running?.slot === slot && running !== job && !running.controller.signal.aborted)
        abort(running, 'a newer step was asked for')
      const known = stored(job)
      if (known !== undefined) {
        opts.wake()
        return Promise.resolve(known)
      }
      if (running !== job) yieldWarmUp('a step asked for goes first')
      return new Promise((resolve) => {
        const onAbort = () => {
          job.resolvers = job.resolvers.filter((x) => x !== done)
          resolve(aborted('aborted'))
          if (job.resolvers.length === 0) abort(job, 'nobody waits for it')
        }
        const done: Resolve = (r) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(r)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        job.resolvers.push(done)
        wanted.delete(slot)
        wanted.set(slot, job)
        opts.wake()
      })
    },
    busy: () => running !== undefined,
    startNext(ready) {
      const job = [...wanted.values()].reverse().find((j) => ready(j.subject))
      if (job !== undefined) {
        // the evaluation that went first may have been the same part
        const known = stored(job)
        if (known === undefined) start(job)
        else answer(job, known)
        return true
      }
      const next = warmUps.find((w) => ready(w.subject))
      if (next === undefined) return false
      warmUps = warmUps.filter((w) => w !== next)
      const warm = jobOf(next)
      if (stored(warm) === undefined) start(warm)
      return true
    },
    yieldWarmUp: () => yieldWarmUp('an evaluation goes first'),
    drop(subject, why) {
      warmUps = warmUps.filter((w) => w.subject !== subject)
      for (const job of [...wanted.values()]) if (job.subject === subject) abort(job, why)
      if (running?.subject === subject && !running.controller.signal.aborted) abort(running, why)
    },
    close() {
      for (const job of [...wanted.values()]) abort(job, 'the project was closed')
      if (running !== undefined && !running.controller.signal.aborted)
        abort(running, 'the project was closed')
      running = undefined
      warmUps = []
      results.clear()
    },
  }
}
