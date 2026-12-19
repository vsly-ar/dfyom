// The window's Plan simulation (v0.7 PW10, proposal § Simulation in Plan): the job of the scope
// shown (`planSimInput`), its sweep in a worker (plan-sim-host.ts), the simulated stock as Run's
// layer reads it (`PlanSimSource`, a `SimStockSource` fed with the worker's tile messages through
// `applySimTiles`) and the playback: the playhead, play/pause, the speed. The canvas's
// Simulation view sets `active`; the plan scene draws the stock and the tool marker then. SV5: the
// 3D view's **cut so far** toggle sets it `still`: the stock at the scope's start, no playhead.
// SM-10f: a tilted setup's job plays on the stock model's truth; its surface arrives as a mesh
// (`tiltedMesh`), drawn as the in-process stock is, with its rapid marks (`rapidMarks`).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10
import { createStore, useStore, type StoreApi } from 'zustand'
import { tipAt } from '../../../../../../core/plan/sim/engine'
import {
  simToolChanges,
  type PlanSimInput,
  type PlanSimJob,
  type PlanSimToolChange,
  type PlanSimUnit,
} from '../../../../../../core/plan/sim/job'
import type { InProcessStockMesh } from '../../../../../../core/stock/mesh'
import { applySimTiles, type SimSurfaceData } from '../../../../viewport/sim-surface'
import type { SimMaterialRef } from '../../../../viewport/sim-looks'
import type { SimStockSource } from '../../../run/sim-stock-store'
import {
  createPlanSimHost,
  type PlanSimHost,
  type PlanSimReply,
  type PlanSimRequest,
} from './plan-sim-host'

/** The playback speeds (× machine time), as Run's time scale. */
export const SIM_SPEEDS = [1, 10, 100] as const
export type SimSpeed = (typeof SIM_SPEEDS)[number]
export const DEFAULT_SIM_SPEED: SimSpeed = 10

export type PlanSimStatus =
  /** No job: the Simulation view is not shown, or its toolpaths are still being read. */
  | 'idle'
  /** The job is laid in the worker (its start stock swept). */
  | 'laying'
  | 'ready'
  | 'waiting'
  | 'side'
  | 'empty'
  | 'error'

export interface PlanSimState {
  /** The Simulation view shows (the scene draws the simulated stock). */
  readonly active: boolean
  /**
   * SV5: active for the 3D view's **cut so far** (the stock at the scope's start): no playback,
   * no tool marker, the playhead held at 0.
   */
  readonly still: boolean
  readonly status: PlanSimStatus
  readonly error: string | undefined
  /** The job's key (a job with the same key keeps the playhead). */
  readonly key: string | undefined
  readonly duration: number
  /** The playhead (s). */
  readonly time: number
  readonly playing: boolean
  readonly speed: SimSpeed
  /** Where each of the scope's passes starts (s), for the scrubber's ticks. */
  readonly marks: readonly number[]
  /** SV2: the scope's tool changes (the scrubber's tool-change marks). */
  readonly toolChanges: readonly PlanSimToolChange[]
  /** The tool tip at the playhead, in the setup's WCS (the scene's tool marker). */
  readonly tip: readonly [number, number, number] | undefined
  readonly outdated: boolean
  readonly sides: boolean
  /** SM-10f: the job is a tilted setup's (played on the truth, drawn as `tiltedMesh`). */
  readonly tilted: boolean
  /** SM-10f: a tilted job's truth surface at the time the worker reached (part frame). */
  readonly tiltedMesh: InProcessStockMesh | undefined
  /** A tilted job's rapid marks at that time: where each rapid into material ended (WCS). */
  readonly rapidMarks: readonly (readonly [number, number, number])[]
  /** The worker's id of the laid stock (the layer starts over on a new one). */
  readonly stockId: number | undefined
  /** The stock's library Material (the simulated stock's look). */
  readonly material: SimMaterialRef | undefined
  /** `still`: the 3D view's cut so far (SV5); entering it pauses at the start. */
  setActive(active: boolean, still?: boolean): void
  /** A new input (a scope, a toolpath, a plan change): laid unless its key is the same. */
  load(input: PlanSimInput | undefined, material?: SimMaterialRef): void
  play(): void
  pause(): void
  seek(t: number): void
  /**
   * SV2 (`PageDown`/`PageUp` on the scrubber): paused, to the next (1) or previous (−1) mark, a
   * pass start or a tool change; past the last one the end, before the first the start.
   */
  jump(dir: 1 | -1): void
  setSpeed(speed: SimSpeed): void
}

