/**
 * v0.7 PW10: the Plan simulation's worker (a module Web Worker, bundled by Vite from
 * `new Worker(new URL(...))` in `plan-sim-store.ts`): sweeps the simulated stock off the window's
 * main thread and posts its changed tiles (`plan-sim-host.ts`).
 * Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10
 */
import { createPlanSimHost, meshBuffers, tileBuffers, type PlanSimRequest } from './plan-sim-host'

const host = createPlanSimHost(
  (reply) =>
    self.postMessage(reply, {
      transfer:
        reply.type === 'tiles'
          ? tileBuffers(reply.tiles)
          : reply.type === 'mesh'
            ? meshBuffers(reply.mesh)
            : [],
    }),
  (fn) => setTimeout(fn, 0),
)

self.onmessage = (e: MessageEvent<PlanSimRequest>) => host.handle(e.data)
