// ModeSwitcher: Design / Plan / Run, its own component (decision 23), separate from tabs. An amber
// underline slides to the active mode and the mode icon's accent part turns amber. Its place in
// the window is decided with the shell (3.3b). Doc: docs/conventions/ui.md#mode-switching
import { ToggleGroup } from 'radix-ui'
import { useRef } from 'react'
import { APP_MODES, isAppMode, type AppMode } from '../../../../core/modes'
import { Icon, type IconName } from '../icons/Icon'
import { Tooltip } from '../Tooltip/Tooltip'
import { SELECTED_ITEM, useSlidingIndicator } from '../useSlidingIndicator'
import styles from './ModeSwitcher.module.css'

const MODES: Record<AppMode, { label: string; icon: IconName }> = {
  design: { label: 'Design', icon: 'design' },
  plan: { label: 'Plan', icon: 'plan' },
  run: { label: 'Run', icon: 'run' },
}

export interface ModeSwitcherProps {
  value: AppMode
  onValueChange: (mode: AppMode) => void
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
  /** Each mode's shortcut for its tooltip ("⌘1"); a narrow window shows the icons only (DF393). */
  shortcuts?: Partial<Record<AppMode, string>> | undefined
}

export function ModeSwitcher({
  value,
  onValueChange,
  className,
  shortcuts,
}: ModeSwitcherProps): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  // aria-checked, not data-state: each mode's Tooltip (DF393) sets the trigger's data-state
  const indicator = useSlidingIndicator(root, SELECTED_ITEM, value, 10)
  return (
    <ToggleGroup.Root
      ref={root}
      type="single"
      aria-label="Mode"
      value={value}
      onValueChange={(v) => {
        if (isAppMode(v)) onValueChange(v)
      }}
      className={[styles['root'], className].filter(Boolean).join(' ')}
    >
      {APP_MODES.map((m) => (
        <Tooltip
          key={m}
          content={MODES[m].label}
          {...(shortcuts?.[m] !== undefined ? { shortcut: shortcuts[m] } : {})}
        >
          <ToggleGroup.Item value={m} className={styles['item']}>
            <Icon name={MODES[m].icon} className={styles['icon']} />
            <span className={styles['label']}>{MODES[m].label}</span>
          </ToggleGroup.Item>
        </Tooltip>
      ))}
      <span className={styles['indicator']} style={indicator} aria-hidden="true" />
    </ToggleGroup.Root>
  )
}
