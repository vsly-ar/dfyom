// WarningList and WarningItem: DFM (and later feeds-and-speeds, machine-check) warnings with their
// tier (soft: neutral, "i", dismissible; hard: orange triangle, not dismissible; error: red, an
// impossible value that blocks generation, task 3.7), an optional
// fix button ("Use ≥ 3.2 mm") and a way to the blamed item. Warnings never block. v0.2 (task P3):
// a warning Apply may change shows a clock and its note ("May change on Apply …"); a list whose
// checks wait for Apply is muted with an "Outdated" note, not hidden. Hardening DF182: items of
// one repeat group (the same finding on every position of a Clones) collapse into one row,
// "Bolt hole 1 · hex recess — 37 instances", whose instances show on request. Hardening DF228
// RL10: an item with a `title` shows the title, and its sentence behind an (i) that is also the
// card's description; in a dialog (`sentence="visible"`) the sentence stays under the title.
// Plan's findings, Design's DFM warnings and reference warnings all have titles. Hardening DF300
// (UX audit 2026-12-08 #5): a group of one cause on several operations (`group.operations`) names
// its operations, lists them on request, and carries one fix for all of them (`group.fix`).
// Hardening DF893 PR2: with `dismissal` the caller keeps the dismissals (Plan: on the plan, saved,
// undoable): soft and hard rows whose items carry a `dismissKey` have the ×, and the caller's
// dismissed items show behind the disclosure "n dismissed" (U9; was "n dismissed · Show"), each
// with Restore.
// Doc: docs/conventions/ui.md#warnings-and-dfm, #inventory-v01, #labels-not-sentences-df228
import { Icon, type IconName } from '../icons/Icon'
import { Info } from '../info/Info'
import { useId, useState, type ReactNode } from 'react'
import { Button } from '../Button/Button'
import { IconButton } from '../IconButton/IconButton'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './WarningList.module.css'

export type WarningTier = 'soft' | 'hard' | 'error'

export interface WarningView {
  /** Stable id (code + operation + parameter), so a dismissal survives re-renders. */
  id: string
  /** DF893 PR2: the key a `dismissal` stores (Plan's `findingKey`); none: not dismissible there. */
  dismissKey?: string
  tier: WarningTier
  /**
   * Hardening DF228 RL10: the finding's short label ("Breakthrough over C3", no full stop); the
   * `text` sentence then sits behind the title's (i). Without it the card shows `text` (every
   * finding has a title since RL10's DFM part; kept for a caller without titles).
   */
  title?: string
  text: ReactNode
  /** What it is about ("Pocket 1"); a button when `onSelect` is given. */
  subject?: string
  onSelect?: () => void
  /**
   * One-click fix, dispatched by the caller as one command (one undo step); `tip` (DF891: what it
   * sets, "2.5 mm at Front") its tooltip.
   */
  fix?: { label: string; onApply: () => void; tip?: string }
  /**
   * Further one-click fixes after `fix` (DF198 BH3: the whole-pitch placement next to the exact
   * one), each one command.
   */
  moreFixes?: readonly MoreFix[]
  /**
   * Apply may change it (a check against an unlocked tool with pending changes): clock icon and
   * this note; the caller gives it the soft tier (apply.md#stale-derived-results).
   */
  pendingApply?: string
  /**
   * Hardening DF182: items with the same `key` (the same finding on the positions of one clone
   * group) are shown as one row naming `of` and the count; the row's subject selects the whole
   * group (`onSelect`), and each item's own subject is listed under it on request.
   */
  group?: {
    key: string
    of: string
    onSelect?: () => void
    /** The item's name in the instance list ("Bolt hole 1 · hex recess · 3"; default `subject`). */
    instance?: string
    /**
     * DF300: a group of one cause on several operations: the row's subject names the members'
     * distinct subjects (`labels.operations`), the list shows each once.
     */
    operations?: boolean
    /** DF300: the collapsed row's sentence (each operation's own when they differ). */
    text?: ReactNode
    /** DF300: the collapsed row's fix, for every member at once (one undo step). */
    fix?: { label: string; onApply: () => void; tip?: string }
  }
}

/** A further action of a finding (`WarningView.moreFixes`). */
export interface MoreFix {
  label: string
  onApply: () => void
  /**
   * DF653: the tooltip naming what a short label does ("All 6": "Use 12000 rpm on 6
   * operations"), also the button's description.
   */
  tip?: string
  /** DF653: a link-like action that leads elsewhere ("Cap preset in library"): ghost, icon. */
  link?: { icon: IconName }
}

