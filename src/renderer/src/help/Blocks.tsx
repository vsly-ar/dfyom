// A Markdown tree (core/help/article.ts, core/markdown.ts) as React elements, never HTML: help
// articles and notes. Doc: docs/conventions/ui.md#help-window-df229, docs/modes/notes.md#shown-safely
import { Fragment, type ReactNode } from 'react'
import type { HelpBlock, HelpInline } from '../../../core/help/article'
import styles from './Blocks.module.css'

type LinkOf = (link: Extract<HelpInline, { kind: 'link' }>) => ReactNode

function Inlines({
  items,
  link,
}: {
  items: readonly HelpInline[]
  link?: LinkOf | undefined
}): React.JSX.Element {
  return (
    <>
      {items.map((c, i) => {
        switch (c.kind) {
          case 'text':
            return c.text
          case 'strong':
            return (
              <strong key={i}>
                <Inlines items={c.children} link={link} />
              </strong>
            )
          case 'emphasis':
            return (
              <em key={i}>
                <Inlines items={c.children} link={link} />
              </em>
            )
          case 'code':
            return <code key={i}>{c.text}</code>
          case 'break':
            return <br key={i} />
          case 'link':
            return <Fragment key={i}>{link === undefined ? c.text : link(c)}</Fragment>
        }
      })}
    </>
  )
}

/** Blocks as elements. */
export function Blocks({
  blocks,
  link,
  headingId,
}: {
  blocks: readonly HelpBlock[]
  /** How a crosslink is drawn; without it, its text. */
  link?: LinkOf | undefined
  /** The id of a heading, to jump to. */
  headingId?: ((slug: string) => string) | undefined
}): React.JSX.Element {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'heading': {
            const H = b.depth <= 2 ? 'h2' : 'h3'
            return (
              <H key={i} id={headingId?.(b.slug)} tabIndex={-1}>
                <Inlines items={b.children} link={link} />
              </H>
            )
          }
          case 'paragraph':
            return (
              <p key={i}>
                <Inlines items={b.children} link={link} />
              </p>
            )
          case 'list': {
            const L = b.ordered ? 'ol' : 'ul'
            return (
              <L key={i}>
                {b.items.map((item, j) => (
                  <li key={j}>
                    {item.length === 1 && item[0]?.kind === 'paragraph' ? (
                      <Inlines items={item[0].children} link={link} />
                    ) : (
                      <Blocks blocks={item} link={link} headingId={headingId} />
                    )}
                  </li>
                ))}
              </L>
            )
          }
          case 'table':
            return (
              <table key={i} className={styles['table']}>
                <thead>
                  <tr>
                    {b.head.map((c, j) => (
                      <th key={j} style={{ textAlign: b.align[j] ?? 'left' }}>
                        <Inlines items={c} link={link} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((c, j) => (
                        <td key={j} style={{ textAlign: b.align[j] ?? 'left' }}>
                          <Inlines items={c} link={link} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          case 'code':
            return (
              <pre key={i} className={styles['code']}>
                {b.text}
              </pre>
            )
          case 'quote':
            return (
              <blockquote key={i}>
                <Blocks blocks={b.children} link={link} headingId={headingId} />
              </blockquote>
            )
          case 'rule':
            return <hr key={i} />
        }
      })}
    </>
  )
}
