// The window's copy of the simulated stock (hardening DF227 SM4): main's tile pushes
// (`window.dfyom.run.onSimTiles`) applied to a column map copy, a full snapshot asked for when a
// simulation with a stock is seen without one, dropped when the simulation ends; the Simulation
// tab's chosen finding. The 3D layer subscribes without re-rendering React (`source`): the map
// changes in place and the layer uploads the owed tiles once per frame. DF227 SM7: the colour
// mode (Material / Deviation / Tool) and the last "Compare now" (`design.reference.compare` with
// `source: simulation`, followed with `job.get`), cleared with the simulation.
// Doc: docs/modes/run-simulation.md#implementation-sm4, #implementation-sm7
import { useEffect } from 'react'
import { createStore, useStore, type StoreApi } from 'zustand'
import type { PreloadApi } from '../../../../shared/preload-api'
import { useShell } from '../../shell/ShellContext'
import { applySimTiles, type SimSurfaceData } from '../../viewport/sim-surface'
import type { SimPreset } from '../../../../core/run/sim/column-map'
import type { SimTilesHeader } from '../../../../core/run/sim/tiles'
import type { JobProgress } from '../plan/plan-store'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { SimColourMode } from '../../viewport/sim-colours'
import { runStoreOf } from './run-store'

/** How often a running compare is asked about (ms). */
export const SIM_COMPARE_POLL_MS = 150

/** What the Simulation tab shows of a `design.reference.compare { source: simulation }` result. */
export interface SimCompareView {
  readonly threshold: number
  readonly stats: {
    readonly p95: number
    readonly max: number
    readonly overcutMax: number
    readonly undercutMax: number
    readonly areaOver: number
  }
  readonly regions: readonly unknown[]
  readonly more?: number
  readonly unexplained: number
  /** How many of the regions are as planned: tabs, alignment aids (DF1608). */
  readonly planned?: number
}

/** The last "Compare now": running, its result and the map revision it saw, or its error. */
export interface SimCompareState {
  readonly running?: { readonly jobId?: string; readonly progress?: JobProgress }
  readonly result?: SimCompareView
  /** The simulation's revision when the compare started (an older one: outdated). */
  readonly revision?: number
  readonly error?: AppErrorData
}

/** What the 3D layer reads: the map copy and a subscription to its changes. */
export interface SimStockSource {
  get(): SimSurfaceData | undefined
  /** Called after every applied message; returns the unsubscribe. */
  subscribe(listener: () => void): () => void
}

export interface SimStockState {
  /** The map copy's id and revision (React views re-render on these, not on every tile). */
  readonly id: number | undefined
  readonly revision: number
  /** The laid stock's quality preset and size (from the latest tile message). */
  readonly preset: SimPreset | undefined
  readonly stock: SimTilesHeader['stock'] | undefined
  /** The finding chosen in the Simulation tab (index into `status.simulation.findings`) and a sequence to frame it again. */
  readonly chosen: { readonly index: number; readonly seq: number } | undefined
  choose(index: number | undefined): void
  /** DF227 SM7: how the stock is coloured (per window; Material by default). */
  readonly colours: SimColourMode
  setColours(mode: SimColourMode): void
  /** DF227 SM7: the last "Compare now" of this simulation. */
  readonly compare: SimCompareState | undefined
  /** Compares the live stock with `partId` (the simulated plan's part) at `revision`. */
  runCompare(partId: string, revision: number): Promise<void>
}

type Store = StoreApi<SimStockState> & { readonly source: SimStockSource; start(): () => void }

