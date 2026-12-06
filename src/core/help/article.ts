// Help articles (DF229): one Markdown file per article under ./articles/<section>/<id>.md, a small
// `key: value` header and a CommonMark body with GFM tables and wiki crosslinks. Parsed into a
// small AST the renderer maps to React elements (never HTML) and agents read as Markdown. Pure;
// no DOM. Doc: docs/conventions/ui.md#articles
import type { Nodes as MdNode, PhrasingContent, RootContent, TableRow } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmTable } from 'micromark-extension-gfm-table'
import { AppError } from '../../shared/errors/app-error'
import { Err, Ok, tryCatch, type AppResult } from '../../shared/result'
import { splitWikiLinks } from '../../shared/wiki-link'

/** The Help window's index sections, in order (docs/conventions/ui.md#help-window-df229). */
export const HELP_SECTIONS = [
  'Getting started',
  'Library',
  'Design',
  'Plan',
  'Run',
  'GRBL settings',
  'Terms',
] as const
export type HelpSection = (typeof HELP_SECTIONS)[number]

/** A public source the article draws on: shown as plain, copyable text, never a link. */
export interface HelpSource {
  readonly title: string
  readonly author: string
  readonly licence: string
  readonly address: string
}

export type HelpInline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'strong' | 'emphasis'; readonly children: readonly HelpInline[] }
  | { readonly kind: 'code'; readonly text: string }
  | {
      readonly kind: 'link'
      /** As written: an id or alias. */
      readonly target: string
      readonly anchor?: string
      readonly text: string
    }
  | { readonly kind: 'break' }

export type HelpBlock =
  | {
      readonly kind: 'heading'
      readonly depth: number
      readonly slug: string
      readonly children: readonly HelpInline[]
    }
  | { readonly kind: 'paragraph'; readonly children: readonly HelpInline[] }
  | {
      readonly kind: 'list'
      readonly ordered: boolean
      readonly items: readonly (readonly HelpBlock[])[]
    }
  | {
      readonly kind: 'table'
      readonly align: readonly ('left' | 'right' | 'center' | null)[]
      readonly head: readonly (readonly HelpInline[])[]
      readonly rows: readonly (readonly (readonly HelpInline[])[])[]
    }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'quote'; readonly children: readonly HelpBlock[] }
  | { readonly kind: 'rule' }

export interface HelpHeading {
  readonly slug: string
  readonly text: string
  readonly depth: number
}

export interface HelpArticle {
  /** The file name without `.md` (`pull-off`, `grbl-27`). */
  readonly id: string
  readonly title: string
  readonly section: HelpSection
  /** Abbreviations, codes and other names a search or a link may use (`$27`, `pull off`). */
  readonly aliases: readonly string[]
  readonly grbl: readonly number[]
  readonly sources: readonly HelpSource[]
  readonly body: readonly HelpBlock[]
  readonly headings: readonly HelpHeading[]
  /** Every crosslink in the body, in order. */
  readonly links: readonly { readonly target: string; readonly anchor?: string }[]
  /** The body's first sentence: a term link's hover definition. */
  readonly summary: string
  /** The body as plain text (search). */
  readonly text: string
  /** The file as written (agents read it). */
  readonly markdown: string
}

const HEADER_KEYS = new Set(['title', 'section', 'aliases', 'grbl', 'sources'])

