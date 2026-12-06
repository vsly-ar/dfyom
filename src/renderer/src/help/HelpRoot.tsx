// Help in every window (DF229): provides `HelpLinks` to term links, `$N` chips and "More ›", and
// runs F1 (Help → DFYOM Help): the focused field's article, else the contents. The Help window
// takes F1 itself (its search). Doc: docs/conventions/ui.md#help-window-df229
import { useEffect, useMemo, type ReactNode } from 'react'
import { isKeyEcho, noteKeyAction } from '../shell/key-echo'
import { useShell } from '../shell/ShellContext'
import { HelpLinksProvider } from '../ui'
import { createHelpLinks, focusedArticle } from './help-links'

export function HelpRoot({ children }: { children: ReactNode }): React.JSX.Element {
  const { bridge } = useShell()
  const links = useMemo(() => createHelpLinks(bridge), [bridge])
  useEffect(() => {
    if (bridge.windowKind === 'help') return
    const open = () => void bridge.help.open(focusedArticle(document.activeElement))
    const offMenu = bridge.menu.onAction((action) => {
      if (action === 'help.open' && !isKeyEcho(action)) open()
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F1' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      e.preventDefault()
      noteKeyAction('help.open')
      open()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offMenu()
      window.removeEventListener('keydown', onKey)
    }
  }, [bridge])
  return <HelpLinksProvider links={links}>{children}</HelpLinksProvider>
}
