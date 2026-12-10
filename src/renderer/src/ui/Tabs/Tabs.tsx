// Tabs: sections of one panel (inspector sections where needed). Text tabs with an amber underline
// that slides to the selected tab; the mode switcher is its own component (decision 23).
// Radix Tabs (tablist, roving arrow keys, tabpanels). In an inspector (DF110): every panel stays
// mounted, the inactive ones hidden (field state and in-flight edits survive), a tab with a
// problem shows a severity dot, the selected tab is remembered per inspector kind (`rememberKey`),
// the strip can stick to the top of a scrolling body, and a revealed field selects its tab.
// DF215: a tab may show a live state (`active`, an accent dot), as the Run navigator's Spindle tab.
// Hardening DF172 (Run navigator overflow): tabs that do not fit the strip's width move into a
// "More tabs" menu (…) at its end, the selected tab always stays in the strip; the strip never
// scrolls or clips a label.
// Hardening DF228 RL1 (the dock under the 3D view): `variant="dock"` fills its box (the strip
// 2 rem, the panel below), `stripEnd` puts the dock's own controls at the strip's end, `collapsed`
// hides every panel (still mounted) and `onTabClick` reports a click on any tab, the selected one
// too (a collapsed dock expands on it). RL6 (panes side by side): `tabMenu` gives each tab a
// context menu (right-click, Shift+F10, the Menu key: the keyboard path of a pane move),
// `stripMenu` the strip's own, and a tab may be marked `folded` (its pane folded into this one).
// RL7: each tab carries its value (`data-value`), so the dock can drag it between panes.
// Docs: docs/modes/run-layout.md#39-accessibility, docs/conventions/ui.md#inventory-v01, docs/conventions/inspector-layout.md#tabs
import { Tabs as RadixTabs } from 'radix-ui'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { inspectorMessages } from '../../messages/inspector'
import { IconButton } from '../IconButton/IconButton'
import { Icon } from '../icons/Icon'
import { REVEAL_EVENT, useInspectorMemory, useRememberedTab } from '../InspectorGroup/memory'
import { ContextMenu, isContextMenuKey, Menu, openContextMenu, type MenuEntry } from '../Menu/Menu'
import { useSlidingIndicator } from '../useSlidingIndicator'
import styles from './Tabs.module.css'

export interface TabItem<V extends string> {
  value: V
  label: string
  content: ReactNode
  disabled?: boolean
  /** A problem in this tab's fields: a dot after the label (and its text for screen readers). */
  severity?: 'error' | 'warning' | undefined
  /**
   * A live state behind this tab (DF215: "on" while the spindle turns): an accent dot after the
   * label and this text for screen readers. Not a problem: a severity dot wins.
   */
  active?: string | undefined
  /** DF228 RL6: shown here because its own pane folded into this one (a small fold glyph). */
  folded?: boolean | undefined
}

/** DF228 RL6: a context menu (its accessible name and entries). */
export interface TabsMenu<T> {
  label: string
  items: (target: T) => readonly MenuEntry[]
}

export interface TabsProps<V extends string> {
  /** Accessible name of the tab list ("Pocket sections"). */
  label: string
  items: readonly TabItem<V>[]
  /** Controlled selection; otherwise `defaultValue` (default: the first item). */
  value?: V
  defaultValue?: V
  onValueChange?: (value: V) => void
  /**
   * Remember the selected tab under this key (`plan.op`) in the app settings, across selections
   * and launches (uncontrolled use only).
   */
  rememberKey?: string | undefined
  /** The tab strip sticks to the top of the scrolling container (long inspectors). */
  sticky?: boolean
  /** Layout only; appended to the wrapper's class. */
  className?: string | undefined
  /** DF228 RL1: `dock` fills its box: a 2 rem strip and the panel below it. */
  variant?: 'default' | 'dock'
  /** DF228 RL1: controls at the strip's end, after the tabs (the dock's summary and buttons). */
  stripEnd?: ReactNode
  /** DF228 RL1: every panel hidden (they stay mounted); the tabs stay. */
  collapsed?: boolean
  /** DF228 RL1: a click (or Enter, Space) on a tab, the selected one included. */
  onTabClick?: (value: V) => void
  /** DF228 RL6: each tab's context menu (right-click, Shift+F10, the Menu key). */
  tabMenu?: TabsMenu<V> | undefined
  /** DF228 RL6: the strip's own context menu (right-click on its empty space). */
  stripMenu?: TabsMenu<void> | undefined
}

/** The "More tabs" button's width (rem: `--control-md`, IconButton's size). */
const MORE_REM = 1.75

