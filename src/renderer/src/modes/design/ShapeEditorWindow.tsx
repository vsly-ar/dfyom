// The Shape Editor window (DF94, one per project): toolbar (undo/redo, the part, the machine group
// with Stop), the part's shape rows ("Shapes": Add shape, Import drawing…, the row menu), the flat view
// of the chosen shape and its inspector. A session bound to the same project as its project
// window: edits are the same `design.shape.*` commands and undo is the project's one history.
// Main tells it which part and shape to show (`shapeEditor.target`, again on every open); the
// view takes the focus then. It reports the shape it shows (the project window tints its users)
// and shares the project's last import with the project window (`useShapeEditorLink`). Keys: Ctrl/Cmd+Z and Shift+Z (Ctrl+Y) undo and redo, F6 cycles
// toolbar, list, view and inspector; other menu items go to the project window (main routes them).
// DF320: the list and the inspector are resizable panels (a drag on their inner edge, arrows on
// the focused handle, a double-click resets); the layout is kept in the settings
// (`layouts['shape-editor']`), as the project window keeps its own.
// Doc: docs/conventions/ui.md#shape-editor-window-df94, #shape-editor
import { useCallback, useEffect, useRef } from 'react'
import type { ShapeEditorTarget } from '../../../../shared/preload-api'
import { designMessages } from '../../messages/design'
import { shapeMessages } from '../../messages/shape'
import { shellMessages } from '../../messages/shell'
import { undoEdit, useHistorySteps } from '../../shell/hooks'
import { isKeyEcho, noteKeyAction } from '../../shell/key-echo'
import { useReplica, useSettings, useShell, useUi } from '../../shell/ShellContext'
import {
  cycleRegion,
  IS_MAC,
  isEditableTarget,
  REGION_ATTR,
  shortcutLabel,
} from '../../shell/shortcuts'
import {
  ApplyScope,
  EmptyState,
  Icon,
  Panel,
  PanelGroup,
  PanelResizeHandle,
  Toast,
  ToastAnchor,
  ToastRegion,
  Toolbar,
  UndoRedo,
  type PanelGroupLayout,
  VariablesProvider,
} from '../../ui'
import { MachineToolbar } from '../run'
import { ShapeEditorLayer } from './ShapeEditorView'
import { ShapeInspector } from './ShapeInspector'
import { ShapeList } from './ShapeList'
import styles from './ShapeEditorWindow.module.css'
import { useDesignPart, useDesignSelection } from './useDesign'
import { useReportShownShape, useShapeEditorLink } from './useShapeEditorLink'
import { useFieldVariablesOf } from './variables-view'

const w = shapeMessages.window
const region = { [REGION_ATTR]: '', tabIndex: -1 }
const VIEW_SELECTOR = `[role="region"][aria-label="${shapeMessages.view.region}"]`

/** The panels' sizes (DF320): the inspector as the project window's (20rem, min 16rem, DF140). */
export const SHAPE_EDITOR_PANELS = {
  list: { default: '14rem', min: '10rem', max: '30%' },
  inspector: { default: '20rem', min: '16rem', max: '55%' },
  view: { min: '16rem' },
} as const
/** The settings key of the window's layout (ui.md#remembered-window-state-and-dialog-folders). */
export const SHAPE_EDITOR_LAYOUT = 'shape-editor'
/** Saved layouts wait this long after the last resize (as the project window's). */
const LAYOUT_SAVE_MS = 400

/** The remembered layout and its saver: only layouts the user made are written. */
function useShapeEditorLayout(): {
  layout: PanelGroupLayout | undefined
  onLayoutChanged: (layout: PanelGroupLayout, byUser: boolean) => void
} {
  const { settings } = useShell()
  const layout = useSettings((s) => s.settings.layouts[SHAPE_EDITOR_LAYOUT])
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const onLayoutChanged = useCallback(
    (next: PanelGroupLayout, byUser: boolean) => {
      if (!byUser) return
      clearTimeout(timer.current)
      timer.current = setTimeout(
        () => settings.getState().update({ layouts: { [SHAPE_EDITOR_LAYOUT]: next } }),
        LAYOUT_SAVE_MS,
      )
    },
    [settings],
  )
  return { layout, onLayoutChanged }
}

