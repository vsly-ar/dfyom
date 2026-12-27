// File → Close project (hardening DF1527, docs/conventions/ui.md#project-files): the questions and
// their order, as quitting asks them (quit.ts) but for one project, and the window stays open on the
// start screen. Kept free of Electron so it is unit-tested; src/main/ipc.ts wires it to the window's
// session and native message boxes.
import type { CallReply } from '../shared/preload-api'
import { APP_NAME } from '../shared/identity'
import {
  saveFailedDialog,
  stopRunConfirmed,
  unsavedChoice,
  type QuitDialog,
  type SaveAllOutcome,
} from './quit'

export const STOP_RUN_CLOSE_DIALOG: QuitDialog = {
  type: 'warning',
  message: 'A run is in progress',
  detail: `Closing the project stops the run: ${APP_NAME} holds the feed, then resets the machine.`,
  buttons: ['Cancel', 'Stop run and close'],
  defaultId: 0,
  cancelId: 0,
}

/** The buttons in the quit question's order, so `unsavedChoice` reads both. */
export function closeUnsavedDialog(name: string): QuitDialog {
  const buttons = ['Save', 'Close without saving', 'Cancel']
  return {
    type: 'warning',
    message: `Close “${name}” with unsaved changes?`,
    detail: `Closing without saving keeps the changes recoverable: the start screen lists them, and ${APP_NAME} offers to restore them when you open the project again.`,
    buttons,
    defaultId: buttons.indexOf('Cancel'),
    cancelId: buttons.indexOf('Cancel'),
  }
}

export interface CloseProjectPorts {
  /** Whether a run (or homing, probing) of this project is going. */
  runActive(): boolean
  /** Stops it under control and resolves once it has ended. */
  stopRun(): Promise<void>
  /** The project as listed now; undefined once it is closed. */
  project(): { readonly name: string; readonly dirty: boolean } | undefined
  /** Shows a native message box; the pressed button. */
  ask(dialog: QuitDialog): Promise<number>
  save(): Promise<SaveAllOutcome>
  close(confirm: boolean): Promise<CallReply>
}

const unsavedRefusal = (r: CallReply): boolean =>
  !r.ok && r.error.issues.some((i) => i.rule === 'unsavedChanges')

/**
 * Asks and closes: each question only if still needed when its turn comes. The close's reply, a
 * refusal included; undefined when the user cancelled (or a save failed) and all stays as it was,
 * but for a run they had stopped.
 */
export async function closeProject(p: CloseProjectPorts): Promise<CallReply | undefined> {
  if (p.runActive()) {
    if (!stopRunConfirmed(await p.ask(STOP_RUN_CLOSE_DIALOG))) return undefined
    await p.stopRun()
  }
  for (;;) {
    const project = p.project()
    if (project === undefined) return undefined
    let confirm = false
    if (project.dirty) {
      const choice = unsavedChoice(await p.ask(closeUnsavedDialog(project.name)))
      if (choice === 'cancel') return undefined
      confirm = choice === 'discard'
      if (choice === 'saveAll') {
        const saved = await p.save()
        if (saved.kind === 'failed') await p.ask(saveFailedDialog(saved.name, saved.message))
        if (saved.kind !== 'saved') return undefined
      }
    }
    const r = await p.close(confirm)
    // an agent edited it after the save: asked again
    if (!unsavedRefusal(r)) return r
  }
}
