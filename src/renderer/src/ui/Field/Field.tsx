// Field: illustration + label, lock (only while a recommendation mode is on), the control, and one support area under the control that
// looks pulled out from under it (echo, the highest-severity status with its fix, further notes
// collapsed; a dismissed soft warning collapses to "1 dismissed · Show"). Wires the control's
// id, aria-describedby and aria-invalid. Structure only: the quantity behaviour is QuantityInput
// (task 3.4). Doc: docs/conventions/ui.md#field, severities: ui.md#warnings-and-dfm (decision 21).
// The title row carries the static explanation as an (i) tip (`info`) and a provenance tag
// (`tag`); a press on it can focus without side effects (`onLabelPress`):
// docs/conventions/inspector-layout.md#info-tips-df105, #title-row-click-df111
// v0.7 PW16: with `views` the (i) is an active (i) (a param sketch, info-tips.md#active-i): a
// button after the label, its inline views in a slot above the row (Field renders it); the
// control is then named by the label's text alone (`aria-labelledby`).
// DF471: a table cell's support area may render in a host element of its row (`supportHost`),
// so its message spans the row instead of wrapping word by word under a narrow box.
import { createPortal } from 'react-dom'
import { Icon } from '../icons/Icon'
import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { Button } from '../Button/Button'
import { ActiveInfo, type ActiveView } from '../info/ActiveInfo'
import { Info } from '../info/Info'
import { InfoSlot, useInfoSlotHost } from '../info/infoSlot'
import { grblNumbers, isHelpTip, type TipContent } from '../info/help-tip'
import { GrblCode, tipParts } from '../info/HelpTipView'
import { inUntouchedDialog } from '../Dialog/untouched'
import { Tooltip } from '../Tooltip/Tooltip'
import { isClipped, TruncatedText } from '../TruncatedText/TruncatedText'
import { isFocusVisible } from '../focus-visible'
import { FieldTagContext } from './field-tag'
import { infoMessages } from '../../messages/info'
import styles from './Field.module.css'
import { afterPointerRelease, pointerPressed, trackPointer } from './pointerRelease'

/** A keyboard-focus tip stays this long unless typing starts first (DF105 rule 5). */
export const INFO_FOCUS_MS = 4000
/** The pointer's way (px) that closes a keyboard-focus tip: more than a bump of the desk. */
const INFO_MOVE_PX = 6

/**
 * The id of an element saying why the fields inside are read-only ("Part of Hole 1: change it in
 * the hole.", task U1): every read-only `Field` below adds it to its control's
 * `aria-describedby` (ui.md § Accessibility (feature UI)). One note for a whole group of fields.
 */
const ReadOnlyReasonContext = createContext<string | undefined>(undefined)

export function ReadOnlyReason({
  id,
  children,
}: {
  id: string
  children: ReactNode
}): React.JSX.Element {
  return <ReadOnlyReasonContext.Provider value={id}>{children}</ReadOnlyReasonContext.Provider>
}

/** Support-area tiers: error blocks Generate; hard and soft warn (soft can be dismissed). */
export type FieldSeverity = 'error' | 'hard' | 'soft' | 'info' | 'note'

export interface FieldMessage {
  /** Stable id (e.g. the check code) so a dismissal survives re-renders. */
  id: string
  severity: FieldSeverity
  /** The sentence; with a `title`, it is the title's (i) and part of the control's description. */
  text: ReactNode
  /**
   * Hardening DF228 RL10 (labels, not sentences): a short title on screen ("Feed above the
   * machine max"), the `text` behind its plain (i) (named "About {title}") and in the control's
   * accessible description. Without it the text shows as is (a field's validation error keeps
   * its sentence; docs/conventions/ui.md#labels-not-sentences-df228).
   */
  title?: string | undefined
  /**
   * One-click fix ("Use 3.00"), dispatched as one command by the caller. A warning's fix shows a
   * check (it settles the value); `icon` replaces it for a fix that adds something (a plus for
   * "Add to library").
   */
  fix?: {
    label: string
    onApply: () => void
    icon?: ReactNode
    plain?: boolean
    /**
     * DF897: a shorter visible label where the message's text already names the value ("Use"
     * after "Entered · recommended 1.445 mm"), so the message keeps one row; `label` stays the
     * button's accessible name and its tooltip.
     */
    short?: string
  }
  /**
   * A second, plain action after the fix (e.g. "Add to library" beside "Use wexme 1/4″ 1F"):
   * shown only with a `fix`, on a non-error message.
   */
  alternative?: { label: string; onApply: () => void; icon?: ReactNode }
  /** Replaces the severity's icon (e.g. a lock for read-only notes). */
  icon?: ReactNode
}

