// The logind lock of a real run (DF1668), with a fake child: nothing here takes a lock.
// Doc: docs/modes/run-recovery.md#sleep-keys-and-menus-df1668
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noopLogger } from '../../shared/logging'
import { createSleepLock, LOCK_WAIT_MS, type LockChild, type SpawnLock } from './sleep-lock'

class FakeChild extends EventEmitter implements LockChild {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly signals: string[] = []
  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal)
    return true
  }
  refuse(why: string) {
    this.stderr.emit('data', Buffer.from(why))
    this.emit('close', 1)
  }
  hold() {
    this.stdout.emit('data', Buffer.from('held\n'))
  }
}

function rig(spawn?: SpawnLock) {
  const children: FakeChild[] = []
  const calls: string[][] = []
  const held: boolean[] = []
  const lock = createSleepLock({
    spawn:
      spawn ??
      ((command, args) => {
        calls.push([command, ...args])
        const child = new FakeChild()
        children.push(child)
        return child
      }),
    log: noopLogger,
    onHeld: (h) => held.push(h),
  })
  const what = () => calls.map((c) => c.find((a) => a.startsWith('--what=')))
  return { lock, children, calls, held, what }
}

const KEYS = '--what=sleep:handle-suspend-key:handle-hibernate-key'
const ALL = `${KEYS}:handle-power-key:handle-lid-switch`

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('the sleep lock of a real run (DF1668)', () => {
  it('is taken once at the start, held by a child on our pipe, and let go at the end', () => {
    const r = rig()
    r.lock(true)
    r.lock(true)
    expect(r.children).toHaveLength(1)
    expect(r.calls[0]).toEqual(
      expect.arrayContaining(['systemd-inhibit', ALL, '--mode=block', '--no-ask-password']),
    )
    // `cat` reads the pipe: it ends with this process, whatever ends it
    expect(r.calls[0]!.at(-1)).toMatch(/exec cat$/)
    r.children[0]!.hold()
    vi.advanceTimersByTime(LOCK_WAIT_MS * 2)
    expect(r.held).toEqual([true])
    r.lock(false)
    r.lock(false)
    expect(r.children[0]!.stdin.writableEnded).toBe(true)
    expect(r.children[0]!.signals).toEqual(['SIGTERM'])
    // its end is ours: nothing to say, nothing taken again
    r.children[0]!.emit('close', null)
    expect(r.held).toEqual([true])
    expect(r.children).toHaveLength(1)
  })

  it('one part refused refuses all of it: less is tried each time, then the run is told', () => {
    const r = rig()
    r.lock(true)
    r.children[0]!.refuse('Failed to inhibit: Access denied')
    r.children[1]!.refuse('Failed to inhibit: Access denied')
    expect(r.what()).toEqual([ALL, KEYS, '--what=sleep'])
    expect(r.held).toEqual([])
    r.children[2]!.refuse('Failed to inhibit: Access denied')
    expect(r.children).toHaveLength(3)
    expect(r.held).toEqual([false])
  })

  it('a systemd that does not know --no-ask-password is asked for the same without it', () => {
    const r = rig()
    r.lock(true)
    r.children[0]!.refuse("systemd-inhibit: unrecognized option '--no-ask-password'")
    expect(r.what()).toEqual([ALL, ALL])
    expect(r.calls[1]).not.toContain('--no-ask-password')
    r.children[1]!.hold()
    expect(r.held).toEqual([true])
  })

  it('no systemd: told at once, never thrown', () => {
    const r = rig()
    r.lock(true)
    r.children[0]!.emit('error', new Error('spawn systemd-inhibit ENOENT'))
    r.children[0]!.emit('close', -2)
    expect(r.children).toHaveLength(1)
    expect(r.held).toEqual([false])
    r.lock(false)

    const thrown = rig(() => {
      throw new Error('EAGAIN')
    })
    expect(() => thrown.lock(true)).not.toThrow()
    expect(thrown.held).toEqual([false])
    expect(() => thrown.lock(false)).not.toThrow()
  })

  it('no answer: told after the wait, and taken back when the lock comes', () => {
    const r = rig()
    r.lock(true)
    vi.advanceTimersByTime(LOCK_WAIT_MS)
    expect(r.held).toEqual([false])
    r.children[0]!.hold()
    expect(r.held).toEqual([false, true])
  })

  it('lost during the run: told', () => {
    const r = rig()
    r.lock(true)
    r.children[0]!.hold()
    r.children[0]!.emit('close', null)
    expect(r.held).toEqual([true, false])
  })

  it('a run that ends before the answer; the next run has its own lock', () => {
    const r = rig()
    r.lock(true)
    r.lock(false)
    r.lock(true)
    expect(r.children).toHaveLength(2)
    // the first one's late answers are not the second's
    r.children[0]!.hold()
    r.children[0]!.emit('close', null)
    expect(r.held).toEqual([])
    r.children[1]!.hold()
    expect(r.held).toEqual([true])
  })
})
