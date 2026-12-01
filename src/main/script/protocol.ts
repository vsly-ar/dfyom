/**
 * Messages between the script sandbox worker and its host (src/main/script/node.ts): JSON
 * strings and plain data only. Doc: docs/architecture/llm-api.md#scripts
 */
import type { BridgeReply, LogLevel, SandboxLimits, SandboxOutcome } from '../../core/agent/script'

/** A compiled `WebAssembly.Module` (the Node lib has no WebAssembly types). */
export type WasmModule = object

/** `workerData` of a sandbox worker. */
export interface SandboxWorkerData {
  /** The compiled QuickJS variant (compiled once by the host). */
  readonly wasmModule: WasmModule
  /** The script as written (TypeScript types are stripped in the worker). */
  readonly code: string
  readonly names: readonly string[]
  readonly limits: SandboxLimits
}

export type ToWorker = { readonly type: 'reply'; readonly id: number; readonly reply: BridgeReply }

export type FromWorker =
  | { readonly type: 'call'; readonly id: number; readonly name: string; readonly args: string }
  | { readonly type: 'log'; readonly level: LogLevel; readonly text: string }
  | {
      readonly type: 'progress'
      readonly done: number
      readonly total?: number
      readonly label?: string
    }
  | { readonly type: 'done'; readonly outcome: SandboxOutcome }
