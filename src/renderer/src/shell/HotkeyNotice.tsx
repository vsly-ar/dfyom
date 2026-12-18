// Hardening DF677: the notice of an app hotkey that did nothing: its button is disabled (the
// button's reason) or not shown. A polite status line above the status bar for 4 s; a newer
// notice replaces it. Doc: docs/conventions/ui.md#app-hotkeys-df677
import { useEffect } from 'react'
import styles from './AppShell.module.css'
import { useUi } from './ShellContext'

/** How long a notice stays (ms). */
export const HOTKEY_NOTICE_MS = 4000

export function HotkeyNotice(): React.JSX.Element {
  const notice = useUi((s) => s.hotkeyNotice)
  const dismiss = useUi((s) => s.dismissHotkeyNotice)
  useEffect(() => {
    if (notice === null) return
    const id = setTimeout(dismiss, HOTKEY_NOTICE_MS)
    return () => clearTimeout(id)
  }, [notice, dismiss])
  // the live region stays mounted, so each notice is announced (no `status` role: one
  // `role="status"` per view is what the rest of the app and its tests count on)
  return (
    <div aria-live="polite" aria-atomic="true" data-hotkey-notice="">
      {notice === null ? null : (
        <p key={notice.seq} className={styles['hotkeyNotice']}>
          <strong>{notice.action}</strong>
          <span>{notice.text}</span>
        </p>
      )}
    </div>
  )
}
