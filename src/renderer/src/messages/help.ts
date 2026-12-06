// User-facing strings of the Help window (DF229): labels only; the articles carry the sentences
// (src/core/help/articles). Doc: docs/conventions/ui.md#help-window-df229
export const helpMessages = {
  title: 'Help',
  back: 'Back',
  forward: 'Forward',
  search: 'Search help',
  searchPlaceholder: 'Search terms, $ codes, G-codes',
  results: 'Search results',
  noResults: 'No matches',
  index: 'Contents',
  home: 'Contents',
  seeAlso: 'See also',
  linkedFrom: 'Linked from',
  sources: 'Sources',
  copy: 'Copy source address',
  copied: 'Copied',
  notFound: (target: string) => `No article “${target}”`,
  sourceLine: (author: string, licence: string) => `${author} · ${licence}`,
} as const