/** Words of a collapsed repeat group (DF182). */
export interface WarningGroupLabels {
  /** The row's subject: "Bolt hole 1 · hex recess — 37 instances". */
  subject: (of: string, n: number) => string
  /** The disclosure that lists the instances. */
  show: (n: number) => string
  hide: string
  /** Accessible name of the instance list. */
  list: (of: string) => string
  /** DF300: the words of a group over operations (`WarningView.group.operations`). */
  operations?: {
    /** The subject, also the disclosure of the operations' list (DF583). */
    subject: (names: readonly string[]) => string
    list: (title: string) => string
  }
}

export interface WarningListLabels {
  /** Accessible name of the list ("Warnings"). */
  list: string
  dismiss: string
  dismissed: (n: number) => string
  /** DF893 PR2: a dismissed item's button (`WarningListProps.dismissal`). */
  restore?: string
  show: string
  hide: string
  tier: Record<WarningTier, string>
  /** DF228 RL10: the accessible name of a title's (i) ("About Breakthrough over C3"). */
  about?: (title: string) => string
  /** DF182: collapse repeat groups (`WarningView.group`); without it every item has its row. */
  group?: WarningGroupLabels
}

/** A shown row: one item, or the items of one repeat group (two or more). */
type Row = { readonly item: WarningView; readonly members: readonly WarningView[] }

/**
 * The rows in first-seen order: items sharing a `group.key` (and tier) collapse into the row of
 * the first; a key seen once stays a plain row.
 */
export function groupRows(items: readonly WarningView[], grouping: boolean): Row[] {
  const rows: { item: WarningView; members: WarningView[] }[] = []
  const byKey = new Map<string, { item: WarningView; members: WarningView[] }>()
  for (const item of items) {
    const key =
      grouping && item.group !== undefined ? `${item.tier}\u0000${item.group.key}` : undefined
    const row = key === undefined ? undefined : byKey.get(key)
    if (row !== undefined) {
      row.members.push(item)
      continue
    }
    const fresh = { item, members: [item] }
    rows.push(fresh)
    if (key !== undefined) byKey.set(key, fresh)
  }
  return rows
}

export interface WarningListProps {
  items: readonly WarningView[]
  labels: WarningListLabels
  /** Shown instead of the list when there is nothing (and nothing dismissed). */
  empty?: ReactNode
  /** A muted note under the list ("Geometry checks pending."). */
  note?: ReactNode
  /** The checks wait for Apply: the list is muted (not hidden) with this note ("Outdated …"). */
  outdated?: string | undefined
  /**
   * DF228 RL10: where a titled item's sentence goes: behind the title's (i) (`info`, panels and
   * popovers) or under the title (`visible`, dialogs, which keep their sentences).
   */
  sentence?: 'info' | 'visible'
  className?: string | undefined
  /**
   * DF893 PR2: dismissals kept by the caller: `items` are the dismissed ones (not in `items`
   * above); `onDismiss` / `onRestore` get the keys of a row's items (one undo step each).
   */
  dismissal?: WarningDismissal | undefined
}

/** DF893 PR2: dismissals the caller keeps (`WarningListProps.dismissal`). */
export interface WarningDismissal {
  readonly items: readonly WarningView[]
  readonly onDismiss: (keys: readonly string[]) => void
  readonly onRestore: (keys: readonly string[]) => void
}

/** The dismiss keys of a row's items; none when one of them has no key or it is an error. */
function rowKeys(row: {
  item: WarningView
  members: readonly WarningView[]
}): string[] | undefined {
  if (row.item.tier === 'error') return undefined
  const keys = row.members.map((m) => m.dismissKey)
  return keys.every((k): k is string => k !== undefined) ? [...new Set(keys)] : undefined
}

