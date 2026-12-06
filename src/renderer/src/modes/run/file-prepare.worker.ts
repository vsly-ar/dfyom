/**
 * Hardening DF93: the Run window's file worker (a module Web Worker, bundled by Vite from
 * `new Worker(new URL(...))` in `file-preparer.ts`). Prepares an external gCode file off the
 * window's main thread; the messages and their handling are in `file-prepare-protocol.ts`.
 * Doc: docs/modes/run.md#run-an-external-g-code-file-df93 (Large files, D10)
 */
import { handleFilePrepare } from './file-prepare-protocol'

self.onmessage = (e: MessageEvent<unknown>) => {
  const { response, transfer } = handleFilePrepare(e.data)
  self.postMessage(response, { transfer })
}
