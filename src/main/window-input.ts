// Whether a window has handled what was pressed in it (DF1731). Clicks and keys reach a window
// through the main process and come back as calls: after main was busy, one may still be on the way.
// Doc: docs/modes/run.md#stopped-before-its-first-line-df1731
import { BrowserWindow, ipcMain } from 'electron'
import type { Source } from '../core/commands/context'
import { IPC } from '../shared/preload-api'

export interface WindowInput {
  /** Settles once the window behind `source` has answered or is gone; undefined: no window. */
  readonly heard: (source: Source) => Promise<void> | undefined
}

/** The window of a `win-<id>` source (`registerProjectIpc`). */
function windowOf(source: Source): BrowserWindow | undefined {
  const id = source.kind === 'ui' ? /^win-(\d+)$/.exec(source.id)?.[1] : undefined
  const win = id === undefined ? null : BrowserWindow.fromId(Number(id))
  return win === null || win.isDestroyed() ? undefined : win
}

export function createWindowInput(): WindowInput {
  let asked = 0
  return {
    heard: (source) => {
      const contents = windowOf(source)?.webContents
      if (contents === undefined) return undefined
      const n = ++asked
      return new Promise<void>((resolve) => {
        const done = () => {
          ipcMain.off(IPC.inputHeard, answered)
          contents.off('destroyed', done)
          resolve()
        }
        const answered = (event: Electron.IpcMainEvent, answer: unknown) => {
          if (event.sender === contents && answer === n) done()
        }
        ipcMain.on(IPC.inputHeard, answered)
        contents.once('destroyed', done)
        contents.send(IPC.inputHeard, n)
      })
    },
  }
}
