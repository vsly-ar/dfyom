// Test-only: the STEP fixtures (made by __fixtures__/make-fixtures.py) and the converter's bytes.
// Node is reached through `process.getBuiltinModule`, so src/core keeps no Node imports.
import { createInProcessWorkers, memoryFiles, type WorkerPort } from '../../commands/jobs'

interface NodeProcess {
  getBuiltinModule(id: 'node:fs'): { readFileSync(path: string | URL): Uint8Array }
  getBuiltinModule(id: 'node:module'): {
    createRequire(from: string): { resolve(id: string): string }
  }
}
const proc = () => (globalThis as unknown as { process: NodeProcess }).process

export const STEP_FIXTURES = ['tray', 'ring', 'bevel', 'two-bodies', 'notch'] as const
export type StepFixture = (typeof STEP_FIXTURES)[number]

/** Where a fixture is served in `memoryFiles` (and its file name for imports). */
export const stepPath = (name: StepFixture) => `/models/${name}.step`

export function stepFixture(name: StepFixture): Uint8Array {
  return new Uint8Array(
    proc()
      .getBuiltinModule('node:fs')
      .readFileSync(new URL(`./__fixtures__/${name}.step`, import.meta.url)),
  )
}

let wasm: ArrayBuffer | undefined
/** `occt-import-js.wasm` from node_modules, read once per test file. */
export function occtWasm(): ArrayBuffer {
  if (wasm !== undefined) return wasm
  const p = proc()
  const path = p
    .getBuiltinModule('node:module')
    .createRequire(import.meta.url)
    .resolve('occt-import-js/dist/occt-import-js.wasm')
  const bytes = p.getBuiltinModule('node:fs').readFileSync(path)
  wasm = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  return wasm
}

/** Every fixture served from memory at `stepPath`, plus `extra`. */
export function stepFiles(extra: ReadonlyMap<string, Uint8Array> = new Map()) {
  return memoryFiles(
    new Map([...STEP_FIXTURES.map((n) => [stepPath(n), stepFixture(n)] as const), ...extra]),
  )
}

/** An in-process worker port that runs `step.import` with the real converter. */
export function stepWorkers(extra?: ReadonlyMap<string, Uint8Array>): WorkerPort {
  return createInProcessWorkers({ files: stepFiles(extra), importWasm: occtWasm })
}
