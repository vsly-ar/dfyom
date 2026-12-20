// Hardening DF231: the Library window machine's Controller tab: the controller's `$$` the machine
// keeps (captured on a serial connect when it changed, or by Import $$…), read-only and viewable
// offline: the capture's date and port, the `$I` block when the handshake had it, and Run's
// controller settings table with the rows that differ from the machine's saved values marked.
// Empty state "Not captured" with its (i).
// Doc: docs/conventions/ui-library-window.md#controller-settings-df231
import { useMemo } from 'react'
import type { LibraryItemApiDTO } from '../../../core/library/tool-api'
import type { MachineValuesDTO } from '../../../core/library/machine.dto'
import { controllerSettingsTable } from '../../../core/run/grbl/settings-catalog'
import { libraryMessages } from '../messages/library'
import { ControllerInfo, ControllerSettingsTable } from '../modes/run/ControllerSettingsTable'
import { LabelInfo } from '../ui'
import { itemValues } from './form'

const t = libraryMessages.window.keptSettings

/** The stored machine (the listing's DTO, not the draft): its snapshot and saved values. */
export function KeptControllerSettings({
  item,
}: {
  item: LibraryItemApiDTO | undefined
}): React.JSX.Element {
  const kept = item?.kind === 'machine' ? item.controllerSettings : undefined
  const rows = useMemo(
    () =>
      item === undefined || kept === undefined
        ? undefined
        : controllerSettingsTable(kept.settings, itemValues(item) as MachineValuesDTO),
    [item, kept],
  )
  if (kept === undefined || rows === undefined)
    return (
      <div data-controller-kept="none">
        <LabelInfo label={libraryMessages.machine.about(t.none)} info={t.noneHint}>
          {t.none}
        </LabelInfo>
      </div>
    )
  const date = new Date(kept.capturedAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return (
    <div data-controller-kept={kept.source}>
      {kept.version === undefined ? null : (
        <ControllerInfo
          build={{
            version: kept.version,
            ...(kept.label === undefined ? {} : { label: kept.label }),
            ...(kept.build === undefined ? {} : { options: kept.build }),
          }}
        />
      )}
      <ControllerSettingsTable
        rows={rows}
        hint={t.hint}
        caption={
          kept.source === 'import'
            ? t.imported(date)
            : kept.source === 'write'
              ? t.written(date, kept.port)
              : t.read(date, kept.port)
        }
      />
    </div>
  )
}
