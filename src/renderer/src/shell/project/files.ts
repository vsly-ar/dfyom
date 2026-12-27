// Project files in the window (task 3.6): New / Open / Save / Save as, the recovery prompt and a
// foreign lock ("Retry in 2 min"). The window calls the same app-scope commands as agents
// (`project.create`, `project.open`, `project.save`, `project.recovery.*`); only the native file
// dialogs are window plumbing. Opening, creating and restoring go through `window.openProject`,
// which runs the command in the window that should show the project: this one when it has none,
// the one already showing the file, else a new window (nothing here is replaced or closed). Used
// by every mode. Doc: docs/conventions/ui.md#project-files,
// docs/architecture/persistence.md#open, #crash-recovery, #lock
import { createStore, type StoreApi } from 'zustand/vanilla'
import type { UnitSystem } from '../../../../core/project/document'
import { isIncompatibleProject } from '../../../../core/project/layout'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { CallReply, PreloadApi, RecentProjectView } from '../../../../shared/preload-api'
import type { ReplicaState } from '../../state/replica'
import { importKindOf } from '../../modes/design/import-kind'

/** A lock of another computer's instance can be taken over after this long (persistence.md#lock). */
export const LOCK_RETRY_MS = 2 * 60 * 1000

export type FilesDialog =
  | { readonly kind: 'new' }
  | { readonly kind: 'recovery'; readonly key: string; readonly file: string | null }
  | {
      readonly kind: 'locked'
      readonly file: string
      readonly error: AppErrorData
      /** Clock time of the scheduled retry, while one waits. */
      readonly retryAt?: number
      /** The DFYOM that had it open just died (QL1): it opens by itself at `retryAt`. */
      readonly crashed?: true
    }
  /** Data of an earlier pre-alpha version that no longer loads (hardening B6): offer a reset. */
  | { readonly kind: 'incompatible'; readonly file: string; readonly error: AppErrorData }
  /** Plans of an earlier version that no longer load (PW4): offer to reset only them. */
  | { readonly kind: 'incompatiblePlans'; readonly file: string; readonly plans: readonly string[] }
  /**
   * PW8: the parts whose Design roughing was dropped on open (the project is modified), and
   * their plans whose roughing operations became Roughing passes (same cut).
   */
  | {
      readonly kind: 'roughingDropped'
      readonly parts: readonly string[]
      readonly plans: readonly string[]
    }
  | {
      readonly kind: 'error'
      readonly title: 'open' | 'save' | 'create'
      readonly error: AppErrorData
      /** The file that did not open (UX audit 3 M10: named in the title). */
      readonly file?: string
    }
  /** EX4: the project's file changed on disk; `target` when Save as named that same file. */
  | {
      readonly kind: 'changed'
      readonly file: string
      readonly target: string | undefined
      /** When the file was changed (epoch ms), as far as the disk says. */
      readonly changedAt?: number
      /** Replacing keeps that version in the save history (it is a valid project). */
      readonly keepable: boolean
    }
  /** UX audit 3 M10: Open project on a model or drawing offers to import it instead. */
  | { readonly kind: 'notProject'; readonly file: string; readonly fileKind: 'model' | 'drawing' }

export interface RecoverableView {
  readonly key: string
  readonly filePath: string | null
  /** The project's name; `null` when its data cannot be read. */
  readonly name: string | null
  readonly parts: number | null
  /** When it was last changed (epoch ms). */
  readonly changedAt: number | null
  /** Its instance just died: when (clock ms) its lock lets go; `null`: free (QL1). */
  readonly freeAt: number | null
}

/** `project.recovery.list`'s entry. */
interface RecoverableEntry {
  readonly key: string
  readonly filePath: string | null
  readonly name: string | null
  readonly parts: number | null
  readonly changedAt: string | null
  readonly lockedForMs: number
}

