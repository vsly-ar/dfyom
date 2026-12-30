/**
 * DF1668: logind's block lock on sleep and on the suspend, hibernate and power keys and the lid, held from the accepted
 * start of a real run to its end (Linux; Electron's blocker stops only idle sleep). `systemd-inhibit`
 * takes the lock and runs `cat` on a pipe from this process: when DFYOM ends in any way, a crash or
 * a kill too, the pipe closes, `cat` ends and logind drops the lock.
 * It never holds up a run: nothing here waits, and a lock that can't be had is logged and reported.
 * Kept free of Electron and with an injected spawn, so its lifecycle is unit-tested.
 * Doc: docs/modes/run-recovery.md#sleep-keys-and-menus-df1668
 */
import type { SpawnOptions } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import type { Logger } from '../../shared/logging'
import { tryCatch } from '../../shared/result'

/** What the lock uses of a `ChildProcess`. */
export interface LockChild {
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  kill(signal: NodeJS.Signals): boolean
  on(event: 'error', listener: (e: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
}

export type SpawnLock = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => LockChild

/**
 * What to block, tried in this order: logind refuses the whole lock when one part is refused. The
 * keys' own locks also cover a long press. By logind's defaults the sleep lock alone stops the sleep
 * keys, but neither the power key (it shuts down) nor the lid.
 */
const WHAT = [
  'sleep:handle-suspend-key:handle-hibernate-key:handle-power-key:handle-lid-switch',
  'sleep:handle-suspend-key:handle-hibernate-key',
  'sleep',
] as const
/** Said by the child once it runs, which is after the lock is taken. */
const HELD = 'held'
/** Without the lock this long after the start, the run says so (ms). */
export const LOCK_WAIT_MS = 5000

/** The lock of one run. */
interface Lock {
  child?: LockChild
  timer?: NodeJS.Timeout
  /** What `onHeld` was last told. */
  told?: boolean
}

export function createSleepLock(o: {
  readonly spawn: SpawnLock
  readonly log: Logger
  /** Whether a run that is on has the lock; called on a change only. */
  readonly onHeld: (held: boolean) => void
}): (on: boolean) => void {
  /** The lock of the run that is on; events of an earlier one's child count no more. */
  let current: Lock | undefined

  const tell = (lock: Lock, held: boolean, why = '') => {
    if (current !== lock) return
    clearTimeout(lock.timer)
    if (lock.told === held) return
    lock.told = held
    if (held) o.log.info({}, 'sleep lock held')
    else o.log.warn({ why }, 'no sleep lock: a sleep key or menu can stop the run')
    o.onHeld(held)
  }

  const take = (lock: Lock, attempt: number, plain: boolean) => {
    const what = WHAT[attempt]
    if (what === undefined) return
    const args = [
      `--what=${what}`,
      '--who=DFYOM',
      '--why=A CNC run is in progress',
      '--mode=block',
      // never a password dialog over a run; systemd versions without the option never ask
      ...(plain ? [] : ['--no-ask-password']),
      'sh',
      '-c',
      `echo ${HELD}; exec cat`,
    ]
    const spawned = tryCatch(
      () => o.spawn('systemd-inhibit', args, { stdio: ['pipe', 'pipe', 'pipe'] }),
      'internal.unexpected',
      'systemd-inhibit did not start',
    )
    if (spawned.isErr()) {
      tell(lock, false, spawned.unwrapErr().message)
      return
    }
    const child = spawned.unwrap()
    lock.child = child
    let held = false
    let said = ''
    child.stdout?.on('data', (d: Buffer | string) => {
      if (held || !String(d).includes(HELD)) return
      held = true
      tell(lock, true)
    })
    child.stderr?.on('data', (d: Buffer | string) => {
      said = `${said}${String(d)}`.slice(0, 500)
    })
    // a pipe to a child that is gone
    child.stdin?.on('error', () => {})
    child.on('error', (e) => {
      // it never ran: nothing smaller to try
      if (lock.child === child) delete lock.child
      tell(lock, false, e.message)
    })
    child.on('close', (code) => {
      if (current !== lock || lock.child !== child) return
      if (!held && !plain && /unrecognized option/i.test(said)) take(lock, attempt, true)
      else if (!held && attempt + 1 < WHAT.length) {
        o.log.warn({ what, why: said.trim() }, 'sleep lock refused, trying less')
        take(lock, attempt + 1, plain)
      } else tell(lock, false, said.trim() || `systemd-inhibit ended (${code ?? 'signal'})`)
    })
  }

  return (on) => {
    if (on) {
      if (current !== undefined) return
      const lock: Lock = {}
      current = lock
      lock.timer = setTimeout(() => tell(lock, false, 'no answer from logind'), LOCK_WAIT_MS)
      lock.timer.unref()
      take(lock, 0, false)
      return
    }
    const lock = current
    current = undefined
    if (lock === undefined) return
    clearTimeout(lock.timer)
    lock.child?.stdin?.end()
    lock.child?.kill('SIGTERM')
  }
}
