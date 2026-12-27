// File → Close project asks as quitting does (DF1527, docs/conventions/ui.md#project-files)
import { describe, expect, it } from 'vitest'
import type { CallReply } from '../shared/preload-api'
import { closeProject, closeUnsavedDialog, STOP_RUN_CLOSE_DIALOG } from './close-project'
import type { SaveAllOutcome } from './quit'

const OK: CallReply = { ok: true, value: {}, revision: 0 }

/** Ports over a project's state; `answers`: the buttons pressed, in order. */
function ports(o: {
  run?: boolean
  dirty?: boolean
  answers?: string[]
  save?: SaveAllOutcome
  /** An agent edits it again right after the save, once. */
  editAfterSave?: boolean
}) {
  const did: string[] = []
  const answers = [...(o.answers ?? [])]
  let run = o.run === true
  let dirty = o.dirty === true
  let edit = o.editAfterSave === true
  return {
    did,
    runActive: () => run,
    stopRun: () => {
      did.push('stop')
      run = false
      return Promise.resolve()
    },
    project: () => ({ name: 'Bracket', dirty }),
    ask: (d: { message: string; buttons: string[] }) => {
      did.push(d.message)
      return Promise.resolve(d.buttons.indexOf(answers.shift() ?? 'Cancel'))
    },
    save: () => {
      did.push('save')
      if (o.save === undefined) dirty = false
      return Promise.resolve(o.save ?? { kind: 'saved' as const })
    },
    close: (confirm: boolean): Promise<CallReply> => {
      did.push(confirm ? 'close, confirmed' : 'close')
      if (edit) {
        edit = false
        dirty = true
        const issues = [{ path: ['confirm'], rule: 'unsavedChanges', message: '' }]
        const error = { code: 'input.malformed' as const, message: '', issues, frames: [] }
        return Promise.resolve({ ok: false, error, retryable: false })
      }
      return Promise.resolve(OK)
    },
  }
}
const RUN = STOP_RUN_CLOSE_DIALOG.message
const UNSAVED = closeUnsavedDialog('Bracket').message

describe('closeProject', () => {
  it('closes a saved project without asking', async () => {
    const p = ports({})
    expect(await closeProject(p)).toEqual(OK)
    expect(p.did).toEqual(['close'])
  })

  it('asks about the run first, stops it, then about unsaved changes', async () => {
    const p = ports({
      run: true,
      dirty: true,
      answers: ['Stop run and close', 'Close without saving'],
    })
    expect(await closeProject(p)).toEqual(OK)
    expect(p.did).toEqual([RUN, 'stop', UNSAVED, 'close, confirmed'])
  })

  it('Cancel leaves the run going and the project open', async () => {
    const p = ports({ run: true, dirty: true })
    expect(await closeProject(p)).toBeUndefined()
    expect(p.did).toEqual([RUN])
    const q = ports({ dirty: true })
    expect(await closeProject(q)).toBeUndefined()
    expect(q.did).toEqual([UNSAVED])
  })

  it('Save saves first; a cancelled or failed save keeps the project open', async () => {
    const p = ports({ dirty: true, answers: ['Save'] })
    expect(await closeProject(p)).toEqual(OK)
    expect(p.did).toEqual([UNSAVED, 'save', 'close'])
    const c = ports({ dirty: true, answers: ['Save'], save: { kind: 'cancelled' } })
    expect(await closeProject(c)).toBeUndefined()
    expect(c.did).toEqual([UNSAVED, 'save'])
    const failed = { kind: 'failed', name: 'Bracket', message: 'disk full' } as const
    const f = ports({ dirty: true, answers: ['Save'], save: failed })
    expect(await closeProject(f)).toBeUndefined()
    expect(f.did).toEqual([UNSAVED, 'save', '“Bracket” could not be saved'])
  })

  it('an edit that came after the save is asked about, never closed over', async () => {
    const p = ports({ dirty: true, answers: ['Save', 'Cancel'], editAfterSave: true })
    expect(await closeProject(p)).toBeUndefined()
    expect(p.did).toEqual([UNSAVED, 'save', 'close', UNSAVED])
  })

  it('both questions focus Cancel, on Escape too', () => {
    for (const d of [STOP_RUN_CLOSE_DIALOG, closeUnsavedDialog('Bracket')]) {
      expect(d.buttons[d.defaultId]).toBe('Cancel')
      expect(d.buttons[d.cancelId]).toBe('Cancel')
    }
  })
})
