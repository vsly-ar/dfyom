// What the project window and its Shape Editor window share through main (DF94): the project's
// last import (either window reopens its report, wherever the import was made) and the shape the
// Shape Editor shows (the project window's 3D view tints the operations using it).
// Doc: docs/conventions/ui.md#shape-editor-window-df94
import { useEffect } from 'react'
import type { PreloadApi, SharedImport } from '../../../../shared/preload-api'
import { useShell } from '../../shell/ShellContext'
import type { UiStore } from '../../state/ui-store'

/**
 * Project and Shape Editor windows: takes the project's last import (now and from the other
 * window); the project window also follows the shape its Shape Editor window shows.
 */
export function useShapeEditorLink(): void {
  const { bridge, ui } = useShell()
  useEffect(() => {
    if (bridge.windowKind === 'library') return
    let live = true
    void bridge.shapeEditor.lastImport().then((last) => {
      if (live && last !== null && ui.getState().lastImport === null)
        ui.getState().setLastImport(last)
    })
    const offImport = bridge.shapeEditor.onImport((last) => ui.getState().setLastImport(last))
    const offShown =
      bridge.windowKind === 'project'
        ? bridge.shapeEditor.onShown((shown) => ui.getState().setEditedShape(shown))
        : () => {}
    return () => {
      live = false
      offImport()
      offShown()
    }
  }, [bridge, ui])
}

/** Shape Editor window: reports the part and shape it shows whenever they change. */
export function useReportShownShape(partId: string | null, shapeId: string | null): void {
  const { bridge } = useShell()
  useEffect(() => {
    if (partId !== null) bridge.shapeEditor.shown({ partId, shapeId })
  }, [bridge, partId, shapeId])
}

/** Keeps an import's report in this window and shares it with the project's other window. */
export function keepLastImport(bridge: PreloadApi, ui: UiStore, last: SharedImport): void {
  ui.getState().setLastImport(last)
  bridge.shapeEditor.shareImport(last)
}
