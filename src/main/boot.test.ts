import { describe, expect, it, vi } from 'vitest'
import { earlyDataDir, installHiddenCrashGuard, LOAD_FAILURE_EXIT } from './boot'

type Listener = (err: unknown) => void

function fakeProcess() {
  const listeners: Listener[] = []
  return {
    listeners,
    on: (_: 'uncaughtException', l: Listener) => listeners.push(l),
    listenerCount: () => listeners.length,
  }
}

describe('boot (the first main-process steps)', () => {
  it('reads --data-dir in both forms', () => {
    expect(earlyDataDir(['electron', 'out/main/index.js', '--data-dir=/tmp/x'])).toBe('/tmp/x')
    expect(earlyDataDir(['app', '--data-dir', '/tmp/y', 'a.dfyom'])).toBe('/tmp/y')
    expect(earlyDataDir(['app', 'a.dfyom'])).toBeUndefined()
    expect(earlyDataDir(['app', '--data-dir='])).toBeUndefined()
  })

  it('hidden runs: an uncaught exception writes to stderr and exits, no dialog', () => {
    const proc = fakeProcess()
    const exit = vi.fn<(code: number) => void>()
    const write = vi.fn<(text: string) => void>()
    expect(installHiddenCrashGuard({ DFYOM_HIDE_WINDOWS: '1' }, proc, exit, write)).toBe(true)
    proc.listeners[0]!(new Error('Cannot find module x'))
    expect(exit).toHaveBeenCalledWith(LOAD_FAILURE_EXIT)
    expect(write.mock.calls[0]?.[0]).toContain('Cannot find module x')
  })

  it('stands back once the app installed its own crash handlers', () => {
    const proc = fakeProcess()
    const exit = vi.fn<(code: number) => void>()
    installHiddenCrashGuard({ DFYOM_HIDE_WINDOWS: '1' }, proc, exit, () => {})
    proc.on('uncaughtException', () => {})
    proc.listeners[0]!(new Error('later'))
    expect(exit).not.toHaveBeenCalled()
  })

  it('visible runs keep Electron’s own handling', () => {
    const proc = fakeProcess()
    expect(
      installHiddenCrashGuard(
        {},
        proc,
        () => {},
        () => {},
      ),
    ).toBe(false)
    expect(proc.listeners).toHaveLength(0)
  })
})
