// The window layout (task 3.3b): main toolbar (File: New / Open / Save, DF14; undo/redo and mode tools – design's part setup, D45 – · mode switcher in the
// centre · Apply (P3), machine group, panel toggles and settings), navigator | viewport | inspector in resizable, collapsible
// panels, the Library window and settings), status bar. Below 1280 px the inspector overlays the viewport instead of shrinking it.
// Landmarks: banner, navigation (modes, navigator), main (viewport), complementary (inspector),
// contentinfo (status bar); F6 cycles them. Doc: docs/conventions/ui.md#app-shell
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppMode } from '../../../core/modes'
import { shellMessages as m } from '../messages/shell'
import { snapMessages } from '../messages/snap'
import { ModeDialogs, ModeInspector, ModeNavigator, ModeTools } from '../modes/ModePanels'
import { useShapeEditorLink } from '../modes/design/useShapeEditorLink'
import { MachineToolbar } from '../modes/run'
import {
  Icon,
  ApplyScope,
  ModeSwitcher,
  Panel,
  PanelGroup,
  PanelResizeHandle,
  Toast,
  ToastRegion,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
  UndoRedo,
  useFieldLabelWidth,
  usePanelRef,
} from '../ui'
import { ApplyControl } from './ApplyControl'
import styles from './AppShell.module.css'
import { CloseProjectDialog } from './CloseProjectDialog'
import { useHistorySteps, useMediaQuery, useWindowTitle } from './hooks'
import { SettingsDialog } from './SettingsDialog'
import { isDirty } from '../state/replica'
import { useReplica, useSettings, useShell, useUi } from './ShellContext'
import { runKeyTakes, SHIFT_REDO_KEY } from './app-hotkeys'
import { IS_MAC, REGION_ATTR, shortcutLabel, useShellShortcuts } from './shortcuts'
import { StatusBar } from './StatusBar'
import { ToolbarOverflow } from './ToolbarOverflow'
import { ProjectDialogs } from './project/ProjectDialogs'
import { ShellViewport } from './ShellViewport'
import { ShortcutsDialog } from './ShortcutsDialog'
import { HotkeyNotice } from './HotkeyNotice'
import { JogOverlay } from '../modes/run/JogOverlay'
import { ConnectAgentDialog } from './ConnectAgentDialog'
import { AboutDialog } from './AboutDialog'
import { DamageDialog } from './DamageDialog'
import { useAppCommands } from './useAppCommands'
import { useProjectView } from './useProjectView'
import { useSwitchMode } from '../modes/design-plan-link'
import { sidePanelsOf, useModePanels } from './useModePanels'
import { usePanelSizes } from './usePanelSizes'

/** Below this width the inspector overlays the viewport (ui.md#app-shell). */
export const WIDE_QUERY = '(min-width: 1280px)'
/**
 * The side panels' minimum widths (hardening DF140, measured in the app, ui.md#app-shell): the
 * navigator holds Run's jog pad (172 px) inside its padding; the inspector holds Run's Position
 * table with three-digit coordinates in both columns, "=0" and "→0" (248 px, plus 8 px slack).
 * Design's and Plan's panels lay out narrower than both.
 */
export const SIDE_MIN = { navigator: '12rem', inspector: '16rem' } as const
/**
 * The side panels' default widths (the user's own win, `usePanelSizes`). The inspector's 24 rem leaves its field
 * lists over the Field's 20 rem narrow rule, so they lay out label | value on one row, a CAD
 * property grid (PRQ4, docs/plans/proposal-plan-ui-revamp.md; ui.md#panels-and-inspectors).
 */
export const SIDE_DEFAULT = { navigator: '16rem', inspector: '24rem' } as const

/** F6 target: marked, and focusable itself when it has no control yet. */
const region = { [REGION_ATTR]: '', tabIndex: -1 }

