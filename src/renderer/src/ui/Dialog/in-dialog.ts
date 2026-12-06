// Whether a component renders inside a dialog (Dialog, ConfirmDialog, a non-modal card with
// role="dialog"): dialogs keep their sentences, panels show labels with the sentence behind an
// (i) (hardening DF228 RL10, docs/conventions/ui.md#labels-not-sentences-df228). ErrorMessage
// reads it to show its sentence in full inside a dialog.
import { createContext, useContext } from 'react'

export const InDialogContext = createContext(false)

/** True inside a dialog's content. */
export function useInDialog(): boolean {
  return useContext(InDialogContext)
}
