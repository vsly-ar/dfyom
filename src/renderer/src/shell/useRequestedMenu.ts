// QoL DF368: a menu that Edit › Add… (Cmd/Ctrl+Shift+A) opens while its mode is shown. The open
// state is derived from the ui store's `actionRequest` (no effect): a request newer than the last
// one this menu answered, made in this mode, opens it; closing answers it.
// Doc: docs/conventions/ui.md#keyboard-shortcuts
import { useState } from 'react'
import type { AppMode } from '../../../core/modes'
import type { ShellAction } from '../state/ui-store'
import { useUi } from './ShellContext'

export function useRequestedMenu(
  action: ShellAction,
  mode: AppMode,
): readonly [boolean, (open: boolean) => void] {
  const request = useUi((st) => st.actionRequest)
  const [open, setOpen] = useState(false)
  // requests made before the menu was shown are already answered
  const [answered, setAnswered] = useState(() => request?.seq ?? 0)
  const requested =
    request !== null && request.seq > answered && request.action === action && request.mode === mode
  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (request !== null) setAnswered(request.seq)
  }
  return [open || requested, onOpenChange] as const
}
