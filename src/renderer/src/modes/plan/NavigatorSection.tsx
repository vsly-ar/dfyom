// A titled section of the Plan navigator (plan picker, machine, setups, toolpaths): a labelled
// region with an uppercase title and its concept icon (B22). Doc: docs/conventions/ui.md#plan-mode-task-37
import { useId } from 'react'
import { Icon, type IconName } from '../../ui'
import styles from './Plan.module.css'

export function NavigatorSection({
  title,
  icon,
  flush = false,
  titleHidden = false,
  children,
}: {
  title: string
  /** The section's concept icon (B22), decorative. */
  icon?: IconName
  /** DF893 PR9: its tree rows reach the panel's edges (the Operations tree). */
  flush?: boolean
  /**
   * DF900: the title only names the region for assistive tech (the plan picker's "Plan", which
   * the panel header above already says); the section starts with its first row.
   */
  titleHidden?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <section className={styles['section']} aria-labelledby={id} data-flush={flush ? '' : undefined}>
      <h3 id={id} className={styles[titleHidden ? 'srOnly' : 'sectionTitle']}>
        {icon !== undefined ? <Icon name={icon} size="sm" /> : null}
        {title}
      </h3>
      {children}
    </section>
  )
}
