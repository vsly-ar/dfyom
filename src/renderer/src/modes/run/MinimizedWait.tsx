// Hardening DF989: a dialog the run waits in (tool change, head change, program pause, setup change),
// minimized: a small panel names the wait and opens the dialog again, in Run as the toolbar's badge
// does (DF210). The wait itself is main's: nothing is sent when it is minimized or opened.
// Doc: docs/modes/run.md#a-minimized-wait-df989
import { runMessages } from '../../messages/run'
import { useUi } from '../../shell/ShellContext'
import { MinimizedPanel } from '../../ui'

const m = runMessages.waitPanel

export function MinimizedWait({
  title,
  detail,
  onOpen,
}: {
  title: string
  detail?: string | undefined
  onOpen: () => void
}): React.JSX.Element {
  const setMode = useUi((s) => s.setMode)
  return (
    <MinimizedPanel
      title={title}
      {...(detail === undefined ? {} : { detail })}
      icon="pause"
      openLabel={runMessages.progress.openWait}
      onOpen={() => {
        setMode('run')
        onOpen()
      }}
    />
  )
}

/** The dialog's Minimize button (`Dialog`'s `minimize`); `line`: what the wait does meanwhile. */
export const minimizeTo = (onMinimize: () => void, line: string = m.staysPaused) => ({
  label: m.minimize,
  line,
  onMinimize,
})
