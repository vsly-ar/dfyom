// Spawning the machine host as a `worker_threads` worker (headless/CLI) and creating the
// `MachineClient` with log forwarding. The Electron utility process is in electron.ts.
// Doc: docs/modes/run-v0.1.md#processes, #logging
import type { SimPreset } from '../../core/run/sim/column-map'
import { Worker } from 'node:worker_threads'
import { MachineClient, type MachineHostFactory } from '../../core/run/host/client'
import type { LogLevel, Logger } from '../../shared/logging'
import type { ForwardReceiver } from '../logging/forward'
import type { RunJournalPort } from '../../core/run/journal'
import type { HeadRestorePort } from '../../core/run/laser-switch'
import type { SettingsRestorePort } from '../../core/run/work-area-seek'
import type { SpindleToolPort } from '../../core/run/spindle-tool'
import type { ZeroLevelPort } from '../../core/run/zero-level'
import type { CutLedgerPort } from '../../core/run/cut-ledger'
import { sha256 } from '../persistence/run-journal'
import { parseBuildOptions } from '../../core/run/grbl/status'

/** The host in a `worker_threads` worker running `entryPath` (a bundled node-worker entry). */
export function workerHostFactory(entryPath: string): MachineHostFactory {
  return (events) => {
    const worker = new Worker(entryPath, { name: 'machine-host' })
    worker.on('message', (m: unknown) => events.message(m))
    worker.on('error', () => {}) // followed by `exit`
    worker.on('exit', (code) => events.exit(code))
    return {
      post: (message) => worker.postMessage(message),
      terminate: () => void worker.terminate(),
    }
  }
}

export interface MachineClientSetup {
  readonly factory: MachineHostFactory
  readonly log: Logger
  readonly logLevel: LogLevel
  /** Writes the host's forwarded log batches; absent = dropped. */
  readonly forward?: ForwardReceiver
  /** Origin of forwarded entries: `utility` in the app, `worker` headless. */
  readonly proc: 'utility' | 'worker'
  /** DF129: the run journal of real runs (docs/modes/run-recovery.md#what-dfyom-keeps). */
  readonly journal?: RunJournalPort
  /** DF129: keeps the computer awake during real runs (the app's power-save blocker). */
  readonly keepAwake?: (on: boolean) => void
  /** DF129 RC4: the setting "Reconnect automatically after a lost connection" (default on). */
  readonly autoReconnect?: () => boolean
  /** DF221: the pending `$20`/`$21` restore of Work area calibration (docs/modes/run.md#work-area-calibration-df221). */
  readonly settingsRestore?: SettingsRestorePort
  /** DF234 LZ3: the spindle's `$32`/`$30`/`$31` during laser runs (docs/modes/run-laser.md#the-restore). */
  readonly headRestore?: HeadRestorePort
  /** DF712: the tool in the real machine's spindle, kept across restarts (docs/modes/run.md#the-tool-in-the-spindle-hardening-df712). */
  readonly spindleTool?: SpindleToolPort
  /** DF1558: on which surface a real machine's Z zero is, kept across restarts (docs/modes/z-reference.md#the-zero-level-over-connections-df1558). */
  readonly zeroLevel?: ZeroLevelPort
  /** DF1692: what a real machine cut, kept across restarts (docs/modes/run-operations.md#what-else-ran-df1692). */
  readonly cutLedger?: CutLedgerPort
  /** DF227 SM4b: the setting `simQuality`, the preset a new simulation lays (docs/modes/run-simulation.md#implementation-sm4b). */
  readonly simPreset?: () => SimPreset
  /** DF227 SM8: the setting `simPractice` (docs/modes/run-simulation.md#implementation-sm8). */
  readonly simPractice?: () => boolean
}

/** The app instance's one machine connection (`services.machine`). */
export function createMachineClient(o: MachineClientSetup): MachineClient {
  return new MachineClient({
    factory: o.factory,
    log: o.log,
    logLevel: o.logLevel,
    ...(o.journal === undefined ? {} : { journal: o.journal, hashProgram: sha256 }),
    ...(o.keepAwake === undefined ? {} : { keepAwake: o.keepAwake }),
    ...(o.settingsRestore === undefined ? {} : { settingsRestore: o.settingsRestore }),
    ...(o.headRestore === undefined ? {} : { headRestore: o.headRestore }),
    ...(o.spindleTool === undefined ? {} : { spindleTool: o.spindleTool }),
    ...(o.zeroLevel === undefined ? {} : { zeroLevel: o.zeroLevel }),
    ...(o.cutLedger === undefined ? {} : { cutLedger: o.cutLedger }),
    ...(o.autoReconnect === undefined ? {} : { reconnect: { enabled: o.autoReconnect } }),
    ...(o.simPreset === undefined ? {} : { simPreset: o.simPreset }),
    ...(o.simPractice === undefined ? {} : { simPractice: o.simPractice }),
    // DF135 C2 test seam: e2e tests mark already cut from a virtual machine's run
    ...(process.env['DFYOM_TEST_VIRTUAL_CUT_MARKS'] === '1' ? { virtualCutMarks: true } : {}),
    // v0.5 RV8 test seam: e2e tests give the virtual machine's homing a scatter (mm)
    ...(Number(process.env['DFYOM_TEST_HOMING_SCATTER'] ?? '') > 0
      ? { virtualHomingScatter: Number(process.env['DFYOM_TEST_HOMING_SCATTER']) }
      : {}),
    // DF174 test seam: e2e tests make the virtual machine another build (`[OPT:]` text, e.g.
    // `VMZHL,35,254`)
    ...((process.env['DFYOM_TEST_VIRTUAL_BUILD'] ?? '') !== ''
      ? { virtualBuild: parseBuildOptions(process.env['DFYOM_TEST_VIRTUAL_BUILD']!) }
      : {}),
    onLog: (batch) =>
      void o.forward?.(
        batch,
        o.proc === 'utility' ? { proc: 'utility' } : { proc: 'worker', worker: 'machine-host' },
      ),
  })
}
