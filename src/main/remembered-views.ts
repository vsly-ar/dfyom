// The window plumbing of DF362 and DF363 (docs/conventions/ui.md#remembered-window-state-and-dialog-folders):
// a project window reads and writes where a project file was left (mode, plan, selection) and
// the serial port a library machine was last connected on, in app-state.json. Project windows
// only, checked on the way in; not an agent capability (no command, nothing in the project file).
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { IPC } from '../shared/preload-api'
import {
  ProjectViewSchema,
  RememberedPortSchema,
  type ProjectView,
  type RememberedPort,
} from '../shared/remembered-views'

/** The remembered views and ports (an `AppStateStore`). */
export interface RememberedViews {
  projectView(path: string): ProjectView | undefined
  rememberProjectView(path: string, view: ProjectView): void
  machinePort(machineId: string): RememberedPort | undefined
  rememberMachinePort(machineId: string, port: RememberedPort): void
}

const isKey = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 4096

export function registerRememberedViewsIpc(deps: {
  readonly store: RememberedViews
  /** A project window (the app shell) owns these web contents. */
  isProjectWindow(webContentsId: number): boolean
}): void {
  const fromWindow = (event: IpcMainInvokeEvent) => deps.isProjectWindow(event.sender.id)
  ipcMain.handle(IPC.fileView, (event, path: unknown): ProjectView | null =>
    fromWindow(event) && isKey(path) ? (deps.store.projectView(path) ?? null) : null,
  )
  ipcMain.handle(IPC.fileRememberView, (event, path: unknown, view: unknown): void => {
    if (!fromWindow(event) || !isKey(path)) return
    const parsed = ProjectViewSchema.safeParse(view)
    if (parsed.success) deps.store.rememberProjectView(path, parsed.data)
  })
  ipcMain.handle(IPC.runLastPort, (event, machineId: unknown): RememberedPort | null =>
    fromWindow(event) && isKey(machineId) ? (deps.store.machinePort(machineId) ?? null) : null,
  )
  ipcMain.handle(IPC.runRememberPort, (event, machineId: unknown, port: unknown): void => {
    if (!fromWindow(event) || !isKey(machineId)) return
    const parsed = RememberedPortSchema.safeParse(port)
    if (parsed.success) deps.store.rememberMachinePort(machineId, parsed.data)
  })
}
