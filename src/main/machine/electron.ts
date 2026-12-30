// The machine host in an Electron utility process (the app; ADR 0016), and the run-status push
// to renderers. Doc: docs/modes/run-v0.1.md#processes, #status
import {
  BrowserWindow,
  ipcMain,
  powerSaveBlocker,
  utilityProcess,
  type WebContents,
} from 'electron'
import { spawn } from 'node:child_process'
import type { MachineClient, MachineHostFactory } from '../../core/run/host/client'
import type { RunProgram, RunStatus } from '../../core/run/service'
import type { RunJournal } from '../../core/run/journal'
import { SIMULATED_INPUTS, type SimulatedInput } from '../../core/run/host/protocol'
import type { Logger } from '../../shared/logging'
import type { AppErrorData } from '../../shared/errors/app-error'
import type { SimTiles } from '../../core/run/sim/tiles'
import type { AppLine } from '../../core/run/host/protocol'
import {
  IPC,
  RUN_LINE_IPC_CHANNEL,
  RUN_SIM_TILES_IPC_CHANNEL,
  RUN_STATUS_IPC_CHANNEL,
} from '../../shared/preload-api'
import { createSleepLock } from './sleep-lock'
import { createWindowLeases } from './window-leases'

/** Forks `entryPath` (the bundled utility.ts) per connection. */
export function utilityHostFactory(entryPath: string): MachineHostFactory {
  return (events) => {
    const child = utilityProcess.fork(entryPath, [], { serviceName: 'DFYOM machine host' })
    child.on('message', (m: unknown) => events.message(m))
    child.on('exit', (code) => events.exit(code))
    return {
      post: (message) => child.postMessage(message),
      terminate: () => void child.kill(),
    }
  }
}

/**
 * DF84: answers a DFYOM window's `window.dfyom.run.program(jobId)` with the program the run job
 * streamed, or null (docs/modes/run.md#gcode-panel-df84). Renderer only: no command, no agent tool.
 */
export function registerRunProgramIpc(
  machine: Pick<MachineClient, 'program'>,
  isWindow: (webContentsId: number) => boolean,
): void {
  ipcMain.handle(IPC.runProgram, (event, jobId: unknown): RunProgram | null =>
    isWindow(event.sender.id) && typeof jobId === 'string'
      ? (machine.program(jobId) ?? null)
      : null,
  )
}

/**
 * DF129 RC4: answers a DFYOM window's `run.reconnect(action)` ("Stop trying", "Simulate a lost
 * connection") and `run.record()` (the run record); RC5: `run.recovery(action)` (the recovery panel). Renderer only: no command, no agent tool
 * (docs/modes/run-recovery.md#implementation-rc4).
 */
export function registerRunRecoveryIpc(
  machine: Pick<
    MachineClient,
    | 'cancelReconnect'
    | 'simulateConnectionLoss'
    | 'runRecord'
    | 'reconnectNow'
    | 'dismissInterruption'
    | 'markMachinePowerLost'
    | 'simulateInput'
    | 'simSnapshot'
  >,
  isWindow: (webContentsId: number) => boolean,
): void {
  ipcMain.handle(IPC.runReconnect, async (event, action: unknown): Promise<AppErrorData | null> => {
    if (!isWindow(event.sender.id)) return null
    if (action === 'cancel') {
      machine.cancelReconnect()
      return null
    }
    if (action !== 'simulate') return null
    const r = await machine.simulateConnectionLoss()
    return r.isOk() ? null : r.unwrapErr().toWireData()
  })
  // DF134: a virtual machine input (practice, end-to-end tests); the client refuses a real machine
  ipcMain.handle(
    IPC.runSimulateInput,
    async (event, input: unknown, pressed: unknown): Promise<AppErrorData | null> => {
      if (!isWindow(event.sender.id)) return null
      if (!(SIMULATED_INPUTS as readonly unknown[]).includes(input) || typeof pressed !== 'boolean')
        return null
      const r = await machine.simulateInput(input as SimulatedInput, pressed)
      return r.isOk() ? null : r.unwrapErr().toWireData()
    },
  )
  // DF227 SM4: a window starts drawing the simulated stock: every tile once (docs/modes/run-simulation.md#where-it-runs)
  ipcMain.handle(IPC.runSimSnapshot, async (event): Promise<void> => {
    if (isWindow(event.sender.id)) await machine.simSnapshot()
  })
  ipcMain.handle(IPC.runRecord, (event): RunJournal | null =>
    isWindow(event.sender.id) ? (machine.runRecord() ?? null) : null,
  )
  // DF129 RC5: the recovery panel (docs/modes/run-recovery.md#implementation-rc5)
  ipcMain.handle(IPC.runRecovery, async (event, action: unknown): Promise<AppErrorData | null> => {
    if (!isWindow(event.sender.id)) return null
    if (action === 'dismiss') {
      machine.dismissInterruption()
      return null
    }
    const r =
      action === 'reconnectNow'
        ? machine.reconnectNow()
        : action === 'powerLost'
          ? await machine.markMachinePowerLost()
          : undefined
    return r === undefined || r.isOk() ? null : r.unwrapErr().toWireData()
  })
}

