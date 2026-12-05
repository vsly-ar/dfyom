// The dock under the 3D view (hardening DF228 RL1): a tabbed region generic over a mode's tab
// registry (only Run registers tabs: `RunDock`). Collapsed to its 2 rem tab strip, expanded at a
// height (15 rem default, 8 rem to 70 % of the viewport region) or maximised over the viewport
// region below the simulation banner (the 3D view hidden and paused). The top edge is a WAI-ARIA
// window splitter (drag, arrows, Shift+arrows, Home/End, Enter collapses or restores; a double-click
// resets the height); a double-click on the strip's empty space toggles maximise. View › Dock
// (`Ctrl/Cmd+J`) and View › Maximise dock (`Ctrl/Cmd+Shift+J`) arrive as the ui store's
// `dockRequest`; Escape is never bound here (feed hold while a job streams). The dock sets
// `--viewport-inset-bottom` on the viewport so the canvas ends above it: after the dock has slid
// up, before it slides down, so the WebGL buffer resizes once per change. A hidden tab may show a
// summary at the strip's end (gCode: its place in the run). Tabs change only by the user's action
// or a user-initiated reveal (`reveal`). The layout (state, height, panes) is the window's own once
// shown and is written to the app settings per mode and window size class (`dockLayouts`,
// `dock-layout.ts`), where new windows start from it; another window's change never moves this
// window's dock (a dock that changes by itself during a run would break DF34).
// RL2: each tab's content renders once, through a portal, into a host element of its own that the
// dock places in the panel showing the tab (a pane move, RL6's fold or a tab shown again moves the
// DOM node, not the React tree, so a confirmation, a form or a scroll keep their state); a tab may
// be `hidden` for a while (Simulation outside a simulation) and its pane then shows its default
// tab, keeping the remembered selection; `seed` picks a first layout's tab (DF215's `run.tools`).
// Doc: docs/modes/run-layout.md#3-the-dock-under-the-3d-view, docs/conventions/ui.md#app-shell
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { shellMessages } from '../messages/shell'
import { Icon, IconButton, motionMs, Tabs } from '../ui'
import {
  clampHeight,
  DOCK_BIG_STEP_REM,
  DOCK_DEFAULT_REM,
  DOCK_MIN_REM,
  DOCK_STEP_REM,
  DOCK_STRIP_REM,
  dockKey,
  dockMaxRem,
  isTabVisible,
  layoutSetting,
  normalizeLayout,
  revealTab,
  selectTab,
  shownLayout,
  sizeClassOf,
  toggleCollapsed,
  toggleMaximised,
  DOCK_WIDE_PX,
  DOCK_XWIDE_PX,
  type DockLayout,
  type DockSizeClass,
  type DockState,
  type DockTabSpec,
} from './dock-layout'
import { useMediaQuery } from './hooks'
import { useShell, useUi } from './ShellContext'
import { REGION_ATTR, shortcutLabel } from './shortcuts'
import styles from './ViewportDock.module.css'

const m = shellMessages.dock

/** A tab of the dock, as a mode registers it. */
export interface DockTab extends DockTabSpec {
  readonly label: string
  /** A live state behind the tab (DF215: the spindle on): an accent dot and this text. */
  readonly active?: string | undefined
  readonly content: ReactNode
  /**
   * Shown at the strip's end while the tab is not visible (gCode: "Line 27 / 537 · Cutting
   * pocket1"); `onReveal` shows the tab.
   */
  readonly summary?: ComponentType<{ onReveal(): void }>
  /**
   * RL2: not shown for now (Simulation outside a simulation): left out of the strip, its content
   * not rendered; its place and a remembered selection are kept for when it shows again.
   */
  readonly hidden?: boolean | undefined
}

