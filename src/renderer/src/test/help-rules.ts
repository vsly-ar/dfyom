// Test helpers for the help-tip copy rules (DF229): a tip's rule breaks, its term links and More ›
// that reach no article, and a control tooltip line's length and full stop. Used by
// help-shell.test.ts (HL7); help.test.ts keeps its own copies until HL5 lands, then can use these.
// Doc: docs/conventions/info-tips.md#copy-rules, docs/plans/proposal-help-tips.md#27-tests
import { helpLibrary } from '../../../core/help/bundled'
import { wikiLinks, wikiPlainText } from '../../../shared/wiki-link'
import { helpTipSpeech, tipSentence, type HelpTip } from '../ui/info/help-tip'

/** A number with a unit ("1500 mm/min", "0.010 mm", "25 ms", "30 days", "10 s"). */
const WITH_UNIT = /\d\s*(mm\/min|mm\/s²|mm|in|µs|ms|s\b|days?\b|rpm|steps\/mm|%|kW|W|°)/

/** The rule breaks of one tip shown under `label`. */
export function helpTipProblems(tip: HelpTip, label: string): string[] {
  const out: string[] = []
  const what = wikiPlainText(tip.what).trim()
  if (what.toLowerCase().startsWith(label.toLowerCase())) out.push('what repeats the label')
  for (const part of [tip.what, tip.why, tip.typical, tip.unset])
    if (part !== undefined && /^optional\b/i.test(part.trim())) out.push('bare "Optional"')
  if (!/[.!?]$/.test(what)) out.push('what ends without a full stop')
  if (tipSentence(tip).length > 160) out.push(`what + why ${tipSentence(tip).length} > 160`)
  if (helpTipSpeech(tip).length > 280) out.push(`whole tip ${helpTipSpeech(tip).length} > 280`)
  if (tip.typical !== undefined && /\d/.test(tip.typical) && !WITH_UNIT.test(tip.typical))
    out.push('typical without a unit')
  if (tip.more === undefined) out.push('no More ›')
  return out
}

/** Term links and More › of `tips` that reach no article or heading. */
export function unresolvedLinks(tips: Readonly<Record<string, HelpTip>>): string[] {
  const lib = helpLibrary()
  const hasAnchor = (id: string, anchor: string | undefined) =>
    anchor === undefined || lib.get(id)?.headings.some((h) => h.slug === anchor) === true
  const missing: string[] = []
  for (const [n, tip] of Object.entries(tips)) {
    for (const part of [tip.what, tip.why, tip.typical, tip.unset])
      for (const l of wikiLinks(part ?? '')) {
        const ref = lib.resolve(l.target)
        if (ref === undefined) missing.push(`${n}: [[${l.target}]]`)
        else if (!hasAnchor(ref.id, l.anchor)) missing.push(`${n}: [[${l.target}#${l.anchor}]]`)
      }
    if (tip.more !== undefined && lib.get(tip.more.article) === undefined)
      missing.push(`${n}: more ${tip.more.article}`)
    else if (tip.more !== undefined && !hasAnchor(tip.more.article, tip.more.anchor))
      missing.push(`${n}: more ${tip.more.article}#${tip.more.anchor}`)
  }
  return missing
}

/** Control tooltip lines (proposal § 2.1) that end in a full stop or pass 60 characters. */
export function lineProblems(lines: Readonly<Record<string, string>>): string[] {
  return Object.entries(lines).flatMap(([key, text]) => [
    ...(/[.!?]$/.test(text) ? [`${key}: full stop`] : []),
    ...(text.length > 60 ? [`${key}: ${text.length} > 60`] : []),
  ])
}
