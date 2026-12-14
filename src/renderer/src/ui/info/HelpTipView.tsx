// A help tip's content (DF229, docs/conventions/info-tips.md#anatomy): `what` and `why` as one
// paragraph with term links, the muted Typical / Unset / GRBL lines and "More ›". Term links,
// `$N` chips and More › open the Help window through `HelpLinks` (the shell provides it; without
// it they show as terms and do nothing). Links in a tip are not Tab stops (DF9, DF105): `F1` on
// the field opens its article. React only (ui/info layer); the shell resolves targets.
// Doc: docs/conventions/info-tips.md#term-links
import { createContext, useContext, type ReactNode } from 'react'
import { splitWikiLinks } from '../../../../shared/wiki-link'
import { Tooltip } from '../Tooltip/Tooltip'
import { infoMessages as t } from '../../messages/info'
import {
  grblArticle,
  grblCodes,
  grblNumbers,
  helpTipSpeech,
  isHelpTip,
  isRichTip,
  tipArticle,
  type HelpTip,
  type TipContent,
} from './help-tip'
import { TipDrawing } from './TipDrawing'
import styles from './HelpTip.module.css'

/** How term links reach the Help window; provided by the shell (HL1b). */
export interface HelpLinks {
  /** Opens the Help window at `target` (an article id or alias, `id#anchor` for a heading). */
  open(target: string): void
  /** The one-line definition of a target (its article's first sentence), if it resolves. */
  definition(target: string): string | undefined
  /** Whether a target resolves to an article. */
  resolves(target: string): boolean
}

const HelpLinksContext = createContext<HelpLinks | null>(null)

export function HelpLinksProvider({
  links,
  children,
}: {
  links: HelpLinks | null
  children: ReactNode
}): React.JSX.Element {
  return <HelpLinksContext.Provider value={links}>{children}</HelpLinksContext.Provider>
}

export function useHelpLinks(): HelpLinks | null {
  return useContext(HelpLinksContext)
}

/**
 * A term link inside hidden text (a tip): a button that is no Tab stop, opening its article; a
 * plain term (dotted underline, no action) without `HelpLinks` or when the target is unknown.
 */
function TipLink({ target, children }: { target: string; children: ReactNode }): React.JSX.Element {
  const links = useHelpLinks()
  if (links === null || !links.resolves(target))
    return (
      <span className={styles['term']} data-inert="">
        {children}
      </span>
    )
  return (
    <button
      type="button"
      tabIndex={-1}
      className={styles['term']}
      data-help-target={target}
      // the tip is portaled, but React bubbles to the field's label: keep the click here
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        links.open(target)
      }}
    >
      {children}
    </button>
  )
}

/** Text with `[[target|text]]` term links. */
export function TermText({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {splitWikiLinks(text).map((s, i) =>
        s.kind === 'text' ? (
          s.text
        ) : (
          <TipLink key={i} target={s.anchor === undefined ? s.target : `${s.target}#${s.anchor}`}>
            {s.text}
          </TipLink>
        ),
      )}
    </>
  )
}

/** `$N` code chips, each a link to its `grbl-<N>` article; hidden from speech (the caller spells it). */
function GrblChips({ numbers }: { numbers: readonly number[] }): React.JSX.Element {
  return (
    <span className={styles['chips']} aria-hidden="true">
      {numbers.map((n) => (
        <TipLink key={n} target={grblArticle(n)}>
          <code className={styles['code']}>{`$${n}`}</code>
        </TipLink>
      ))}
    </span>
  )
}

export function HelpTipView({ tip }: { tip: HelpTip }): React.JSX.Element {
  const links = useHelpLinks()
  const numbers = grblNumbers(tip)
  const article = tipArticle(tip)
  const more = article !== undefined && links !== null && links.resolves(article)
  return (
    <span className={styles['tip']} data-rich={isRichTip(tip) || undefined}>
      <span className={styles['what']}>
        <TermText text={tip.what} />
        {tip.why === undefined ? null : (
          <>
            {' '}
            <TermText text={tip.why} />
          </>
        )}
      </span>
      {tip.drawing === undefined ? null : <TipDrawing name={tip.drawing} />}
      {tip.typical === undefined ? null : (
        <span className={styles['line']}>
          <span className={styles['key']}>{t.typical}</span>
          <span>{tip.typical}</span>
        </span>
      )}
      {tip.unset === undefined ? null : (
        <span className={styles['line']}>
          <span className={styles['key']}>{t.unset}</span>
          <span>{tip.unset}</span>
        </span>
      )}
      {numbers.length === 0 && !more ? null : (
        <span className={styles['line']} data-last="">
          {numbers.length === 0 ? (
            <span />
          ) : (
            <>
              <span className={styles['key']}>{t.grbl}</span>
              <GrblChips numbers={numbers} />
            </>
          )}
          {more ? (
            <button
              type="button"
              tabIndex={-1}
              className={styles['more']}
              aria-label={t.moreLabel}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                links.open(article)
              }}
            >
              {t.more}
            </button>
          ) : null}
        </span>
      )}
    </span>
  )
}

/** How an `info` prop shows: the tooltip's content, its hidden text, and whether it is hoverable. */
export interface TipParts {
  /** The tooltip's content. */
  readonly content: ReactNode
  /** The hidden description's content (for `aria-describedby`). */
  readonly text: ReactNode
  /** A help tip: the pointer may move onto it (term links, More ›). */
  readonly help: boolean
  /** The article `F1` opens on the field, if any (`id` or `id#anchor`). */
  readonly article: string | undefined
}

/** The parts of an `info` value; plain text keeps the classic tip `className`. */
export function tipParts(info: TipContent, className: string | undefined): TipParts {
  if (isHelpTip(info))
    return {
      content: <HelpTipView tip={info} />,
      text: helpTipSpeech(info),
      help: true,
      article: tipArticle(info),
    }
  return {
    content: <span className={className}>{info}</span>,
    text: info,
    help: false,
    article: undefined,
  }
}

/**
 * A label's `$N` chip (inspector-layout.md rule 9): "Pull-off $27". The chip is a term link to the
 * setting's article (a click does not focus the field); hidden from speech, the label reads
 * "Pull-off, GRBL setting 27" through a visually hidden text. `spoken` false (HL2): the field's help
 * tip names the same setting in its description, so the label's name stays the plain label.
 */
export function GrblCode({
  n,
  spoken = true,
}: {
  n: number | readonly number[]
  spoken?: boolean
}): React.JSX.Element {
  const links = useHelpLinks()
  const numbers = typeof n === 'number' ? [n] : n
  const first = numbers[0]
  const target = first === undefined ? undefined : grblArticle(first)
  const live = links !== null && target !== undefined && links.resolves(target)
  // the code is drawn by CSS (as Field's tag): the label's text stays the control's name
  const chip = <code className={styles['code']} data-text={grblCodes(numbers)} />
  const definition = live ? links.definition(target) : undefined
  return (
    <>
      {live ? (
        <Tooltip content={definition ?? grblCodes(numbers)} side="top" hoverable>
          <span
            className={styles['labelChip']}
            aria-hidden="true"
            data-help-target={target}
            onPointerDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              links.open(target)
            }}
          >
            {chip}
          </span>
        </Tooltip>
      ) : (
        <span className={styles['labelChip']} aria-hidden="true" data-inert="">
          {chip}
        </span>
      )}
      {spoken ? <span className={styles['srOnly']}>{`, ${t.grblSpeech(numbers)}`}</span> : null}
    </>
  )
}
