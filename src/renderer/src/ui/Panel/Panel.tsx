// Panel, PanelGroup, PanelResizeHandle, PanelHeader: resizable, collapsible shell regions on
// react-resizable-panels (decision 13). Panels are flat and bordered (no shadow); a hairline
// separator with a wider hit area turns amber while dragged. Only ui/ imports the library.
// Doc: docs/conventions/ui.md#app-shell, #inventory-v01
import {
  Group,
  Panel as RrpPanel,
  Separator,
  usePanelRef,
  type Layout,
  type PanelImperativeHandle,
} from 'react-resizable-panels'
import { useEffect, useRef, type ReactNode, type Ref } from 'react'
import { Icon } from '../icons/Icon'
import styles from './Panel.module.css'

export { usePanelRef }
/** Imperative API of a panel: `collapse()`, `expand()`, `isCollapsed()`, `resize(size)`. */
export type PanelHandle = PanelImperativeHandle
/** Panel id → size in px (0: closed). */
export type PanelGroupSizes = Readonly<Record<string, number>>

export interface PanelGroupProps {
  /** Unique id. */
  id: string
  children: ReactNode
  orientation?: 'horizontal' | 'vertical'
  /** After a resize ends (pointer released, key pressed, collapse/expand, the window's own). */
  onSizesChanged?: (sizes: PanelGroupSizes, byUser: boolean) => void
  className?: string | undefined
}

export function PanelGroup({
  id,
  children,
  orientation = 'horizontal',
  onSizesChanged,
  className,
}: PanelGroupProps): React.JSX.Element {
  const element = useRef<HTMLDivElement | null>(null)
  return (
    <Group
      id={id}
      elementRef={element}
      orientation={orientation}
      {...(onSizesChanged
        ? {
            onLayoutChanged: (layout: Layout, meta: { isUserInteraction: boolean }) => {
              const shared = sharedSize(element.current, orientation)
              if (shared === 0) return // hidden: nothing is laid out
              onSizesChanged(
                Object.fromEntries(
                  Object.entries(layout).map(([panel, share]) => [panel, (share / 100) * shared]),
                ),
                meta.isUserInteraction,
              )
            },
          }
        : {})}
      className={[styles['group'], className].filter(Boolean).join(' ')}
    >
      {children}
    </Group>
  )
}

/** The px the group's panels share: its own without the handles. */
function sharedSize(group: HTMLElement | null, orientation: 'horizontal' | 'vertical'): number {
  let size = 0
  for (const el of group?.children ?? [])
    if (el.hasAttribute('data-panel')) {
      const box = el.getBoundingClientRect()
      size += orientation === 'horizontal' ? box.width : box.height
    }
  return size
}

/** Sizes: number = px, string = % ("20") or with a unit ("16rem"). */
type Size = number | string

export interface PanelProps {
  id: string
  children: ReactNode
  defaultSize?: Size
  minSize?: Size
  maxSize?: Size
  /** Collapses when dragged below `minSize` (and by `collapse()`). */
  collapsible?: boolean
  panelRef?: Ref<PanelHandle | null>
  /** Called when the panel collapses or expands (drag, keyboard or the imperative API). */
  onCollapsedChange?: (collapsed: boolean) => void
  /** Keep the size in px when the window resizes (side panels); default: keep the %. */
  fixedOnResize?: boolean
  className?: string | undefined
}

export function Panel({
  id,
  children,
  defaultSize,
  minSize,
  maxSize,
  collapsible = false,
  panelRef,
  onCollapsedChange,
  fixedOnResize = false,
  className,
}: PanelProps): React.JSX.Element {
  const collapsed = useRef<boolean | undefined>(undefined)
  return (
    <RrpPanel
      id={id}
      {...(defaultSize !== undefined ? { defaultSize } : {})}
      {...(minSize !== undefined ? { minSize } : {})}
      {...(maxSize !== undefined ? { maxSize } : {})}
      collapsible={collapsible}
      {...(panelRef ? { panelRef } : {})}
      groupResizeBehavior={fixedOnResize ? 'preserve-pixel-size' : 'preserve-relative-size'}
      onResize={(size) => {
        const now = size.asPercentage === 0
        if (collapsed.current !== now) {
          collapsed.current = now
          onCollapsedChange?.(now)
        }
      }}
      className={[styles['panel'], className].filter(Boolean).join(' ')}
    >
      {children}
    </RrpPanel>
  )
}

