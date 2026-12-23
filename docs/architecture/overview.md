# Architecture overview

Status: draft

## Source layout

| Path            | Runs in                                        | Responsibility                                                                                           |
| --------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `src/core/`     | anywhere (renderer, main, workers, CLI, tests) | Headless domain logic and models. **No** Electron, DOM or Node-only APIs.                                |
| `src/shared/`   | anywhere                                       | Cross-process contracts (types), helpers (Result/AppError/logging – see [conventions](../conventions/)). |
| `src/main/`     | Electron main process                          | Windows, app lifecycle, filesystem, devices/serial, IPC handlers, agent API server.                      |
| `src/preload/`  | Preload (sandboxed)                            | Typed bridge exposing `window.dfyom`; contract in `src/shared/preload-api.ts`.                           |
| `src/renderer/` | Renderer (React)                               | UI only; calls core directly for pure logic, and the bridge for privileged work.                         |
| `scripts/`      | Node (dev tooling)                             | Repo tooling, e.g. [version bump](../conventions/versioning.md).                                         |
| `e2e/`          | Node (Playwright)                              | End-to-end tests of the built app ([testing.md](../conventions/testing.md#app-playwright-for-electron)). |
| `docs/`         | –                                              | Source of truth ([README](../README.md)).                                                                |

Enforced by `npm run lint` (import boundaries) and the two tsconfigs (no DOM / no Node globals in `src/core`, `src/shared`) – see [ADR 0015](../decisions/0015-eslint-with-typescript6-api.md).

Build: `electron-vite` (`electron.vite.config.ts`) – outputs to `out/{main,preload,renderer}`; `out/main/cli.js` is the headless CLI/MCP entry without Electron ([llm-api.md](llm-api.md#processes-and-hosting)).

## IPC

- Renderer has `contextIsolation`, `sandbox` and no Node integration.
- All privileged capabilities go through a small typed preload API (contract: `src/shared/preload-api.ts`).
- Every capability exposed to the UI must also be reachable by agents ([llm-api.md](llm-api.md)) – ideally both are thin adapters over the same command layer in `src/core`. Window plumbing is not a capability: the replica snapshot and patch stream, the window's close handshake, the GUI settings (which include agents' own access, so agents must not change them), the part evaluation push for the viewport, design parts and plans' parts ([workers.md](workers.md#evaluation-status), [plan-v0.2.md](../modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene)), the native file dialogs (the window then calls `project.open` / `project.save` / `design.reference.import` with the path, as an agent does), a reference's triangles for the viewport ghost ([reference-model.md](../modes/reference-model.md#ghost-mesh-task-r3)), the choice of window for New / Open (`window.openProject` runs the same opening commands in the window that should show the project), opening the project's Shape Editor window on a shape and what it shares with the project window (`shapeEditor.open` / `.target` / `.shown` / `.shareImport` / `.lastImport`, [ui.md](../conventions/ui.md#shape-editor-window-df94)), opening the Help window on an article (`help.open` / `.target`, [ui.md](../conventions/ui.md#help-window-df229); agents read the same articles as `dfyom://help/…` resources) and the native menu's actions are IPC only ([ui.md](../conventions/ui.md#shell-state)).

## Threading

Heavy operations (toolpath generation, simulation, optimization) run off the UI thread ([ADR 0016](../decisions/0016-compute-workers-in-dispatcher-process.md): `worker_threads` in the dispatcher's process for computation, a utility process for machine I/O; design in [workers.md](workers.md); work derived from what one window shows runs in a Web Worker of that window, so far the Run window's external gCode file preparation, [workers.md § Hosting](workers.md#hosting)) and must provide:

- progress observability and UI indication,
- pause / abort,
- automatic throttling (not user-facing).

**Long arrays are looped over, not spread into a call.** `Math.min(...xs)` or `out.push(...xs)` over a path's points, a mesh, a program or an imported file overflows the stack, in a worker sooner; use [`long-arrays.ts`](../../src/shared/long-arrays.ts) (DF1321).

## Open questions

- Stock model (in-process stock for planning, verification, display, 3+2): [stock-model.md](stock-model.md) (models, roles, tolerances, invariants, the headless `StockQuery` in `src/core/stock/`); the target design and its slices in [proposal-stock-model.md](proposal-stock-model.md) (accepted 2026-12-07).
- Command layer design: [commands.md](commands.md) ([ADR 0005](../decisions/0005-shared-command-layer.md)).
- Persistence: [persistence.md](persistence.md) ([ADR 0006](../decisions/0006-project-archive-with-working-folder.md)).
- Geometry: [geometry.md](geometry.md) ([ADR 0007](../decisions/0007-layered-geometry-without-brep-kernel.md)).
