/**
 * The headless runtime of `dfyom mcp`, `dfyom batch` and one-shot calls: CLI logging, the
 * compute pool, the machine host (`worker_threads`), the export port and the app host.
 * Doc: docs/architecture/llm-api.md#processes-and-hosting, docs/modes/run-v0.1.md#processes
 *
 * No Electron import (decision 15): run by `node` in tests and by the app's binary with
 * `ELECTRON_RUN_AS_NODE` when packaged.
 */
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import pino from 'pino'
import { APP_VERSION } from '../version'
import {
  createLogReporter,
  flagValue,
  LOG_LEVEL_FLAG,
  LOG_LEVEL_ENV,
  resolveLogLevel,
  type Logger,
} from '../../shared/logging'
import type { ErrorReporter } from '../../shared/boundary'
import type { OpenProjectInfo } from '../../core/project/lifecycle'
import { Err, Ok, type AsyncAppResult } from '../../shared/result'
import type { MachineClient } from '../../core/run/host/client'
import { createAppHost, type AppHost } from '../host/app-host'
import { createForwardReceiver } from '../logging/forward'
import {
  createMainLogging,
  createStderrLogging,
  installCrashHandlers,
  type MainLogging,
} from '../logging/logger'
import { createMachineClient, workerHostFactory } from '../machine/spawn'
import { createExportFiles } from '../persistence/export-file'
import { createGcodeFiles } from '../persistence/gcode-file'
import { createSourceFiles } from '../persistence/source-files'
import { createFontCatalog } from '../fonts'
import { loadHostRegion2d } from '../region2d/node'
import { loadSettings } from '../settings/store'
import { createScriptSandbox } from '../script/node'
import { createNodeWorkerPool } from '../workers/node'

export { APP_VERSION }

/**
 * Bundled entry files of the workers (`?modulePath` in the build, temp bundles in tests) and the
 * vendored 2D module (`?asset` in the build, the source file in tests).
 */
export interface WorkerEntries {
  readonly worker: string
  readonly machine: string
  readonly region2dWasm: string
  /** The code-mode script sandbox worker (llm-api.md#scripts). */
  readonly script: string
}

export interface HeadlessOptions {
  readonly dataDir: string
  readonly entries: WorkerEntries
  readonly argv: readonly string[]
  readonly env: NodeJS.ProcessEnv
  /** Exits the process on an uncaught error (after logging it at `fatal`) or a signal. */
  readonly exit: (code: number) => void
  /** Where SIGINT/SIGTERM are handled (default `process`). */
  readonly signals?: Pick<NodeJS.Process, 'once'>
  /** Told which projects kept unsaved changes when a signal ended the run. */
  readonly onUnsaved?: (projects: readonly OpenProjectInfo[]) => void
}

export interface Headless {
  readonly host: AppHost
  readonly log: Logger
  readonly report: ErrorReporter
  readonly machine: MachineClient
  /**
   * Abort jobs, close projects (unsaved changes stay recoverable), stop the machine host and
   * workers, flush logs. Returns the projects that had unsaved changes.
   */
  shutdown(): Promise<readonly OpenProjectInfo[]>
}

/** Signals that end a headless run under control (exit code 128 + n). */
export const SIGNALS = { SIGINT: 2, SIGTERM: 15 } as const
/** A shutdown after a signal gets this long, then the process exits anyway. */
export const SIGNAL_SHUTDOWN_MS = 10_000

/**
 * CLI logging: `<data-dir>/logs/`, origin `cli`. Stderr gets a copy only with `--log-level`
 * (at that level): user-facing errors are printed as `code: message` lines instead
 * (docs/conventions/logging.md). Never stdout.
 */
