// Hardening DF264: under an open serial connection, the connection's library machine against the
// controller's `$$` (read again after every library change and settings write), with
// "Update library machine" (LibraryDiffers.tsx) and, the other way (DF1481), "Write to
// controller…": it only hands the library's values to Machine settings, whose confirmation, backup
// and read-back write them. Doc: docs/modes/run-machine.md#library-machine-differs-df264
import { useEffect, useState } from 'react'
import type { LibraryItemDTO } from '../../../../core/library/library-item'
import type { MachineValuesDTO } from '../../../../core/library/machine.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { libraryMachineChanges, settingsFileText } from '../../../../core/run/grbl/settings-write'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { itemValues } from '../../library/form'
import { runMessages } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import { ErrorMessage } from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { useMachineJog } from './JogPad'
import {
  libraryDiffOf,
  LibraryDiffersNotice,
  type LibraryDiff,
  type PreviewChange,
} from './LibraryDiffers'
import { useControllerRead } from './MachineSettingsGroup'
import { useRun, useRunStore } from './run-store'

const w = runMessages.machineSettings.write

/**
 * Under an open serial connection: the connection's library machine against the controller's
 * `$$`, read again after every library change and every settings write.
 */
export function ConnectionLibraryDiffers({
  doc,
}: {
  doc: ProjectDoc | undefined
}): React.JSX.Element | null {
  const { bridge } = useShell()
  const machineKey = useMachineJog(doc).key
  const [writes, setWrites] = useState(0)
  const machines = useLibraryItems('machine', writes)
  const item = machines?.find((x) => x.id === machineKey) as LibraryItemDTO | undefined
  const controller = useControllerRead()
  const settings = controller?.settings
  const store = useRunStore()
  const state = useRun((s) => s.status.state)
  const job = useRun((s) => s.status.job)
  const serial = useRun((s) => s.status.connection.target === 'serial')
  // the diff of one comparison (machine revision and controller `$$`); another one hides it
  const [read, setRead] = useState<{ key: string; diff: LibraryDiff | undefined } | undefined>()
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const id = item?.id
  const revision = item?.revision
  const text = settings === undefined ? undefined : settingsFileText(settings, '')
  const readKey = `${id}:${revision}:${text}`
  useEffect(() => {
    if (!serial || id === undefined || text === undefined) return
    let live = true
    void bridge.call('library.machine.settings.preview', { id, text }).then((p) => {
      if (!live || !p.ok) return
      setRead({
        key: readKey,
        diff: libraryDiffOf((p.value as { changes: PreviewChange[] }).changes, text),
      })
    })
    return () => {
      live = false
    }
  }, [bridge, serial, id, text, readKey])
  const diff = serial && read?.key === readKey ? read.diff : undefined

  if (diff === undefined || item === undefined) return null
  const update = async () => {
    setBusy(true)
    const r = await bridge.call('library.machine.settings.import', {
      id: item.id,
      revision: item.revision,
      text: diff.text,
      accept: diff.accept,
    })
    setBusy(false)
    if (r.ok) {
      setError(undefined)
      setWrites((n) => n + 1)
    } else setError(r.error)
  }
  const changes =
    settings === undefined
      ? []
      : libraryMachineChanges(settings, itemValues(item) as MachineValuesDTO)
  const write = {
    refusal:
      controller?.libraryMachineId !== item.id
        ? { label: w.otherMachine, info: w.otherMachineHint }
        : state !== 'Idle' || job !== undefined
          ? { label: w.notIdle, info: w.notIdleHint }
          : undefined,
    onWrite: () => store.getState().proposeSettings({ machineId: item.id, changes }),
  }
  return (
    <>
      <LibraryDiffersNotice
        diff={diff}
        busy={busy}
        onUpdate={() => void update()}
        write={changes.length === 0 ? undefined : write}
      />
      {error === undefined ? null : <ErrorMessage error={error} />}
    </>
  )
}