/** Follows main's target: the part and shape to show; the view takes the focus on each. */
function useShapeEditorTarget(): void {
  const { bridge, ui } = useShell()
  useEffect(() => {
    let live = true
    let seen = 0
    const apply = (t: ShapeEditorTarget | null, focus: boolean) => {
      if (!live || t === null || t.seq <= seen) return
      seen = t.seq
      const s = ui.getState()
      s.setDesignPart(t.partId)
      if (t.shapeId === null) s.select('design', null)
      else {
        s.selectShapeItem(t.shapeId, 0)
        s.select('design', t.shapeId)
      }
      // after the view for the new shape has rendered
      if (focus)
        requestAnimationFrame(() => document.querySelector<HTMLElement>(VIEW_SELECTOR)?.focus())
    }
    void bridge.shapeEditor.target().then((t) => apply(t, true))
    const off = bridge.shapeEditor.onTarget((t) => apply(t, true))
    return () => {
      live = false
      off()
    }
  }, [bridge, ui])
}

/** Undo / redo from the keys and the Edit menu (text undo in a field); F6 cycles the regions. */
function useShapeEditorKeys(onUndo: () => void, onRedo: () => void): void {
  const { bridge } = useShell()
  const latest = useRef({ onUndo, onRedo })
  useEffect(() => {
    latest.current = { onUndo, onRedo }
  })
  useEffect(() => {
    const offMenu = bridge.menu.onAction((action) => {
      if (isKeyEcho(action)) return
      if (action === 'window.shapeEditor')
        return document.querySelector<HTMLElement>(VIEW_SELECTOR)?.focus()
      if (action !== 'edit.undo' && action !== 'edit.redo') return
      if (isEditableTarget(document.activeElement)) {
        document.execCommand(action === 'edit.undo' ? 'undo' : 'redo')
        return
      }
      if (action === 'edit.undo') latest.current.onUndo()
      else latest.current.onRedo()
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F6' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        cycleRegion(document, e.shiftKey)
        return
      }
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!mod || e.altKey || e.defaultPrevented || isEditableTarget(e.target)) return
      const key = e.key.toLowerCase()
      const redo = (key === 'z' && e.shiftKey) || (!IS_MAC && key === 'y' && !e.shiftKey)
      if (key !== 'z' && !redo) return
      e.preventDefault()
      noteKeyAction(redo ? 'edit.redo' : 'edit.undo')
      if (redo) latest.current.onRedo()
      else latest.current.onUndo()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offMenu()
      window.removeEventListener('keydown', onKey)
    }
  }, [bridge])
}

