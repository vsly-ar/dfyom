// Hidden runs (`DFYOM_HIDE_WINDOWS=1`): a native dialog has no window to belong to and appeared on
// the developer's desktop (DF1643). Here every dialog of Electron's answers as cancelled instead,
// and the file manager is not opened. A test that wants an answer replaces the method, as before.
// Doc: docs/conventions/testing.md#app-playwright-for-electron
import type { Dialog, MessageBoxOptions, Shell } from 'electron'

/** Replaces the methods that open something on the desktop; `note` is told what was asked for. */
export function installHiddenDialogs(
  dialog: Dialog,
  shell: Pick<Shell, 'showItemInFolder'>,
  note: (what: string) => void,
): void {
  /** The options are the last argument, after an optional window. */
  const options = <T>(args: readonly unknown[]) => (args[args.length - 1] ?? {}) as T
  const response = (args: readonly unknown[]) => options<MessageBoxOptions>(args).cancelId ?? 0
  const instead = <K extends keyof Dialog>(
    name: K,
    answer: (args: readonly unknown[]) => unknown,
  ): void => {
    dialog[name] = ((...args: unknown[]) => {
      note(`dialog.${name}`)
      return answer(args)
    }) as Dialog[K]
  }
  instead('showOpenDialog', () => Promise.resolve({ canceled: true, filePaths: [] }))
  instead('showOpenDialogSync', () => undefined)
  instead('showSaveDialog', () => Promise.resolve({ canceled: true, filePath: '' }))
  instead('showSaveDialogSync', () => '')
  instead('showMessageBox', (args) =>
    Promise.resolve({ response: response(args), checkboxChecked: false }),
  )
  instead('showMessageBoxSync', response)
  instead('showErrorBox', (args) => note(`${String(args[0])}: ${String(args[1])}`))
  instead('showCertificateTrustDialog', () => Promise.resolve())
  shell.showItemInFolder = () => note('shell.showItemInFolder')
}
