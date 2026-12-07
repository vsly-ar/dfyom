// A control outside a `Field` with its help tip (DF229 HL5): the control, then a plain (i) whose
// text is the control's description (`aria-describedby`), in an element with the tip's article
// for F1 (as Design's TipCheckbox, HL6). For the navigator's selects that have no label row.
// Doc: docs/conventions/info-tips.md#help-tips-df229, docs/plans/proposal-help-tips.md#4-slices
import { useId, type ReactNode } from 'react'
import { planMessages } from '../../messages/plan'
import { Info, tipArticle, type HelpTip } from '../../ui'
import styles from './Plan.module.css'

export function TipRow({
  tip,
  label,
  className = styles['pickerRow'],
  after,
  children,
}: {
  tip: HelpTip
  /** What the (i) is about ("About Plan status"). */
  label: string
  className?: string | undefined
  /** The control, given the (i)'s id for its `aria-describedby`. */
  children: (describedBy: string) => ReactNode
  /** Controls after the (i) (the plan picker's actions menu). */
  after?: ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <div className={className} data-help-article={tipArticle(tip)}>
      {children(id)}
      <Info id={id} label={planMessages.about(label)} align="start">
        {tip}
      </Info>
      {after}
    </div>
  )
}
