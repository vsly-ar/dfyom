// The remembered sizes of a window's side panels (hardening DF1525), in px: a side panel keeps its
// px when the window's width changes, so a share of the width measured in one window comes back
// wrong in another. One record per panel group (`panelSizes` in the settings), a panel's size
// written when the user changes it. Doc: docs/conventions/ui.md#app-shell (Layout persistence)
import { useCallback, useRef, useState } from 'react'
import type { PanelGroupSizes } from '../ui'
import { useShell } from './ShellContext'

export interface PanelSizes<K extends string> {
  /** The sizes the window's panels mount with: the remembered ones, else the defaults (CSS). */
  readonly start: Readonly<Record<K, string>>
  /** The size a panel comes back with now (CSS): the user's last, else the default. */
  readonly sizeOf: (panel: K) => string
  /** Runs `resize` with the panel's default size and remembers that (a handle's double-click). */
  readonly reset: (panel: K, resize: (size: string) => void) => void
  /** For `PanelGroup`: writes what the user changed; a closed panel keeps its size. */
  readonly onSizesChanged: (sizes: PanelGroupSizes, byUser: boolean) => void
}

export function usePanelSizes<K extends string>(
  group: string,
  defaults: Readonly<Record<K, string>>,
): PanelSizes<K> {
  const { settings } = useShell()
  const [initial] = useState(() => settings.getState().settings.panelSizes[group] ?? {})
  // this window's own: another window's drag does not move its panels
  const own = useRef<Readonly<Record<string, number>>>(initial)
  const resetting = useRef(false)
  const shown = useRef<PanelGroupSizes>({})
  const [start] = useState(
    () =>
      Object.fromEntries(
        Object.entries<string>(defaults).map(([id, size]) => [
          id,
          initial[id] === undefined ? size : `${initial[id]}px`,
        ]),
      ) as Record<K, string>,
  )
  const sizeOf = useCallback(
    (panel: K) => (own.current[panel] === undefined ? defaults[panel] : `${own.current[panel]}px`),
    [defaults],
  )
  const onSizesChanged = useCallback(
    (sizes: PanelGroupSizes, byUser: boolean) => {
      const before = shown.current
      shown.current = sizes
      if (!byUser && !resetting.current) return
      const changed = Object.fromEntries(
        Object.keys(defaults).flatMap((id) => {
          const px = Math.round(sizes[id] ?? 0)
          return px > 0 && px !== Math.round(before[id] ?? 0) ? [[id, px]] : []
        }),
      )
      if (Object.keys(changed).length === 0) return
      own.current = { ...own.current, ...changed }
      // at once: a resize ends once, and a delayed write is lost when the window closes first
      settings.getState().update({ panelSizes: { [group]: changed } })
    },
    [settings, group, defaults],
  )
  const reset = useCallback(
    (panel: K, resize: (size: string) => void) => {
      resetting.current = true
      resize(defaults[panel])
      resetting.current = false
    },
    [defaults],
  )
  return { start, sizeOf, reset, onSizesChanged }
}
