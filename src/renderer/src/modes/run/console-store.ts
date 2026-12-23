// The Console's log, history and the line that waits for its second Enter (hardening DF1205), one
// per window and kept while the window lives (not in the project or the settings). The lines the app
// sends itself come from main (`window.dfyom.run.onLine`) and show with "Show all".
// Doc: docs/modes/run-console.md#ui
import { useEffect } from 'react'
import { createStore, useStore, type StoreApi } from 'zustand'
import type { ConsoleEffect } from '../../../../core/run/console-effect'
import { classifyConsoleLine } from '../../../../core/run/console-line'
import type { ConsoleOutcome } from '../../../../core/run/host/protocol'
import type { PreloadApi } from '../../../../shared/preload-api'
import { useShell } from '../../shell/ShellContext'

/** Rows kept in the log, and typed lines in the history. */
export const CONSOLE_ROWS = 500
export const CONSOLE_HISTORY = 100

export interface ConsoleRow {
  readonly id: number
  readonly from: 'user' | 'app'
  readonly line: string
  /** Absent while the answer is awaited. */
  readonly replies?: readonly string[]
  /** `error:n`, its short text for the (i). */
  readonly error?: { readonly code: number; readonly text: string }
  /** Not sent: why. */
  readonly refused?: string
}

/** A line shown with what it does, waiting for Enter (`effects` go back as the confirmation). */
export interface ConsolePending {
  readonly line: string
  readonly effects: readonly ConsoleEffect[]
  /** The machine changed since it was first shown. */
  readonly changed: boolean
}

export interface ConsoleState {
  readonly rows: readonly ConsoleRow[]
  readonly history: readonly string[]
  readonly pending: ConsolePending | undefined
  /** A line is out and its answer (and its motion's end) is awaited. */
  readonly busy: boolean
  readonly showAll: boolean
  setShowAll(on: boolean): void
  /**
   * `advanced` (the setting): a line that only turns the spindle off is confirmed by itself.
   * Sends `line`: `sent` it is, `waits` for its confirmation (`pending`), or `refused` (in the log).
   */
  send(
    line: string,
    effects?: readonly ConsoleEffect[],
    advanced?: boolean,
  ): Promise<'sent' | 'waits' | 'refused'>
  /** A text that is not one line (a paste): into the log with its reason, nothing sent. */
  refuse(text: string): void
  cancel(): void
}

type Store = StoreApi<ConsoleState> & { start(): () => void }

const CONFIRM_RULES: ReadonlySet<string> = new Set(['consoleConfirm', 'consoleChanged'])

export function createConsoleStore(bridge: PreloadApi): Store {
  let id = 0
  const store = createStore<ConsoleState>()((set, get) => {
    const add = (row: Omit<ConsoleRow, 'id'>): number => {
      const next = { ...row, id: ++id }
      set((s) => ({ rows: [...s.rows, next].slice(-CONSOLE_ROWS) }))
      return next.id
    }
    const patch = (at: number, over: Partial<ConsoleRow>) =>
      set((s) => ({ rows: s.rows.map((r) => (r.id === at ? { ...r, ...over } : r)) }))
    return {
      rows: [],
      history: [],
      pending: undefined,
      busy: false,
      showAll: false,
      setShowAll: (showAll) => set({ showAll }),
      cancel: () => set({ pending: undefined }),
      async send(line, effects, advanced = false) {
        // `!`, `~` and `?` go out while another line's motion runs
        const realTime = /^\s*[!~?]\s*$/.test(line)
        if (get().busy && !realTime) return 'waits'
        const row = add({ from: 'user', line: line.trim().toUpperCase() })
        if (!realTime) set({ busy: true, pending: undefined })
        const r = await bridge.call('run.console.send', {
          line,
          ...(effects === undefined ? {} : { effects }),
        })
        if (!realTime) set({ busy: false })
        const rule = r.ok ? undefined : r.error.issues[0]?.rule
        if (!r.ok && rule !== undefined && CONFIRM_RULES.has(rule)) {
          const now = (r.error.frames[0]?.data?.['effects'] ?? []) as readonly ConsoleEffect[]
          const only = now.length === 1 ? now[0] : undefined
          const off = only?.kind === 'spindle' && only.turn === 'off'
          if (advanced && off && effects === undefined) {
            set((s) => ({ rows: s.rows.filter((x) => x.id !== row) }))
            return get().send(line, now)
          }
          // nothing went out: the line is not in the log until it does
          set((s) => ({
            rows: s.rows.filter((x) => x.id !== row),
            pending: {
              line,
              effects: now,
              changed: rule === 'consoleChanged',
            },
          }))
          return 'waits'
        }
        set((s) => ({
          history: [...s.history.filter((x) => x !== line), line].slice(-CONSOLE_HISTORY),
        }))
        if (!r.ok)
          patch(row, { replies: [], refused: r.error.issues[0]?.message ?? r.error.message })
        else {
          const o = r.value as ConsoleOutcome
          patch(row, {
            line: o.line,
            replies: o.replies,
            ...(o.error === undefined ? {} : { error: o.error }),
          })
        }
        return r.ok ? 'sent' : 'refused'
      },
      refuse(text) {
        const r = classifyConsoleLine(text)
        if (r.isOk()) return
        add({
          from: 'user',
          line: text.split(/[\r\n]/)[0] ?? '',
          replies: [],
          refused: r.unwrapErr().message,
        })
      },
    }
  })
  return Object.assign(store, {
    start: () =>
      bridge.run.onLine((l) =>
        store.setState((s) => ({
          rows: [
            ...s.rows,
            { id: ++id, from: 'app' as const, line: l.line, replies: l.replies },
          ].slice(-CONSOLE_ROWS),
        })),
      ),
  })
}

const stores = new WeakMap<PreloadApi, { store: Store; users: number; stop?: () => void }>()

/** The window's console; follows the app's lines while any component uses it. */
export function useConsoleStore(): Store {
  const { bridge } = useShell()
  let e = stores.get(bridge)
  if (e === undefined) stores.set(bridge, (e = { store: createConsoleStore(bridge), users: 0 }))
  const entry = e
  useEffect(() => {
    entry.users += 1
    if (entry.users === 1) entry.stop = entry.store.start()
    return () => {
      entry.users -= 1
      if (entry.users === 0) {
        entry.stop?.()
        delete entry.stop
      }
    }
  }, [entry])
  return entry.store
}

export const useConsole = <T>(selector: (s: ConsoleState) => T): T =>
  useStore(useConsoleStore(), selector)