/**
 * DF1514: a DFYOM window's held jog (`run.jogLease`): each step goes straight to the machine host,
 * and a window that crashes, loads its page again or closes ends its holds at once.
 * Renderer only: no command, no agent tool (docs/modes/run-machine.md#a-hold-is-leased-df1514).
 */
export function registerJogLeaseIpc(
  machine: Pick<MachineClient, 'jogLease'>,
  isWindow: (webContentsId: number) => boolean,
): void {
  const leases = createWindowLeases((lease, step) => machine.jogLease(lease, step))
  const watched = new WeakSet<WebContents>()
  ipcMain.handle(IPC.runJogLease, (event, id: unknown, step: unknown): Promise<boolean | null> => {
    const { sender } = event
    if (!isWindow(sender.id)) return Promise.resolve(null)
    if (!watched.has(sender)) {
      watched.add(sender)
      const contentsId = sender.id
      const gone = () => leases.gone(contentsId)
      sender.on('render-process-gone', gone)
      sender.on('destroyed', gone)
      sender.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) gone()
      })
    }
    return leases.step(sender.id, id, step)
  })
}

/**
 * DF129: keeps the computer from sleeping while a run job is active on a real connection, from
 * its start to its end through every wait (a tool change, a pause): system sleep suspends USB, a
 * classic cause of mid-job disconnects. DF203: `prevent-display-sleep` keeps the display awake too
 * (the operator reads the tool-change dialog; a sleeping display can power down a monitor's or
 * dock's USB hub). DF1668: that stops only idle sleep; on Linux a logind lock stops the sleep keys and menus too,
 * and `onHeld` says whether it is had (elsewhere the app can't stop those, and `onHeld` is silent).
 * Doc: docs/modes/run-recovery.md#waiting-at-a-change-hardening-df203, #sleep-keys-and-menus-df1668
 */
export function keepAwake(o: {
  readonly log: Logger
  readonly onHeld: (held: boolean) => void
}): (on: boolean) => void {
  let id: number | undefined
  const lock =
    process.platform === 'linux'
      ? createSleepLock({ spawn: (c, args, opts) => spawn(c, [...args], opts), ...o })
      : undefined
  return (on) => {
    lock?.(on)
    if (on && id === undefined) id = powerSaveBlocker.start('prevent-display-sleep')
    else if (!on && id !== undefined) {
      powerSaveBlocker.stop(id)
      id = undefined
    }
  }
}

/** Pushes every status change to all windows (renderers subscribe through the preload). */
export function pushRunStatus(status: RunStatus): void {
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(RUN_STATUS_IPC_CHANNEL, status)
}

/**
 * DF227 SM4: pushes the simulated stock's tile messages to all windows (typed arrays are
 * structured-cloned; docs/modes/run-simulation.md#where-it-runs).
 */
export function pushSimTiles(tiles: SimTiles): void {
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(RUN_SIM_TILES_IPC_CHANNEL, tiles)
}

/** DF1205: pushes a line the app sent itself to all windows (the Console's "Show all"). */
export function pushRunLine(line: AppLine): void {
  for (const win of BrowserWindow.getAllWindows())
    if (!win.isDestroyed()) win.webContents.send(RUN_LINE_IPC_CHANNEL, line)
}