export interface ViewportDockProps {
  /** The mode whose layout this is (`run`): the settings key's first part. */
  readonly mode: string
  readonly tabs: readonly DockTab[]
  /** A user-initiated request to show a tab, once per `seq` (an operation row's click). */
  readonly reveal?: { readonly tab: string; readonly seq: number } | undefined
  /** Px covered by the narrow-window inspector overlay: the dock ends beside it. */
  readonly insetRight?: number
  /** RL2: a first layout's selected tab when it may be a default (DF215's remembered tab). */
  readonly seed?: string | undefined
}

/**
 * RL2: where a tab's content shows. Its host element (made once per tab by the dock) is moved
 * into this slot while the slot is mounted; the content's React tree stays where the dock
 * renders its portal.
 */
function TabSlot({ host }: { host: HTMLElement }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    el.appendChild(host)
    return () => {
      if (host.parentNode === el) el.removeChild(host)
    }
  }, [host])
  return <div ref={ref} className={styles['slot']} />
}

/** The window's size class (`dock-layout.ts`), from its width. */
export function useDockSizeClass(): DockSizeClass {
  const wide = useMediaQuery(`(min-width: ${DOCK_WIDE_PX}px)`)
  const xwide = useMediaQuery(`(min-width: ${DOCK_XWIDE_PX}px)`)
  return sizeClassOf(xwide ? DOCK_XWIDE_PX : wide ? DOCK_WIDE_PX : 0)
}

const remPx = (): number => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16

/** An easing token's value (`--ease-exit`), with a fallback without tokens.css. */
function easing(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v === '' ? 'ease' : v
}

/** A motion token's duration, 0 where the element cannot animate (jsdom) or motion is reduced. */
function duration(el: HTMLElement | null, name: string): number {
  return el === null || typeof el.animate !== 'function' ? 0 : motionMs(name)
}

/**
 * A state change to animate (docs/modes/run-layout.md#310-motion): `slideUp` (expand), `slideDown`
 * (collapse), `edge` (maximise, restore: the top edge moves); `px` the dock's height before it.
 */
interface Motion {
  readonly kind: 'slideUp' | 'slideDown' | 'edge'
  readonly px: number
  readonly ms: number
  readonly seq: number
}