/** A heading's anchor: lower case, letters, digits and dashes ("Pull-off and $27" → "pull-off-and-27"). */
export function slugify(text: string): string {
  return fold(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Lower case without accents (search and alias matching). */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

const bad = (id: string, message: string) =>
  new AppError('input.malformed', `help article ${id}: ${message}`, { data: { id } })

interface Header {
  readonly fields: ReadonlyMap<string, string>
  readonly sources: readonly string[]
  readonly body: string
}

function splitHeader(id: string, raw: string): AppResult<Header> {
  const text = raw.replace(/\r\n/g, '\n')
  if (!text.startsWith('---\n')) return Err(bad(id, 'no header (--- … ---)'))
  const end = text.indexOf('\n---\n', 3)
  if (end < 0) return Err(bad(id, 'unclosed header'))
  const fields = new Map<string, string>()
  const sources: string[] = []
  let key: string | undefined
  for (const line of text.slice(4, end).split('\n')) {
    if (line.trim() === '') continue
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (item !== null && key === 'sources') {
      sources.push(item[1]!.trim())
      continue
    }
    const m = /^([a-z]+):\s*(.*)$/.exec(line)
    if (m === null) return Err(bad(id, `bad header line "${line}"`))
    key = m[1]!
    if (!HEADER_KEYS.has(key)) return Err(bad(id, `unknown header key "${key}"`))
    if (fields.has(key)) return Err(bad(id, `header key "${key}" twice`))
    fields.set(key, m[2]!.trim())
  }
  return Ok({ fields, sources, body: text.slice(end + 5) })
}

function parseSource(id: string, line: string): AppResult<HelpSource> {
  const parts = line.split('|').map((p) => p.trim())
  const [title, author, licence, address] = parts
  if (parts.length !== 4 || !title || !author || !licence || !address)
    return Err(bad(id, `source "${line}" needs title | author | licence | address`))
  return Ok({ title, author, licence, address })
}

/** Raw HTML, Markdown links and web addresses are refused in bodies (ui.md#articles). */
const WEB = /https?:\/\//i

class Refused extends Error {}

function inlines(nodes: readonly PhrasingContent[]): HelpInline[] {
  const out: HelpInline[] = []
  for (const n of nodes) out.push(...inline(n))
  return out
}

function inline(n: PhrasingContent): HelpInline[] {
  switch (n.type) {
    case 'text':
      if (WEB.test(n.value)) throw new Refused('a web address in the body')
      return splitWikiLinks(n.value).map((s) =>
        s.kind === 'text'
          ? { kind: 'text', text: s.text }
          : {
              kind: 'link',
              target: s.target,
              text: s.text,
              ...(s.anchor === undefined ? {} : { anchor: s.anchor }),
            },
      )
    case 'strong':
    case 'emphasis':
      return [{ kind: n.type, children: inlines(n.children) }]
    case 'inlineCode':
      return [{ kind: 'code', text: n.value }]
    case 'break':
      return [{ kind: 'break' }]
    case 'html':
      throw new Refused('raw HTML')
    case 'link':
    case 'linkReference':
      throw new Refused('a Markdown link (use [[id]] crosslinks)')
    case 'image':
    case 'imageReference':
      throw new Refused('an image')
    default:
      throw new Refused(`unsupported Markdown (${n.type})`)
  }
}

function cells(row: TableRow): HelpInline[][] {
  return row.children.map((c) => inlines(c.children))
}

function blocks(nodes: readonly RootContent[]): HelpBlock[] {
  return nodes.flatMap((n): HelpBlock[] => {
    switch (n.type) {
      case 'heading': {
        const children = inlines(n.children)
        return [{ kind: 'heading', depth: n.depth, slug: slugify(plain(children)), children }]
      }
      case 'paragraph':
        return [{ kind: 'paragraph', children: inlines(n.children) }]
      case 'list':
        return [
          {
            kind: 'list',
            ordered: n.ordered === true,
            items: n.children.map((li) => blocks(li.children)),
          },
        ]
      case 'table': {
        const [head, ...rows] = n.children
        return [
          {
            kind: 'table',
            align: n.align ?? [],
            head: head === undefined ? [] : cells(head),
            rows: rows.map(cells),
          },
        ]
      }
      case 'code':
        return [{ kind: 'code', text: n.value }]
      case 'blockquote':
        return [{ kind: 'quote', children: blocks(n.children) }]
      case 'thematicBreak':
        return [{ kind: 'rule' }]
      case 'html':
        throw new Refused('raw HTML')
      case 'definition':
        throw new Refused('a link definition')
      default:
        throw new Refused(`unsupported Markdown (${(n as MdNode).type})`)
    }
  })
}

/** Inline content as plain text (links as their shown text). */
export function plain(children: readonly HelpInline[]): string {
  return children
    .map((c) =>
      c.kind === 'text' || c.kind === 'code' || c.kind === 'link'
        ? c.text
        : c.kind === 'break'
          ? ' '
          : plain(c.children),
    )
    .join('')
}

function walk(body: readonly HelpBlock[], visit: (inl: readonly HelpInline[]) => void): void {
  for (const b of body) {
    if (b.kind === 'heading' || b.kind === 'paragraph') visit(b.children)
    else if (b.kind === 'list') for (const item of b.items) walk(item, visit)
    else if (b.kind === 'quote') walk(b.children, visit)
    else if (b.kind === 'table')
      for (const row of [b.head, ...b.rows]) for (const c of row) visit(c)
  }
}

function linksOf(body: readonly HelpBlock[]): HelpArticle['links'] {
  const out: { target: string; anchor?: string }[] = []
  const collect = (inl: readonly HelpInline[]) => {
    for (const c of inl) {
      if (c.kind === 'link')
        out.push({ target: c.target, ...(c.anchor === undefined ? {} : { anchor: c.anchor }) })
      else if (c.kind === 'strong' || c.kind === 'emphasis') collect(c.children)
    }
  }
  walk(body, collect)
  return out
}

function textOf(body: readonly HelpBlock[]): string {
  const parts: string[] = []
  walk(body, (inl) => parts.push(plain(inl)))
  return parts.join('\n')
}

/** The first sentence of the first paragraph. */
function summaryOf(body: readonly HelpBlock[]): string {
  const p = body.find((b) => b.kind === 'paragraph')
  if (p === undefined || p.kind !== 'paragraph') return ''
  const text = plain(p.children).replace(/\s+/g, ' ').trim()
  const m = /^.*?[.!?](?=\s|$)/.exec(text)
  return m === null ? text : m[0]
}

const list = (v: string | undefined): string[] =>
  v === undefined || v === ''
    ? []
    : v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '')

/** Parses one article file; `id` is its file name without `.md`. */
export function parseArticle(id: string, raw: string): AppResult<HelpArticle> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) return Err(bad(id, 'id must be lower-case-dashed'))
  const header = splitHeader(id, raw)
  if (header.isErr()) return Err(header.unwrapErr())
  const { fields, sources: sourceLines, body: md } = header.unwrap()
  const title = fields.get('title')
  if (title === undefined || title === '') return Err(bad(id, 'no title'))
  const section = HELP_SECTIONS.find((s) => s === fields.get('section'))
  if (section === undefined) return Err(bad(id, `unknown section "${fields.get('section')}"`))
  const grbl = list(fields.get('grbl')).map(Number)
  if (grbl.some((n) => !Number.isInteger(n) || n < 0))
    return Err(bad(id, 'grbl must list setting numbers'))
  const sources: HelpSource[] = []
  for (const line of sourceLines) {
    const s = parseSource(id, line)
    if (s.isErr()) return Err(s.unwrapErr())
    sources.push(s.unwrap())
  }
  const tree = tryCatch(
    () => fromMarkdown(md, { extensions: [gfmTable()], mdastExtensions: [gfmTableFromMarkdown()] }),
    'input.malformed',
    `help article ${id}: Markdown does not parse`,
  )
  if (tree.isErr()) return Err(tree.unwrapErr())
  let body: HelpBlock[]
  try {
    body = blocks(tree.unwrap().children)
  } catch (e) {
    if (e instanceof Refused) return Err(bad(id, e.message))
    throw e
  }
  const headings: HelpHeading[] = []
  for (const b of body)
    if (b.kind === 'heading')
      headings.push({ slug: b.slug, text: plain(b.children), depth: b.depth })
  const slugs = headings.map((h) => h.slug)
  const twice = slugs.find((s, i) => slugs.indexOf(s) !== i)
  if (twice !== undefined) return Err(bad(id, `heading anchor "${twice}" twice`))
  return Ok({
    id,
    title,
    section,
    aliases: list(fields.get('aliases')),
    grbl,
    sources,
    body,
    headings,
    links: linksOf(body),
    summary: summaryOf(body),
    text: textOf(body),
    markdown: raw,
  })
}
