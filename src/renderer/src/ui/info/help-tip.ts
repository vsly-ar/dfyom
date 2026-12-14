// Help tips (DF229): what an (i) says, as structured data instead of a free string, so every tip
// is laid out and checked alike: what it does in DFYOM, what changes, typical values, what empty
// means, the GRBL settings it mirrors and the help article behind "More ›". `[[target|text]]` in
// `what` and `why` marks term links. React only, no CNC knowledge: article ids are plain strings
// here, checked against the bundled articles by the tests (messages/help.test.ts).
// Doc: docs/conventions/info-tips.md#help-tips-df229
import { isValidElement, type ReactNode } from 'react'
import { wikiPlainText } from '../../../../shared/wiki-link'
import { infoMessages as t } from '../../messages/info'

/** A help article's id (`pull-off`, `grbl-27`; src/core/help/articles). */
export type HelpArticleId = string

export interface HelpTip {
  /** One compact sentence in standard terms: what it does in DFYOM, never starting with the label. */
  readonly what: string
  /** Optional short clause: what changes when it changes. */
  readonly why?: string
  /** Usual values with units, from real hobby machines: "1500–3000 mm/min (3020) · 5000 (Shapeoko)". */
  readonly typical?: string
  /** What empty means ("1 mm, GRBL's default"); replaces every "Optional: …". */
  readonly unset?: string
  /** The GRBL settings it mirrors (110 → "$110"); chips that link to the settings' articles. */
  readonly grbl?: number | readonly number[]
  /** A small drawing under the text (`TipDrawing.tsx`); the text says the same without it. */
  readonly drawing?: 'cornerRelief'
  /** The field's own help article (and heading); "More ›" opens it. */
  readonly more?: { readonly article: HelpArticleId; readonly anchor?: string }
}

/** What an `info` prop takes: a help tip, or (until its area converts) any text. */
export type TipContent = ReactNode | HelpTip

export function isHelpTip(x: unknown): x is HelpTip {
  return (
    typeof x === 'object' &&
    x !== null &&
    !isValidElement(x) &&
    !(Symbol.iterator in x) &&
    typeof (x as { what?: unknown }).what === 'string'
  )
}

/** The GRBL numbers of a tip, in order. */
export function grblNumbers(tip: HelpTip): readonly number[] {
  return tip.grbl === undefined ? [] : typeof tip.grbl === 'number' ? [tip.grbl] : tip.grbl
}

/** The GRBL setting article of `$n` (`grbl-27`). */
export const grblArticle = (n: number): HelpArticleId => `grbl-${n}`

/** "$27", or a consecutive range "$110–$112", or a list "$30, $31". */
export function grblCodes(numbers: readonly number[]): string {
  if (numbers.length === 0) return ''
  const sorted = numbers.toSorted((a, b) => a - b)
  const consecutive = sorted.every((n, i) => i === 0 || n === sorted[i - 1]! + 1)
  if (consecutive && sorted.length > 2) return `$${sorted[0]}–$${sorted.at(-1)}`
  return numbers.map((n) => `$${n}`).join(', ')
}

/** A rich tip (Typical, Unset or GRBL lines): 44 ch per line instead of 32 (HLQ6). */
export function isRichTip(tip: HelpTip): boolean {
  return tip.typical !== undefined || tip.unset !== undefined || grblNumbers(tip).length > 0
}

/** `what` and `why` as one paragraph's text (links as their shown text). */
export function tipSentence(tip: HelpTip): string {
  return [tip.what, tip.why]
    .filter((s) => s !== undefined)
    .map(wikiPlainText)
    .join(' ')
}

const stop = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`)

/**
 * The tip as one text for speech (`aria-describedby`): "Max X rate … Typical: 1500–3000 mm/min.
 * Unset: 1 mm. GRBL setting 110." The `$N` codes are spelled ("GRBL settings 110 to 112").
 */
export function helpTipSpeech(tip: HelpTip): string {
  const n = grblNumbers(tip)
  return [
    tipSentence(tip),
    tip.typical === undefined ? undefined : stop(`${t.typical}: ${tip.typical}`),
    tip.unset === undefined ? undefined : stop(`${t.unset}: ${tip.unset}`),
    n.length === 0 ? undefined : stop(t.grblSpeech(n)),
  ]
    .filter((s) => s !== undefined)
    .join(' ')
}

/** The article a tip's "More ›" and `F1` open, as `id` or `id#anchor`. */
export function tipArticle(tip: HelpTip): string | undefined {
  if (tip.more === undefined) return undefined
  return tip.more.anchor === undefined ? tip.more.article : `${tip.more.article}#${tip.more.anchor}`
}
