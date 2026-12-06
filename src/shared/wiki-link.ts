// Wiki links `[[target#anchor|text]]`, the one markup of a help tip's text and the crosslinks of
// help articles (DF229): split a string into plain text and links. The target is an article id or
// alias, the anchor a heading's slug; the text is what shows (the target when there is none).
// Shared by the (i) kit (renderer, no core imports) and src/core/help. Pure.
// Doc: docs/conventions/info-tips.md#term-links, docs/conventions/ui.md#articles

export interface WikiLink {
  readonly kind: 'link'
  /** The article id or alias as written ("limit switch", "grbl-27"). */
  readonly target: string
  /** The heading slug after `#`, if any. */
  readonly anchor?: string
  /** What shows: the text after `|`, else the target. */
  readonly text: string
}

export type WikiSegment = { readonly kind: 'text'; readonly text: string } | WikiLink

const LINK = /\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g

/** `text` as plain pieces and links, in order; text without links is one piece. */
export function splitWikiLinks(text: string): WikiSegment[] {
  const out: WikiSegment[] = []
  let last = 0
  for (const m of text.matchAll(LINK)) {
    const at = m.index
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) })
    const target = (m[1] ?? '').trim()
    const anchor = m[2]?.trim()
    const shown = m[3]?.trim()
    out.push({
      kind: 'link',
      target,
      ...(anchor === undefined || anchor === '' ? {} : { anchor }),
      text: shown === undefined || shown === '' ? target : shown,
    })
    last = at + m[0].length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

/** The text as read: links replaced by their shown text ("Homing backs off …"). */
export function wikiPlainText(text: string): string {
  return splitWikiLinks(text)
    .map((s) => s.text)
    .join('')
}

/** Every link in the text. */
export function wikiLinks(text: string): WikiLink[] {
  return splitWikiLinks(text).filter((s): s is WikiLink => s.kind === 'link')
}