/**
 * Which tabs (indices) go into the overflow menu: none when all `widths` fit `available`; else,
 * in order, those that do not fit beside the menu button, the `selected` one always kept.
 */
export function overflowTabs(
  widths: readonly number[],
  available: number,
  selected: number,
  more: number = MORE_REM * 16,
): number[] {
  const total = widths.reduce((a, w) => a + w, 0)
  if (total <= available + 0.5) return []
  let room = available - more - (widths[selected] ?? 0)
  const out: number[] = []
  widths.forEach((w, i) => {
    if (i === selected) return
    if (out.length === 0 && w <= room + 0.5) room -= w
    else out.push(i)
  })
  return out
}

/** A flex row's width at its children's own widths and gaps (whatever room it was given). */
function naturalWidth(row: HTMLElement): number {
  const kids = [...row.children].filter((k): k is HTMLElement => k instanceof HTMLElement)
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0
  return kids.reduce((a, k) => a + k.offsetWidth, 0) + gap * Math.max(0, kids.length - 1)
}

export function Tabs<V extends string>({
  label,
  items,
  value,
  defaultValue,
  onValueChange,
  rememberKey,
  sticky = false,
  className,
  variant = 'default',
  stripEnd,
  collapsed = false,
  onTabClick,
  tabMenu,
  stripMenu,
}: TabsProps<V>): React.JSX.Element {
  const memory = useInspectorMemory()
  const remembered = useRememberedTab(rememberKey)
  const [inner, setInner] = useState<V | undefined>(defaultValue ?? items[0]?.value)
  const rememberedItem = items.find((i) => i.value === remembered && i.disabled !== true)?.value
  const chosen = value ?? (rememberKey !== undefined ? (rememberedItem ?? inner) : inner)
  // a tab that left the strip (DF227 SM4: Simulation after the simulation ends): the first one
  const current =
    value !== undefined || chosen === undefined || items.some((i) => i.value === chosen)
      ? chosen
      : items[0]?.value
  const list = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  // the tabs that do not fit (their values), measured from every trigger's natural width (an
  // overflowed trigger stays rendered, out of flow and invisible, so it can be measured)
  const [overflow, setOverflow] = useState<readonly string[]>([])
  const labelsKey = items.map((i) => `${i.value}:${i.label}:${i.severity ?? ''}:${i.active ?? ''}`)
  const labels = labelsKey.join('|')
  useLayoutEffect(() => {
    const el = list.current
    const strip = el?.parentElement
    if (!el || !strip) return
    const measure = () => {
      const tabs = [...el.querySelectorAll<HTMLElement>('[role="tab"]')]
      const widths = tabs.map((t) => t.offsetWidth)
      const sel = Math.max(
        0,
        tabs.findIndex((t) => t.dataset['state'] === 'active'),
      )
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      // the strip's end keeps its controls; a part marked `data-strip-fill` gives way to the tabs.
      // Its controls' own widths, not the end's: the end shrinks to nothing when the tabs fill the
      // strip, and its controls then lay over "More tabs" (wider fonts, Linux, DF441)
      const endEl = end.current
      const endPx =
        endEl === null
          ? 0
          : naturalWidth(endEl) -
            [...endEl.querySelectorAll<HTMLElement>('[data-strip-fill]')].reduce(
              (a, f) => a + f.offsetWidth,
              0,
            ) +
            gap
      const out = overflowTabs(
        widths.map((w) => w + gap),
        strip.clientWidth - endPx + gap,
        sel,
        MORE_REM * rem,
      ).map((i) => items[i]?.value ?? '')
      setOverflow((now) => (now.join('|') === out.join('|') ? now : out))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(strip)
    return () => ro.disconnect()
    // the labels by value (a new items array each render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labels, current])
  const indicator = useSlidingIndicator(list, '[data-state="active"]', `${current}|${overflow}`)
  const hidden = items.filter((i) => overflow.includes(i.value))
  const hiddenDot = hidden.find((i) => i.severity !== undefined)?.severity
  const hiddenActive = hidden.some((i) => i.active !== undefined)
  const select = (v: string) => {
    const item = items.find((i) => i.value === v)
    if (!item) return
    setInner(item.value)
    if (rememberKey !== undefined && value === undefined) memory.setTab(rememberKey, item.value)
    onValueChange?.(item.value)
  }
  const selectRef = useRef(select)
  useEffect(() => {
    selectRef.current = select
  })
  // a field revealed in a hidden panel selects its tab first (a message's target, a pick)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = root.current
    if (el === null) return
    const reveal = (e: Event) => {
      const panel = (e.target as Element | null)?.closest<HTMLElement>('[role="tabpanel"]')
      const v = panel?.dataset['value']
      if (panel?.parentElement !== el || v === undefined || !panel.hidden) return
      flushSync(() => selectRef.current(v))
    }
    el.addEventListener(REVEAL_EVENT, reveal)
    return () => el.removeEventListener(REVEAL_EVENT, reveal)
  }, [])
  const withStripMenu = (strip: React.JSX.Element): React.JSX.Element =>
    stripMenu === undefined ? (
      strip
    ) : (
      <ContextMenu items={stripMenu.items()} label={stripMenu.label}>
        {strip}
      </ContextMenu>
    )
  return (
    <RadixTabs.Root
      ref={root}
      {...(current !== undefined ? { value: current } : {})}
      onValueChange={select}
      className={[styles['root'], className].filter(Boolean).join(' ')}
      data-variant={variant === 'default' ? undefined : variant}
    >
      {withStripMenu(
        <div className={styles['strip']} data-sticky={sticky || undefined} data-tab-strip="">
          <RadixTabs.List ref={list} aria-label={label} className={styles['list']}>
            {items.map((i) => {
              const trigger = (
                <RadixTabs.Trigger
                  key={i.value}
                  value={i.value}
                  // in the overflow menu: out of the roving focus and the accessibility tree
                  disabled={(i.disabled ?? false) || overflow.includes(i.value)}
                  data-overflow={overflow.includes(i.value) || undefined}
                  data-folded={i.folded === true || undefined}
                  data-value={i.value}
                  className={styles['tab']}
                  {...(onTabClick === undefined ? {} : { onClick: () => onTabClick(i.value) })}
                  {...(tabMenu === undefined
                    ? {}
                    : {
                        onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
                          if (!isContextMenuKey(e)) return
                          e.preventDefault()
                          openContextMenu(e.currentTarget)
                        },
                      })}
                >
                  {i.folded === true ? (
                    <span className={styles['fold']} aria-hidden="true" />
                  ) : null}
                  {i.label}
                  {i.severity !== undefined ? (
                    <>
                      <span
                        className={styles['dot']}
                        data-severity={i.severity}
                        aria-hidden="true"
                      />
                      <span className={styles['srOnly']}>
                        {`, ${inspectorMessages.severity[i.severity]}`}
                      </span>
                    </>
                  ) : i.active !== undefined ? (
                    <>
                      <span className={styles['dot']} data-active="" aria-hidden="true" />
                      <span className={styles['srOnly']}>{`, ${i.active}`}</span>
                    </>
                  ) : null}
                </RadixTabs.Trigger>
              )
              return tabMenu === undefined ? (
                trigger
              ) : (
                // a box-less host takes the right-click: the menu's own `data-state` would replace
                // the tab's on the trigger itself
                <ContextMenu key={i.value} items={tabMenu.items(i.value)} label={tabMenu.label}>
                  <span className={styles['menuHost']}>{trigger}</span>
                </ContextMenu>
              )
            })}
            <span className={styles['indicator']} style={indicator} aria-hidden="true" />
          </RadixTabs.List>
          {hidden.length === 0 ? null : (
            <Menu
              label={inspectorMessages.moreTabs}
              align="end"
              items={hidden.map((i) => ({
                label: [
                  i.label,
                  i.severity !== undefined
                    ? inspectorMessages.severity[i.severity]
                    : i.active !== undefined
                      ? i.active
                      : '',
                ]
                  .filter(Boolean)
                  .join(', '),
                disabled: i.disabled ?? false,
                onSelect: () => select(i.value),
              }))}
            >
              <IconButton
                label={inspectorMessages.moreTabs}
                className={styles['more']}
                icon={
                  <>
                    <Icon name="more" />
                    {hiddenDot !== undefined ? (
                      <span className={styles['moreDot']} data-severity={hiddenDot} />
                    ) : hiddenActive ? (
                      <span className={styles['moreDot']} data-active="" />
                    ) : null}
                  </>
                }
              />
            </Menu>
          )}
          {stripEnd === undefined ? null : (
            <div ref={end} className={styles['end']}>
              {stripEnd}
            </div>
          )}
        </div>,
      )}
      {items.map((i) => (
        <RadixTabs.Content
          key={i.value}
          value={i.value}
          forceMount
          hidden={collapsed || i.value !== current}
          data-value={i.value}
          className={styles['panel']}
        >
          {i.content}
        </RadixTabs.Content>
      ))}
    </RadixTabs.Root>
  )
}