export async function startCliLogging(
  dataDir: string,
  o: Pick<HeadlessOptions, 'argv' | 'env'>,
): Promise<{ logging: MainLogging; instance: string; level: ReturnType<typeof resolveLogLevel> }> {
  const level = resolveLogLevel({ env: o.env[LOG_LEVEL_ENV], argv: o.argv, isDev: false })
  const instance = randomUUID()
  const common = { level: level.level, instance, app: APP_VERSION, proc: 'cli' }
  let logging: MainLogging
  try {
    await mkdir(join(dataDir, 'logs'), { recursive: true })
    const toStderr = flagValue(o.argv, LOG_LEVEL_FLAG) !== undefined
    logging = await createMainLogging({
      ...common,
      dir: join(dataDir, 'logs'),
      ...(toStderr ? { extraStream: pino.destination({ fd: 2, sync: true }) } : {}),
    })
  } catch {
    logging = createStderrLogging({ ...common, level: 'warn' })
  }
  return { logging, instance, level }
}

export async function startHeadless(o: HeadlessOptions): AsyncAppResult<Headless> {
  const { logging, instance, level } = await startCliLogging(o.dataDir, o)
  const { log } = logging
  installCrashHandlers(logging, o.exit)
  if (level.ignored.length > 0)
    log.warn({ ignored: level.ignored }, 'invalid log level override ignored')
  const report = createLogReporter(log.child({ scope: 'boundary' }))
  const forward = createForwardReceiver(logging, report)
  // the 2D port: synchronously for the dispatcher, the bytes for the worker lanes
  const region2d = loadHostRegion2d(o.entries.region2dWasm, log)
  if (region2d.isErr()) {
    logging.flushSync()
    return Err(region2d.unwrapErr())
  }
  const workers = createNodeWorkerPool({
    entryPath: o.entries.worker,
    log,
    logLevel: level.level,
    forward,
    region2dWasm: region2d.unwrap().wasm,
  })
  const machine = createMachineClient({
    factory: workerHostFactory(o.entries.machine),
    log,
    logLevel: level.level,
    forward,
    proc: 'worker',
  })
  // DF1532: the app's setting of this data folder, as it was at the start
  const { experimental } = await loadSettings(o.dataDir, log)
  const host = await createAppHost({
    appData: o.dataDir,
    appVersion: APP_VERSION,
    instanceId: instance,
    log,
    report,
    workers,
    machine,
    exportFiles: createExportFiles(),
    gcodeFiles: createGcodeFiles(),
    sourceFiles: createSourceFiles(),
    fonts: createFontCatalog(),
    region2d: region2d.unwrap().port,
    sandbox: createScriptSandbox({ entryPath: o.entries.script }),
    toolsOnDemand: true,
    experimental: () => experimental,
  })
  if (host.isErr()) {
    workers.terminate()
    machine.close()
    logging.flushSync()
    return Err(host.unwrapErr())
  }
  log.info({ dataDir: o.dataDir, logLevel: level.level }, 'headless instance started')
  let down: Promise<readonly OpenProjectInfo[]> | undefined
  const shutdown = () =>
    (down ??= (async () => {
      const unsaved = await host.unwrap().shutdown()
      // The host stops a running job under control (hold, reset), then disconnects.
      await machine.shutdown(3000)
      workers.terminate()
      log.info('headless instance stopped')
      logging.flushSync()
      return unsaved
    })())
  // An MCP client ends a stdio server with SIGTERM after closing stdin; Ctrl-C sends SIGINT.
  // Both shut down under control (locks released, machine stopped), bounded by a deadline.
  const signals = o.signals ?? process
  for (const [name, n] of Object.entries(SIGNALS))
    signals.once(name as NodeJS.Signals, () => {
      log.warn({ signal: name }, 'signal received, shutting down')
      const deadline = setTimeout(() => o.exit(128 + n), SIGNAL_SHUTDOWN_MS)
      void shutdown().then((unsaved) => {
        clearTimeout(deadline)
        o.onUnsaved?.(unsaved)
        o.exit(128 + n)
      })
    })
  return Ok({ host: host.unwrap(), log, report, machine, shutdown })
}
