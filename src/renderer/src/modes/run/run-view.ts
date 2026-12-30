// Hardening DF1674 RS2: the run's one state for the Run screen, what each panel does in it, and
// when the layout follows a change. One definition: no panel reads `job.phase` for its visibility.
// The layout is never a gate: what a control may do is `runGates` (machine-state.ts) on the live
// status, and Stop, Feed hold and Reset (immediate) are not in the table at all: they show by the
// status alone.
// Doc: docs/modes/run-layout.md#run-states-df1674
import { useEffect, useState } from 'react'
import { useInspectorMemory, useRememberedGroup } from '../../ui'
import { activeJob, connectionLost, isConnected } from './machine-state'
import { useRun } from './run-store'
import { useSettledStatus, type SettledStatus } from './settled-status'

export const RUN_VIEWS = [
  'disconnected',
  'alarm',
  'toolChange',
  'stopping',
  'paused',
  'homing',
  'active',
  'probing',
  'busy',
  'setupChange',
  'stopped',
  'finished',
  'idle',
] as const
export type RunView = (typeof RUN_VIEWS)[number]

/** What only the window knows. */
export interface RunViewLocal {
  /** It waits for a setup change between two setups' runs. */
  readonly setupChange?: boolean | undefined
  /** A probe of this window runs; another window's reads as `busy`. */
  readonly probing?: boolean | undefined
  /** How the last job ended. */
  readonly ended?: 'done' | 'failed' | 'stopped' | undefined
}

/** The state now; the first match wins. */
export function runView(s: SettledStatus, local: RunViewLocal = {}): RunView {
  if (!isConnected(s) || connectionLost(s)) return 'disconnected'
  if (/^(Alarm|Door)/.test(s.state) || s.alarm !== undefined) return 'alarm'
  const phase = activeJob(s)?.phase
  // a jog or a probe at the wait stays in it
  if (phase === 'toolChange' || phase === 'headChange') return 'toolChange'
  // before Hold: a stop holds the feed first
  if (phase === 'stopping') return 'stopping'
  if (phase === 'held' || phase === 'programPause' || s.state.startsWith('Hold')) return 'paused'
  if (s.state.startsWith('Home')) return 'homing'
  if (phase !== undefined) return 'active'
  if (local.probing === true) return 'probing'
  if (s.state !== 'Idle') return 'busy'
  if (local.setupChange === true) return 'setupChange'
  if (local.ended === 'done') return 'finished'
  if (local.ended !== undefined || s.lastRun?.interruption !== undefined) return 'stopped'
  return s.lastRun?.completed === undefined ? 'idle' : 'finished'
}

/**
 * A section that folds: `own`: as the user left it; `open`, `folded`: so on entering the state,
 * the user may change it while the state lasts; `locked`: folded, cannot be opened.
 */
export type Fold = 'own' | 'open' | 'folded' | 'locked'

export interface RunPanels {
  readonly homing: Fold
  readonly jog: Fold
  readonly overrides: Fold
  /** A simulation's controls in Connection open by themselves; else a click on Connection. */
  readonly simulation: boolean
  /** =0, →0, Go to in Position, Quick slots, and the current tool with Confirm Z0. */
  readonly zeroing: boolean
  /** The workholding, planned-anywhere and comparison texts; a warning always shows. */
  readonly notes: boolean
  /** The dock's tabs: all, or what the program running now needs. */
  readonly tabs: 'all' | 'run'
}

const REST: RunPanels = {
  homing: 'own',
  jog: 'own',
  overrides: 'own',
  simulation: true,
  zeroing: true,
  notes: true,
  tabs: 'all',
}
/** GRBL cannot jog in a hold: the pad would come back disabled (RSQ2). */
const HELD: RunPanels = { ...REST, simulation: false, homing: 'folded', jog: 'folded' }

export const RUN_PANELS: Readonly<Record<RunView, RunPanels>> = {
  disconnected: REST,
  alarm: { ...REST, simulation: false, homing: 'open' },
  toolChange: { ...REST, simulation: false, homing: 'folded', jog: 'open' },
  stopping: HELD,
  paused: HELD,
  homing: REST,
  active: {
    homing: 'locked',
    jog: 'locked',
    overrides: 'open',
    simulation: false,
    zeroing: false,
    notes: false,
    tabs: 'run',
  },
  probing: REST,
  busy: REST,
  setupChange: REST,
  stopped: REST,
  finished: REST,
  idle: REST,
}

/** Streaming this long before the active run's layout: a program of a few lines moves nothing. */
export const INTO_ACTIVE_MS = 600
/** A hold shorter than this moves nothing. */
export const OUT_OF_ACTIVE_MS = 1000

/** How long the layout waits before it follows from `shown` to `next` (0: at once). */
export function layoutDelay(shown: RunView, next: RunView): number {
  if (next === 'active') return INTO_ACTIVE_MS
  if (shown === 'active' && (next === 'paused' || next === 'stopping')) return OUT_OF_ACTIVE_MS
  return 0
}

/** The state now, at once: for what must not wait. */
export function useRunView(): RunView {
  const status = useSettledStatus()
  const setupChange = useRun((s) => s.setupChange !== undefined)
  const probing = useRun((s) => s.probeJobId !== undefined)
  const ended = useRun((s) => s.ended?.kind)
  return runView(status, { setupChange, probing, ended })
}

/**
 * The state the layout stands for: `useRunView`, a little later where a quick change would flicker
 * (`layoutDelay`). A change without a delay shows in the same render.
 */
export function useLayoutView(): RunView {
  const now = useRunView()
  const [shown, setShown] = useState(now)
  const delay = shown === now ? 0 : layoutDelay(shown, now)
  if (delay === 0 && shown !== now) setShown(now)
  useEffect(() => {
    if (delay === 0) return
    const t = setTimeout(() => setShown(now), delay)
    return () => clearTimeout(t)
  }, [delay, now])
  return delay === 0 ? now : shown
}

export const useRunPanels = (): RunPanels => RUN_PANELS[useLayoutView()]

export interface FoldState {
  readonly open: boolean
  readonly locked: boolean
  readonly onOpenChange: (open: boolean) => void
}

/**
 * A folding section: in an `own` state as the user left it, remembered under `key` in the app
 * settings; else as the state asks, and a click there lasts until the state asks for something
 * else and is never written, so the user's own arrangement comes back.
 */
export function useFold(key: string, fold: Fold, defaultOpen: boolean): FoldState {
  const memory = useInspectorMemory()
  const own = useRememberedGroup(key) ?? defaultOpen
  const [here, setHere] = useState<{ fold: Fold; open: boolean } | undefined>(undefined)
  if (here !== undefined && here.fold !== fold) setHere(undefined)
  const chosen = here?.fold === fold ? here.open : undefined
  return {
    open: fold === 'own' ? own : fold !== 'locked' && (chosen ?? fold === 'open'),
    locked: fold === 'locked',
    onOpenChange: (open) => {
      if (fold === 'own') memory.setGroup(key, open)
      else if (fold !== 'locked') setHere({ fold, open })
    },
  }
}
