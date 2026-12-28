// The window's app commands from the native menu and the keyboard (task 3.6): New / Open / Save /
// Save as (Ctrl/Cmd+N, O, S, Shift+S), File › Import… (Ctrl/Cmd+I, v0.6 IM9; without a project the reference-first start, UX audit 3 H1), undo/redo, modes, panel toggles, the shortcut list (`?`)
// Apply (Ctrl/Cmd+Enter, task P3), Settings (Ctrl/Cmd+,), Help → Connect an agent… (A4) and About DFYOM (DF960), Window →
// Shape Editor (DF94: the project's Shape Editor window on the shown part), View › Jog, Dock and
// Maximise dock (DF228 RL1, docs/modes/run-layout.md; hardening DF677: Jog Ctrl/Cmd+J, Dock
// Ctrl/Cmd+Shift+J, Maximise without a key), the app hotkeys (Start, Stop, Go to work zero, Probe Z,
// Home: `app-hotkeys.ts`) and files handed over by main to open (U5). Menu items and keys run the same handlers as the buttons. A key the window handled is not
// run again when the menu's accelerator reports it too (platforms differ in who sees it first).
// Doc: docs/conventions/ui.md#app-shell, #keyboard-shortcuts
import { useEffect, useRef } from 'react'
import type { AppMode } from '../../../core/modes'
import type { MenuAction } from '../../../shared/preload-api'
import { isKeyEcho, noteKeyAction } from './key-echo'
import { holdKeysForMenu } from './menu-key-buffer'
import { modalDialogOpen } from '../ui'
import { designPart } from '../modes/design/model'
import { useShell } from './ShellContext'
import { runStoreOf } from '../modes/run/run-store'
import { startFromFile } from './project/start-from-file'
import { IS_MAC, isEditableTarget } from './shortcuts'
import {
  appHotkeyKeydown,
  goToFromKey,
  heldBlur,
  heldKeydown,
  heldKeyup,
  runKeyTakes,
  SHIFT_REDO_KEY,
  stopKeydown,
  toggleJog,
  type HotkeyContext,
} from './app-hotkeys'
import { hotkeyChords } from '../../../shared/hotkeys'

export interface AppCommandHandlers {
  onMode(mode: AppMode): void
  onUndo(): void
  onRedo(): void
  onToggleNavigator(): void
  onToggleInspector(): void
  /** Cmd/Ctrl+Enter and Edit → Apply changes (task P3). */
  onApply(): void
}