export function WarningItem({
  item,
  labels,
  onDismiss,
  members = [item],
  sentence = 'info',
  onRestore,
}: {
  item: WarningView
  labels: WarningListLabels
  onDismiss?: (() => void) | undefined
  /** DF893 PR2: a dismissed row's Restore. */
  onRestore?: (() => void) | undefined
  /** DF182: the items this row stands for (two or more: a collapsed repeat group). */
  members?: readonly WarningView[]
  /** DF228 RL10: a titled item's sentence behind the (i) or visible (`WarningListProps`). */
  sentence?: 'info' | 'visible'
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const textId = useId()
  const title = item.title
  const hideText = title !== undefined && sentence === 'info'
  const grouped = members.length > 1 && item.group !== undefined && labels.group !== undefined
  // DF300: a group over operations lists each operation once
  const ops = grouped && item.group!.operations === true ? labels.group!.operations : undefined
  const shownMembers =
    ops === undefined
      ? members
      : members.filter((m, i) => members.findIndex((n) => n.subject === m.subject) === i)
  const subject = !grouped
    ? item.subject
    : ops === undefined
      ? labels.group!.subject(item.group!.of, members.length)
      : shownMembers.length === 1
        ? item.subject
        : ops.subject(shownMembers.map((m) => m.subject ?? ''))
  const text = grouped && item.group!.text !== undefined ? item.group!.text : item.text
  // a group over operations shows only a fix for all of them (one member's would fix one)
  const fix = ops !== undefined && shownMembers.length > 1 ? item.group!.fix : item.fix
  // UXP13: nor a link that leads to one member's item
  const more = ops !== undefined && shownMembers.length > 1 ? undefined : item.moreFixes
  const listed = !grouped || shownMembers.length > 1
  // DF583 (UX audit 3 L15): a group over several operations says its count once: the subject
  // ("4 operations", "Pocket 1, Pocket 2") is itself the disclosure, no "Show the 4 operations"
  const subjectDiscloses = ops !== undefined && shownMembers.length > 1
  // a group without its own selection selects as its first item does
  const onSelect = grouped ? (item.group!.onSelect ?? item.onSelect) : item.onSelect
  const icon: IconName =
    item.pendingApply !== undefined
      ? 'clock'
      : item.tier === 'error'
        ? 'error'
        : item.tier === 'hard'
          ? 'warning'
          : 'info'
  return (
    <li
      className={styles['item']}
      data-tier={item.tier}
      data-pending={item.pendingApply !== undefined || undefined}
      data-titled={title !== undefined || undefined}
      data-dismissed={onRestore !== undefined || undefined}
      aria-describedby={title === undefined ? undefined : textId}
    >
      <Icon name={icon} className={styles['icon']} />
      <div className={styles['body']}>
        <span className={styles['srOnly']}>{labels.tier[item.tier]}: </span>
        {title !== undefined ? (
          <span className={styles['head']}>
            <span className={styles['title']}>{title}</span>
            {hideText ? (
              <Info
                id={textId}
                label={labels.about?.(title) ?? `About ${title}`}
                align="start"
                testId="finding-info"
              >
                {text}
              </Info>
            ) : null}
          </span>
        ) : null}
        {subjectDiscloses ? (
          <button
            type="button"
            className={styles['subject']}
            aria-expanded={open}
            aria-controls={listId}
            data-discloses=""
            onClick={() => setOpen((o) => !o)}
          >
            {subject}
            <Icon name="chevron-down" className={styles['subjectChevron']} />
          </button>
        ) : subject !== undefined ? (
          onSelect ? (
            <button type="button" className={styles['subject']} onClick={onSelect}>
              {subject}
            </button>
          ) : (
            <span className={styles['subject']}>{subject}</span>
          )
        ) : null}
        {hideText ? null : (
          <span className={styles['text']} {...(title === undefined ? {} : { id: textId })}>
            {text}
          </span>
        )}
        {grouped && listed ? (
          <>
            {subjectDiscloses ? null : (
              <button
                type="button"
                className={styles['link']}
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => setOpen((o) => !o)}
              >
                {open ? labels.group!.hide : labels.group!.show(shownMembers.length)}
              </button>
            )}
            {open ? (
              <ul
                id={listId}
                className={styles['instances']}
                aria-label={
                  ops === undefined ? labels.group!.list(item.group!.of) : ops.list(title ?? '')
                }
              >
                {shownMembers.map((m) => (
                  <li key={m.id}>
                    {m.onSelect ? (
                      <button type="button" className={styles['instance']} onClick={m.onSelect}>
                        {m.group?.instance ?? m.subject}
                      </button>
                    ) : (
                      <span className={styles['instance']}>{m.group?.instance ?? m.subject}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
        {item.pendingApply !== undefined ? (
          <span className={styles['pendingNote']}>{item.pendingApply}</span>
        ) : null}
        {/* DF653: the fixes in one row ("Use 12000 rpm", "All 6"), wrapping when narrow */}
        {fix !== undefined || (item.moreFixes?.length ?? 0) > 0 ? (
          <div className={styles['fixes']}>
            {fix ? (
              fix.tip === undefined ? (
                <Button size="sm" className={styles['fix']} onClick={fix.onApply}>
                  {fix.label}
                </Button>
              ) : (
                <Tooltip content={fix.tip}>
                  <Button size="sm" className={styles['fix']} onClick={fix.onApply}>
                    {fix.label}
                  </Button>
                </Tooltip>
              )
            ) : null}
            {more?.map((f) => {
              const button = (
                <Button
                  key={f.label}
                  size="sm"
                  className={styles['fix']}
                  onClick={f.onApply}
                  {...(f.link === undefined
                    ? {}
                    : { variant: 'ghost' as const, icon: <Icon name={f.link.icon} /> })}
                >
                  {f.label}
                </Button>
              )
              return f.tip === undefined ? (
                button
              ) : (
                <Tooltip key={f.label} content={f.tip}>
                  {button}
                </Tooltip>
              )
            })}
          </div>
        ) : null}
      </div>
      {onRestore ? (
        <Button size="sm" variant="ghost" className={styles['restore']} onClick={onRestore}>
          {labels.restore ?? 'Restore'}
        </Button>
      ) : null}
      {onDismiss ? (
        <IconButton
          label={labels.dismiss}
          icon={<Icon name="close" />}
          className={styles['dismiss']}
          onClick={onDismiss}
        />
      ) : null}
    </li>
  )
}

export function WarningList({
  items,
  labels,
  empty,
  note,
  outdated,
  sentence = 'info',
  className,
  dismissal,
}: WarningListProps): React.JSX.Element {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const [showDismissed, setShowDismissed] = useState(false)
  // DF182: one row per repeat group; a dismissal hides the whole row
  const toRows = (list: readonly WarningView[]) =>
    groupRows(list, labels.group !== undefined).map((r) => ({
      ...r,
      id: r.members.length > 1 ? `group:${r.item.id}` : r.item.id,
    }))
  const rows = toRows(items)
  // DF893 PR2: the caller's dismissed rows, after the active ones while shown
  const kept = dismissal === undefined ? [] : toRows(dismissal.items)
  const hidden =
    dismissal !== undefined
      ? kept
      : rows.filter((r) => r.item.tier === 'soft' && dismissed.has(r.id))
  const shown =
    dismissal !== undefined
      ? showDismissed
        ? [...rows, ...kept]
        : rows
      : showDismissed
        ? rows
        : rows.filter((r) => !hidden.includes(r))
  const dismissOf = (row: (typeof rows)[number]): (() => void) | undefined => {
    if (dismissal !== undefined) {
      if (kept.includes(row)) return undefined
      const keys = rowKeys(row)
      return keys === undefined ? undefined : () => dismissal.onDismiss(keys)
    }
    return row.item.tier === 'soft' && !dismissed.has(row.id)
      ? () => setDismissed((d) => new Set([...d, row.id]))
      : undefined
  }
  const restoreOf = (row: (typeof rows)[number]): (() => void) | undefined => {
    if (dismissal === undefined || !kept.includes(row)) return undefined
    const keys = rowKeys(row)
    return keys === undefined ? undefined : () => dismissal.onRestore(keys)
  }
  return (
    <div
      className={[styles['root'], className].filter(Boolean).join(' ')}
      data-outdated={outdated !== undefined || undefined}
    >
      {outdated !== undefined && (shown.length > 0 || hidden.length > 0) ? (
        <p className={styles['outdated']}>
          <Icon name="clock" className={styles['outdatedIcon']} />
          {outdated}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <ul className={styles['list']} aria-label={labels.list}>
          {shown.map((row) => (
            <WarningItem
              key={row.id}
              item={row.item}
              members={row.members}
              labels={labels}
              sentence={sentence}
              onDismiss={dismissOf(row)}
              onRestore={restoreOf(row)}
            />
          ))}
        </ul>
      ) : hidden.length === 0 && empty !== undefined ? (
        <p className={styles['empty']}>{empty}</p>
      ) : null}
      {hidden.length > 0 ? (
        // U9 (decision 29: no link-styled text actions): a disclosure row, as an inspector
        // group's More row, its chevron turning open
        <button
          type="button"
          className={styles['collapsed']}
          aria-expanded={showDismissed}
          onClick={() => setShowDismissed((s) => !s)}
        >
          <span className={styles['chevron']} data-open={showDismissed || undefined}>
            <Icon name="chevron-down" size="sm" />
          </span>
          {labels.dismissed(hidden.length)}
        </button>
      ) : null}
      {note !== undefined ? <p className={styles['note']}>{note}</p> : null}
    </div>
  )
}