export interface FilesState {
  readonly dialog: FilesDialog | null
  readonly busy: boolean
  /** Projects with unsaved changes of an earlier session (start screen). */
  readonly recoverable: readonly RecoverableView[]
  /** When `recoverable` was listed (clock ms). */
  readonly recoverableAt: number
  /** Recently opened or saved projects, newest first (start screen, DF114). */
  readonly recent: readonly RecentProjectView[]
  /** When `recent` was listed (clock ms): its relative times count from here. */
  readonly recentAt: number
  closeDialog(): void
  /** "New project…": the new-project dialog. */
  newProject(): void
  /** True when the project opened (UX audit 3 H1: a reference-first start goes on then). */
  create(name: string, unitSystem: UnitSystem): Promise<boolean>
  /** "Open project…": the native dialog, then `openFile`. */
  open(): Promise<void>
  openFile(file: string): Promise<void>
  /** Save; an untitled project goes to Save as. True when saved. */
  save(): Promise<boolean>
  saveAs(): Promise<boolean>
  /** "Replace" in the changed dialog (EX4): saves over the version on disk. */
  replaceChanged(): Promise<boolean>
  /** `open: false`: a discard leaves the project closed (the start screen's, DF1526). */
  recover(key: string, action: 'restore' | 'discard', opts?: { open?: boolean }): Promise<void>
  /** "Discard and start fresh" (confirmed): `project.open { file, reset: true }`. */
  resetFile(file: string): Promise<void>
  /** Retry the locked open now, or schedule it after `LOCK_RETRY_MS`. */
  retryLocked(later: boolean): void
  refreshRecoverable(): Promise<void>
  refreshRecent(): Promise<void>
  /** "Remove from list" (DF114). */
  forgetRecent(path: string): Promise<void>
}

export type ProjectFiles = StoreApi<FilesState>

interface Deps {
  readonly bridge: Pick<PreloadApi, 'call' | 'files'> & {
    readonly window: Pick<PreloadApi['window'], 'openProject'>
  }
  readonly replica: { getState(): ReplicaState }
  readonly now?: () => number
}

function frameData(error: AppErrorData, field: string): unknown {
  return error.frames.map((f) => f.data?.[field]).find((v) => v !== undefined)
}

