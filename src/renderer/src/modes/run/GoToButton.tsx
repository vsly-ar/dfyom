// DF1199: "Go to…" under the jog pad of the tool and setup change dialogs. The Go to dialog takes
// their place while it is open (the view with its path stays free) and they come back after it.
// Doc: docs/modes/run-goto.md#at-a-tool-or-setup-change-df1199
import { runMessages } from '../../messages/run'
import { GO_TO_ATTR } from '../../shell/app-hotkeys'
import { GO_TO_KEY_SHORTCUTS, shortcutLabel } from '../../shell/shortcuts'
import { Button, Icon, Tooltip } from '../../ui'
import { goToOpenGate } from './machine-state'
import { useRun, useRunStore } from './run-store'
import { useGoToOptions } from './useJogHotkeys'
import styles from './Run.module.css'

const m = runMessages.goTo

export function GoToButton({ reasonId }: { reasonId: string }): React.JSX.Element {
  const store = useRunStore()
  const gate = goToOpenGate(
    useRun((s) => s.status),
    useGoToOptions(),
  )
  return (
    <div className={styles['buttons']}>
      <Tooltip content={m.openHint} shortcut={shortcutLabel('G')}>
        <Button
          {...{ [GO_TO_ATTR]: '' }}
          aria-keyshortcuts={GO_TO_KEY_SHORTCUTS}
          size="lg"
          icon={<Icon name="jog" />}
          disabled={gate !== null}
          {...(gate === null ? {} : { 'aria-describedby': reasonId })}
          onClick={() => store.getState().openGoTo({ frame: 'work', axis: 'x' })}
        >
          {m.open}
        </Button>
      </Tooltip>
    </div>
  )
}
