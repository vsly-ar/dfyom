// A checkbox with its help tip (DF229 HL6): the box and its label, then a plain (i) whose text is the
// box's description, in an element with the tip's article for F1 (as the Library's Sacrificial box,
// HL3). For a checkbox that stands alone, outside a `Field`.
// Doc: docs/conventions/info-tips.md#help-tips-df229, docs/plans/proposal-help-tips.md#4-slices
import { useId } from 'react'
import { infoMessages } from '../../messages/info'
import { Checkbox, Info, tipArticle, type CheckboxProps, type HelpTip } from '../../ui'
import styles from './Design.module.css'

export function TipCheckbox({
  tip,
  ...box
}: Omit<CheckboxProps, 'aria-describedby'> & { tip: HelpTip }): React.JSX.Element {
  const id = useId()
  return (
    <div className={styles['tipCheck']} data-help-article={tipArticle(tip)}>
      <Checkbox {...box} aria-describedby={id} />
      <Info id={id} label={infoMessages.about(box.label)} align="start">
        {tip}
      </Info>
    </div>
  )
}