export function createProjectFiles({ bridge, replica, now = Date.now }: Deps): ProjectFiles {
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  /** The file being opened again after the wait for a dead instance's lock. */
  let crashWait: string | undefined

  const store = createStore<FilesState>()((set, get) => {
    const currentKey = (): string | undefined => {
      const r = replica.getState()
      return r.status === 'open' ? r.key : undefined
    }

    /** The locked dialog with its file opened again after `ms`, unless it was closed by then. */
    const retryIn = (
      d: Extract<FilesDialog, { kind: 'locked' }>,
      ms: number,
    ): Extract<FilesDialog, { kind: 'locked' }> => {
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => {
        const still = get().dialog
        if (still?.kind !== 'locked' || still.file !== d.file) return
        crashWait = d.crashed ? d.file : undefined
        void get().openFile(d.file)
      }, ms)
      return { ...d, retryAt: now() + ms }
    }

    /** One opening call (in the window main picks); maps recovery and lock answers to their dialogs. */
    const opening = async (
      kind: 'open' | 'create' | 'recover',
      file: string | null,
      call: () => Promise<CallReply>,
    ): Promise<boolean> => {
      const waited = file !== null && crashWait === file
      crashWait = undefined
      set({ busy: true })
      const r = await call()
      set({ busy: false })
      if (r.ok) {
        const dropped = (
          r.value as
            | {
                roughingDropped?: readonly {
                  name: string
                  plans?: readonly { name: string }[]
                }[]
              }
            | undefined
        )?.roughingDropped
        set({
          dialog:
            dropped === undefined || dropped.length === 0
              ? null
              : {
                  kind: 'roughingDropped',
                  parts: dropped.map((d) => d.name),
                  plans: dropped.flatMap((d) => (d.plans ?? []).map((p) => p.name)),
                },
        })
        void get().refreshRecoverable()
        return true
      }
      const e = r.error
      if (e.code === 'persist.recovery') {
        const key = frameData(e, 'key')
        if (typeof key === 'string') {
          set({ dialog: { kind: 'recovery', key, file } })
          return false
        }
      }
      if (e.code === 'persist.locked' && file !== null) {
        // QL1: a dead instance's lock lets go after `freeInMs`: wait and open again. Still locked
        // after that wait, the instance is alive (in a container): the usual dialog.
        const freeInMs = frameData(e, 'freeInMs')
        if (typeof freeInMs === 'number' && !waited)
          set({ dialog: retryIn({ kind: 'locked', file, error: e, crashed: true }, freeInMs) })
        else set({ dialog: { kind: 'locked', file, error: e } })
        return false
      }
      const plans = frameData(e, 'plans')
      if (kind !== 'create' && file !== null && e.code === 'plan.incompatible') {
        const names = Array.isArray(plans)
          ? plans.map((p) => String((p as { name?: unknown }).name ?? ''))
          : []
        set({ dialog: { kind: 'incompatiblePlans', file, plans: names } })
        return false
      }
      if (kind !== 'create' && file !== null && isIncompatibleProject(e)) {
        set({ dialog: { kind: 'incompatible', file, error: e } })
        return false
      }
      set({
        dialog: {
          kind: 'error',
          title: kind === 'recover' ? 'open' : kind,
          error: e,
          ...(kind === 'open' && file !== null ? { file } : {}),
        },
      })
      return false
    }

    const saveTo = async (target: string | undefined, replaceChanged = false): Promise<boolean> => {
      set({ busy: true })
      // the OS dialog already asked before replacing an existing file
      const r = await bridge.call('project.save', {
        ...(target === undefined ? {} : { target, confirm: true }),
        ...(replaceChanged ? { replaceChanged } : {}),
      })
      set({ busy: false })
      if (r.ok) return true
      const file = frameData(r.error, 'file')
      if (r.error.code === 'persist.changed' && typeof file === 'string') {
        const at = frameData(r.error, 'modifiedAt')
        set({
          dialog: {
            kind: 'changed',
            file,
            target,
            keepable: frameData(r.error, 'keepable') === true,
            ...(typeof at === 'string' ? { changedAt: Date.parse(at) } : {}),
          },
        })
      } else set({ dialog: { kind: 'error', title: 'save', error: r.error } })
      return false
    }

    return {
      dialog: null,
      busy: false,
      recoverable: [],
      recoverableAt: 0,
      recent: [],
      recentAt: 0,
      closeDialog() {
        clearTimeout(retryTimer)
        set({ dialog: null })
      },
      newProject() {
        set({ dialog: { kind: 'new' } })
      },
      create(name, unitSystem) {
        return opening('create', null, () =>
          bridge.window.openProject('project.create', { name, unitSystem }),
        )
      },
      async open() {
        const file = await bridge.files.chooseOpen()
        if (file === null) return
        await get().openFile(file)
      },
      async openFile(file) {
        const fileKind = importKindOf(file)
        if (fileKind === 'model' || fileKind === 'drawing') {
          set({ dialog: { kind: 'notProject', file, fileKind } })
          return
        }
        await opening('open', file, () => bridge.window.openProject('project.open', { file }))
      },
      async save() {
        const r = replica.getState()
        if (r.status !== 'open') return false
        if (r.file === null) return get().saveAs()
        return saveTo(undefined)
      },
      async saveAs() {
        const r = replica.getState()
        if (r.status !== 'open') return false
        const target = await bridge.files.chooseSave(r.doc.name)
        if (target === null) return false
        return saveTo(target)
      },
      async replaceChanged() {
        const d = get().dialog
        if (d?.kind !== 'changed') return false
        set({ dialog: null })
        return saveTo(d.target, true)
      },
      async recover(key, action, opts) {
        const d = get().dialog
        const file = d?.kind === 'recovery' ? d.file : null
        await opening('recover', file, () =>
          bridge.window.openProject('project.recovery.resolve', {
            key,
            action,
            ...(action === 'discard' ? { confirm: true } : {}),
            ...(opts?.open === false ? { open: false } : {}),
          }),
        )
      },
      async resetFile(file) {
        await opening('open', file, () =>
          bridge.window.openProject('project.open', { file, reset: true }),
        )
      },
      retryLocked(later) {
        const d = get().dialog
        if (d?.kind !== 'locked') return
        clearTimeout(retryTimer)
        if (!later) {
          void get().openFile(d.file)
          return
        }
        set({ dialog: retryIn(d, LOCK_RETRY_MS) })
      },
      async refreshRecoverable() {
        const r = await bridge.call('project.recovery.list', {})
        if (!r.ok) return
        const projects = (r.value as { projects: RecoverableEntry[] }).projects
        const open = currentKey()
        const at = now()
        set({
          recoverableAt: at,
          recoverable: projects
            .filter((p) => p.key !== open)
            .map((p) => ({
              key: p.key,
              filePath: p.filePath,
              name: p.name,
              parts: p.parts,
              changedAt: p.changedAt === null ? null : Date.parse(p.changedAt),
              freeAt: p.lockedForMs > 0 ? at + p.lockedForMs : null,
            })),
        })
      },
      async refreshRecent() {
        const recent = await bridge.files.recent()
        set({ recent, recentAt: now() })
      },
      async forgetRecent(path) {
        set({ recent: get().recent.filter((p) => p.path !== path) })
        await bridge.files.forgetRecent(path)
        await get().refreshRecent()
      },
    }
  })
  return store
}
