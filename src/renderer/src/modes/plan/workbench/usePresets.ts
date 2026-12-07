// The library's cutting presets for the Presets tab (v0.7 PW12): `library.cuttingPreset.list`,
// read again on each library change; items that do not parse are counted with the files that did
// not load (skipped, the tab's unreadable notice).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw12
import { useEffect, useState } from 'react'
import { parseLibraryItem } from '../../../../../core/library/library-item'
import { libraryCandidate, type PresetCandidate } from '../../../../../core/presets/candidate'
import { useLibraryVersion, useShell } from '../../../shell/ShellContext'

export interface LibraryPresets {
  readonly candidates: readonly PresetCandidate[]
  readonly unreadable: number
}

const EMPTY: LibraryPresets = { candidates: [], unreadable: 0 }

export function useLibraryPresets(): LibraryPresets {
  const { bridge } = useShell()
  const version = useLibraryVersion()
  const [presets, setPresets] = useState<LibraryPresets>(EMPTY)
  useEffect(() => {
    let live = true
    void bridge.call('library.cuttingPreset.list', {}).then((r) => {
      if (!live || !r.ok) return
      const { items, errors } = r.value as { items: unknown[]; errors: unknown[] }
      const candidates: PresetCandidate[] = []
      let bad = errors.length
      for (const raw of items) {
        const item = parseLibraryItem(raw, 'library.cuttingPreset.list')
        const c = item.isOk() ? libraryCandidate(item.unwrap()) : undefined
        if (c === undefined) bad += 1
        else candidates.push(c)
      }
      setPresets({ candidates, unreadable: bad })
    })
    return () => {
      live = false
    }
  }, [bridge, version])
  return presets
}
