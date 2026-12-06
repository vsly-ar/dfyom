// The Help window (DF229, one per app instance): toolbar with Back, Forward, search (titles,
// abbreviations, `$N` and G-codes first) and the machine controls; the contents by section on the
// left; the article on the right with See also, Linked from and Sources. Articles come bundled
// (src/core/help) and render as React elements, never HTML; crosslinks navigate inside the
// window, nothing opens a browser. Keys: F1 or Cmd/Ctrl+F search, Cmd+[ / Cmd+] (Alt+← / Alt+→)
// back and forward, F6 cycles toolbar, contents and article.
// Doc: docs/conventions/ui.md#help-window-df229
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { HelpBlock, HelpInline } from '../../../core/help/article'
import { helpLibrary } from '../../../core/help/bundled'
import type { HelpHit } from '../../../core/help/library'
import { helpMessages as m } from '../messages/help'
import { MachineToolbar } from '../modes/run'
import { isKeyEcho, noteKeyAction } from '../shell/key-echo'
import { useShell } from '../shell/ShellContext'
import { cycleRegion, IS_MAC, REGION_ATTR } from '../shell/shortcuts'
import { Icon, IconButton, Tooltip } from '../ui'
import styles from './HelpWindow.module.css'

const region = { [REGION_ATTR]: '' }

/** A place in the window's history: an article (and heading), or the contents. */
interface Place {
  readonly id: string | null
  readonly anchor?: string
  /** A target that resolved to nothing (shown above the contents). */
  readonly missing?: string
}

interface History {
  readonly places: readonly Place[]
  readonly at: number
}

const lib = () => helpLibrary()

function placeOf(target: string | null): Place {
  if (target === null) return { id: null }
  const ref = lib().resolve(target)
  if (ref === undefined) return { id: null, missing: target }
  return ref.anchor === undefined ? { id: ref.id } : { id: ref.id, anchor: ref.anchor }
}

const headingId = (slug: string) => `help-h-${slug}`

function useHistory(initial: Place) {
  const [h, setH] = useState<History>({ places: [initial], at: 0 })
  const go = useCallback((p: Place, replace = false) => {
    setH((cur) => {
      if (replace) return { places: [...cur.places.slice(0, cur.at), p], at: cur.at }
      const here = cur.places[cur.at]
      if (here?.id === p.id && here?.anchor === p.anchor && here?.missing === p.missing) return cur
      return { places: [...cur.places.slice(0, cur.at + 1), p], at: cur.at + 1 }
    })
  }, [])
  const step = useCallback((d: -1 | 1) => {
    setH((cur) => {
      const at = cur.at + d
      return at < 0 || at >= cur.places.length ? cur : { ...cur, at }
    })
  }, [])
  return {
    place: h.places[h.at] ?? initial,
    canBack: h.at > 0,
    canForward: h.at < h.places.length - 1,
    go,
    step,
  }
}

/** A crosslink inside the window: a link-styled button, its hover the article's first sentence. */
function ArticleLink({
  target,
  children,
  onGo,
}: {
  target: string
  children: React.ReactNode
  onGo: (target: string) => void
}): React.JSX.Element {
  const ref = lib().resolve(target)
  const summary = ref === undefined ? undefined : lib().get(ref.id)?.summary
  const link = (
    <button
      type="button"
      className={styles['link']}
      data-help-target={target}
      onClick={() => onGo(target)}
    >
      {children}
    </button>
  )
  return summary === undefined || summary === '' ? (
    link
  ) : (
    <Tooltip content={summary} side="bottom">
      {link}
    </Tooltip>
  )
}

function Inlines({
  items,
  onGo,
}: {
  items: readonly HelpInline[]
  onGo: (target: string) => void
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
                <Inlines items={c.children} onGo={onGo} />
              </strong>
            )
          case 'emphasis':
            return (
              <em key={i}>
                <Inlines items={c.children} onGo={onGo} />
              </em>
            )
          case 'code':
            return <code key={i}>{c.text}</code>
          case 'break':
            return <br key={i} />
          case 'link':
            return (
              <ArticleLink
                key={i}
                target={c.anchor === undefined ? c.target : `${c.target}#${c.anchor}`}
                onGo={onGo}
              >
                {c.text}
              </ArticleLink>
            )
        }
      })}
    </>
  )
}

