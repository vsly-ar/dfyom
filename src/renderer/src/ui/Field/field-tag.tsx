// A Field's provenance tag ("Preset", "Recommended", "Default") drawn inside its input box, after
// the unit (v0.7 PW11): the title row keeps the label on one line in a narrow pane, where the tag
// in the 124 px label column made "Spindle speed · Preset" wrap (HL5 known issue). The box falls
// back to the tag's initial while it is too narrow for the word (a container query); the tooltip
// and the control's description (Field's hidden tag text) always carry the sentence.
// Doc: docs/conventions/ui.md#field, docs/plans/proposal-plan-workbench.md#implementation-pw11
import { createContext, useContext } from 'react'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './Field.module.css'

export interface FieldTagValue {
  readonly text: string
  readonly title: string
}

/** Set by `Field` around its control; `FieldInput` draws it in its box. */
export const FieldTagContext = createContext<FieldTagValue | undefined>(undefined)

/** The tag inside the box (FieldInput), `aria-hidden`: the description already names it. */
export function FieldTag(): React.JSX.Element | null {
  const tag = useContext(FieldTagContext)
  if (tag === undefined) return null
  return (
    <Tooltip content={tag.title} side="top">
      {/* the text is drawn by CSS (word or initial by the box's width); `data-field-tag` names it */}
      <span
        className={styles['boxTag']}
        aria-hidden="true"
        data-field-tag={tag.text}
        data-text={tag.text}
        data-short={tag.text.slice(0, 1)}
      />
    </Tooltip>
  )
}
