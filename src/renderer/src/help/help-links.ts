// Term links, `$N` chips and "More ›" in every window reach the Help window through these
// `HelpLinks` (DF229): targets resolve against the bundled articles (src/core/help), opening goes
// through the bridge to main. F1 opens the focused field's article (`data-help-article`, set by
// Field and InspectorGroup from their tip), else the contents.
// Doc: docs/conventions/ui.md#help-window-df229, docs/conventions/info-tips.md#term-links
import { helpLibrary } from '../../../core/help/bundled'
import type { PreloadApi } from '../../../shared/preload-api'
import type { HelpLinks } from '../ui'

export const HELP_ARTICLE_ATTR = 'data-help-article'

export function createHelpLinks(bridge: Pick<PreloadApi, 'help'>): HelpLinks {
  const lib = helpLibrary()
  return {
    open: (target) => void bridge.help.open(target),
    resolves: (target) => lib.resolve(target) !== undefined,
    definition(target) {
      const ref = lib.resolve(target)
      return ref === undefined ? undefined : lib.get(ref.id)?.summary
    },
  }
}

/** The article of the focused element's field, if it names one. */
export function focusedArticle(el: Element | null): string | undefined {
  const owner = el?.closest(`[${HELP_ARTICLE_ATTR}]`)
  const target = owner?.getAttribute(HELP_ARTICLE_ATTR) ?? undefined
  return target === undefined || target === '' ? undefined : target
}
