// The font picker of a text (docs/modes/text.md#ui): a button with the font's name that opens a
// searchable list: the built-in fonts with their single-line badge, the project's fonts, the
// installed ones with a sample in their own letters; "Font file…" picks a file. The list is read
// when it opens (`design.text.fonts`), so a font installed meanwhile turns up.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { BUILTIN_FONTS } from '../../../../core/text/font'
import type { FontRef } from '../../../../core/design/text/text'
import { textMessages } from '../../messages/text'
import { Button, Field, groupOptions, Icon, Popover, type FieldMessage } from '../../ui'
import styles from './Design.module.css'
import { useCommand } from './useDesign'

const p = textMessages.picker

interface FontEntry {
  readonly id: string
  readonly name: string
  readonly source: string
}

/** Every installed font: the list scrolls, and only the rows in view are laid out (CSS). */
const LIMIT = 5000

/** What `design.text.set font` takes. */
export type FontChoice = string | { readonly file: string }

export const fontName = (font: FontRef): string =>
  font.kind === 'asset' ? font.name : (BUILTIN_FONTS.find((f) => f.id === font.id)?.name ?? font.id)

const fontId = (font: FontRef): string => (font.kind === 'builtin' ? font.id : font.path)

/** The family of an installed font's id, for its sample. */
const familyOf = (id: string): string | undefined => /^installed:(.*)\/[^/]*$/.exec(id)?.[1]

export function FontPicker({
  font,
  messages,
  onPick,
  onFile,
}: {
  font: FontRef
  messages: FieldMessage[]
  onPick: (font: string) => void
  /** Opens the file dialog. */
  onFile: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <Field label={textMessages.font} messages={messages} info={textMessages.tips.font}>
      <FontButton
        font={font}
        open={open}
        onOpenChange={setOpen}
        content={
          <FontList
            current={fontId(font)}
            onPick={(id) => {
              setOpen(false)
              if (id !== fontId(font)) onPick(id)
            }}
            onFile={() => {
              setOpen(false)
              onFile()
            }}
          />
        }
      />
    </Field>
  )
}

/** The trigger, looking like a Select's; takes the Field's id and descriptions. */
function FontButton({
  font,
  open,
  onOpenChange,
  content,
  ...aria
}: {
  font: FontRef
  open: boolean
  onOpenChange: (open: boolean) => void
  content: React.ReactNode
}): React.JSX.Element {
  return (
    <Popover
      label={textMessages.font}
      align="start"
      open={open}
      onOpenChange={onOpenChange}
      content={content}
    >
      <button type="button" {...aria} className={styles['fontButton']} data-font-picker>
        <span className={styles['fontName']}>{fontName(font)}</span>{' '}
        {font.kind === 'builtin' ? <SingleLine /> : null}
        <Icon name="chevron-down" />
      </button>
    </Popover>
  )
}

const SingleLine = () => <span className={styles['fontBadge']}>{p.singleLine}</span>

function FontList({
  current,
  onPick,
  onFile,
}: {
  current: string
  onPick: (id: string) => void
  onFile: () => void
}): React.JSX.Element {
  const call = useCommand()
  const listId = useId()
  const list = useRef<HTMLUListElement>(null)
  const [query, setQuery] = useState('')
  const [fonts, setFonts] = useState<readonly FontEntry[] | undefined>(undefined)
  useEffect(() => {
    let gone = false
    void call('design.text.fonts', { limit: LIMIT }).then((r) => {
      if (!gone) setFonts(r.ok ? (r.value as { fonts: FontEntry[] }).fonts : [])
    })
    return () => {
      gone = true
    }
  }, [call])

  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return (fonts ?? []).filter((f) => words.every((w) => f.name.toLowerCase().includes(w)))
  }, [fonts, query])
  // the highlighted option: the one chosen by the keys while it is in the list, else the current
  // font (no search) or the first match
  const [chosen, setChosen] = useState<string | undefined>(undefined)
  const active =
    found.find((f) => f.id === chosen) ??
    (query === '' ? found.find((f) => f.id === current) : undefined) ??
    found[0]
  const optionId = (f: FontEntry) => `${listId}-${found.indexOf(f)}`
  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [active?.id, fonts])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (active !== undefined) onPick(active.id)
      return
    }
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key]
    if (step === undefined || active === undefined) return
    e.preventDefault()
    const at = found.indexOf(active) + step
    setChosen(found[Math.max(0, Math.min(found.length - 1, at))]!.id)
  }

  return (
    <div className={styles['fontPicker']}>
      <input
        type="search"
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        {...(active === undefined ? {} : { 'aria-activedescendant': optionId(active) })}
        aria-label={p.search}
        placeholder={p.search}
        className={styles['fontSearch']}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setChosen(undefined)
        }}
        onKeyDown={onKeyDown}
      />
      <ul
        ref={list}
        id={listId}
        role="listbox"
        aria-label={textMessages.font}
        className={styles['fontList']}
      >
        {groupOptions(found.map((f) => ({ ...f, group: f.source }))).map((g) => (
          <li key={g.group} role="presentation">
            <ul role="group" aria-label={p.groups[g.group ?? ''] ?? ''}>
              <li role="presentation" className={styles['fontGroup']}>
                {p.groups[g.group ?? ''] ?? ''}
              </li>
              {g.options.map((f) => (
                <FontRow
                  key={f.id}
                  id={`${listId}-${found.findIndex((x) => x.id === f.id)}`}
                  font={f}
                  selected={f.id === current}
                  active={f.id === active?.id}
                  onPick={onPick}
                />
              ))}
            </ul>
          </li>
        ))}
        {found.length > 0 ? null : (
          <li role="presentation" className={styles['fontGroup']}>
            {fonts === undefined ? p.loading : p.none}
          </li>
        )}
      </ul>
      <Button size="sm" icon={<Icon name="import" />} onClick={onFile}>
        {p.file}
      </Button>
    </div>
  )
}

function FontRow({
  id,
  font,
  selected,
  active,
  onPick,
}: {
  id: string
  font: FontEntry
  selected: boolean
  active: boolean
  onPick: (id: string) => void
}): React.JSX.Element {
  const family = familyOf(font.id)
  return (
    <li
      id={id}
      role="option"
      aria-selected={selected}
      data-active={active || undefined}
      className={styles['fontRow']}
      onClick={() => onPick(font.id)}
    >
      <span className={styles['fontName']}>{font.name}</span>{' '}
      {font.source === 'builtin' ? <SingleLine /> : null}
      {family === undefined ? null : (
        <span
          aria-hidden="true"
          className={styles['fontSample']}
          style={{ fontFamily: JSON.stringify(family) }}
        >
          {p.sample}
        </span>
      )}
      {selected ? <Icon name="check" /> : null}
    </li>
  )
}