/**
 * The scrubber's pass ticks: where a pass of the scope starts, once per pass (U9: a unit is a
 * pass of one section, so a setup's drillings, clones and layers ticked every few pixels and hid
 * the tool-change marks). A unit starts a pass when its operation or pass differs from the scope's
 * unit before it. Pure.
 */
export function passMarks(units: readonly PlanSimUnit[]): number[] {
  const marks: number[] = []
  let last: string | undefined
  for (const u of units) {
    if (!u.inScope) continue
    const pass = `${u.planOperationId}\u0000${u.passId ?? ''}`
    if (pass !== last && u.start > 0 && marks[marks.length - 1] !== u.start) marks.push(u.start)
    last = pass
  }
  return marks
}

/** SV2: the time `dir` jumps to from `t` over the marks (pass starts, tool changes). Pure. */
export function markJump(
  t: number,
  dir: 1 | -1,
  marks: readonly number[],
  duration: number,
): number {
  const eps = 1e-6
  const stops = [...new Set([0, ...marks, duration])].sort((a, b) => a - b)
  if (dir > 0) return stops.find((x) => x > t + eps) ?? duration
  return [...stops].reverse().find((x) => x < t - eps) ?? 0
}

export type PlanSimStore = StoreApi<PlanSimState> & {
  readonly source: SimStockSource
  /** The job laid (its pose places the stock in the scene). */
  job(): PlanSimJob | undefined
}

/** What talks to the sweep: a worker, or the host on this thread. */
export interface SimChannel {
  send(request: PlanSimRequest): void
  close(): void
}

/** The worker where `Worker` exists, else the host on the window's thread (tests). */
export function defaultSimChannel(onReply: (r: PlanSimReply) => void): SimChannel {
  if (typeof Worker === 'undefined') {
    const host: PlanSimHost = createPlanSimHost(onReply, (fn) => setTimeout(fn, 0))
    return { send: (r) => host.handle(r), close: () => host.handle({ type: 'drop' }) }
  }
  const worker = new Worker(new URL('./plan-sim.worker.ts', import.meta.url), {
    type: 'module',
    name: 'plan-simulation',
  })
  worker.onmessage = (e: MessageEvent<PlanSimReply>) => onReply(e.data)
  return { send: (r) => worker.postMessage(r), close: () => worker.terminate() }
}

/** A point of the stock frame in the setup's WCS (`pose`, 3 × 4 row by row). */
function poseApply(pose: readonly number[], s: readonly number[]): [number, number, number] {
  const r = (i: number) =>
    pose[4 * i]! * s[0]! + pose[4 * i + 1]! * s[1]! + pose[4 * i + 2]! * s[2]! + pose[4 * i + 3]!
  return [r(0), r(1), r(2)]
}