export function AppShell(): React.JSX.Element {
  const { settings, pending, bridge, files, ui } = useShell()
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const dirty = replica.status === 'open' && isDirty(replica)
  const mode = useUi((s) => s.mode)
  const setMode = useUi((s) => s.setMode)
  // QL4: the user's own switch takes the selection along
  const switchMode = useSwitchMode()
  const openSettings = useUi((s) => s.setSettingsOpen)
  // DF1518: in Run Ctrl/Cmd+Shift+Z goes to work Z zero; Redo there is Ctrl+Y (macOS: no key)
  useSettings((s) => s.settings.hotkeys)
  const measuring = useUi((s) => s.measuring)
  const setMeasuring = useUi((s) => s.setMeasuring)
  const coordinates = useUi((s) => s.coordinates)
  const setCoordinates = useUi((s) => s.setCoordinates)
  const history = useHistorySteps(mode)
  const { elsewhere, dismissElsewhere } = history
  // DF356: the toast of a step in another mode goes once that mode is shown
  useEffect(() => {
    if (elsewhere?.mode === mode) dismissElsewhere()
  }, [elsewhere, mode, dismissElsewhere])
  const wide = useMediaQuery(WIDE_QUERY)
  useWindowTitle()
  useShapeEditorLink()
  // DF362: a project file opens in the mode and plan it was left in
  useProjectView()
  useShellShortcuts({
    onMode: switchMode,
    onUndo: () => history.step('undo'),
    onRedo: () => history.step('redo'),
    redoTaken: (e) => runKeyTakes(e, { ui, settings }),
  })

  // DF1525: the user's panel sizes, in px
  const { start, sizeOf, reset, onSizesChanged } = usePanelSizes('shell', SIDE_DEFAULT)
  const startTools = useRef<HTMLDivElement>(null)
  const navigator = usePanelRef()
  const inspector = usePanelRef()
  const [navOpen, setNavOpen] = useState(true)
  const [inspectorOpen, setInspectorOpen] = useState(true)
  // narrow windows: the overlaid inspector starts closed and is opened on demand
  const [overlayOpen, setOverlayOpen] = useState(false)
  // its width: the view cube and its toolbar move left beside it (ui-view-cube.md § Rendering)
  const [overlayWidth, overlayWidthRef] = useWidth()
  // DF893 PR9: the inspector's label column fits its labels (PW11's rule, the Plan dock's until
  // PR8), so the 24 rem property grid clips a label only where the panel has no room for it
  const fitLabels = useFieldLabelWidth()
  const fitOverlayLabels = useFieldLabelWidth()
  const overlayRef = useCallback(
    (el: HTMLElement | null) => {
      fitOverlayLabels(el)
      const done = overlayWidthRef(el)
      return () => {
        done?.()
        fitOverlayLabels(null)
      }
    },
    [fitOverlayLabels, overlayWidthRef],
  )

  const toggle = (ref: typeof navigator, open: boolean) => {
    const side = ref === navigator ? 'navigator' : 'inspector'
    if (open) ref.current?.collapse()
    else ref.current?.resize(sizeOf(side))
    // remembered for this mode (DF30); the narrow window's inspector overlay is not a panel
    const current = sidePanelsOf(settings.getState().settings, mode)
    settings.getState().update({ sidePanels: { [mode]: { ...current, [side]: !open } } })
  }
  // the side panels' content follows the mode with a slide, and each mode opens its panels (DF30)
  const showSide = (side: 'navigator' | 'inspector', open: boolean) => {
    const panel = (side === 'navigator' ? navigator : inspector).current
    const collapsed = panel?.isCollapsed()
    if (!panel || collapsed === undefined) return
    if (open && collapsed) panel.resize(sizeOf(side))
    else if (!open && !collapsed) panel.collapse()
  }
  const { panelMode, phase, onAnimationEnd } = useModePanels(mode, (shown) => {
    const want = sidePanelsOf(settings.getState().settings, shown)
    showSide('navigator', want.navigator)
    if (wide) showSide('inspector', want.inspector)
  })
  // DF1525: the inspector became a panel (the window opened narrow and a tiling window manager
  // widened it, or the user did): the user's sizes, and closed where the mode hides it
  const widened = useRef(wide)
  useEffect(() => {
    if (widened.current === wide) return
    widened.current = wide
    if (!wide) return
    // after the group has taken the new panel in
    const t = setTimeout(() => {
      showSide('inspector', sidePanelsOf(settings.getState().settings, panelMode).inspector)
      for (const [side, ref] of [
        ['navigator', navigator],
        ['inspector', inspector],
      ] as const)
        if (ref.current?.isCollapsed() === false) ref.current.resize(sizeOf(side))
    }, 0)
    return () => clearTimeout(t)
    // only when the width class changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wide])
  // UI1: Run's panels scroll inside themselves (`Run.module.css` `.panel`)
  const ownScroll = panelMode === 'run'
  const sideClass = `${styles['sidePanel']}${ownScroll ? '' : ` ${styles['sideScroll']}`}`
  const slide = (side: 'navigator' | 'inspector') => ({
    'data-side': side,
    ...(phase === null ? {} : { 'data-phase': phase }),
    onAnimationEnd,
  })
  // a panel that lives in the inspector opened (the Reference panel, ui.md § Reference panel):
  // show a collapsed inspector or the narrow window's overlay
  const inspectorRequest = useUi((s) => s.inspectorRequest)
  const [seenRequest, setSeenRequest] = useState(inspectorRequest)
  if (inspectorRequest !== seenRequest) {
    setSeenRequest(inspectorRequest)
    if (!wide) setOverlayOpen(true)
  }
  const expandedFor = useRef(inspectorRequest)
  useEffect(() => {
    if (inspectorRequest === expandedFor.current) return
    expandedFor.current = inspectorRequest
    if (wide && inspector.current?.isCollapsed()) inspector.current.resize(sizeOf('inspector'))
  }, [inspectorRequest, wide, inspector, sizeOf])
  const navigatorRequest = useUi((s) => s.navigatorRequest)
  const navigatorFor = useRef(navigatorRequest)
  useEffect(() => {
    if (navigatorRequest === navigatorFor.current) return
    navigatorFor.current = navigatorRequest
    if (navigator.current?.isCollapsed()) navigator.current.resize(sizeOf('navigator'))
  }, [navigatorRequest, navigator, sizeOf])

  const onMode = (next: AppMode) => switchMode(next)
  // Enter in a field, Cmd/Ctrl+Enter, Edit → Apply changes and the button (apply.md#ui)
  const apply = useCallback(() => void pending.apply(), [pending])
  // native menu items and the file shortcuts (task 3.6)
  useAppCommands({
    onMode: switchMode,
    onUndo: () => history.step('undo'),
    onRedo: () => history.step('redo'),
    onToggleNavigator: () => toggle(navigator, navOpen),
    onToggleInspector: () => (wide ? toggle(inspector, inspectorOpen) : setOverlayOpen((o) => !o)),
    onApply: apply,
  })
  const inspectorShown = wide ? inspectorOpen : overlayOpen
  const inspectorContent = <ModeInspector mode={panelMode} doc={doc} />

  return (
    <ApplyScope onApply={apply}>
      <div className={styles['shell']}>
        <header className={styles['toolbar']} aria-label={m.regions.toolbar} {...region}>
          <div className={styles['toolbarStart']}>
            <div ref={startTools} className={styles['toolbarStartTools']}>
              {/* the File menu's New / Open / Save, same handlers and shortcuts (DF14) */}
              <Toolbar label={m.file.toolbar}>
                <ToolbarButton
                  label={m.file.newProject}
                  line={m.controlTips.newProject}
                  shortcut={shortcutLabel('N')}
                  icon={<Icon name="file-new" />}
                  onClick={() => files.getState().newProject()}
                />
                <ToolbarButton
                  label={m.file.open}
                  line={m.controlTips.open}
                  shortcut={shortcutLabel('O')}
                  icon={<Icon name="open" />}
                  onClick={() => void files.getState().open()}
                />
                <ToolbarButton
                  label={dirty ? m.file.saveDirty : m.file.save}
                  line={m.controlTips.save}
                  shortcut={shortcutLabel('S')}
                  icon={
                    <span className={styles['saveIcon']} data-dirty={dirty || undefined}>
                      <Icon name="save" />
                    </span>
                  }
                  disabled={doc === undefined}
                  onClick={() => void files.getState().save()}
                />
              </Toolbar>
              <Toolbar label="Edit">
                <UndoRedo
                  undo={history.undo}
                  redo={history.redo}
                  onUndo={() => history.step('undo')}
                  onRedo={() => history.step('redo')}
                  undoShortcut={shortcutLabel('Z')}
                  {...(!runKeyTakes(SHIFT_REDO_KEY, { ui, settings })
                    ? { redoShortcut: shortcutLabel('Z', { shift: true }) }
                    : IS_MAC
                      ? {}
                      : { redoShortcut: shortcutLabel('Y') })}
                />
              </Toolbar>
              <ModeTools mode={mode} doc={doc} />
              {/* the viewport's tools (DF19): Measure, not in Run (D jogs there); Coordinates in
                  every mode (hardening DF616) */}
              <Toolbar label={m.viewTools}>
                {mode === 'run' ? null : (
                  <ToolbarButton
                    label={snapMessages.measure.tool}
                    line={m.controlTips.measure}
                    shortcut="D"
                    icon={<Icon name="measure" />}
                    pressed={measuring}
                    // nothing to measure without a project (DF48)
                    disabled={doc === undefined}
                    onClick={() => setMeasuring(!measuring)}
                  />
                )}
                <ToolbarButton
                  label={snapMessages.coordinates.tool}
                  line={snapMessages.coordinates.line}
                  shortcut="C"
                  icon={<Icon name="coordinates" />}
                  pressed={coordinates}
                  // Run without a project still has its machine scene (DF80)
                  disabled={doc === undefined && mode !== 'run'}
                  onClick={() => setCoordinates(!coordinates)}
                />
              </Toolbar>
            </div>
            {/* DF361: the buttons a narrow window cuts off, in a menu */}
            <ToolbarOverflow column={startTools} />
          </div>
          <nav aria-label="Modes" className={styles['modes']}>
            <ModeSwitcher
              value={mode}
              onValueChange={onMode}
              shortcuts={{
                design: shortcutLabel('1'),
                plan: shortcutLabel('2'),
                run: shortcutLabel('3'),
              }}
            />
          </nav>
          <div className={styles['toolbarEnd']}>
            {/* first in the end column: appearing never moves the controls to its right */}
            <ApplyControl />
            {/* DF1674 RS1: Reset (immediate) sits in Run's navigator, or here while that is closed */}
            <MachineToolbar reset={mode === 'run' && !navOpen} />
            <Toolbar label="Window">
              <ToolbarButton
                label={m.toggles.navigator}
                line={m.controlTips.navigator}
                icon={<Icon name="panel-left" />}
                pressed={navOpen}
                onClick={() => toggle(navigator, navOpen)}
              />
              <ToolbarButton
                label={m.toggles.inspector}
                line={m.controlTips.inspector}
                icon={<Icon name="panel-right" />}
                pressed={inspectorShown}
                onClick={() =>
                  wide ? toggle(inspector, inspectorOpen) : setOverlayOpen((o) => !o)
                }
              />
              <ToolbarSeparator />
              {/* the Library window (ui-library-window.md L2); Window → Library in the menu */}
              <ToolbarButton
                label={m.library}
                line={m.controlTips.library}
                shortcut={shortcutLabel('L', { shift: true })}
                icon={<Icon name="library" />}
                onClick={() => void bridge.library.open()}
              />
              <ToolbarButton
                label={m.settings}
                line={m.controlTips.settings}
                shortcut={shortcutLabel(',')}
                icon={<Icon name="settings" />}
                onClick={() => openSettings(true)}
              />
            </Toolbar>
          </div>
        </header>

        <div className={styles['workspace']}>
          {/* one group across widths, so the viewport is never remounted (no WebGL churn) */}
          <PanelGroup id="shell" onSizesChanged={onSizesChanged}>
            <Panel
              id="navigator"
              defaultSize={start.navigator}
              minSize={SIDE_MIN.navigator}
              maxSize="40%"
              collapsible
              fixedOnResize
              panelRef={navigator}
              onCollapsedChange={(c) => setNavOpen(!c)}
              className={sideClass}
            >
              <nav
                aria-label={m.regions.navigator}
                className={styles['side']}
                {...region}
                {...(navOpen ? {} : { 'data-collapsed': '' })}
                {...slide('navigator')}
              >
                <ModeNavigator mode={panelMode} doc={doc} onMode={onMode} />
              </nav>
            </Panel>
            <PanelResizeHandle
              label={m.resize.navigator}
              onReset={() => reset('navigator', (size) => navigator.current?.resize(size))}
            />
            <Panel id="viewport" minSize="20rem">
              <main aria-label={m.regions.viewport} className={styles['viewport']} {...region}>
                <ShellViewport mode={mode} insetRight={!wide && overlayOpen ? overlayWidth : 0} />
              </main>
            </Panel>
            {wide ? (
              <>
                <PanelResizeHandle
                  label={m.resize.inspector}
                  onReset={() => reset('inspector', (size) => inspector.current?.resize(size))}
                />
                <Panel
                  id="inspector"
                  defaultSize={start.inspector}
                  minSize={SIDE_MIN.inspector}
                  maxSize="45%"
                  collapsible
                  fixedOnResize
                  panelRef={inspector}
                  onCollapsedChange={(c) => setInspectorOpen(!c)}
                  className={sideClass}
                >
                  <aside
                    ref={fitLabels}
                    aria-label={m.regions.inspector}
                    className={styles['side']}
                    {...region}
                    {...(inspectorOpen ? {} : { 'data-collapsed': '' })}
                    {...slide('inspector')}
                  >
                    {inspectorContent}
                  </aside>
                </Panel>
              </>
            ) : null}
          </PanelGroup>
          {!wide && overlayOpen ? (
            <aside
              ref={overlayRef}
              aria-label={m.regions.inspector}
              className={[
                styles['side'],
                styles['overlay'],
                ownScroll ? '' : styles['sideScroll'],
              ].join(' ')}
              {...region}
              {...slide('inspector')}
            >
              {inspectorContent}
            </aside>
          ) : null}
        </div>

        <footer className={styles['status']} aria-label={m.regions.statusBar} {...region}>
          <StatusBar />
        </footer>

        <SettingsDialog />
        <CloseProjectDialog />
        <ProjectDialogs />
        <DamageDialog />
        <ShortcutsDialog />
        {/* DF677: Ctrl/Cmd+J's jog overlay over any mode, and a hotkey's notice */}
        <JogOverlay doc={doc} />
        <HotkeyNotice />
        <ConnectAgentDialog />
        <AboutDialog />
        <ModeDialogs mode={mode} doc={doc} />
        {/* DF356: an undo or redo that changed another mode says which, with Show (mounted only
            then: one notifications region at a time, the mode's own is not shown) */}
        {elsewhere !== null ? (
          <ToastRegion>
            <Toast
              key={elsewhere.text}
              open
              onOpenChange={(o) => {
                if (!o) dismissElsewhere()
              }}
              message={elsewhere.text}
              action={{
                label: m.historyShow,
                altText: m.historyShowAlt(elsewhere.mode),
                onClick: () => {
                  setMode(elsewhere.mode)
                  dismissElsewhere()
                },
              }}
            />
          </ToastRegion>
        ) : null}
      </div>
    </ApplyScope>
  )
}

/** An element's border-box width, followed with a ResizeObserver; 0 while it is not mounted. */
function useWidth(): [number, (el: HTMLElement | null) => (() => void) | undefined] {
  const [width, setWidth] = useState(0)
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return undefined
    const read = (): void => setWidth(el.offsetWidth)
    read()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read)
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      setWidth(0)
    }
  }, [])
  return [width, ref]
}
