// Path of the bundled script sandbox worker (code mode): electron-vite builds `worker.ts` as its
// own main-process chunk (`?modulePath`). Kept apart from node.ts so Vitest never sees the
// build-only import. Doc: docs/architecture/llm-api.md#scripts
/// <reference types="electron-vite/node" />
import entryPath from './worker?modulePath'

export const SCRIPT_ENTRY_PATH: string = entryPath
