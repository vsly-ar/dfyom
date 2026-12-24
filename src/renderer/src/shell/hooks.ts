// Shell hooks over the bridge and the replica: undo/redo steps, jobs, agent sessions, the window
// title. Doc: docs/conventions/ui.md#undo-and-redo, #jobs-and-progress, #app-shell
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { AgentSessionInfo, CallOpts, CallReply, PreloadApi } from '../../../shared/preload-api'
import type { AppMode } from '../../../core/modes'
import { shellMessages as m } from '../messages/shell'
import { isDirty, type Replica } from '../state/replica'
import type { JobView } from '../ui'
import { useReplica, useShell } from './ShellContext'

interface HistoryItem {
  readonly title: string
  readonly command?: string
  readonly source: { readonly kind: string }
}

/** The mode a history step's command edits (`design.…`, `plan.…`, `run.…`); others: none. */
export function stepMode(command: string | undefined): AppMode | undefined {
  const head = command?.split('.')[0]
  return head === 'design' || head === 'plan' || head === 'run' ? head : undefined
}

/** DF356: an undo or redo that changed another mode than the one shown. */
export interface ElsewhereStep {
  readonly text: string
  readonly mode: AppMode
}

function stepName(items: unknown, throughApply = false): string | null {
  const list = Array.isArray(items) ? (items as HistoryItem[]) : []
  // DF510: an Apply on top is undone together with the edit under it, so Undo names that edit
  const top = throughApply && list[0]?.command === APPLY && list.length > 1 ? list[1] : list[0]
  return top === undefined ? null : m.historyStep(top.title, top.source.kind)
}

const APPLY = 'project.apply'

export interface HistorySteps {
  /** The step undo would revert, or null. */
  readonly undo: string | null
  readonly redo: string | null
  step(which: 'undo' | 'redo'): void
  /**
   * DF356 (UX audit 2026-12-08 2 #10): the last step changed another mode than `mode` ("Undid
   * Add pocket · Design"): a toast names it with Show; null otherwise.
   */
  readonly elsewhere: ElsewhereStep | null
  dismissElsewhere(): void
}

/**
 * A toast's Undo of the edit it reports (DF120 R2): Enter commits and applies, and the Apply is
 * its own undo entry on top of the edit (apply.md § Baseline and undo), so an Apply on top is
 * undone first and then the edit; otherwise one step.
 */
export async function undoEdit(bridge: Pick<PreloadApi, 'call'>): Promise<void> {
  const list = await bridge.call('history.list', { limit: 2 })
  const undo = list.ok ? (list.value as { undo?: { command?: string }[] }).undo : undefined
  if (undo?.[0]?.command === APPLY && undo.length > 1) await bridge.call('history.undo', {})
  await bridge.call('history.undo', {})
}

/**
 * The top undo/redo steps of the bound project (`history.list`), re-read after every change.
 * `throughApply` (the Shape Editor window, DF510): an Apply on top of the history (Enter or
 * auto-apply in the project window) is not a step of its own there: Undo names the edit under it
 * and undoes both (`undoEdit`), so the first Undo visibly undoes the edit.
 */
export function useHistorySteps(
  mode?: AppMode,
  opts: { readonly throughApply?: boolean } = {},
): HistorySteps {
  const throughApply = opts.throughApply === true
  const { bridge } = useShell()
  const replica = useReplica()
  const key = replica.status === 'open' ? replica.key : undefined
  const revision = replica.status === 'open' ? replica.revision : -1
  const [steps, setSteps] = useState<{ undo: string | null; redo: string | null }>({
    undo: null,
    redo: null,
  })
  useEffect(() => {
    if (key === undefined) return
    let live = true
    void bridge.call('history.list', { limit: throughApply ? 2 : 1 }).then((r) => {
      if (!live) return
      if (!r.ok) return setSteps({ undo: null, redo: null })
      const v = r.value as { undo?: unknown; redo?: unknown }
      setSteps({ undo: stepName(v.undo, throughApply), redo: stepName(v.redo) })
    })
    return () => {
      live = false
    }
  }, [bridge, key, revision, throughApply])
  const [elsewhere, setElsewhere] = useState<ElsewhereStep | null>(null)
  const dismissElsewhere = useCallback(() => setElsewhere(null), [])
  const step = useCallback(
    (which: 'undo' | 'redo') => {
      if (key === undefined) return
      void (async () => {
        if (throughApply && which === 'undo') return undoEdit(bridge)
        // the history is shared by every mode (ui.md § Undo and redo): read the step first, so an
        // undo that changes another mode than the one shown can say so
        const list =
          mode === undefined ? undefined : await bridge.call('history.list', { limit: 1 })
        const top = list?.ok
          ? (list.value as Partial<Record<'undo' | 'redo', HistoryItem[]>>)[which]?.[0]
          : undefined
        const r = await bridge.call(`history.${which}`, {})
        const at = stepMode(top?.command)
        if (!r.ok || top === undefined || at === undefined) return setElsewhere(null)
        setElsewhere(
          at === mode ? null : { text: m.historyElsewhere(which, top.title, at), mode: at },
        )
      })()
    },
    [bridge, key, mode, throughApply],
  )
  const base = { step, elsewhere, dismissElsewhere }
  return key === undefined
    ? { undo: null, redo: null, ...base, elsewhere: null }
    : { ...steps, ...base }
}

/**
 * Sends one command through the window's session (one gesture = one undo step; `opts.gesture` for
 * the steps of a live edit, docs/architecture/commands.md#gestures-live-edits).
 */