const RANK: Record<FieldSeverity, number> = { error: 0, hard: 1, soft: 2, info: 3, note: 4 }

const ICON: Record<FieldSeverity, ReactNode> = {
  error: <Icon name="error" />,
  hard: <Icon name="warning" />,
  soft: <Icon name="warning" />,
  info: <Icon name="info" />,
  note: <Icon name="info" />,
}

/** Whether `info` is a help tip whose GRBL line names every setting of `code`. */
function tipNames(info: TipContent | undefined, code: number | readonly number[]): boolean {
  if (!isHelpTip(info)) return false
  const named = grblNumbers(info)
  return (typeof code === 'number' ? [code] : code).every((n) => named.includes(n))
}

/** Props the Field adds to its control (any element that spreads them onto its focusable node). */
export interface FieldControlProps {
  id?: string
  'aria-describedby'?: string
  'aria-labelledby'?: string
  'aria-invalid'?: boolean
  readOnly?: boolean
}

export interface FieldLock {
  locked: boolean
  onLockedChange: (locked: boolean) => void
  /** Why the lock can't be pressed now (invalid value, machine limit, …). */
  disabledReason?: string | undefined
  /** Accessible name; defaults to "Lock <label>" for a text label, else "Lock value". */
  name?: string | undefined
}

export interface FieldProps {
  label: ReactNode
  /** A `FieldIcon` (ui/icons/field); the measured part is the amber line. */
  illustration?: ReactNode
  /**
   * The lock between label and control: pressed = the other recommendations follow this value.
   * Omit it to hide the lock (no recommendation mode, or nothing depends on the field).
   * `disabledReason` makes it `aria-disabled` (still focusable), with the reason as its tooltip
   * and as visible text in the support area (docs/conventions/ui.md#field).
   */
  lock?: FieldLock
  /** How the input is read, while typing ("= 1.588 mm"). */
  echo?: ReactNode
  messages?: readonly FieldMessage[]
  /** Read-only look: desaturated illustration, dashed control, dimmed support area. */
  readOnly?: boolean
  /** `toggle` for fields without a value input (checkbox, switch, button): full-colour illustration. */
  kind?: 'value' | 'toggle'
  /** The control; receives `FieldControlProps`. */
  children: ReactElement<FieldControlProps>
  /**
   * Static explanation of the field (what it means, how it is measured, what empty means): an
   * (i) icon after the label with a hover tip, opened too when the control gets keyboard focus,
   * and always in the control's accessible description. Value-dependent text stays a message.
   * A `HelpTip` (DF229) lays out what, why, Typical, Unset, GRBL and More › and is hoverable.
   */
  info?: TipContent
  /**
   * The id of `info`'s text when another element renders it (a full-width field's group, DF896):
   * the field describes its control by it and renders no copy of its own. Not with `views`.
   */
  infoId?: string
  /**
   * v0.7 PW16: the active (i)'s views (a `sketch` of what the value means from real data); with
   * `viewsId`, its stable id (`plan.param.stepover`). Needs `info` (the hover text).
   */
  views?: readonly ActiveView[] | undefined
  viewsId?: string | undefined
  /**
   * DF229 (HL2): the GRBL settings the field mirrors, as a `$N` chip after the label text
   * (inspector-layout.md rule 9). When `info` is a help tip naming the same settings, the chip is
   * not spoken: the description already says "GRBL setting 27" and the name stays the label.
   */
  code?: number | readonly number[] | undefined
  /**
   * Provenance: a short muted tag ("Preset") inside the input box after the unit (FieldInput; its
   * initial while the box is narrow), its tooltip the sentence (PW11; it sat at the title row's
   * end before and wrapped the label in narrow panes).
   */
  tag?: { text: string; title: string } | undefined
  /**
   * A press on the title row: replaces the label's own activation (focus the control). The
   * QuantityInput focuses without opening its adjust panel (DF111).
   */
  onLabelPress?: () => void
  /**
   * DF117: the shown value is not the applied one (a refused edit kept in the field): a dashed
   * warning border on the control, this sentence as its tooltip (ui.md#quantity-and-expression-input).
   */
  pending?: string | undefined
  /**
   * `full` (DF181): the control and its support area take the whole field width and the label is
   * visually hidden (still the control's label for assistive tech); for a control whose group
   * title already names it and that needs the room, e.g. the hole type cards
   * (docs/conventions/inspector-layout.md#full-width-field-df181). Default `row`: label beside.
   */
  layout?: 'row' | 'full'
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
  /**
   * DF471: where the support area renders instead of under the control (a portal): a table
   * cell's row-wide strip (the Shape Editor's segment rows). `null`: the host is not mounted
   * yet, nothing renders; absent: under the control, as usual.
   */
  supportHost?: HTMLElement | null | undefined
}