export interface PanelResizeHandleProps {
  /** Accessible name ("Resize navigator"). */
  label: string
  /** Double-click: back to the size the app gives the panel (its `defaultSize` is the user's). */
  onReset?: (() => void) | undefined
  className?: string | undefined
}

/** The width across a handle in which the library takes a mouse drag (its default). */
const GRAB_PX = 10

/** Keyboard: focus it, then arrow keys resize; Enter collapses/expands a collapsible neighbour. */
export function PanelResizeHandle({
  label,
  onReset,
  className,
}: PanelResizeHandleProps): React.JSX.Element {
  const element = useRef<HTMLDivElement | null>(null)
  const latest = useRef(onReset)
  useEffect(() => {
    latest.current = onReset
  })
  const resets = onReset !== undefined
  // heard on the document: the hairline is 1 px or less, and where a drag takes it (`GRAB_PX`) lie
  // the panels beside it
  useEffect(() => {
    const doc = element.current?.ownerDocument
    if (!resets || doc === undefined) return
    const onDoubleClick = (e: MouseEvent) => {
      const el = element.current
      if (el === null || !(e.target instanceof Node) || !el.parentElement?.contains(e.target))
        return
      const { left, right, top, bottom } = el.getBoundingClientRect()
      // a handle between panels side by side is a vertical line
      const off =
        el.getAttribute('aria-orientation') === 'horizontal'
          ? e.clientY - (top + bottom) / 2
          : e.clientX - (left + right) / 2
      if (e.target === el || Math.abs(off) <= GRAB_PX / 2) latest.current?.()
    }
    doc.addEventListener('dblclick', onDoubleClick)
    return () => doc.removeEventListener('dblclick', onDoubleClick)
  }, [resets])
  return (
    <Separator
      aria-label={label}
      elementRef={element}
      disableDoubleClick={resets}
      className={[styles['handle'], className].filter(Boolean).join(' ')}
    />
  )
}

export interface PanelHeaderProps {
  /** Panel title, shown as an eyebrow ("Operations"). */
  title: string
  /** Muted count or note after the title ("5"); never the item's id (use `itemId`). */
  meta?: ReactNode
  /**
   * The shown item's id (`chamfer1`): not shown, but the heading's tooltip ("Id: chamfer1") and
   * `data-item-id`, for agents and assistive tech (ui.md#panels-and-inspectors, D45).
   */
  itemId?: string | undefined
  /** Icon buttons at the end. */
  actions?: ReactNode
  /** Heading level within the page outline. */
  headingLevel?: 2 | 3
  /**
   * The list under the header folds (DF1189): the title is a disclosure button with a chevron, as
   * an accordion's (InspectorGroup); `controls` is the list's id. The caller keeps `open`.
   */
  fold?: { open: boolean; controls: string; onOpenChange(open: boolean): void } | undefined
}

export function PanelHeader({
  title,
  meta,
  itemId,
  actions,
  headingLevel = 2,
  fold,
}: PanelHeaderProps): React.JSX.Element {
  const Heading = `h${headingLevel}` as const
  return (
    <div className={styles['header']}>
      <Heading
        className={styles['title']}
        {...(itemId !== undefined ? { title: `Id: ${itemId}`, 'data-item-id': itemId } : {})}
      >
        {fold === undefined ? (
          title
        ) : (
          <button
            type="button"
            className={styles['fold']}
            aria-expanded={fold.open}
            aria-controls={fold.controls}
            onClick={() => fold.onOpenChange(!fold.open)}
          >
            <span className={styles['chevron']} data-open={fold.open || undefined}>
              <Icon name="chevron-down" size="sm" />
            </span>
            {title}
          </button>
        )}
      </Heading>
      {meta !== undefined ? <span className={styles['meta']}>{meta}</span> : null}
      {actions ? <span className={styles['actions']}>{actions}</span> : null}
    </div>
  )
}
