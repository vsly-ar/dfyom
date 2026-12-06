// A titled section of the Plan navigator (plan picker, machine, setups, toolpaths): a labelled
// region with an uppercase title and its concept icon (B22). Doc: docs/conventions/ui.md#plan-mode-task-37
import { useId } from 'react'
import { Icon, type IconName } from '../../ui'
import styles from './Plan.module.css'

export function NavigatorSection({
  title,
  icon,
  children,
}: {
  title: string
  /** The section's concept icon (B22), decorative. */
  icon?: IconName
  children: React.ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <section className={styles['section']} aria-labelledby={id}>
      <h3 id={id} className={styles['sectionTitle']}>
        {icon !== undefined ? <Icon name={icon} size="sm" /> : null}
        {title}
      </h3>
      {children}
    </section>
  )
}
