// The project file dialogs (task 3.6): new project, the recovery prompt, a foreign lock ("Retry in
// 2 min") and errors.
// Doc: docs/conventions/ui.md#project-files, #confirmations
import { useEffect, useState } from 'react'
import { useStore } from 'zustand'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { projectMessages as m } from '../../messages/project'
import {
  Icon,
  Button,
  ConfirmDialog,
  Dialog,
  DialogClose,
  ErrorMessage,
  Field,
  FieldInput,
  SegmentedControl,
} from '../../ui'
import { useReplica, useShell } from '../ShellContext'
import type { FilesDialog } from './files'
import { startFromFile } from './start-from-file'
import styles from './Project.module.css'

/** EX2: a newer DFYOM's file, with the version it names; else the code's own text. */
function newerText(e: AppErrorData): string | undefined {
  if (e.code !== 'persist.newer') return undefined
  const by = e.frames.map((f) => f.data?.['savedBy']).find((v) => typeof v === 'string')
  return by === undefined ? undefined : m.failed.newer(String(by))
}

export function ProjectDialogs(): React.JSX.Element | null {
  const shell = useShell()
  const { files } = shell
  const dialog = useStore(files, (s) => s.dialog)
  const hasProject = useReplica().status === 'open'
  const closeDialog = useStore(files, (s) => s.closeDialog)
  // only the dialog that closes: a confirmation's action may already have opened the next one
  const onOpenChange = (open: boolean) => {
    if (!open && files.getState().dialog === dialog) closeDialog()
  }
  if (dialog === null) return null
  switch (dialog.kind) {
    case 'new':
      return <NewProjectDialog onOpenChange={onOpenChange} />
    case 'recovery':
      return <RecoveryDialog keyName={dialog.key} file={dialog.file} onOpenChange={onOpenChange} />
    case 'locked':
      return <LockedDialog onOpenChange={onOpenChange} />
    case 'incompatible':
      return (
        <IncompatibleDialog file={dialog.file} error={dialog.error} onOpenChange={onOpenChange} />
      )
    case 'incompatiblePlans':
      return (
        <ConfirmDialog
          // DF674: it loses work: Cancel is focused first, no key confirms
          enterKey={false}
          open
          onOpenChange={onOpenChange}
          title={m.incompatiblePlans.title(dialog.file.split(/[\\/]/).pop() ?? dialog.file)}
          description={m.incompatiblePlans.description(dialog.plans)}
          confirmLabel={m.incompatiblePlans.reset}
          destructive
          onConfirm={() => void files.getState().resetFile(dialog.file)}
        />
      )
    case 'roughingDropped':
      return (
        <Dialog
          open
          onOpenChange={onOpenChange}
          title={m.roughingDropped.title}
          footer={
            <DialogClose>
              <Button>{m.roughingDropped.close}</Button>
            </DialogClose>
          }
        >
          <p>{m.roughingDropped.description(dialog.parts)}</p>
          {dialog.plans.length > 0 && <p>{m.roughingDropped.plans(dialog.plans)}</p>}
        </Dialog>
      )
    case 'error':
      return (
        <Dialog
          open
          onOpenChange={onOpenChange}
          title={
            dialog.file === undefined
              ? m.failed[dialog.title]
              : m.failed.openFile(nameOf(dialog.file))
          }
          footer={
            <DialogClose>
              <Button>{hasProject ? m.failed.close : m.failed.closeNone}</Button>
            </DialogClose>
          }
        >
          <ErrorMessage error={dialog.error} message={newerText(dialog.error)} />
        </Dialog>
      )
    case 'changed':
      return <ChangedDialog dialog={dialog} onOpenChange={onOpenChange} />
    case 'notProject':
      return (
        <Dialog
          open
          onOpenChange={onOpenChange}
          title={m.notProject.title(nameOf(dialog.file))}
          description={m.notProject.about}
          about={{ label: m.notProject.info, more: { article: 'import' } }}
          footer={
            <>
              <DialogClose>
                <Button>{m.notProject.close}</Button>
              </DialogClose>
              <Button
                variant="primary"
                icon={<Icon name="import" />}
                onClick={() => {
                  const path = dialog.file
                  closeDialog()
                  if (!hasProject) return void startFromFile(shell, path)
                  const ui = shell.ui.getState()
                  ui.setMode('design')
                  ui.requestImport({ path })
                }}
              >
                {m.notProject.import[dialog.fileKind]}
              </Button>
            </>
          }
        />
      )
  }
}

/** The file's name without its folder. */
const nameOf = (file: string) => file.split(/[\\/]/).pop() ?? file

function NewProjectDialog({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const { files } = useShell()
  const busy = useStore(files, (s) => s.busy)
  const [name, setName] = useState<string>(m.newDialog.defaultName)
  const [units, setUnits] = useState<UnitSystem>('mm')
  // an emptied name falls back to the default rather than disabling Create without a reason
  const submit = () => {
    if (!busy) void files.getState().create(name.trim() || m.newDialog.defaultName, units)
  }
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={m.newDialog.title}
      description={m.newDialog.description}
      about={{ label: m.newDialog.info, more: { article: 'projects', anchor: 'starting' } }}
      footer={
        <>
          <DialogClose>
            <Button>{m.newDialog.cancel}</Button>
          </DialogClose>
          <Button
            variant="primary"
            icon={<Icon name="file-new" />}
            disabled={busy}
            onClick={submit}
          >
            {m.newDialog.create}
          </Button>
        </>
      }
    >
      <form
        className={styles['form']}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Field label={m.newDialog.name}>
          <FieldInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={m.newDialog.defaultName}
            autoFocus
            // UX audit 3 M12: the prefilled "Untitled" is selected, so typing replaces it
            onFocus={(e) => e.currentTarget.select()}
          />
        </Field>
        <div className={styles['row']}>
          <span className={styles['caption']} aria-hidden="true">
            {m.newDialog.units}
          </span>
          <SegmentedControl<UnitSystem>
            label={m.newDialog.units}
            options={(['mm', 'inch'] as const).map((u) => ({
              value: u,
              label: m.newDialog.unitNames[u],
            }))}
            value={units}
            onValueChange={setUnits}
          />
        </div>
      </form>
    </Dialog>
  )
}

