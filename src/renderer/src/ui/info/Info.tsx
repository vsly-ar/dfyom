// Info: the plain (i) (docs/conventions/info-tips.md#plain-i). Adopted from cnc-code
// `src/ui/Info.tsx` (`Info`, `PlainInfo`), rewritten on DFYOM's parts: the hover popover is the
// shared `Tooltip` (Radix), the glyph DFYOM's `info` icon. Hovering, focusing or clicking it shows
// its text; it is a Tab stop (`role="button"`, named "About Homing") whose description is the same
// text, and the text sits in a hidden element under `id` so a control it explains (a disabled
// button, a reason chip) can name it in its `aria-describedby`. A field's (i) keeps DF105
// (`InfoTip`, not a Tab stop). With `active` views it is the active (i) (`ActiveInfo.tsx`, RL5).
//
// Escape: the plain (i) binds no key. Radix closes the tooltip on Escape; the run's feed hold
// listens on `document` in the capture phase (MachineToolbar, ui.md decision 11), so it runs first
// and nothing here can swallow it (docs/modes/run-layout.md#implementation-rl4).
import { useId, useState, type ReactNode } from 'react'
import { Icon } from '../icons/Icon'
import { Tooltip } from '../Tooltip/Tooltip'
import { ActiveInfo, type ActiveView } from './ActiveInfo'
import type { TipContent } from './help-tip'
import { tipParts } from './HelpTipView'
import styles from './Info.module.css'

export interface InfoProps {
  /**
   * The text: one to three sentences, an example with real numbers where it helps; or a
   * `HelpTip` (DF229, docs/conventions/info-tips.md#help-tips-df229).
   */
  children: TipContent
  /** The accessible name: "About Homing" (`infoLabel`). */
  label: string
  /**
   * The hidden text's id, for the `aria-describedby` of a control it explains; generated when
   * not given.
   */
  id?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  /** `data-testid` of the icon (tests, e2e). */
  testId?: string
  /** Layout only; appended to the icon's class. */
  className?: string | undefined
  /**
   * Hardening DF228 RL5: the views of an active (i) (docs/conventions/info-tips.md#active-i);
   * with `infoId`, the stable id its remembered pick is kept under (`run.homing`).
   */
  active?: readonly ActiveView[] | undefined
  infoId?: string | undefined
}

export function Info({
  children,
  label,
  id,
  side = 'top',
  align = 'center',
  testId = 'info',
  className,
  active,
  infoId,
}: InfoProps): React.JSX.Element {
  if (active !== undefined && active.length > 0 && infoId !== undefined)
    return (
      <ActiveInfo
        label={label}
        infoId={infoId}
        views={active}
        side={side}
        align={align}
        testId={testId}
        className={className}
        {...(id === undefined ? {} : { id })}
      >
        {children}
      </ActiveInfo>
    )
  return (
    <PlainInfo
      label={label}
      side={side}
      align={align}
      testId={testId}
      className={className}
      {...(id === undefined ? {} : { id })}
    >
      {children}
    </PlainInfo>
  )
}

function PlainInfo({
  children,
  label,
  id,
  side,
  align,
  testId,
  className,
}: Required<Pick<InfoProps, 'children' | 'label' | 'side' | 'align' | 'testId'>> &
  Pick<InfoProps, 'id' | 'className'>): React.JSX.Element {
  const tip = tipParts(children, styles['tip'])
  const own = useId()
  const descId = id ?? own
  const [open, setOpen] = useState(false)
  return (
    <>
      <Tooltip
        content={tip.content}
        side={side}
        align={align}
        open={open}
        onOpenChange={setOpen}
        keepOnPress
        hoverable
      >
        {/* the trigger is a wrapper: Radix's own aria-describedby (the open tooltip, whose text
            it holds twice) lands there, and the (i) keeps its one description */}
        <span className={styles['trigger']}>
          <span
            role="button"
            tabIndex={0}
            aria-label={label}
            aria-describedby={descId}
            className={[styles['info'], className].filter(Boolean).join(' ')}
            data-testid={testId}
            data-info-trigger=""
            // F1 on a help tip's (i) opens its More › article (DF229 HL4)
            data-help-article={tip.article}
            data-open={open || undefined}
            // inside a label or a summary a click would toggle the control or the section
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setOpen(true)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              setOpen(true)
            }}
          >
            <Icon name="info" />
          </span>
        </span>
      </Tooltip>
      <span id={descId} hidden>
        {tip.text}
      </span>
    </>
  )
}

/** A short label (a value, a state word) with its explanation behind a plain (i). */
export function LabelInfo({
  children,
  info,
  label,
  id,
  className,
  testId,
  as = 'p',
}: {
  children: ReactNode
  /** Text, or a `HelpTip` (DF229). */
  info: TipContent
  /** The (i)'s name ("About Workholding"). */
  label: string
  id?: string
  className?: string | undefined
  testId?: string
  /** Hardening DF228 RL10: a `span` inside a row or a line (default `p`). */
  as?: 'p' | 'span'
}): React.JSX.Element {
  const Tag = as
  return (
    <Tag className={[styles['labelInfo'], className].filter(Boolean).join(' ')}>
      <span>{children}</span>
      <Info
        label={label}
        align="start"
        {...(id === undefined ? {} : { id })}
        {...(testId === undefined ? {} : { testId })}
      >
        {info}
      </Info>
    </Tag>
  )
}