export function ShapeEditorWindow(): React.JSX.Element {
  const { bridge, ui } = useShell()
  const replica = useReplica()
  const part = useDesignPart()
  const [selected] = useDesignSelection()
  // DF510: Enter here commits only (no Apply button in this window: Apply is the project
  // window's), and an Apply on top of the history is undone with the edit under it
  const history = useHistorySteps(undefined, { throughApply: true })
  const removed = useUi((s) => s.removedToast)
  const removedEdit = useUi((s) => s.removedToastEdit)
  const setRemovedToast = useUi((s) => s.setRemovedToast)
  const partId = useUi((s) => s.designPart)
  const { layout, onLayoutChanged } = useShapeEditorLayout()
  // DF481: a refused edit is not in the history; Undo first discards it (the field, its error
  // and the view's marker go back to the stored state) instead of undoing the edit before it
  const refused = useUi((s) => s.shapeIssues?.refused === true)
  const undo = () => {
    const s = ui.getState()
    if (s.shapeIssues?.refused === true) s.setShapeIssues(null)
    else history.step('undo')
  }
  useShapeEditorTarget()
  useShapeEditorKeys(undo, () => history.step('redo'))
  const project = replica.status === 'open' ? replica.doc.name : null
  useEffect(() => {
    document.title = w.title(project)
  }, [project])

  // the window's part is the target's; a removed part shows the empty state, not another part
  const shown = part !== undefined && part.dto.id === partId ? part : undefined
  const fieldVariables = useFieldVariablesOf(part?.variables)
  const shape = shown?.dto.shapes?.find((s) => s.id === selected)
  useShapeEditorLink()
  useReportShownShape(partId, shape?.id ?? null)
  const empty =
    shown === undefined ? (
      <EmptyState
        icon={<Icon name="shapes" />}
        title={replica.status === 'open' ? w.noPart : w.noProject}
        description={w.noPartDescription}
      />
    ) : (
      <EmptyState
        icon={<Icon name="shapes" />}
        title={w.noShape}
        description={w.noShapeDescription}
      />
    )

  return (
    <ApplyScope onApply={null}>
      {/* FR7: its fields read the project variables (docs/modes/variables.md#ui) */}
      <VariablesProvider variables={fieldVariables}>
        <div className={styles['window']}>
          <header className={styles['toolbar']} aria-label={w.toolbar} {...region}>
            <Toolbar label={w.edit}>
              <UndoRedo
                undo={refused ? w.refusedStep : history.undo}
                redo={history.redo}
                onUndo={undo}
                onRedo={() => history.step('redo')}
                undoShortcut={shortcutLabel('Z')}
                redoShortcut={shortcutLabel('Z', { shift: true })}
              />
            </Toolbar>
            {shown === undefined ? null : (
              // DF495: part › shape, so the toolbar says what is being edited
              <p className={styles['crumbs']} data-testid="shape-editor-crumbs">
                <span className={styles['srOnly']}>{w.crumbPart} </span>
                <span className={styles['part']}>{shown.dto.name}</span>
                {shape === undefined ? null : (
                  <>
                    <span className={styles['crumbSep']} aria-hidden="true">
                      ›
                    </span>
                    <span className={styles['srOnly']}>, {w.crumbShape} </span>
                    <span className={styles['shapeName']}>{shape.name}</span>
                  </>
                )}
              </p>
            )}
            <span className={styles['spacer']} />
            <div className={styles['machine']}>
              <MachineToolbar />
            </div>
          </header>
          <PanelGroup
            id={SHAPE_EDITOR_LAYOUT}
            defaultLayout={layout}
            onLayoutChanged={onLayoutChanged}
            className={styles['workspace']}
          >
            <Panel
              id="list"
              defaultSize={SHAPE_EDITOR_PANELS.list.default}
              minSize={SHAPE_EDITOR_PANELS.list.min}
              maxSize={SHAPE_EDITOR_PANELS.list.max}
              fixedOnResize
            >
              <nav aria-label={w.list} className={styles['list']} {...region}>
                {shown === undefined ? null : (
                  <ShapeList
                    part={shown}
                    onRemoved={(name) => setRemovedToast(shapeMessages.navigator.removed(name))}
                    onChosen={() => {}}
                    layout="panel"
                  />
                )}
              </nav>
            </Panel>
            <PanelResizeHandle label={w.resizeList} />
            <Panel id="view" minSize={SHAPE_EDITOR_PANELS.view.min}>
              <main aria-label={w.view} className={styles['view']}>
                {shape === undefined ? <div className={styles['empty']}>{empty}</div> : null}
                <ShapeEditorLayer />
                <ToastAnchor />
              </main>
            </Panel>
            <PanelResizeHandle label={w.resizeInspector} />
            <Panel
              id="inspector"
              defaultSize={SHAPE_EDITOR_PANELS.inspector.default}
              minSize={SHAPE_EDITOR_PANELS.inspector.min}
              maxSize={SHAPE_EDITOR_PANELS.inspector.max}
              fixedOnResize
            >
              <aside
                aria-label={shellMessages.regions.inspector}
                className={styles['inspector']}
                {...region}
              >
                {shown !== undefined && shape !== undefined ? (
                  <ShapeInspector key={shape.id} part={shown} shape={shape} />
                ) : null}
              </aside>
            </Panel>
          </PanelGroup>
          <ToastRegion>
            {removed !== null ? (
              <Toast
                key={removed}
                open
                onOpenChange={(o) => {
                  if (!o) setRemovedToast(null)
                }}
                message={removed}
                action={{
                  label: designMessages.navigator.undo,
                  altText: designMessages.navigator.undoAlt,
                  onClick: () => {
                    if (removedEdit) void undoEdit(bridge)
                    else history.step('undo')
                    setRemovedToast(null)
                  },
                }}
              />
            ) : null}
          </ToastRegion>
        </div>
      </VariablesProvider>
    </ApplyScope>
  )
}