export function ViewportDock({
  mode,
  tabs,
  reveal,
  insetRight = 0,
  seed,
}: ViewportDockProps): React.JSX.Element {
  const { settings, ui } = useShell()
  const cls = useDockSizeClass()
  const key = dockKey(mode, cls)
  const specKey = tabs.map((t) => `${t.id}:${t.minWidthRem}:${t.notDefault === true}`).join('|')
  const specs = useMemo(
    (): DockTabSpec[] =>
      tabs.map((t) => ({
        id: t.id,
        minWidthRem: t.minWidthRem,
        ...(t.notDefault === undefined ? {} : { notDefault: t.notDefault }),
      })),
    // the tabs by their specs (a new array each render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [specKey],
  )
  // the window's own layouts by key: each read once from the app settings, then kept here
  const [own, setOwn] = useState<Readonly<Record<string, DockLayout>>>({})
  const remembered = (): DockLayout =>
    normalizeLayout(settings.getState().settings.dockLayouts[key], specs, cls, seed)
  const kept = own[key]
  if (kept === undefined) setOwn((o) => ({ ...o, [key]: remembered() }))
  const layout = kept ?? remembered()
  // what shows: the layout without the hidden tabs (their selection kept for later)
  const shownKey = tabs
    .filter((t) => t.hidden !== true)
    .map((t) => t.id)
    .join('|')
  const shown = useMemo(() => new Set(shownKey.split('|')), [shownKey])
  const view = shownLayout(layout, specs, shown)

  // RL2: one host element per tab, kept while the dock is mounted (portal mounting); the registry's
  // ids do not change while it is
  const idsKey = tabs.map((t) => t.id).join('|')
  const hosts = useMemo(
    () =>
      new Map(
        idsKey.split('|').map((id) => {
          const el = document.createElement('div')
          el.className = styles['host'] ?? ''
          el.dataset['dockTab'] = id
          return [id, el] as const
        }),
      ),
    [idsKey],
  )
  const hostOf = (id: string): HTMLElement => hosts.get(id)!

  const rootRef = useRef<HTMLElement>(null)
  const dockId = useId()

  // the viewport region's height (below the banner) bounds the expanded dock
  const [regionRem, setRegionRem] = useState(0)
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement
    if (parent === null || parent === undefined) return
    const read = (): void => {
      const top = parseFloat(parent.style.getPropertyValue('--viewport-inset-top')) || 0
      setRegionRem(parent.clientHeight / remPx() - top)
    }
    read()
    const observers: { disconnect(): void }[] = []
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(read)
      ro.observe(parent)
      observers.push(ro)
    }
    // the simulation banner sets its inset on the same element
    const mo = new MutationObserver(read)
    mo.observe(parent, { attributes: true, attributeFilter: ['style'] })
    observers.push(mo)
    return () => observers.forEach((o) => o.disconnect())
  }, [])
  const maxRem = dockMaxRem(regionRem)

  // a splitter drag shows its height at once and keeps it when the pointer is released
  const [drag, setDrag] = useState<number | undefined>(undefined)
  const height = clampHeight(drag ?? layout.height, maxRem)

  // motion: while the dock slides down it still shows as it was (`closing`); while it slides up
  // the canvas keeps the strip's inset (`holdInset`)
  const [closing, setClosing] = useState<DockState | undefined>(undefined)
  const [holdInset, setHoldInset] = useState(false)
  const [motion, setMotion] = useState<Motion | undefined>(undefined)
  const animation = useRef<Animation | undefined>(undefined)
  const visual: DockState = closing ?? layout.state

  /** The layout after `fn`, kept in this window and in the app settings; its change animated. */
  const change = (fn: (l: DockLayout) => DockLayout): DockLayout => {
    const next = fn(layout)
    if (next === layout) return layout
    if (next.state !== layout.state) {
      const el = rootRef.current
      animation.current?.cancel()
      animation.current = undefined
      const px = el?.offsetHeight ?? 0
      const kind =
        next.state === 'collapsed'
          ? 'slideDown'
          : layout.state === 'collapsed' && next.state === 'expanded'
            ? 'slideUp'
            : 'edge'
      const ms = duration(
        el,
        kind === 'slideDown'
          ? '--motion-fast'
          : kind === 'slideUp'
            ? '--motion-base'
            : '--motion-slow',
      )
      setClosing(kind === 'slideDown' && ms > 0 ? visual : undefined)
      setHoldInset(kind === 'slideUp' && ms > 0)
      setMotion(ms > 0 ? { kind, px, ms, seq: (motion?.seq ?? 0) + 1 } : undefined)
    }
    setOwn((o) => ({ ...o, [key]: next }))
    settings.getState().update({ dockLayouts: { [key]: layoutSetting(next) } })
    return next
  }
  useLayoutEffect(() => {
    const el = rootRef.current
    if (motion === undefined || el === null) return
    const to = el.offsetHeight
    const a =
      motion.kind === 'slideDown'
        ? el.animate(
            [
              { transform: 'none' },
              { transform: `translateY(${motion.px - DOCK_STRIP_REM * remPx()}px)` },
            ],
            { duration: motion.ms, easing: easing('--ease-exit') },
          )
        : motion.kind === 'slideUp'
          ? el.animate([{ transform: `translateY(${to - motion.px}px)` }, { transform: 'none' }], {
              duration: motion.ms,
              easing: easing('--ease-emphasized'),
            })
          : el.animate([{ height: `${motion.px}px` }, { height: `${to}px` }], {
              duration: motion.ms,
              easing: easing('--ease-emphasized'),
            })
    animation.current = a
    a.onfinish = () => {
      if (animation.current !== a) return
      animation.current = undefined
      setClosing(undefined)
      setHoldInset(false)
    }
  }, [motion])
  useEffect(() => () => animation.current?.cancel(), [])

  // the canvas ends above the dock (AppShell's `.viewportCanvas` reads the inset); a maximised
  // dock keeps the expanded height's inset (the hidden canvas is not resized) and hides the canvas
  const inset = holdInset || layout.state === 'collapsed' ? DOCK_STRIP_REM : height
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement
    if (parent === null || parent === undefined) return
    parent.style.setProperty('--viewport-inset-bottom', `${inset}rem`)
    return () => {
      parent.style.removeProperty('--viewport-inset-bottom')
    }
  }, [inset])
  // the 3D view under a maximised dock: hidden (CSS) and paused (ShellViewport)
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement
    if (parent === null || parent === undefined) return
    const on = visual === 'maximised'
    if (on) parent.setAttribute('data-dock', 'maximised')
    else parent.removeAttribute('data-dock')
    ui.getState().setViewCovered(on)
    return () => {
      parent.removeAttribute('data-dock')
      ui.getState().setViewCovered(false)
    }
  }, [visual, ui])

  const pane = view.panes[0]
  const selectedTab = (): HTMLElement | null =>
    rootRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ?? null

  // View › Dock and Maximise dock (Ctrl/Cmd+J, Ctrl/Cmd+Shift+J); requests made before the dock
  // showed are not this dock's
  const request = useUi((s) => s.dockRequest)
  const handledRequest = useRef(request?.seq)
  const focusTab = useRef(false)
  const changeRef = useRef(change)
  useLayoutEffect(() => {
    changeRef.current = change
  })
  useEffect(() => {
    if (request === null || request.seq === handledRequest.current) return
    handledRequest.current = request.seq
    const next = changeRef.current(request.action === 'toggle' ? toggleCollapsed : toggleMaximised)
    const panel = document.activeElement?.closest('[role="tabpanel"]')
    const inPanel = panel != null && rootRef.current?.contains(panel) === true
    if (next.state !== 'collapsed' && request.action === 'toggle') focusTab.current = true
    // the panel the focus was in hides: the focus goes to its tab, which stays in the strip
    else if (next.state === 'collapsed' && inPanel) selectedTab()?.focus()
  }, [request])
  useEffect(() => {
    if (!focusTab.current || layout.state === 'collapsed') return
    focusTab.current = false
    selectedTab()?.focus()
  }, [layout.state])

  // a user-initiated reveal (an operation row's click, Start at, a loaded file)
  const revealSeq = reveal?.seq
  const revealTabId = reveal?.tab
  const handledReveal = useRef(revealSeq)
  useEffect(() => {
    if (revealSeq === undefined || revealTabId === undefined) return
    if (revealSeq === handledReveal.current) return
    handledReveal.current = revealSeq
    changeRef.current((l) => revealTab(l, revealTabId))
  }, [revealSeq, revealTabId])

  const setHeight = (h: number): void => {
    const next = clampHeight(h, maxRem)
    change((l) => ({ ...l, state: 'expanded', height: next }))
  }
  const dragFrom = useRef<{ y: number; h: number } | undefined>(undefined)
  const dragTo = useRef<number | undefined>(undefined)
  const frame = useRef<number | undefined>(undefined)
  const endDrag = (): void => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
    if (dragFrom.current === undefined) return
    dragFrom.current = undefined
    const h = dragTo.current
    dragTo.current = undefined
    setDrag(undefined)
    if (h !== undefined) setHeight(h)
  }

  const collapsed = layout.state === 'collapsed'
  const maximised = layout.state === 'maximised'
  const hidden = tabs.filter(
    (t) => t.hidden !== true && t.summary !== undefined && !isTabVisible(view, t.id),
  )
  const strip = (
    <>
      {hidden.map((t) => {
        const Summary = t.summary!
        return (
          <span key={t.id} className={styles['summary']} data-strip-fill="">
            <Summary onReveal={() => change((l) => revealTab(l, t.id))} />
          </span>
        )
      })}
      <IconButton
        label={m.maximise}
        shortcut={shortcutLabel('J', { shift: true })}
        pressed={maximised}
        icon={<Icon name={maximised ? 'restore' : 'maximise'} />}
        onClick={() => change(toggleMaximised)}
      />
      <IconButton
        label={m.toggle}
        shortcut={shortcutLabel('J')}
        aria-expanded={!collapsed}
        aria-controls={dockId}
        icon={<Icon name="chevron-down" className={styles['chevron']} />}
        onClick={() => change(toggleCollapsed)}
      />
    </>
  )

  return (
    <section
      ref={rootRef}
      id={dockId}
      aria-label={m.region}
      className={styles['dock']}
      data-state={visual}
      {...{ [REGION_ATTR]: '' }}
      tabIndex={-1}
      style={{
        right: insetRight,
        ...(visual === 'maximised'
          ? {}
          : { height: `${visual === 'collapsed' ? DOCK_STRIP_REM : height}rem` }),
      }}
      onDoubleClick={(e) => {
        // the strip's empty space (not a tab, a button or a panel) toggles maximise
        const t = e.target as Element
        if (t.closest('[data-tab-strip]') === null) return
        if (t.closest('button, [role="tab"]') !== null) return
        change(toggleMaximised)
      }}
    >
      {maximised ? null : (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={m.resize}
          aria-controls={dockId}
          aria-valuenow={collapsed ? DOCK_STRIP_REM : Math.round(height)}
          aria-valuemin={DOCK_STRIP_REM}
          aria-valuemax={Math.round(maxRem)}
          tabIndex={0}
          className={styles['splitter']}
          data-dragging={drag !== undefined ? '' : undefined}
          onPointerDown={(e) => {
            if (collapsed || e.button !== 0) return
            e.currentTarget.setPointerCapture?.(e.pointerId)
            dragFrom.current = { y: e.clientY, h: height }
          }}
          onPointerMove={(e) => {
            const d = dragFrom.current
            if (d === undefined) return
            const h = clampHeight(d.h + (d.y - e.clientY) / remPx(), maxRem)
            dragTo.current = h
            // one canvas resize per animation frame
            if (frame.current !== undefined) cancelAnimationFrame(frame.current)
            frame.current = requestAnimationFrame(() => {
              frame.current = undefined
              setDrag(h)
            })
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onKeyDown={(e) => {
            const step = e.shiftKey ? DOCK_BIG_STEP_REM : DOCK_STEP_REM
            let to: number | undefined
            if (e.key === 'Enter') {
              e.preventDefault()
              change(toggleCollapsed)
              return
            }
            if (e.key === 'ArrowUp') to = collapsed ? layout.height : height + step
            else if (e.key === 'ArrowDown') to = collapsed ? undefined : height - step
            else if (e.key === 'Home') to = DOCK_MIN_REM
            else if (e.key === 'End') to = maxRem
            if (to === undefined) return
            e.preventDefault()
            setHeight(to)
          }}
          onDoubleClick={() => setHeight(DOCK_DEFAULT_REM)}
        />
      )}
      {pane === undefined ? null : (
        <div className={styles['body']}>
          <Tabs
            variant="dock"
            label={m.tabs}
            value={pane.selected}
            onValueChange={(v) => change((l) => selectTab(l, v))}
            // a tab's click on a collapsed dock expands it on that tab
            onTabClick={(v) =>
              collapsed && change((l) => ({ ...selectTab(l, v), state: 'expanded' }))
            }
            collapsed={visual === 'collapsed'}
            stripEnd={strip}
            items={pane.tabs.map((id) => {
              const t = tabs.find((x) => x.id === id)!
              return {
                value: id,
                label: t.label,
                active: t.active,
                content: <TabSlot host={hostOf(id)} />,
              }
            })}
          />
        </div>
      )}
      {/* RL2: every shown tab's content, once, into its host wherever the host is placed */}
      {tabs
        .filter((t) => t.hidden !== true)
        .map((t) => (
          <Fragment key={t.id}>{createPortal(t.content, hostOf(t.id))}</Fragment>
        ))}
    </section>
  )
}
