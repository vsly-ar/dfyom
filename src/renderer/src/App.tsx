import { lazy, Suspense, useEffect, useSyncExternalStore } from 'react'
import { HelpRoot } from './help/HelpRoot'
import { HelpWindow } from './help/HelpWindow'
import { LibraryWindow } from './library/LibraryWindow'
import { ShapeEditorWindow } from './modes/design/ShapeEditorWindow'
import { AppShell } from './shell/AppShell'
import { useSettings, useShell } from './shell/ShellContext'
import { applySettings } from './state/settings'

// Dev-only component gallery at #gallery (docs/conventions/ui.md#inventory-v01). The DEV check is
// replaced at build time, so production bundles neither contain nor load it.
const Gallery = import.meta.env.DEV
  ? lazy(() => import('./gallery/Gallery').then((m) => ({ default: m.Gallery })))
  : null

function subscribeHash(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

/**
 * The window: the app shell, the Library window (window kind `library`, ui-library-window.md), a
 * project's Shape Editor window (kind `shapes`, ui.md#shape-editor-window-df94), the Help window
 * (kind `help`, ui.md#help-window-df229), or the dev-only gallery at #gallery. Every window gets
 * term links and F1 (`HelpRoot`). Settings apply to the root.
 */
export function App(): React.JSX.Element {
  const { bridge } = useShell()
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash)
  const settings = useSettings((s) => s.settings)
  useEffect(() => applySettings(settings), [settings])

  if (Gallery && hash === '#gallery') {
    return (
      <HelpRoot>
        <Suspense fallback={null}>
          <Gallery />
        </Suspense>
      </HelpRoot>
    )
  }
  return (
    <HelpRoot>
      {bridge.windowKind === 'library' ? (
        <LibraryWindow />
      ) : bridge.windowKind === 'shapes' ? (
        <ShapeEditorWindow />
      ) : bridge.windowKind === 'help' ? (
        <HelpWindow />
      ) : (
        <AppShell />
      )}
    </HelpRoot>
  )
}