export function useAppCommands(handlers: AppCommandHandlers): void {
  const { bridge, files, ui, replica, settings, pending } = useShell()
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })

  useEffect(() => {
    const run = (action: MenuAction): void => {
      const h = latest.current
      const f = files.getState()
      switch (action) {
        case 'project.new':
          return f.newProject()
        case 'project.open':
          return void f.open()
        case 'project.save':
          return void f.save()
        case 'project.saveAs':
          return void f.saveAs()
        case 'project.close': {
          if (replica.getState().status !== 'open' || modalDialogOpen()) return
          // a field's typed value commits first (blur): it is asked about like any change
          const field = document.activeElement
          if (field instanceof HTMLElement && isEditableTarget(field)) field.blur()
          return void bridge.window.closeProject().then((closed) => {
            // Run has no start screen: it works without a project (DF80)
            if (closed && ui.getState().mode === 'run') h.onMode('design')
          })
        }
        case 'file.import':
          if (modalDialogOpen()) return
          // UX audit 3 H1: no project: the reference-first start (a project from the file)
          if (replica.getState().status !== 'open')
            return void startFromFile({ bridge, files, ui, settings })
          // v0.6 IM9: Design mode's import host asks for the file (docs/modes/import.md#ui)
          h.onMode('design')
          return ui.getState().requestImport({})
        case 'edit.undo':
        case 'edit.redo':
          // in a text field the menu edits the text, as the keys do there (ui.md#undo-and-redo)
          if (isEditableTarget(document.activeElement)) {
            document.execCommand(action === 'edit.undo' ? 'undo' : 'redo')
            return
          }
          return action === 'edit.undo' ? h.onUndo() : h.onRedo()
        case 'mode.design':
        case 'mode.plan':
        case 'mode.run':
          return h.onMode(action.slice(5) as AppMode)
        case 'view.navigator':
          return h.onToggleNavigator()
        case 'view.inspector':
          return h.onToggleInspector()
        // DF228 RL1: the shown mode's dock acts on it (only Run has one); not behind a dialog
        case 'view.dock':
        case 'view.dockMaximise':
          if (modalDialogOpen()) return
          return ui.getState().requestDock(action === 'view.dock' ? 'toggle' : 'maximise')
        // DF677: the jog overlay; a key without Ctrl/Cmd chosen for it is the field's while typing
        case 'view.jog':
          if (
            !hotkeyChords(settings.getState().settings.hotkeys).jog.mod &&
            isEditableTarget(document.activeElement)
          )
            return
          return toggleJog(ui)
        case 'help.open':
          // F1 / Help → DFYOM Help: HelpRoot opens the focused field's article (DF229)
          return
        case 'help.shortcuts':
          return ui.getState().setShortcutsOpen(true)
        case 'help.connectAgent':
          return ui.getState().setConnectAgentOpen(true)
        case 'help.about':
          return ui.getState().setAboutOpen(true)
        case 'app.settings':
          return ui.getState().setSettingsOpen(true)
        case 'window.shapeEditor': {
          // the shown part; main reopens the last shape of the project, if any (DF94)
          const state = replica.getState()
          if (state.status !== 'open') return
          const part = designPart(state.doc, ui.getState().designPart)
          if (part !== undefined)
            void bridge.shapeEditor.open({ partId: part.dto.id, shapeId: null })
          return
        }
        // QoL DF368: the shown mode acts (Design: Add, Duplicate; Plan: Add pass, Generate,
        // Export); never behind a dialog
        case 'edit.add':
        case 'edit.duplicate':
        case 'plan.generate':
        case 'plan.export': {
          if (replica.getState().status !== 'open' || modalDialogOpen()) return
          const field = document.activeElement
          // a field's typed value commits first (blur), as Enter would
          if (field instanceof HTMLElement && isEditableTarget(field)) {
            field.blur()
            field.focus()
          }
          // DF659 (QoL Q9): letters typed before the Add menu has focus go to it, in order
          if (action === 'edit.add' && ui.getState().mode !== 'run') holdKeysForMenu()
          return ui
            .getState()
            .requestAction(
              action === 'edit.add'
                ? 'add'
                : action === 'edit.duplicate'
                  ? 'duplicate'
                  : action === 'plan.generate'
                    ? 'generate'
                    : 'export',
            )
        }
        case 'project.apply': {
          // inactive while a modal dialog is open (apply.md#keyboard)
          if (modalDialogOpen()) return
          // the menu took the key from a field: commit its text first (blur), as Enter would
          const field = document.activeElement
          if (field instanceof HTMLElement && isEditableTarget(field)) {
            field.blur()
            field.focus()
          }
          return h.onApply()
        }
      }
    }
    const offMenu = bridge.menu.onAction((action, byKey) => {
      // DF1518: macOS's Cmd+Shift+Z in Run is Go to work Z zero (the window's keydown), never Redo;
      // the item chosen in the menu still redoes
      if (
        action === 'edit.redo' &&
        byKey === true &&
        !isEditableTarget(document.activeElement) &&
        runKeyTakes(SHIFT_REDO_KEY, { ui, settings })
      )
        return
      // DF1661: Ctrl/Cmd+G is Go to in Run; the menu item itself does nothing there. Nor does the key
      // pressed in the Library window, which main hands on to this one
      if (action === 'plan.generate' && byKey === true && ui.getState().mode === 'run') {
        if (document.hasFocus() && !isKeyEcho(action)) goToFromKey(hotkeys, document.activeElement)
        return
      }
      if (!isKeyEcho(action)) run(action)
    })
    // Files from Finder, launch arguments or a second launch (ui.md#project-files, U5) take File →
    // Open's own path, one after the other: each sees the window as the one before left it.
    let opening: Promise<void> = Promise.resolve()
    const offOpenFile = bridge.window.onOpenFile((file) => {
      opening = opening.then(() => files.getState().openFile(file))
    })
    // DF93: a gCode file to run, handed over by main: Run mode shows it
    // (docs/modes/run.md#run-an-external-g-code-file-df93)
    const offRunFile = bridge.run.onShowFile((file) => {
      latest.current.onMode('run')
      void runStoreOf(bridge).getState().loadFile(file)
    })
    // DF129 RC6: a run the last session left interrupted: Run mode shows its recovery panel
    // (docs/modes/run-recovery.md#implementation-rc6)
    const offRecovery = bridge.run.onShowRecovery(() => latest.current.onMode('run'))

    // DF677: the app hotkeys; Stop in the capture phase, before any control or dialog
    const hotkeys: HotkeyContext = { ui, run: runStoreOf(bridge), pending, settings }
    const onStopKey = (e: KeyboardEvent) => void stopKeydown(e, hotkeys)
    const onKey = (e: KeyboardEvent) => {
      // Jog, Dock, Start (Cmd/Ctrl+Enter in Run with nothing to apply), Go to work zero, Probe Z
      if (appHotkeyKeydown(e, hotkeys)) return
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      // Cmd/Ctrl+Enter anywhere = Apply; a field already applied it with its commit (it
      // prevented the default), so only the menu's echo is noted then
      if (mod && !e.altKey && !e.shiftKey && e.key === 'Enter') {
        noteKeyAction('project.apply')
        if (e.defaultPrevented) return
        e.preventDefault()
        run('project.apply')
        return
      }
      if (e.defaultPrevented) return
      if (mod && !e.altKey) {
        const key = e.key.toLowerCase()
        const action: MenuAction | undefined =
          key === 'n' && !e.shiftKey
            ? 'project.new'
            : key === 'o' && !e.shiftKey
              ? 'project.open'
              : key === 'i' && !e.shiftKey
                ? 'file.import'
                : key === 's'
                  ? e.shiftKey
                    ? 'project.saveAs'
                    : 'project.save'
                  : key === ',' && !e.shiftKey
                    ? 'app.settings'
                    : key === 'd' && !e.shiftKey
                      ? 'edit.duplicate'
                      : key === 'a' && e.shiftKey
                        ? 'edit.add'
                        : key === 'g' && !e.shiftKey
                          ? 'plan.generate'
                          : key === 'e' && !e.shiftKey
                            ? 'plan.export'
                            : undefined
        if (action === undefined) return
        e.preventDefault()
        noteKeyAction(action)
        // DF1661: Go to in Run, Generate toolpaths in Plan
        if (action === 'plan.generate' && ui.getState().mode === 'run') {
          if (!e.repeat) goToFromKey(hotkeys, e.target)
          return
        }
        run(action)
        return
      }
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault()
        noteKeyAction('help.shortcuts')
        run('help.shortcuts')
      }
    }
    // UXP6: a menu's or a select's trigger opens on Enter whatever the modifiers and marks the key
    // handled: Cmd/Ctrl+Enter there is taken before it gets it. Not in a dialog (its primary's
    // key) nor in Run, where the same key is Start (docs/architecture/apply.md#keyboard)
    const onTriggerKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.altKey || e.shiftKey || e.defaultPrevented) return
      if (!(IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return
      const trigger =
        e.target instanceof HTMLButtonElement &&
        (e.target.hasAttribute('aria-haspopup') || e.target.getAttribute('role') === 'combobox')
      if (!trigger || ui.getState().mode === 'run' || modalDialogOpen()) return
      e.preventDefault()
      e.stopPropagation()
      noteKeyAction('project.apply')
      if (!e.repeat) run('project.apply')
    }
    window.addEventListener('keydown', onStopKey, true)
    // DF1518: the custom step's key while it is held
    window.addEventListener('keydown', heldKeydown, true)
    window.addEventListener('keyup', heldKeyup, true)
    window.addEventListener('blur', heldBlur)
    window.addEventListener('keydown', onTriggerKey, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onStopKey, true)
      window.removeEventListener('keydown', heldKeydown, true)
      window.removeEventListener('keyup', heldKeyup, true)
      window.removeEventListener('blur', heldBlur)
      window.removeEventListener('keydown', onTriggerKey, true)
      heldBlur()
      offMenu()
      offOpenFile()
      offRunFile()
      offRecovery()
      window.removeEventListener('keydown', onKey)
    }
  }, [bridge, files, ui, replica, settings, pending])
}
