// DF1643: a hidden run opens nothing on the desktop: every native dialog answers as cancelled.
// Doc: docs/conventions/testing.md#app-playwright-for-electron
import type { Dialog, Shell } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { installHiddenDialogs } from './hidden-dialogs'

describe('native dialogs in a hidden run (DF1643)', () => {
  it('answer as cancelled, never reach Electron, and can still be replaced by a test', async () => {
    const native = vi.fn()
    const names = [
      'showOpenDialog',
      'showOpenDialogSync',
      'showSaveDialog',
      'showSaveDialogSync',
      'showMessageBox',
      'showMessageBoxSync',
      'showErrorBox',
      'showCertificateTrustDialog',
    ] as const
    const dialog = Object.fromEntries(names.map((n) => [n, native])) as unknown as Dialog
    const shell = { showItemInFolder: native } as unknown as Shell
    const note = vi.fn<(what: string) => void>()
    installHiddenDialogs(dialog, shell, note)

    expect(await dialog.showOpenDialog({})).toEqual({ canceled: true, filePaths: [] })
    expect((await dialog.showSaveDialog({ title: 'Export gCode' })).canceled).toBe(true)
    const question = { message: 'Quit?', buttons: ['Quit', 'Cancel'], cancelId: 1 }
    expect((await dialog.showMessageBox(question)).response).toBe(1)
    expect(dialog.showMessageBoxSync(question)).toBe(1)
    dialog.showErrorBox('Failed', 'no disk')
    shell.showItemInFolder('/tmp/a.nc')
    expect(native).not.toHaveBeenCalled()
    expect(note).toHaveBeenCalledWith('dialog.showSaveDialog')
    expect(note).toHaveBeenCalledWith('Failed: no disk')

    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: '/tmp/b.nc' })
    expect((await dialog.showSaveDialog({})).filePath).toBe('/tmp/b.nc')
  })
})
