// The native application menu (ui.md decision 12): the macOS app menu (with Settings… Cmd+,), File
// (Import… Cmd/Ctrl+I, v0.6 IM9; Settings… Ctrl+, on Windows and Linux), Edit, View, Window (with Library and Shape Editor), Help (with
// DFYOM Help F1, Connect an agent…, Open-source licences, About DFYOM) with accelerators. File → Open Recent lists the recent
// projects (DF114) and opens one like a file from Finder. Items that act on a project or the shell are sent to the focused window (`IPC.menuAction`), which
// runs them like the matching button or key, so menu, toolbar and shortcuts dispatch the same
// commands. Text editing (cut, copy, paste, select all) and window items use Electron's roles.
// Without any window (macOS), New / Open open an empty window; other items do nothing.
// Doc: docs/conventions/ui.md#app-shell, #keyboard-shortcuts, #project-files
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { APP_NAME } from '../shared/identity'
import { IPC, type MenuAction } from '../shared/preload-api'
import { chordAccelerator, hotkeyChords, type HotkeyId } from '../shared/hotkeys'

/** Menu actions that act without a window: New / Open open an empty one (its start panel offers both), the app's Help the Help window, About the system's panel. */
const WITHOUT_WINDOW: readonly MenuAction[] = [
  'project.new',
  'project.open',
  'help.open',
  'help.about',
]
/** Menu actions that open a dialog: their window comes to the front (it may not be the focused one). */
const TO_FRONT: readonly MenuAction[] = [
  'app.settings',
  'help.connectAgent',
  'help.about',
  'file.import',
]

/** What the menu needs from the app (src/main/index.ts). */
export interface MenuHooks {
  /** New / Open chosen while no window is open: an empty window. */
  readonly noWindow: () => void
  /** Window → Library (docs/conventions/ui-library-window.md, L2). */
  readonly openLibrary: () => void
  /** Help → DFYOM Help without any window: the Help window on its index (DF229). */
  readonly openHelp?: () => void
  /** Help → Open-source licences: the notices window (src/main/licences-window.ts, PK1). */
  readonly openLicences?: () => void
  /** About DFYOM without a project window: the system's About panel (DF960). */
  readonly openAbout?: () => void
  /**
   * File → Open Recent (DF114): the recent projects, newest first; `open` routes a file like one
   * from Finder, `clear` empties the list.
   */
  readonly recent?: {
    readonly items: readonly { readonly label: string; readonly path: string }[]
    open(path: string): void
    clear(): void
  }
  /** File → Run gCode file… (DF93): main asks for the file and picks the window. */
  readonly openRunFile?: () => void
  /**
   * The window that runs `action`: the focused one, except that the Library window passes the
   * items it does not handle to a project window. Default: the focused, else the first window.
   */
  readonly target?: (action: MenuAction) => BrowserWindow | undefined
  /**
   * Hardening DF677: the app hotkeys chosen in Settings › Hotkeys (`settings.hotkeys`): View › Jog
   * and Dock show them as accelerators; the menu is built again when they change.
   */
  readonly hotkeys?: Readonly<Partial<Record<HotkeyId, string>>>
}

const focusedOrFirst = (): BrowserWindow | undefined =>
  BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]

/** Sends `action` to its target window; without one, New / Open call `noWindow`. */
export function sendMenuAction(
  action: MenuAction,
  noWindow: () => void,
  target: (action: MenuAction) => BrowserWindow | undefined = focusedOrFirst,
  byKey = false,
): void {
  const win = target(action)
  if (win !== undefined && !win.isDestroyed()) {
    // a hidden window (test runs, DFYOM_HIDE_WINDOWS) stays hidden
    if (TO_FRONT.includes(action) && win.isVisible() && !win.isFocused()) win.focus()
    win.webContents.send(IPC.menuAction, action, ...(byKey ? [true] : []))
  } else if (WITHOUT_WINDOW.includes(action)) noWindow()
}

