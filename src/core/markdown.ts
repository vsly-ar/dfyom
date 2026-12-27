/**
 * Markdown that others wrote (notes, DF1533) as the block tree of the help articles, for the
 * renderer to draw: raw HTML stays text, a link shows its address and is none, an image is its
 * alternative text. Never fails: what is not drawn shows as its source. Pure; no DOM.
 * Doc: docs/modes/notes.md#shown-safely
 */
import type { Nodes, PhrasingContent, RootContent, TableRow } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmTable } from 'micromark-extension-gfm-table'
import { plain, type HelpBlock, type HelpInline } from './help/article'

/** Deeper lists and quotes show as their source (a note could nest thousands). */
const MAX_DEPTH = 8

const text = (value: string): HelpInline => ({ kind: 'text', text: value })

/** `source` as blocks. */
export function markdownBlocks(source: string): readonly HelpBlock[] {
  const raw = (n: Nodes) =>
    source.slice(n.position?.start.offset ?? 0, n.position?.end.offset ?? source.length)

  const inlines = (nodes: readonly PhrasingContent[], depth: number): HelpInline[] =>
    nodes.flatMap((n) => inline(n, depth))

  const inline = (n: PhrasingContent, depth: number): HelpInline[] => {
    if (depth > MAX_DEPTH) return [text(raw(n))]
    switch (n.type) {
      case 'text':
      case 'html':
        return [text(n.value)]
      case 'strong':
      case 'emphasis':
        return [{ kind: n.type, children: inlines(n.children, depth + 1) }]
      case 'inlineCode':
        return [{ kind: 'code', text: n.value }]
      case 'break':
        return [{ kind: 'break' }]
      case 'link': {
        const shown = inlines(n.children, depth + 1)
        // <https://…> has its address as its text
        return plain(shown) === n.url ? shown : [...shown, text(` (${n.url})`)]
      }
      case 'image':
        return [text(n.alt !== null && n.alt !== undefined && n.alt !== '' ? n.alt : n.url)]
      default:
        return [text(raw(n))]
    }
  }

  const cells = (row: TableRow | undefined, depth: number): HelpInline[][] =>
    row === undefined ? [] : row.children.map((c) => inlines(c.children, depth))

  const paragraph = (children: readonly HelpInline[]): HelpBlock => ({
    kind: 'paragraph',
    children,
  })

  const blocks = (nodes: readonly RootContent[], depth: number): HelpBlock[] =>
    nodes.map((n): HelpBlock => {
      if (depth > MAX_DEPTH) return paragraph([text(raw(n))])
      switch (n.type) {
        case 'paragraph':
          return paragraph(inlines(n.children, depth))
        // one size: a note stands inside a panel with headings of its own
        case 'heading':
          return paragraph([{ kind: 'strong', children: inlines(n.children, depth) }])
        case 'list':
          return {
            kind: 'list',
            ordered: n.ordered === true,
            items: n.children.map((li) => blocks(li.children, depth + 1)),
          }
        case 'table':
          return {
            kind: 'table',
            align: n.align ?? [],
            head: cells(n.children[0], depth),
            rows: n.children.slice(1).map((r) => cells(r, depth)),
          }
        case 'code':
          return { kind: 'code', text: n.value }
        case 'blockquote':
          return { kind: 'quote', children: blocks(n.children, depth + 1) }
        case 'thematicBreak':
          return { kind: 'rule' }
        default:
          return paragraph([text(raw(n))])
      }
    })

  return blocks(
    fromMarkdown(source, {
      extensions: [gfmTable()],
      mdastExtensions: [gfmTableFromMarkdown()],
    }).children,
    0,
  )
}
