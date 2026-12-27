// Canvas zoom keys in main (hardening DF335): while a window reports a canvas as its zoom target
// (the pointer over it, or focus in it), Cmd/Ctrl + plus, minus and 0 go to that canvas instead of
// the View menu's interface zoom. `before-input-event` sees a key before the page and the menu, so
// it works whichever of them would see it first; elsewhere the keys keep the interface zoom.
// Doc: docs/conventions/ui.md#canvas-zoom-df335
import { ipcMain, type BrowserWindow, type Input } from 'electron'
import { canvasZoomKey, type CanvasZoom } from '../shared/canvas-zoom'
import { IPC } from '../shared/preload-api'

/** Web contents (by id) whose window has a canvas as the zoom target now. */
const targets = new Set<number>()

/** The canvas zoom of a key-down `Input` while a canvas is the target, else `undefined`. */
export function canvasZoomOfInput(
  input: Pick<Input, 'type' | 'key' | 'code' | 'control' | 'meta' | 'alt' | 'shift'>,
  mac: boolean,
  target: boolean,
): CanvasZoom | undefined {
  if (!target || input.type !== 'keyDown') return undefined
  return canvasZoomKey(
    {
      key: input.key,
      code: input.code,
      ctrl: input.control,
      meta: input.meta,
      alt: input.alt,
      shift: input.shift,
    },
    mac,
  )
}

/** Listens for the renderers' zoom-target reports (once, at start). */
export function registerCanvasZoomIpc(): void {
  ipcMain.on(IPC.canvasZoomTarget, (event, on: unknown) => {
    if (on === true) targets.add(event.sender.id)
    else targets.delete(event.sender.id)
  })
}

/** Takes the canvas zoom keys of `win` while its renderer reports a target. */
export function attachCanvasZoom(win: BrowserWindow): void {
  const contents = win.webContents
  const id = contents.id
  const mac = process.platform === 'darwin'
  contents.on('before-input-event', (event, input) => {
    const zoom = canvasZoomOfInput(input, mac, targets.has(id))
    if (zoom === undefined) return
    event.preventDefault()
    contents.send(IPC.canvasZoom, zoom)
  })
  contents.once('destroyed', () => targets.delete(id))
}
