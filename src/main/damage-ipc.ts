// The windows' view of files in the app data that could not be read (alpha EX5, EX12).
// Doc: docs/architecture/persistence.md#files-that-cannot-be-read
import { BrowserWindow, ipcMain, shell } from 'electron'
import { IPC } from '../shared/preload-api'
import type { DamageNotices } from './persistence/damaged'

export function registerDamageIpc(
  notices: DamageNotices,
  isWindow: (webContentsId: number) => boolean,
): void {
  /** Files a notice named: only these are revealed, also after the notice was answered. */
  const named = new Set<string>()
  const remember = () => {
    for (const n of notices.list()) if (n.file !== undefined) named.add(n.file)
  }
  remember()
  ipcMain.handle(IPC.damageList, (event) => (isWindow(event.sender.id) ? notices.list() : []))
  ipcMain.handle(IPC.damageDismiss, (event) => {
    if (isWindow(event.sender.id)) notices.dismiss()
  })
  ipcMain.handle(IPC.damageShow, (event, file: unknown) => {
    if (isWindow(event.sender.id) && typeof file === 'string' && named.has(file))
      shell.showItemInFolder(file)
  })
  notices.onChange((next) => {
    remember()
    for (const win of BrowserWindow.getAllWindows())
      if (!win.isDestroyed()) win.webContents.send(IPC.damageChanged, next)
  })
}