export function createPlanSimStore(
  channelOf: (onReply: (r: PlanSimReply) => void) => SimChannel = defaultSimChannel,
): PlanSimStore {
  let data: SimSurfaceData | undefined
  let job: PlanSimJob | undefined
  let channel: SimChannel | undefined
  let nextId = 1
  let id = 0
  let frame: number | undefined
  let last: number | undefined
  const listeners = new Set<() => void>()
  const source: SimStockSource = {
    get: () => data,
    subscribe(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
  const changed = () => {
    for (const l of [...listeners]) l()
  }
  const raf: (fn: (t: number) => void) => number =
    typeof requestAnimationFrame === 'function'
      ? (fn) => requestAnimationFrame(fn)
      : (fn) => setTimeout(() => fn(performance.now()), 16) as unknown as number
  const caf: (h: number) => void =
    typeof cancelAnimationFrame === 'function'
      ? (h) => cancelAnimationFrame(h)
      : (h) => clearTimeout(h as unknown as ReturnType<typeof setTimeout>)

  const onReply = (r: PlanSimReply) => {
    if (r.id !== id) return
    if (r.type === 'error') {
      store.setState({ status: 'error', error: r.message, playing: false })
      return
    }
    if (r.type === 'mesh') {
      const pose = job?.pose
      store.setState({
        tiltedMesh: r.mesh,
        rapidMarks: pose === undefined ? [] : r.marks.map((p) => poseApply(pose, p)),
        ...(store.getState().status === 'laying' ? { status: 'ready' as const } : {}),
      })
      return
    }
    data = applySimTiles(data, r.tiles)
    if (store.getState().status === 'laying')
      store.setState({ status: 'ready', stockId: r.tiles.header.id })
    changed()
  }
  const open = (): SimChannel => (channel ??= channelOf(onReply))

  const tipOf = (t: number): PlanSimState['tip'] => {
    if (job === undefined) return undefined
    const tip = tipAt(job, t)
    return tip === undefined ? undefined : poseApply(job.pose, tip.at)
  }
  const stopLoop = () => {
    if (frame !== undefined) caf(frame)
    frame = undefined
    last = undefined
  }
  const tick = (now: number) => {
    frame = undefined
    const s = store.getState()
    if (!s.playing || job === undefined) return
    const dt = last === undefined ? 0 : Math.min(0.1, (now - last) / 1000)
    last = now
    const t = Math.min(s.duration, s.time + dt * s.speed)
    move(t)
    if (t >= s.duration) {
      store.setState({ playing: false })
      last = undefined
      return
    }
    frame = raf(tick)
  }
  const move = (t: number) => {
    store.setState({ time: t, tip: tipOf(t) })
    channel?.send({ type: 'seek', id, t })
  }
  const clear = (status: PlanSimStatus, extra: Partial<PlanSimState> = {}) => {
    stopLoop()
    job = undefined
    if (data !== undefined) {
      data = undefined
      changed()
    }
    channel?.send({ type: 'drop' })
    store.setState({
      status,
      error: undefined,
      key: undefined,
      duration: 0,
      time: 0,
      playing: false,
      marks: [],
      toolChanges: [],
      tip: undefined,
      outdated: false,
      sides: false,
      tilted: false,
      tiltedMesh: undefined,
      rapidMarks: [],
      stockId: undefined,
      ...extra,
    })
  }

  const store = createStore<PlanSimState>()((set, get) => ({
    active: false,
    still: false,
    status: 'idle',
    error: undefined,
    key: undefined,
    duration: 0,
    time: 0,
    playing: false,
    speed: DEFAULT_SIM_SPEED,
    marks: [],
    toolChanges: [],
    tip: undefined,
    outdated: false,
    sides: false,
    tilted: false,
    tiltedMesh: undefined,
    rapidMarks: [],
    stockId: undefined,
    material: undefined,
    setActive(active, still = false) {
      const was = get()
      if (active === was.active && still === was.still) return
      set({ active, still: active && still })
      // the 3D view's cut so far: the stock at the scope's start (a job kept from the Simulation
      // view goes back there)
      if (active && still) {
        stopLoop()
        set({ playing: false })
        if (job !== undefined && was.time !== 0) move(0)
      }
      if (!active) {
        clear('idle')
        channel?.close()
        channel = undefined
      }
    },
    load(input, material) {
      if (material !== get().material) set({ material })
      if (input === undefined) return clear('idle')
      if (input.kind !== 'ready') return clear(input.kind)
      const j = input.job
      if (j.key === get().key && job !== undefined) {
        // the same cut: keep the playhead and the stock
        set({ outdated: j.outdated })
        return
      }
      stopLoop()
      job = j
      id = nextId++
      const marks = passMarks(j.units)
      set({
        status: 'laying',
        error: undefined,
        key: j.key,
        duration: j.duration,
        time: 0,
        playing: false,
        marks,
        toolChanges: simToolChanges(j.units),
        tip: tipOf(0),
        outdated: j.outdated,
        sides: j.sides,
        tilted: j.tilted !== undefined,
        tiltedMesh: undefined,
        rapidMarks: [],
        // a tilted job draws no tiles: the column stock of an earlier job goes
        ...(j.tilted === undefined ? {} : { stockId: undefined }),
      })
      if (j.tilted !== undefined && data !== undefined) {
        data = undefined
        changed()
      }
      open().send({ type: 'load', id, job: j })
    },
    play() {
      const s = get()
      if (s.status !== 'ready' || job === undefined || s.still) return
      // at the end: from the start again
      if (s.time >= s.duration) move(0)
      set({ playing: true })
      last = undefined
      if (frame === undefined) frame = raf(tick)
    },
    pause() {
      stopLoop()
      set({ playing: false })
    },
    seek(t) {
      if (job === undefined) return
      move(Math.max(0, Math.min(get().duration, t)))
    },
    jump(dir) {
      const s = get()
      if (job === undefined) return
      stopLoop()
      set({ playing: false })
      const marks = [...s.marks, ...s.toolChanges.map((c) => c.at)]
      move(markJump(s.time, dir, marks, s.duration))
    },
    setSpeed(speed) {
      set({ speed })
    },
  }))
  return Object.assign(store, { source, job: () => job })
}

let shared: PlanSimStore | undefined

/** The window's Plan simulation. */
export function planSimStore(): PlanSimStore {
  return (shared ??= createPlanSimStore())
}

/** Tests: a fresh store (the old one's worker closed). */
export function resetPlanSimStore(next?: PlanSimStore): void {
  shared?.getState().setActive(false)
  shared = next
}

export function usePlanSim<T>(selector: (s: PlanSimState) => T): T {
  return useStore(planSimStore(), selector)
}
