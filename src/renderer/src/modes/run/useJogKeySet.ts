// The jog keys in use (DF88; hardening DF677: the custom style's keys from Settings › Hotkeys).
// Doc: docs/conventions/ui.md#jog-hotkeys
import { useMemo } from 'react'
import { useSettings } from '../../shell/ShellContext'
import { jogKeySet, type JogKeySet } from './jog-keys'

/** The jog keys of the app settings: the style, or the custom keys (one object per change). */
export function useJogKeySet(): JogKeySet {
  const style = useSettings((s) => s.settings.jogKeys)
  const custom = useSettings((s) => s.settings.customJogKeys)
  return useMemo(() => jogKeySet(style, custom), [style, custom])
}
