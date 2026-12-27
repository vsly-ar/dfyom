// Canvas zoom keys (hardening DF335): Cmd (macOS) or Ctrl + plus / minus / 0 zoom the canvas the
// pointer is over (else the focused one) in and out and fit it, instead of Electron's interface
// zoom. Main reads them in `before-input-event` (src/main/canvas-zoom.ts) while the window reports
// a canvas as the zoom target, so the View menu's interface zoom does not run as well; the renderer
// reads them itself where no main process intercepts (src/renderer/src/viewport/canvas-zoom.ts).
// Doc: docs/conventions/ui.md#canvas-zoom-df335

export type CanvasZoom = 'in' | 'out' | 'fit'

/** The key fields both sides have (a DOM `KeyboardEvent` and Electron's `Input`, mapped). */
export interface ZoomKeyLike {
  readonly key: string
  readonly code?: string | undefined
  readonly ctrl: boolean
  readonly meta: boolean
  readonly alt: boolean
  readonly shift: boolean
}

/**
 * The canvas zoom of a key, or `undefined`: Cmd (macOS) / Ctrl (elsewhere) with `=` or `+` (in;
 * Shift may be down, `+` is Shift+`=` on many layouts), `-` or `_` (out), `0` (fit; never with
 * Shift: `Ctrl/Cmd+Shift+0` is Run's Go to work zero, DF1518), also on the number pad. Alt combinations and the other modifier are not ours.
 */
export function canvasZoomKey(e: ZoomKeyLike, mac: boolean): CanvasZoom | undefined {
  if (e.alt) return undefined
  if (mac ? !e.meta || e.ctrl : !e.ctrl || e.meta) return undefined
  if (e.code === 'NumpadAdd') return 'in'
  if (e.code === 'NumpadSubtract') return 'out'
  if (e.shift && (e.key === '0' || e.code === 'Numpad0')) return undefined
  if (e.code === 'Numpad0') return 'fit'
  switch (e.key) {
    case '=':
    case '+':
      return 'in'
    case '-':
    case '_':
      return 'out'
    case '0':
      return 'fit'
  }
  return undefined
}