function createSimStockStore(bridge: PreloadApi): Store {
  let data: SimSurfaceData | undefined
  const listeners = new Set<() => void>()
  let seq = 0
  const store = createStore<SimStockState>()((set, get) => ({
    id: undefined,
    revision: 0,
    preset: undefined,
    stock: undefined,
    chosen: undefined,
    choose: (index) => set({ chosen: index === undefined ? undefined : { index, seq: ++seq } }),
    colours: 'material',
    setColours: (colours) => set({ colours }),
    compare: undefined,
    async runCompare(partId, revision) {
      if (get().compare?.running !== undefined) return
      const kept = get().compare?.result
      const settled = (over: Partial<SimCompareState>): SimCompareState => ({
        ...(kept === undefined ? {} : { result: kept, revision: get().compare?.revision ?? 0 }),
        ...over,
      })
      set({ compare: settled({ running: {} }) })
      const r = await bridge.call('design.reference.compare', {
        partId,
        source: { kind: 'simulation' },
      })
      if (!r.ok) {
        set({ compare: settled({ error: r.error }) })
        return
      }
      const { jobId } = r.value as { jobId: string }
      for (;;) {
        // the simulation ended meanwhile: nothing to show
        if (get().compare === undefined) return
        const info = await bridge.call('job.get', { jobId })
        if (!info.ok) {
          set({ compare: settled({ error: info.error }) })
          return
        }
        const job = info.value as {
          state: string
          progress?: JobProgress
          outcome?: { ok: true; value: unknown } | { ok: false; error: AppErrorData }
        }
        if (job.state === 'finished' && job.outcome !== undefined) {
          const o = job.outcome
          set({
            compare: o.ok
              ? { result: o.value as SimCompareView, revision }
              : settled({ error: o.error }),
          })
          return
        }
        if (job.progress !== undefined)
          set({ compare: settled({ running: { jobId, progress: job.progress } }) })
        await new Promise((resolve) => setTimeout(resolve, SIM_COMPARE_POLL_MS))
      }
    },
  }))
  const source: SimStockSource = {
    get: () => data,
    subscribe(l) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
  const changed = (): void => {
    const h = data?.header
    const now = store.getState()
    const same =
      now.stock !== undefined &&
      h !== undefined &&
      now.stock.length === h.stock.length &&
      now.stock.width === h.stock.width &&
      now.stock.thickness === h.stock.thickness
    store.setState({
      id: h?.id,
      revision: data?.revision ?? 0,
      preset: h?.preset,
      stock: same ? now.stock : h?.stock,
    })
    for (const l of [...listeners]) l()
  }
  return Object.assign(store, {
    source,
    start(): () => void {
      const run = runStoreOf(bridge)
      let asked = false
      const off = bridge.run.onSimTiles((m) => {
        // tiles while no simulation is known yet still count: the status follows
        data = applySimTiles(data, m)
        changed()
      })
      const follow = (): void => {
        const simulated = run.getState().status.simulation !== undefined
        if (!simulated) {
          asked = false
          if (data !== undefined) {
            data = undefined
            store.setState({ chosen: undefined, compare: undefined })
            changed()
          }
          return
        }
        // a simulation with a stock and no copy (this window came later): one snapshot
        if (data === undefined && !asked) {
          asked = true
          void bridge.run.simSnapshot()
        }
      }
      follow()
      const offRun = run.subscribe(follow)
      return () => {
        off()
        offRun()
      }
    },
  })
}

const stores = new WeakMap<PreloadApi, { store: Store; users: number; stop?: () => void }>()

function entry(bridge: PreloadApi): { store: Store; users: number; stop?: () => void } {
  let e = stores.get(bridge)
  if (e === undefined) {
    e = { store: createSimStockStore(bridge), users: 0 }
    stores.set(bridge, e)
  }
  return e
}

/** The window's simulated stock store; follows main while any component uses it. */
export function useSimStockStore(): Store {
  const { bridge } = useShell()
  const e = entry(bridge)
  useEffect(() => {
    e.users += 1
    if (e.users === 1) e.stop = e.store.start()
    return () => {
      e.users -= 1
      if (e.users === 0) {
        e.stop?.()
        delete e.stop
      }
    }
  }, [e])
  return e.store
}

export function useSimStock<T>(selector: (s: SimStockState) => T): T {
  return useStore(useSimStockStore(), selector)
}