function Blocks({
  blocks,
  onGo,
}: {
  blocks: readonly HelpBlock[]
  onGo: (target: string) => void
}): React.JSX.Element {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'heading': {
            const H = b.depth <= 2 ? 'h2' : 'h3'
            return (
              <H key={i} id={headingId(b.slug)} tabIndex={-1}>
                <Inlines items={b.children} onGo={onGo} />
              </H>
            )
          }
          case 'paragraph':
            return (
              <p key={i}>
                <Inlines items={b.children} onGo={onGo} />
              </p>
            )
          case 'list': {
            const L = b.ordered ? 'ol' : 'ul'
            return (
              <L key={i}>
                {b.items.map((item, j) => (
                  <li key={j}>
                    {item.length === 1 && item[0]?.kind === 'paragraph' ? (
                      <Inlines items={item[0].children} onGo={onGo} />
                    ) : (
                      <Blocks blocks={item} onGo={onGo} />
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
                        <Inlines items={c} onGo={onGo} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((c, j) => (
                        <td key={j} style={{ textAlign: b.align[j] ?? 'left' }}>
                          <Inlines items={c} onGo={onGo} />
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
                <Blocks blocks={b.children} onGo={onGo} />
              </blockquote>
            )
          case 'rule':
            return <hr key={i} />
        }
      })}
    </>
  )
}

function CopyAddress({ address }: { address: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <IconButton
      label={copied ? m.copied : m.copy}
      icon={<Icon name={copied ? 'check' : 'copy'} />}
      onClick={() => {
        void navigator.clipboard?.writeText(address).then(() => setCopied(true))
      }}
    />
  )
}

function Article({
  id,
  onGo,
}: {
  id: string
  onGo: (target: string) => void
}): React.JSX.Element | null {
  const a = lib().get(id)
  if (a === undefined) return null
  const seeAlso = lib().seeAlso(id)
  const linkedFrom = lib().linkedFrom(id)
  const list = (ids: readonly { id: string; title: string }[]) => (
    <ul className={styles['refs']}>
      {ids.map((r) => (
        <li key={r.id}>
          <ArticleLink target={r.id} onGo={onGo}>
            {r.title}
          </ArticleLink>
        </li>
      ))}
    </ul>
  )
  return (
    <article className={styles['article']} aria-labelledby="help-title" data-article={id}>
      <p className={styles['section']}>{a.section}</p>
      <h1 id="help-title" tabIndex={-1}>
        {a.title}
      </h1>
      <Blocks blocks={a.body} onGo={onGo} />
      {seeAlso.length > 0 && (
        <section aria-labelledby="help-see-also" className={styles['meta']}>
          <h2 id="help-see-also">{m.seeAlso}</h2>
          {list(seeAlso)}
        </section>
      )}
      {linkedFrom.length > 0 && (
        <section aria-labelledby="help-linked-from" className={styles['meta']}>
          <h2 id="help-linked-from">{m.linkedFrom}</h2>
          {list(linkedFrom)}
        </section>
      )}
      {a.sources.length > 0 && (
        <section aria-labelledby="help-sources" className={styles['meta']}>
          <h2 id="help-sources">{m.sources}</h2>
          <ul className={styles['sources']}>
            {a.sources.map((s, i) => (
              <li key={i}>
                <span className={styles['sourceTitle']}>{s.title}</span>
                <span className={styles['muted']}>{m.sourceLine(s.author, s.licence)}</span>
                <span className={styles['address']}>
                  <code>{s.address}</code>
                  <CopyAddress address={s.address} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  )
}

/** The contents page: every section with its articles (the window's start without a target). */
function Contents({
  missing,
  onGo,
}: {
  missing: string | undefined
  onGo: (target: string) => void
}): React.JSX.Element {
  return (
    <article className={styles['article']} aria-labelledby="help-title" data-article="">
      {missing !== undefined && <p className={styles['missing']}>{m.notFound(missing)}</p>}
      <h1 id="help-title" tabIndex={-1}>
        {m.home}
      </h1>
      <div className={styles['contents']}>
        {lib()
          .index()
          .map((s) => (
            <section key={s.section} aria-label={s.section}>
              <h2>{s.section}</h2>
              <ul className={styles['refs']}>
                {s.articles.map((a) => (
                  <li key={a.id}>
                    <ArticleLink target={a.id} onGo={onGo}>
                      {a.title}
                    </ArticleLink>
                  </li>
                ))}
              </ul>
            </section>
          ))}
      </div>
    </article>
  )
}

/** The toolbar's search: a combobox with the hits as a listbox below it. */
function Search({
  onPick,
  inputRef,
}: {
  onPick: (hit: HelpHit) => void
  inputRef: React.RefObject<HTMLInputElement | null>
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  const hits = useMemo(() => lib().search(query, 12), [query])
  const shown = open && query.trim() !== ''
  const pick = (hit: HelpHit | undefined) => {
    if (hit === undefined) return
    onPick(hit)
    setOpen(false)
    setQuery('')
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      const d = e.key === 'ArrowDown' ? 1 : -1
      setActive((a) => (hits.length === 0 ? 0 : (a + d + hits.length) % hits.length))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(hits[active])
    } else if (e.key === 'Escape' && query !== '') {
      e.preventDefault()
      setQuery('')
      setOpen(false)
    }
  }
  return (
    <div className={styles['searchBox']}>
      <label className={styles['search']}>
        <Icon name="search" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-label={m.search}
          aria-expanded={shown}
          aria-controls="help-results"
          aria-autocomplete="list"
          {...(shown && hits[active] !== undefined
            ? { 'aria-activedescendant': `help-hit-${hits[active].id}` }
            : {})}
          placeholder={m.searchPlaceholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onKeyDown={onKey}
          onBlur={() => setOpen(false)}
          onFocus={() => setOpen(true)}
        />
      </label>
      {shown && (
        <ul id="help-results" role="listbox" aria-label={m.results} className={styles['results']}>
          {hits.length === 0 ? (
            <li role="option" aria-selected={false} aria-disabled className={styles['noHits']}>
              {m.noResults}
            </li>
          ) : (
            hits.map((h, i) => (
              <li
                key={h.id}
                id={`help-hit-${h.id}`}
                role="option"
                aria-selected={i === active}
                className={styles['hit']}
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(h)
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span>{h.title}</span>
                <span className={styles['muted']}>{h.via ?? h.section}</span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}

export function HelpWindow(): React.JSX.Element {
  const { bridge } = useShell()
  const nav = useHistory({ id: null })
  const searchRef = useRef<HTMLInputElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const { place, go, step } = nav
  const goTarget = useCallback(
    (target: string | null, replace = false) => go(placeOf(target), replace),
    [go],
  )
  const onGo = useCallback((target: string) => goTarget(target), [goTarget])

  useEffect(() => {
    document.title = m.title
  }, [])

  // the article main opened the window on, and every later open (term link, F1, More ›)
  useEffect(() => {
    let alive = true
    let seen = 0
    void bridge.help.target().then((t) => {
      if (!alive || t === null || t.seq <= seen) return
      // the first article replaces the contents shown while loading: Back does not return there
      goTarget(t.target, seen === 0)
      seen = t.seq
    })
    const off = bridge.help.onTarget((t) => {
      if (t.seq <= seen) return
      seen = t.seq
      goTarget(t.target)
    })
    return () => {
      alive = false
      off()
    }
  }, [bridge, goTarget])

  // a new place: its heading, else the top
  useEffect(() => {
    const main = mainRef.current
    if (main === null) return
    const heading =
      place.anchor === undefined ? null : document.getElementById(headingId(place.anchor))
    if (heading !== null) {
      heading.scrollIntoView?.({ block: 'start' })
      // highlighted once (--motion-emphasis; none under reduced motion)
      heading.removeAttribute('data-flash')
      void heading.offsetWidth
      heading.setAttribute('data-flash', '')
    } else main.scrollTop = 0
    document
      .querySelector(`.${styles['navItem']}[aria-current='page']`)
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [place])

  useEffect(() => {
    const focusSearch = () => {
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    const offMenu = bridge.menu.onAction((action) => {
      if (action === 'help.open' && !isKeyEcho(action)) focusSearch()
    })
    const onKey = (e: globalThis.KeyboardEvent) => {
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (e.key === 'F6') {
        e.preventDefault()
        cycleRegion(document, e.shiftKey)
      } else if (e.key === 'F1' && !mod && !e.altKey) {
        e.preventDefault()
        noteKeyAction('help.open')
        focusSearch()
      } else if (mod && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        focusSearch()
      } else if ((mod && e.key === '[') || (e.altKey && !mod && e.key === 'ArrowLeft')) {
        e.preventDefault()
        step(-1)
      } else if ((mod && e.key === ']') || (e.altKey && !mod && e.key === 'ArrowRight')) {
        e.preventDefault()
        step(1)
      }
    }
    // the mouse's back and forward buttons
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return
      e.preventDefault()
      step(e.button === 3 ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    return () => {
      offMenu()
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
    }
  }, [bridge, step])

  const back = IS_MAC ? '⌘[' : 'Alt+←'
  const forward = IS_MAC ? '⌘]' : 'Alt+→'

  return (
    <div className={styles['window']}>
      <header className={styles['toolbar']} {...region}>
        <IconButton
          label={m.back}
          shortcut={back}
          icon={<Icon name="arrow-left" />}
          aria-disabled={!nav.canBack}
          onClick={() => step(-1)}
        />
        <IconButton
          label={m.forward}
          shortcut={forward}
          icon={<Icon name="arrow-right" />}
          aria-disabled={!nav.canForward}
          onClick={() => step(1)}
        />
        <Search
          inputRef={searchRef}
          onPick={(h) => go(h.anchor === undefined ? { id: h.id } : { id: h.id, anchor: h.anchor })}
        />
        <span className={styles['spacer']} />
        <div className={styles['machine']}>
          <MachineToolbar />
        </div>
      </header>
      <div className={styles['body']}>
        <nav aria-label={m.index} className={styles['nav']} {...region}>
          {lib()
            .index()
            .map((s) => (
              <section key={s.section} aria-label={s.section}>
                <h2 className={styles['navSection']}>{s.section}</h2>
                <ul>
                  {s.articles.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        className={styles['navItem']}
                        aria-current={place.id === a.id ? 'page' : undefined}
                        onClick={() => go({ id: a.id })}
                      >
                        {a.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
        </nav>
        <main ref={mainRef} className={styles['main']} {...region}>
          {place.id === null ? (
            <Contents missing={place.missing} onGo={onGo} />
          ) : (
            <Article id={place.id} onGo={onGo} />
          )}
        </main>
      </div>
    </div>
  )
}
