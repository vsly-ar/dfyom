// The help articles as one library (DF229): parsed once, with the lookups the Help window, term
// links and agents need: resolve an id or alias (and `#anchor`), See also and Linked from, the
// index by section, and search over titles and aliases (3), headings (2) and body (1). Pure; the
// bundled files come from ./bundled.ts. Doc: docs/conventions/ui.md#help-window-df229
import { fold, HELP_SECTIONS, parseArticle, type HelpArticle, type HelpSection } from './article'

export interface HelpRef {
  readonly id: string
  readonly anchor?: string
}

export interface HelpHit {
  readonly id: string
  readonly title: string
  readonly section: HelpSection
  /** The alias or heading that matched, when it is not the title. */
  readonly via?: string
  readonly anchor?: string
  readonly score: number
}

export interface HelpIndexEntry {
  readonly id: string
  readonly title: string
  readonly section: HelpSection
  readonly aliases: readonly string[]
  readonly grbl: readonly number[]
}

export interface HelpLibrary {
  readonly articles: ReadonlyMap<string, HelpArticle>
  /** Files that did not parse or link (the article test reports them; the window skips them). */
  readonly problems: readonly string[]
  /** An id or alias, with an optional `#anchor` (`homing#pull-off`), to an article. */
  resolve(target: string): HelpRef | undefined
  get(id: string): HelpArticle | undefined
  /** The articles its crosslinks reach, in order, each once. */
  seeAlso(id: string): readonly HelpArticle[]
  /** The articles that link to it. */
  linkedFrom(id: string): readonly HelpArticle[]
  /** Sections in order; GRBL settings by number, the rest by title. */
  index(): readonly { readonly section: HelpSection; readonly articles: readonly HelpArticle[] }[]
  /** Every article as the agents' index (`dfyom://help/index`). */
  entries(): readonly HelpIndexEntry[]
  search(query: string, limit?: number): readonly HelpHit[]
}

/** The first article a new window shows. */
export const HELP_HOME = 'getting-started'

const words = (s: string) =>
  fold(s)
    .split(/[^a-z0-9$]+/)
    .filter(Boolean)

export function createHelpLibrary(files: Readonly<Record<string, string>>): HelpLibrary {
  const problems: string[] = []
  const articles = new Map<string, HelpArticle>()
  for (const [path, raw] of Object.entries(files)) {
    const id = /([^/]+)\.md$/.exec(path)?.[1] ?? path
    if (articles.has(id)) {
      problems.push(`${id}: id twice (${path})`)
      continue
    }
    const a = parseArticle(id, raw)
    if (a.isErr()) problems.push(a.unwrapErr().message)
    else articles.set(id, a.unwrap())
  }
  // ids and aliases, folded; an alias may not shadow another article's id or alias
  const names = new Map<string, string>()
  for (const a of articles.values()) names.set(fold(a.id), a.id)
  for (const a of articles.values())
    for (const name of [a.title, ...a.aliases]) {
      const key = fold(name)
      const owner = names.get(key)
      if (owner !== undefined && owner !== a.id && name !== a.title)
        problems.push(`${a.id}: alias "${name}" is ${owner}'s too`)
      else if (owner === undefined) names.set(key, a.id)
    }

  const resolve = (target: string): HelpRef | undefined => {
    const hash = target.indexOf('#')
    const name = hash < 0 ? target : target.slice(0, hash)
    const anchor = hash < 0 ? undefined : target.slice(hash + 1)
    const key = fold(name.trim())
    const id = names.get(key) ?? names.get(key.replace(/\s+/g, '-'))
    if (id === undefined) return undefined
    return anchor === undefined || anchor === '' ? { id } : { id, anchor }
  }

  // crosslinks resolve, anchors exist; backlinks
  const back = new Map<string, Set<string>>()
  const out = new Map<string, string[]>()
  for (const a of articles.values()) {
    const targets: string[] = []
    for (const l of a.links) {
      const ref = resolve(l.target)
      if (ref === undefined) {
        problems.push(`${a.id}: link [[${l.target}]] resolves to no article`)
        continue
      }
      if (
        l.anchor !== undefined &&
        !articles.get(ref.id)!.headings.some((h) => h.slug === l.anchor)
      )
        problems.push(`${a.id}: link [[${l.target}#${l.anchor}]] names no heading of ${ref.id}`)
      if (ref.id !== a.id && !targets.includes(ref.id)) targets.push(ref.id)
      if (ref.id !== a.id) {
        const set = back.get(ref.id) ?? new Set<string>()
        set.add(a.id)
        back.set(ref.id, set)
      }
    }
    out.set(a.id, targets)
  }
  for (const a of articles.values())
    if (a.id !== HELP_HOME && !back.has(a.id)) problems.push(`${a.id}: no article links to it`)

  const byTitle = (x: HelpArticle, y: HelpArticle) => x.title.localeCompare(y.title, 'en')
  /** GRBL settings: the overview first, then by setting number ($0 … $132); others by title. */
  const inSection = (x: HelpArticle, y: HelpArticle) =>
    x.section === 'GRBL settings' && y.section === 'GRBL settings'
      ? (x.grbl[0] ?? -1) - (y.grbl[0] ?? -1) || byTitle(x, y)
      : byTitle(x, y)

  const search = (query: string, limit = 20): HelpHit[] => {
    const q = fold(query.trim())
    if (q === '') return []
    const qWords = words(q)
    const hits: HelpHit[] = []
    for (const a of articles.values()) {
      let best: HelpHit | undefined
      const consider = (h: HelpHit) => {
        if (best === undefined || h.score > best.score) best = h
      }
      const base = { id: a.id, title: a.title, section: a.section }
      // exact abbreviation, code or title first ("$27" → Pull-off, "DOC" → Stepdown)
      for (const alias of a.aliases)
        if (fold(alias) === q) consider({ ...base, via: alias, score: 100 })
      if (fold(a.title) === q) consider({ ...base, score: 90 })
      // "$27" also finds the articles about setting 27 (Pull-off beside $27 itself)
      const code = /^\$(\d+)$/.exec(q)
      if (code !== null && a.grbl.includes(Number(code[1]))) consider({ ...base, score: 95 })
      const prefix = (text: string) => {
        const w = words(text)
        return qWords.every((qw) => w.some((x) => x.startsWith(qw)))
      }
      if (prefix(a.title)) consider({ ...base, score: 30 })
      for (const alias of a.aliases) if (prefix(alias)) consider({ ...base, via: alias, score: 29 })
      for (const h of a.headings)
        if (prefix(h.text)) consider({ ...base, via: h.text, anchor: h.slug, score: 20 })
      if (best === undefined && prefix(a.text)) consider({ ...base, score: 10 })
      if (best !== undefined) hits.push(best)
    }
    return hits
      .toSorted((x, y) => y.score - x.score || x.title.localeCompare(y.title, 'en'))
      .slice(0, limit)
  }

  return {
    articles,
    problems,
    resolve,
    get: (id) => articles.get(id),
    seeAlso: (id) => (out.get(id) ?? []).map((t) => articles.get(t)!),
    linkedFrom: (id) => [...(back.get(id) ?? [])].map((t) => articles.get(t)!).toSorted(byTitle),
    index: () =>
      HELP_SECTIONS.map((section) => ({
        section,
        articles: [...articles.values()].filter((a) => a.section === section).toSorted(inSection),
      })).filter((s) => s.articles.length > 0),
    entries: () =>
      [...articles.values()].map((a) => ({
        id: a.id,
        title: a.title,
        section: a.section,
        aliases: a.aliases,
        grbl: a.grbl,
      })),
    search,
  }
}
