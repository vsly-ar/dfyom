// The one Help window of the app instance (DF229): opened or focused from any window (Help →
// DFYOM Help, F1, a term link, a tip's "More ›") on an article; opening it again navigates it. A
// session without a project, like the Library window, so its toolbar's machine controls (Pause,
// Stop) work while you read (docs/conventions/ui.md#help-window-df229). It never navigates away
// from the app and opens no other window (no browser). Contract: src/shared/preload-api.ts
import { BrowserWindow, ipcMain } from 'electron'
import { IPC, type HelpTarget, type MenuAction } from '../shared/preload-api'
import type { WindowSessions } from './ipc'

/** Window creation, owned by src/main/app.ts (bounds, preload, hidden test runs). */
export interface HelpWindowFactory {
  create(): BrowserWindow
  reveal(win: BrowserWindow): void
  focus(win: BrowserWindow): void
}

export interface HelpWindows {
  /** Opens or focuses the Help window on `target` (id or alias, `#anchor`); none: the index. */
  open(target?: string | null): void
  isHelp(win: BrowserWindow | null | undefined): boolean
}

/** At most this long: an article id or alias with an anchor. */
const MAX_TARGET = 200

export function parseHelpTarget(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() !== '' && raw.length <= MAX_TARGET
    ? raw.trim()
    : null
}

export function createHelpWindows(
  sessions: WindowSessions,
  factory: HelpWindowFactory,
): HelpWindows {
  let win: BrowserWindow | undefined
  let target: HelpTarget = { target: null, seq: 0 }

  const live = (): BrowserWindow | undefined =>
    win !== undefined && !win.isDestroyed() ? win : undefined

  const open = (t: string | null = null) => {
    target = { target: t, seq: target.seq + 1 }
    const existing = live()
    if (existing !== undefined) {
      existing.webContents.send(IPC.helpTargetChanged, target)
      factory.focus(existing)
      return
    }
    const created = factory.create()
    win = created
    // like every window, it never navigates and opens no page (createAppWindow)
    sessions.attachHelp(created)
    created.on('closed', () => {
      win = undefined
    })
    factory.reveal(created)
  }

  ipcMain.handle(IPC.helpOpen, (event, raw: unknown) => {
    if (!sessions.isWindow(event.sender.id)) return
    open(parseHelpTarget(raw))
  })
  ipcMain.handle(IPC.helpTarget, (event): HelpTarget | null =>
    live() !== undefined && event.sender.id === live()!.webContents.id ? target : null,
  )

  return { open, isHelp: (w) => w != null && w === live() }
}

/** Menu items the focused Help window runs itself: F1 (its search); the rest go to a project window. */
const HELP_MENU_ACTIONS: readonly MenuAction[] = ['help.open']

export function helpHandlesMenuAction(action: MenuAction): boolean {
  return HELP_MENU_ACTIONS.includes(action)
}
