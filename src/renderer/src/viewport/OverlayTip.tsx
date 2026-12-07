// A control tooltip for DOM controls over the 3D view (drei `Html`): those render outside the app's
// providers, so the shared Tooltip (Radix, portals) cannot reach them, and a native `title` is
// never used on a button (DF229 HLQ8). The same look as the shared Tooltip (inverted surface,
// `--text-sm`), drawn by CSS as the control's child: after `--delay-tooltip` on hover, at once on
// keyboard focus, never taking the pointer. `aria-hidden`: the control's `aria-label` holds the text.
// Doc: docs/conventions/ui.md#copy-and-terminology, docs/plans/proposal-help-tips.md#21-three-kinds-of-help-never-mixed
import type { ReactNode } from 'react'
import styles from './Viewport.module.css'

export function OverlayTip({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <span className={styles['overlayTip']} aria-hidden="true" data-overlay-tip="">
      {children}
    </span>
  )
}
