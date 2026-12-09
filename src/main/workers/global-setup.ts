// Vitest global setup: bundles the test worker entry, the production worker entry, the machine
// host entry and the CLI test entry with Vite's build API into temp `.mjs` files,
// because a worker thread cannot load the TypeScript sources directly. Tests read its path with
// `inject('workerEntry')`. Only the `app` project runs it (docs/conventions/testing.md#tiers).
// Doc: docs/architecture/workers.md#testing
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { build } from 'vite'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    workerEntry: string
    /** The machine host's `worker_threads` entry (src/main/machine/node-worker.ts). */
    machineEntry: string
    /** The production compute worker entry (src/main/workers/entry.ts). */
    productionWorkerEntry: string
    /** The code-mode script sandbox worker (src/main/script/worker.ts; QuickJS bundled in). */
    scriptEntry: string
    /**
     * The CLI (src/main/cli/test-entry.ts; worker entries from `DFYOM_TEST_*` env vars), built
     * into `node_modules/.cache` so its external dependencies resolve. Docs: llm-api.md#testing
     */
    cliEntry: string
  }
}

/** A bundle dir left by a run older than this is gone (ms): no run lasts a day. */
const STALE_MS = 24 * 3600_000

/**
 * Removes the `prefix*` dirs in `dir` older than `STALE_MS`: a run killed before its teardown
 * (Ctrl-C, a killed agent) leaves its bundles behind (hardening DF435: 32 CLI bundles, 95 MB);
 * younger ones may belong to a run still going.
 */
function sweepStale(dir: string, prefix: string): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    const path = join(dir, name)
    try {
      if (now - statSync(path).mtimeMs > STALE_MS) rmSync(path, { recursive: true, force: true })
    } catch {
      // gone meanwhile (another run's sweep) or unreadable: left alone
    }
  }
}

export default async function setup(project: TestProject): Promise<() => void> {
  // The vendored 2D module for CLI test runs (src/main/cli/test-entry.ts): test processes inherit
  // this environment and pass it on to the CLIs they spawn.
  process.env['DFYOM_TEST_REGION2D_WASM'] = resolve(
    import.meta.dirname,
    '../../../vendor/cavalier-contours/cavalier_contours.wasm',
  )
  sweepStale(tmpdir(), 'dfyom-workers-')
  const outDir = mkdtempSync(join(tmpdir(), 'dfyom-workers-'))
  // manifold-3d stays external (its glue locates nothing: the host passes the bytes), imported
  // by absolute path so the bundle needs no node_modules next to it
  const manifold = createRequire(import.meta.url).resolve('manifold-3d/manifold.js')
  const manifoldDir = dirname(manifold)
  // occt-import-js (STEP import, ADR 0022) stays external too: its CommonJS glue needs `require`
  const occt = createRequire(import.meta.url).resolve('occt-import-js')
  const occtDir = dirname(occt)
  const external = (id: string) => id.startsWith(manifoldDir) || id.startsWith(occtDir)
  await build({
    configFile: false,
    logLevel: 'warn',
    ssr: { noExternal: true },
    build: {
      ssr: resolve(import.meta.dirname, 'test-entry.ts'),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      rollupOptions: {
        external,
        output: { format: 'es', entryFileNames: 'test-entry.mjs' },
      },
    },
  })
  await build({
    configFile: false,
    logLevel: 'warn',
    ssr: { noExternal: true },
    build: {
      ssr: resolve(import.meta.dirname, '../machine/node-worker.ts'),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      rollupOptions: { output: { format: 'es', entryFileNames: 'machine-entry.mjs' } },
    },
  })
  await build({
    configFile: false,
    logLevel: 'warn',
    ssr: { noExternal: true },
    build: {
      ssr: resolve(import.meta.dirname, 'entry.ts'),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      rollupOptions: {
        external,
        output: { format: 'es', entryFileNames: 'worker-entry.mjs' },
      },
    },
  })
  await build({
    configFile: false,
    logLevel: 'warn',
    ssr: { noExternal: true },
    build: {
      ssr: resolve(import.meta.dirname, '../script/worker.ts'),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      rollupOptions: { output: { format: 'es', entryFileNames: 'script-entry.mjs' } },
    },
  })
  process.env['DFYOM_TEST_SCRIPT_ENTRY'] = join(outDir, 'script-entry.mjs')
  // Dependencies stay external (pino, the MCP SDK, manifold's wasm lookup): the bundle lives
  // under node_modules/.cache so Node resolves them from the repo's node_modules.
  const cacheDir = resolve(import.meta.dirname, '../../../node_modules/.cache')
  mkdirSync(cacheDir, { recursive: true })
  sweepStale(cacheDir, 'dfyom-cli-test-')
  const cliDir = mkdtempSync(join(cacheDir, 'dfyom-cli-test-'))
  await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      ssr: resolve(import.meta.dirname, '../cli/test-entry.ts'),
      outDir: cliDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      rollupOptions: { output: { format: 'es', entryFileNames: 'cli.mjs' } },
    },
  })
  project.provide('workerEntry', join(outDir, 'test-entry.mjs'))
  project.provide('machineEntry', join(outDir, 'machine-entry.mjs'))
  project.provide('productionWorkerEntry', join(outDir, 'worker-entry.mjs'))
  project.provide('scriptEntry', join(outDir, 'script-entry.mjs'))
  project.provide('cliEntry', join(cliDir, 'cli.mjs'))
  return () => {
    rmSync(outDir, { recursive: true, force: true })
    rmSync(cliDir, { recursive: true, force: true })
  }
}