export function Field({
  label,
  illustration,
  lock,
  echo,
  messages = [],
  readOnly = false,
  kind = 'value',
  children,
  info,
  infoId: infoIdProp,
  views,
  viewsId,
  code,
  tag,
  onLabelPress,
  pending,
  layout = 'row',
  className,
  supportHost,
}: FieldProps): React.JSX.Element {
  const base = useId()
  const readOnlyReason = useContext(ReadOnlyReasonContext)
  const controlId = children.props.id ?? `${base}-control`
  const echoId = `${base}-echo`
  const statusId = `${base}-status`
  const secondId = `${base}-second`
  const moreId = `${base}-more`
  const lockReasonId = `${base}-lock-reason`
  const infoId = infoIdProp ?? `${base}-info`
  const tagId = `${base}-tag`
  const labelTextId = `${base}-label`
  const host = useInfoSlotHost()
  const active =
    info !== undefined && views !== undefined && views.length > 0 && viewsId !== undefined
  const lockName = lock?.name ?? (typeof label === 'string' ? `Lock ${label}` : 'Lock value')
  const lockDisabled = lock?.disabledReason !== undefined

  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const [expanded, setExpanded] = useState(false)
  const showRef = useRef<HTMLButtonElement>(null)
  const dismissRef = useRef<HTMLButtonElement>(null)
  // after dismiss/show, focus moves to the button that replaced the one just clicked
  const focusNext = useRef<'show' | 'dismiss' | null>(null)
  useEffect(() => {
    const next = focusNext.current
    if (!next) return
    focusNext.current = null
    ;(next === 'show' ? showRef : dismissRef).current?.focus()
  })

  // The echo outlives its prop until the click that blurred the field has landed, then the
  // support area collapses with a short ease (ui.md#field: support area collapse).
  const [shownEcho, setShownEcho] = useState<ReactNode>(echo)
  const [echoLeaving, setEchoLeaving] = useState(false)
  if (echo !== undefined && (shownEcho !== echo || echoLeaving)) {
    setShownEcho(echo)
    setEchoLeaving(false)
  }
  const shown = echo ?? shownEcho
  const fieldRef = useRef<HTMLDivElement>(null)
  const supportRef = useRef<HTMLDivElement>(null)
  const echoRef = useRef<HTMLDivElement>(null)
  useEffect(trackPointer, [])
  useEffect(() => {
    if (echo !== undefined || shownEcho === undefined || echoLeaving) return
    // still focused (the echo gave way to an error): no layout to protect, and a stale echo
    // never sits next to an error, so it goes at once
    const focused = fieldRef.current?.contains(document.activeElement) ?? false
    if (focused) return void Promise.resolve().then(() => setShownEcho(undefined))
    return afterPointerRelease(() => setEchoLeaving(true))
  }, [echo, shownEcho, echoLeaving])
  useLayoutEffect(() => {
    if (!echoLeaving) return
    const done = (): void => {
      setShownEcho(undefined)
      setEchoLeaving(false)
    }
    // the whole support area when the echo is all it holds, else the echo line alone
    const support = supportRef.current
    const echoOnly = support !== null && support.childElementCount === 1
    const animations = echoOnly
      ? collapse(support, fieldRef.current)
      : collapse(echoRef.current, null)
    if (animations.length === 0) return done()
    let live = true
    void Promise.all(animations.map((a) => a.finished)).then(
      () => {
        if (live) done()
      },
      () => {},
    )
    return () => {
      live = false
      for (const a of animations) a.cancel()
    }
  }, [echoLeaving])

  const visible = messages
    .filter((m) => !(m.severity === 'soft' && dismissed.has(m.id)))
    .toSorted((a, b) => RANK[a.severity] - RANK[b.severity])
  // design review R19: two messages show in full; a disclosure only from the third ("1 more" for
  // a second message cost more than it saved)
  const [primary, second, ...rest] = visible
  const dismissedCount = messages.filter((m) => m.severity === 'soft' && dismissed.has(m.id)).length
  const invalid = messages.some((m) => m.severity === 'error')
  const tier = primary && RANK[primary.severity] <= RANK.soft ? primary.severity : 'none'

  // the (i) tip: on hover, and for a while when the control gets keyboard focus (DF105)
  const [infoHover, setInfoHover] = useState(false)
  const [infoFocus, setInfoFocus] = useState(false)
  // DF235: a label clipped with "…" is no Tab stop; the (i) tip that opens on the control's
  // keyboard focus heads with the full label instead (without (i), TruncatedText reveals it)
  const [labelClipped, setLabelClipped] = useState(false)
  useEffect(() => {
    if (!infoFocus) return
    const t = setTimeout(() => setInfoFocus(false), INFO_FOCUS_MS)
    return () => clearTimeout(t)
  }, [infoFocus])
  // DF1596: it covers the fields above; a hand on the mouse is on its way to one, and the first
  // click there would only close the tip. Also from on the tip: after a click and Tab the pointer
  // lies under the tip of the next field. Its More link is reached by hovering the (i).
  useEffect(() => {
    if (!infoFocus) return
    let from: { x: number; y: number } | undefined
    const onMove = (e: PointerEvent) => {
      from ??= { x: e.clientX, y: e.clientY }
      if (Math.hypot(e.clientX - from.x, e.clientY - from.y) >= INFO_MOVE_PX) setInfoFocus(false)
    }
    window.addEventListener('pointermove', onMove, true)
    return () => window.removeEventListener('pointermove', onMove, true)
  }, [infoFocus])
  const focusHandlers =
    // a full-width field's (i) is its group's (DF181, DF896): no tip of its own on focus
    info === undefined || layout === 'full'
      ? {}
      : {
          onFocus: (e: React.FocusEvent<HTMLDivElement>) => {
            // focus inside a portal the control opened (a Select's listbox) reaches here
            // through React, not the DOM: no tip over the open list, so Escape closes the list
            if (!e.currentTarget.contains(e.target)) return
            // DF1542: nor for the focus a dialog opens with
            if (inUntouchedDialog(e.target)) return
            const from = e.relatedTarget
            const fromInside = from instanceof Node && e.currentTarget.contains(from)
            if (!fromInside && !pointerPressed() && isFocusVisible(e.target)) {
              const text = e.currentTarget.querySelector<HTMLElement>(
                ':scope > label [data-truncated-text]',
              )
              setLabelClipped(text !== null && isClipped(text))
              setInfoFocus(true)
            }
          },
          onBlur: (e: React.FocusEvent<HTMLDivElement>) => {
            const to = e.relatedTarget
            if (!(to instanceof Node && e.currentTarget.contains(to))) setInfoFocus(false)
          },
          onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
            if (e.key !== 'Tab' && e.key !== 'Shift') setInfoFocus(false)
          },
        }

  const tip = info === undefined ? undefined : tipParts(info, styles['tip'])
  const describedBy = [
    children.props['aria-describedby'],
    info !== undefined ? infoId : undefined,
    tag !== undefined ? tagId : undefined,
    shown !== undefined ? echoId : undefined,
    primary ? statusId : undefined,
    second ? secondId : undefined,
    readOnly ? readOnlyReason : undefined,
  ]
    .filter(Boolean)
    .join(' ')

  const control = isValidElement(children)
    ? cloneElement(children, {
        id: controlId,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        // PW16: the active (i) button sits in the label; the name stays the label's text
        ...(active ? { 'aria-labelledby': labelTextId } : {}),
        ...(invalid ? { 'aria-invalid': true } : {}),
        ...(readOnly && kind === 'value' ? { readOnly: true } : {}),
      })
    : children

  const hosted = (support: ReactElement): ReactNode =>
    supportHost === undefined || supportHost === null ? support : createPortal(support, supportHost)
  const hasOthers = primary !== undefined || dismissedCount > 0 || rest.length > 0 || lockDisabled
  const hasSupport = shown !== undefined || hasOthers

  return (
    <>
      {active ? host.slot : null}
      <div
        data-kind={kind}
        data-layout={layout}
        data-readonly={readOnly || undefined}
        data-invalid={invalid || undefined}
        data-pending={pending !== undefined || undefined}
        // F1 on the field opens its help article (DF229, inspector-layout.md rule 10)
        data-help-article={tip?.article}
        ref={fieldRef}
        className={[styles['field'], className].filter(Boolean).join(' ')}
        {...focusHandlers}
      >
        <label
          htmlFor={controlId}
          className={styles['label']}
          {...(onLabelPress
            ? {
                onClick: (e: React.MouseEvent<HTMLLabelElement>) => {
                  e.preventDefault()
                  onLabelPress()
                },
              }
            : {})}
        >
          {illustration ? <span className={styles['illustration']}>{illustration}</span> : null}
          {/* PW11: one line; a label longer than its column clips with "…" (useFieldLabelWidth
            widens the column where the pane has the room) */}
          {typeof label === 'string' ? (
            <span className={styles['labelText']} data-label-text="" id={labelTextId}>
              <TruncatedText revealOnFocus={info === undefined}>{label}</TruncatedText>
            </span>
          ) : (
            <span className={styles['labelText']} data-label-text="" id={labelTextId}>
              {label}
            </span>
          )}
          {code === undefined ? null : <GrblCode n={code} spoken={!tipNames(info, code)} />}
          {active ? (
            <InfoSlot value={host.el}>
              <ActiveInfo
                id={infoId}
                label={infoMessages.about(typeof label === 'string' ? label : '')}
                infoId={viewsId}
                views={views}
                side="top"
                align="start"
                testId="field-info"
                className={styles['activeInfo']}
              >
                {info}
              </ActiveInfo>
            </InfoSlot>
          ) : tip !== undefined && layout !== 'full' ? (
            <Tooltip
              content={
                infoFocus && labelClipped && typeof label === 'string' ? (
                  <>
                    <span className={styles['tipLabel']} data-testid="field-tip-label">
                      {label}
                    </span>
                    {tip.content}
                  </>
                ) : (
                  tip.content
                )
              }
              side="top"
              align="start"
              open={infoHover || infoFocus}
              onOpenChange={setInfoHover}
              hoverable={tip.help}
            >
              <span
                className={styles['info']}
                aria-hidden="true"
                data-testid="field-info"
                // a press on (i) neither focuses the control nor opens anything (DF105 rule 6)
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                }}
              >
                <Icon name="info" />
              </span>
            </Tooltip>
          ) : null}
        </label>
        {tip !== undefined && !active && infoIdProp === undefined ? (
          <span id={infoId} hidden>
            {tip.text}
          </span>
        ) : null}
        {tag !== undefined ? (
          <span id={tagId} hidden>
            {tag.title}
          </span>
        ) : null}
        {lock ? (
          <Tooltip content={lock.disabledReason ?? lockName}>
            <button
              type="button"
              className={styles['lock']}
              aria-label={lockName}
              aria-pressed={lock.locked}
              {...(lockDisabled ? { 'aria-disabled': true, 'aria-describedby': lockReasonId } : {})}
              onClick={() => {
                if (!lockDisabled) lock.onLockedChange(!lock.locked)
              }}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
                <path
                  d={lock.locked ? 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2' : 'M5.5 7V5a2.5 2.5 0 0 1 4.9-.7'}
                />
              </svg>
            </button>
          </Tooltip>
        ) : null}
        <div className={styles['control']} {...(pending !== undefined ? { title: pending } : {})}>
          {/* PW11: the provenance tag inside the input box (FieldInput), not on the title row */}
          <FieldTagContext.Provider value={tag}>{control}</FieldTagContext.Provider>
        </div>
        {hasSupport && supportHost !== null
          ? hosted(
              <div
                ref={supportRef}
                className={styles['support']}
                data-tier={tier}
                data-hosted={supportHost !== undefined || undefined}
              >
                {shown !== undefined ? (
                  <div ref={echoRef} id={echoId} className={styles['item']} data-severity="echo">
                    <span />
                    <span>{shown}</span>
                    <span />
                  </div>
                ) : null}
                {primary ? (
                  <div className={styles['item']} data-severity={primary.severity}>
                    {primary.icon ?? ICON[primary.severity]}
                    <MessageText id={statusId} message={primary} />
                    <span className={styles['actions']}>
                      {primary.fix ? (
                        // a warning's fix is the suggested action (primary); an error's fix is a plain
                        // correction of the typed text, as on the design system page
                        primary.severity === 'error' || primary.fix.plain === true ? (
                          <Button size="sm" onClick={primary.fix.onApply}>
                            {primary.fix.label}
                          </Button>
                        ) : (
                          <FixButton fix={primary.fix} />
                        )
                      ) : null}
                      {primary.fix && primary.alternative && primary.severity !== 'error' ? (
                        <Button
                          size="sm"
                          {...(primary.alternative.icon ? { icon: primary.alternative.icon } : {})}
                          onClick={primary.alternative.onApply}
                        >
                          {primary.alternative.label}
                        </Button>
                      ) : null}
                      {primary.severity === 'soft' ? (
                        <Tooltip content="Dismiss">
                          <button
                            ref={dismissRef}
                            type="button"
                            className={styles['quick']}
                            aria-label="Dismiss warning"
                            onClick={() => {
                              focusNext.current = 'show'
                              setDismissed((d) => new Set(d).add(primary.id))
                            }}
                          >
                            <Icon name="close" />
                          </button>
                        </Tooltip>
                      ) : null}
                    </span>
                  </div>
                ) : null}
                {second ? (
                  <div className={styles['item']} data-severity={second.severity}>
                    {second.icon ?? ICON[second.severity]}
                    <MessageText id={secondId} message={second} />
                    <span />
                  </div>
                ) : null}
                {lock?.disabledReason !== undefined ? (
                  <div className={styles['item']} data-severity="note">
                    <Icon name="lock" />
                    <span id={lockReasonId}>{lock.disabledReason}</span>
                    <span />
                  </div>
                ) : null}
                {dismissedCount > 0 ? (
                  <button
                    ref={showRef}
                    type="button"
                    className={styles['more']}
                    onClick={() => {
                      focusNext.current = 'dismiss'
                      setDismissed(new Set())
                    }}
                  >
                    <Icon name="warning" />
                    {dismissedCount} dismissed · Show
                  </button>
                ) : null}
                {rest.length > 0 ? (
                  <>
                    <button
                      type="button"
                      className={styles['more']}
                      aria-expanded={expanded}
                      aria-controls={moreId}
                      onClick={() => setExpanded((e) => !e)}
                    >
                      {expanded ? 'Fewer' : `${rest.length} more`}
                      <Icon name="chevron-down" className={styles['chevron']} />
                    </button>
                    <div id={moreId} className={styles['extra']} hidden={!expanded}>
                      {rest.map((m) => (
                        <div key={m.id} className={styles['item']} data-severity={m.severity}>
                          {m.icon ?? ICON[m.severity]}
                          <MessageText message={m} />
                          <span />
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>,
            )
          : null}
      </div>
    </>
  )
}

/** A warning's or note's fix: the suggested action (primary, a check); DF897: its short label. */
function FixButton({ fix }: { fix: NonNullable<FieldMessage['fix']> }): React.JSX.Element {
  const button = (
    <Button
      size="sm"
      variant="primary"
      icon={fix.icon ?? <Icon name="check" />}
      onClick={fix.onApply}
      {...(fix.short === undefined ? {} : { 'aria-label': fix.label })}
    >
      {fix.short ?? fix.label}
    </Button>
  )
  return fix.short === undefined ? button : <Tooltip content={fix.label}>{button}</Tooltip>
}

/**
 * A support-area message: its text, or (DF228 RL10) its title with the text behind a plain (i);
 * the element under `id` (the control's description) holds title and text both.
 */
function MessageText({ id, message }: { id?: string; message: FieldMessage }): React.JSX.Element {
  if (message.title === undefined)
    return <span {...(id === undefined ? {} : { id })}>{message.text}</span>
  return (
    <span className={styles['titled']}>
      <span {...(id === undefined ? {} : { id })}>
        {message.title}
        <span className={styles['srOnly']}> · {message.text}</span>
      </span>
      <Info label={infoMessages.about(message.title)} align="start" testId="field-message-info">
        {message.text}
      </Info>
    </span>
  )
}

/** Motion token in ms from the root style; 0 when reduced motion zeroes it or it is unset. */
function motionMs(name: string): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const n = Number.parseFloat(v)
  return Number.isFinite(n) ? (v.endsWith('ms') ? n : n * 1000) : 0
}

/**
 * Collapse `el` to zero height (and the field's row gap above it) with --motion-base and
 * --ease-standard. No animations when motion is reduced or the platform has no Web Animations.
 */
function collapse(el: HTMLElement | null, field: HTMLElement | null): Animation[] {
  if (!el || typeof el.animate !== 'function') return []
  const duration = motionMs('--motion-base')
  if (duration <= 0) return []
  const easing =
    getComputedStyle(document.documentElement).getPropertyValue('--ease-standard').trim() ||
    'ease-out'
  const style = getComputedStyle(el)
  const timing: KeyframeAnimationOptions = { duration, easing, fill: 'forwards' }
  const from: Keyframe = {
    height: `${el.getBoundingClientRect().height}px`,
    minHeight: '0px',
    paddingTop: style.paddingTop,
    paddingBottom: style.paddingBottom,
    opacity: 1,
    overflow: 'hidden',
  }
  const to: Keyframe = {
    height: '0px',
    minHeight: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
    opacity: 0,
    overflow: 'hidden',
  }
  const animations = [el.animate([from, to], timing)]
  if (field) {
    const gap = getComputedStyle(field).rowGap
    animations.push(field.animate([{ rowGap: gap }, { rowGap: '0px' }], timing))
  }
  return animations
}