/** File → Open Recent (DF114): disabled while the list is empty. */
function openRecent(recent: MenuHooks['recent']): MenuItemConstructorOptions {
  const items = recent?.items ?? []
  if (recent === undefined || items.length === 0)
    return { label: 'Open Recent', enabled: false, submenu: [] }
  return {
    label: 'Open Recent',
    submenu: [
      ...items.map((i): MenuItemConstructorOptions => ({
        label: i.label,
        click: () => recent.open(i.path),
      })),
      { type: 'separator' },
      { label: 'Clear Menu', click: () => recent.clear() },
    ],
  }
}

const NO_HOOKS: MenuHooks = { noWindow: () => {}, openLibrary: () => {} }

/** The menu template; `dev` adds reload and the developer tools. */
export function menuTemplate(
  platform: NodeJS.Platform,
  dev: boolean,
  hooks: MenuHooks = NO_HOOKS,
): MenuItemConstructorOptions[] {
  const noWindow = hooks.noWindow
  const mac = platform === 'darwin'
  const item = (
    label: string,
    action: MenuAction,
    accelerator?: string,
  ): MenuItemConstructorOptions => ({
    label,
    click: () => sendMenuAction(action, noWindow, hooks.target),
    ...(accelerator === undefined ? {} : { accelerator }),
  })
  // DF677: the chosen keys of Jog and Dock (src/shared/hotkeys.ts)
  const chords = hotkeyChords(hooks.hotkeys ?? {})
  const jogKey = chordAccelerator(chords.jog)
  const dockKey = chordAccelerator(chords.dock)
  // Settings… opens the settings dialog like the toolbar button (ui.md#keyboard-shortcuts)
  const settings = item('Settings…', 'app.settings', 'CmdOrCtrl+,')
  // DF960: Help on every platform, and the macOS app menu (ui.md#about-dfyom-df960)
  const about: MenuItemConstructorOptions = {
    label: `About ${APP_NAME}`,
    click: () => sendMenuAction('help.about', () => hooks.openAbout?.(), hooks.target),
  }
  const template: MenuItemConstructorOptions[] = []
  if (mac)
    template.push({
      role: 'appMenu',
      submenu: [
        about,
        { type: 'separator' },
        settings,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    })
  template.push(
    {
      label: 'File',
      submenu: [
        item('New project…', 'project.new', 'CmdOrCtrl+N'),
        item('Open project…', 'project.open', 'CmdOrCtrl+O'),
        openRecent(hooks.recent),
        { type: 'separator' },
        item('Save', 'project.save', 'CmdOrCtrl+S'),
        item('Save as…', 'project.saveAs', 'CmdOrCtrl+Shift+S'),
        // DF1527: the window stays, on the start screen
        item('Close project', 'project.close'),
        { type: 'separator' },
        // v0.6 IM9: SVG, DXF, STL or STEP into the shown part (docs/modes/import.md#ui)
        item('Import…', 'file.import', 'CmdOrCtrl+I'),
        { type: 'separator' },
        // DF93: in every window, without a project too (docs/modes/run.md#run-an-external-g-code-file-df93)
        { label: 'Run gCode file…', click: () => hooks.openRunFile?.() },
        { type: 'separator' },
        ...(mac ? [] : [settings, { type: 'separator' } satisfies MenuItemConstructorOptions]),
        mac ? { role: 'close', label: 'Close window' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // the window decides: text undo in a field, history undo elsewhere (ui.md#undo-and-redo)
        item('Undo', 'edit.undo', 'CmdOrCtrl+Z'),
        // DF1518: macOS: the window is told when it was the key: in Run that key is Go to work Z
        // zero, while the item itself still redoes (ui.md#app-hotkeys-df677). Return in the menu
        // counts as an accelerator too, but without the modifiers held
        {
          label: 'Redo',
          accelerator: mac ? 'CmdOrCtrl+Shift+Z' : 'Ctrl+Y',
          click: (_item, _win, e) =>
            sendMenuAction(
              'edit.redo',
              noWindow,
              hooks.target,
              mac &&
                e?.triggeredByAccelerator === true &&
                e.metaKey === true &&
                e.shiftKey === true,
            ),
        },
        { type: 'separator' },
        // the window applies the project's pending changes (docs/architecture/apply.md#keyboard)
        item('Apply changes', 'project.apply', 'CmdOrCtrl+Enter'),
        { type: 'separator' },
        // QoL DF368: the shown mode's Add menu, and a copy of the selected design item
        item('Add…', 'edit.add', 'CmdOrCtrl+Shift+A'),
        item('Duplicate', 'edit.duplicate', 'CmdOrCtrl+D'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Design', 'mode.design', 'CmdOrCtrl+1'),
        item('Plan', 'mode.plan', 'CmdOrCtrl+2'),
        item('Run', 'mode.run', 'CmdOrCtrl+3'),
        { type: 'separator' },
        item('Navigator', 'view.navigator'),
        item('Inspector', 'view.inspector'),
        // DF677: the jog overlay from every mode (docs/conventions/ui.md#jog-overlay-df677)
        item('Jog', 'view.jog', jogKey),
        // DF228 RL1: the dock under the 3D view (docs/modes/run-layout.md#34-splitter-keys-double-click);
        // DF677 (HKQ1): Ctrl/Cmd+Shift+J, Maximise without a key
        item('Dock', 'view.dock', dockKey),
        item('Maximise dock', 'view.dockMaximise'),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(dev
          ? ([
              { type: 'separator' },
              { role: 'reload' },
              { role: 'toggleDevTools' },
            ] satisfies MenuItemConstructorOptions[])
          : []),
      ],
    },
    {
      // QoL DF368: the plan → export loop (docs/conventions/ui.md#keyboard-shortcuts)
      label: 'Plan',
      submenu: [
        // DF1661: the window is told when it was the key: in Run that key opens Go to, while the item
        // itself generates in Plan only. (Return in the menu: as for Redo above.)
        {
          label: 'Generate toolpaths',
          accelerator: 'CmdOrCtrl+G',
          click: (_item, _win, e) =>
            sendMenuAction(
              'plan.generate',
              noWindow,
              hooks.target,
              e?.triggeredByAccelerator === true && (mac ? e.metaKey : e.ctrlKey) === true,
            ),
        },
        item('Export gCode…', 'plan.export', 'CmdOrCtrl+E'),
      ],
    },
    {
      role: 'windowMenu',
      submenu: [
        { role: 'minimize' },
        ...(mac ? ([{ role: 'zoom' }] satisfies MenuItemConstructorOptions[]) : []),
        { type: 'separator' },
        // the one Library window, from every window and without a project (L2)
        { label: 'Library', accelerator: 'CmdOrCtrl+Shift+L', click: () => hooks.openLibrary() },
        // the project's Shape Editor window, run by the project window (ui.md § DF94)
        item('Shape Editor', 'window.shapeEditor', 'CmdOrCtrl+Shift+E'),
        ...(mac
          ? ([{ type: 'separator' }, { role: 'front' }] satisfies MenuItemConstructorOptions[])
          : [{ role: 'close' } satisfies MenuItemConstructorOptions]),
      ],
    },
    {
      role: 'help',
      submenu: [
        // F1: the focused window opens the Help window on its focused field's article
        // (docs/conventions/ui.md#help-window-df229); without a window, on the index
        {
          label: `${APP_NAME} Help`,
          accelerator: 'F1',
          click: () => sendMenuAction('help.open', () => hooks.openHelp?.(), hooks.target),
        },
        item('Keyboard shortcuts', 'help.shortcuts'),
        // the `claude mcp add` lines with this installation's launcher (ui.md#connect-an-agent-hardening-a4)
        item('Connect an agent…', 'help.connectAgent'),
        { type: 'separator' },
        { label: 'Open-source licences', click: () => hooks.openLicences?.() },
        { type: 'separator' },
        about,
      ],
    },
  )
  return template
}

export function installAppMenu(hooks: MenuHooks): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(menuTemplate(process.platform, !app.isPackaged, hooks)),
  )
}
