// The window's copy of the simulated stock (hardening DF227 SM4): main's tile pushes
// (`window.dfyom.run.onSimTiles`) applied to a column map copy, a full snapshot asked for when a
// simulation with a stock is seen without one, dropped when the simulation ends; the Simulation
// tab's chosen finding. The 3D layer subscribes without re-rendering React (`source`): the map
// changes in place and the layer uploads the owed tiles once per frame.
// Doc: docs/modes/run-simulation.md#implementation-sm4
import { useEffect } from 'react'
import { createStore, useStore, type StoreApi } from 'zustand'
import type { PreloadApi } from '../../../../shared/preload-api'
import { useShell } from '../../shell/ShellContext'
import { applySimTiles, type SimSurfaceData } from '../../viewport/sim-surface'
import type { SimPreset } from '../../../../core/run/sim/column-map'
import type { SimTilesHeader } from '../../../../core/run/sim/tiles'
import { runStoreOf } from './run-store'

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
}

type Store = StoreApi<SimStockState> & { readonly source: SimStockSource; start(): () => void }

function createSimStockStore(bridge: PreloadApi): Store {
  let data: SimSurfaceData | undefined
  const listeners = new Set<() => void>()
  let seq = 0
  const store = createStore<SimStockState>()((set) => ({
    id: undefined,
    revision: 0,
    preset: undefined,
    stock: undefined,
    chosen: undefined,
    choose: (index) => set({ chosen: index === undefined ? undefined : { index, seq: ++seq } }),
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
            store.setState({ chosen: undefined })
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