export function useCall(): (name: string, args: object, opts?: CallOpts) => Promise<CallReply> {
  const { bridge, pending } = useShell()
  return useCallback(
    async (name, args, opts) => {
      const r = await (opts === undefined ? bridge.call(name, args) : bridge.call(name, args, opts))
      // a library edit is pending in projects whose draft plans copy it, without a project event
      if (name.startsWith('library.')) pending.refresh()
      return r
    },
    [bridge, pending],
  )
}

/**
 * Cancels a live edit (Escape in a field's adjust popover): `history.undo { gesture }` reverts and
 * discards the gesture's entry if it is still on top. Resolves false when nothing was reverted
 * (someone committed after it), so the field keeps the value and says so.
 */
export function useCancelGesture(): (gesture: string) => Promise<boolean> {
  const { bridge } = useShell()
  return useCallback(
    async (gesture) => {
      const r = await bridge.call('history.undo', { gesture })
      return r.ok && (r.value as { entrySeq?: unknown }).entrySeq !== null
    },
    [bridge],
  )
}

/** Polling interval of `job.list` while a job runs (progress ticks are not in the action log). */
export const JOB_POLL_MS = 500

interface JobInfo {
  readonly jobId: string
  readonly name: string
  readonly state: 'running' | 'paused' | 'finished'
  readonly pausable?: false
  readonly progress?: { readonly done: number; readonly total?: number; readonly label?: string }
  readonly ready?: unknown
}

export interface Jobs {
  readonly jobs: readonly JobView[]
  pause(id: string): void
  resume(id: string): void
  cancel(id: string): void
}

const NO_JOBS: readonly JobView[] = []

/**
 * One window's `job.list` reads, shared by every `useJobs` (the status bar and the Apply button):
 * read on job events and on `refresh`, polled every `JOB_POLL_MS` while a job runs, never while
 * none does (P7, idle cost: before, each reader polled on its own). Overlapping reads coalesce.
 * Doc: docs/conventions/ui.md#jobs-and-progress
 */
export interface JobsFeed {
  subscribe(listener: () => void): () => void
  get(): readonly JobView[]
  refresh(): void
}

export function createJobsFeed(
  bridge: Pick<PreloadApi, 'call'>,
  events: Pick<Replica, 'onEvent'>,
): JobsFeed {
  let jobs: readonly JobView[] = NO_JOBS
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading = false
  let again = false
  let offEvents: (() => void) | undefined
  const listeners = new Set<() => void>()
  const read = (): void => {
    if (listeners.size === 0) return
    if (reading) {
      again = true
      return
    }
    clearTimeout(timer)
    timer = undefined
    reading = true
    void bridge.call('job.list', {}).then((r) => {
      reading = false
      if (listeners.size === 0) return
      const list = r.ok ? ((r.value as { jobs?: JobInfo[] }).jobs ?? []) : []
      jobs = list
        .filter((j) => j.state !== 'finished')
        .map((j): JobView => ({
          id: j.jobId,
          label:
            (j.ready === undefined ? undefined : m.jobs.readyLabels[j.name]) ??
            m.jobs.labels[j.name] ??
            j.name,
          state: j.state === 'paused' ? 'paused' : 'running',
          ...(j.pausable === false ? { pausable: false } : {}),
          progress: j.progress,
        }))
      for (const l of [...listeners]) l()
      if (again) {
        again = false
        read()
      } else if (jobs.some((j) => j.state === 'running')) timer = setTimeout(read, JOB_POLL_MS)
    })
  }
  return {
    subscribe(listener) {
      listeners.add(listener)
      offEvents ??= events.onEvent((e) => {
        if (e.type === 'job') read()
      })
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        offEvents?.()
        offEvents = undefined
        clearTimeout(timer)
        timer = undefined
        again = false
        jobs = NO_JOBS
      }
    },
    get: () => jobs,
    refresh: read,
  }
}

const jobsFeeds = new WeakMap<Replica, JobsFeed>()

/** Running and paused jobs of the bound project, from the window's shared `JobsFeed`. */
export function useJobs(): Jobs {
  const { bridge, replica } = useShell()
  const state = useReplica()
  const key = state.status === 'open' ? state.key : undefined
  const feed = useMemo(() => {
    let f = jobsFeeds.get(replica)
    if (f === undefined) jobsFeeds.set(replica, (f = createJobsFeed(bridge, replica)))
    return f
  }, [bridge, replica])
  const jobs = useSyncExternalStore(feed.subscribe, feed.get)
  useEffect(() => {
    if (key !== undefined) feed.refresh()
  }, [feed, key])

  const control = useCallback(
    (name: string) => (id: string) => {
      void bridge.call(name, { jobId: id }).then(() => feed.refresh())
    },
    [bridge, feed],
  )
  return {
    jobs: key === undefined ? NO_JOBS : jobs,
    pause: control('job.pause'),
    resume: control('job.resume'),
    cancel: control('job.abort'),
  }
}

/** Attached agent sessions (the "agent connected" indicator). */
export function useAgentSessions(): readonly AgentSessionInfo[] {
  const { bridge } = useShell()
  const [sessions, setSessions] = useState<readonly AgentSessionInfo[]>([])
  useEffect(() => {
    let live = true
    let pushed = false
    // a push that arrives before the list's answer is newer: keep it
    const off = bridge.agents.onSessions((s) => {
      pushed = true
      setSessions(s)
    })
    void bridge.agents.list().then((s) => {
      if (live && !pushed) setSessions(s)
    })
    return () => {
      live = false
      off()
    }
  }, [bridge])
  return sessions
}

/** The native title bar shows the project name and its edit state only (decision 17). */
export function useWindowTitle(): void {
  const replica = useReplica()
  const title =
    replica.status === 'open' ? m.windowTitle(replica.doc.name, isDirty(replica)) : m.appName
  useEffect(() => {
    document.title = title
  }, [title])
}

/** A CSS media query as React state. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query)
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
  )
}