function RecoveryDialog({
  keyName,
  file,
  onOpenChange,
}: {
  keyName: string
  file: string | null
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const { files } = useShell()
  const busy = useStore(files, (s) => s.busy)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  if (confirmDiscard)
    return (
      <ConfirmDialog
        // DF674: it loses work: Cancel is focused first, no key confirms
        enterKey={false}
        open
        onOpenChange={(o) => {
          if (!o) setConfirmDiscard(false)
        }}
        title={m.recovery.discardTitle(file)}
        description={m.recovery.discardDescription(file !== null)}
        confirmLabel={m.recovery.discard}
        destructive
        onConfirm={() => void files.getState().recover(keyName, 'discard')}
      />
    )
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={m.recovery.title}
      description={m.recovery.description(file)}
      footer={
        <>
          <Button variant="danger" disabled={busy} onClick={() => setConfirmDiscard(true)}>
            {m.recovery.discard}
          </Button>
          <Button
            variant="primary"
            icon={<Icon name="rotate-ccw" />}
            disabled={busy}
            onClick={() => void files.getState().recover(keyName, 'restore')}
          >
            {m.recovery.restore}
          </Button>
        </>
      }
    />
  )
}

/** Pre-alpha reset (hardening B6): the file's data no longer loads. docs/conventions/ui.md#project-files */
function IncompatibleDialog({
  file,
  error,
  onOpenChange,
}: {
  file: string
  error: AppErrorData
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const { files } = useShell()
  const busy = useStore(files, (s) => s.busy)
  const [confirm, setConfirm] = useState(false)
  const name = file.split(/[\\/]/).pop() ?? file
  if (confirm)
    return (
      <ConfirmDialog
        // DF674: it loses work: Cancel is focused first, no key confirms
        enterKey={false}
        open
        onOpenChange={(o) => {
          if (!o) setConfirm(false)
        }}
        title={m.incompatible.confirmTitle(name)}
        description={m.incompatible.confirmDescription}
        confirmLabel={m.incompatible.reset}
        destructive
        onConfirm={() => void files.getState().resetFile(file)}
      />
    )
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={m.incompatible.title}
      description={m.incompatible.description(name)}
      footer={
        <>
          <DialogClose>
            <Button>{m.incompatible.cancel}</Button>
          </DialogClose>
          <Button variant="danger" disabled={busy} onClick={() => setConfirm(true)}>
            {m.incompatible.reset}
          </Button>
        </>
      }
    >
      <ErrorMessage error={error} />
    </Dialog>
  )
}

/** EX4: the file on disk is not the one opened or last saved. docs/conventions/ui.md#project-files */
function ChangedDialog({
  dialog,
  onOpenChange,
}: {
  dialog: Extract<FilesDialog, { kind: 'changed' }>
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const { files } = useShell()
  const busy = useStore(files, (s) => s.busy)
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={m.changed.title(nameOf(dialog.file))}
      description={m.changed.description(dialog.changedAt, dialog.keepable)}
      footer={
        <>
          <DialogClose>
            <Button>{m.changed.cancel}</Button>
          </DialogClose>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => void files.getState().replaceChanged()}
          >
            {m.changed.replace}
          </Button>
          <Button
            variant="primary"
            icon={<Icon name="save" />}
            disabled={busy}
            onClick={() => {
              onOpenChange(false)
              void files.getState().saveAs()
            }}
          >
            {m.changed.saveAs}
          </Button>
        </>
      }
    />
  )
}

function LockedDialog({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void
}): React.JSX.Element | null {
  const { files } = useShell()
  const dialog = useStore(files, (s) => s.dialog)
  const busy = useStore(files, (s) => s.busy)
  const retryAt = dialog?.kind === 'locked' ? dialog.retryAt : undefined
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (retryAt === undefined) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [retryAt])
  if (dialog?.kind !== 'locked') return null
  const waiting = retryAt === undefined ? undefined : Math.max(0, Math.ceil((retryAt - now) / 1000))
  if (dialog.crashed)
    return (
      <Dialog
        open
        onOpenChange={onOpenChange}
        title={m.crashed.title}
        description={m.crashed.description(dialog.file.split(/[\\/]/).pop() ?? dialog.file)}
        footer={
          <>
            <DialogClose>
              <Button>{m.locked.cancel}</Button>
            </DialogClose>
            <Button variant="primary" icon={<Icon name="rotate-ccw" />} disabled>
              {m.start.recoverReadyIn(Math.max(1, waiting ?? 0))}
            </Button>
          </>
        }
      />
    )
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={m.locked.title}
      description={m.locked.description}
      footer={
        <>
          <DialogClose>
            <Button>{m.locked.cancel}</Button>
          </DialogClose>
          <Button
            disabled={busy || waiting !== undefined}
            onClick={() => files.getState().retryLocked(true)}
          >
            {waiting === undefined ? m.locked.retryLater : m.locked.waiting(waiting)}
          </Button>
          <Button
            variant="primary"
            icon={<Icon name="rotate-ccw" />}
            disabled={busy}
            onClick={() => files.getState().retryLocked(false)}
          >
            {m.locked.retry}
          </Button>
        </>
      }
    >
      <ErrorMessage error={dialog.error} />
    </Dialog>
  )
}
