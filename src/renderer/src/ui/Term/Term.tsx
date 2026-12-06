// Term: the term link (DF229) — a standard term or abbreviation in running text or a label, dotted
// underline, its one-line definition as a tooltip (on hover and on keyboard focus). With `id` (an
// article id or alias) the definition defaults to its help article's first sentence and a click
// opens the Help window at the article (through the shell's `HelpLinks`); in a label the click
// does not focus the field (HLQ13). Without `HelpLinks` or an article it only shows the definition.
// Doc: docs/conventions/ui.md#copy-and-terminology, docs/conventions/info-tips.md#term-links
import type { ReactNode } from 'react'
import { useHelpLinks } from '../info/HelpTipView'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './Term.module.css'

export interface TermProps {
  /** The term as shown, exactly the glossary term ("Stepdown", "DOC"). */
  children: ReactNode
  /** The help article (id or alias) a click opens; its first sentence is the default definition. */
  id?: string
  /** One-line definition; with real values where possible ("Stepdown: 1.5 mm per pass"). */
  definition?: ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
}

export function Term({
  children,
  id,
  definition,
  side = 'top',
  className,
}: TermProps): React.JSX.Element {
  const links = useHelpLinks()
  const live = id !== undefined && links !== null && links.resolves(id)
  const shown = definition ?? (live ? links.definition(id) : undefined) ?? children
  const cls = [styles['term'], className].filter(Boolean).join(' ')
  return (
    <Tooltip content={shown} side={side} hoverable>
      {/* focusable so keyboard users reach the definition; Radix wires aria-describedby */}
      {live ? (
        <span
          role="link"
          tabIndex={0}
          className={cls}
          data-link=""
          data-help-target={id}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            links.open(id)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            links.open(id)
          }}
        >
          {children}
        </span>
      ) : (
        <span tabIndex={0} className={cls}>
          {children}
        </span>
      )}
    </Tooltip>
  )
}
