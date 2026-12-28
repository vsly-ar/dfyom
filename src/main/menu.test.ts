// Menu actions without a window: New / Open open an empty window, other items do nothing.
// Doc: docs/conventions/ui.md#project-files
import { describe, expect, it, vi } from 'vitest'
import { APP_NAME } from '../shared/identity'

const windows = vi.hoisted(() => ({
  list: [] as { isDestroyed(): boolean; webContents: { send: (...a: unknown[]) => void } }[],
}))
vi.mock('electron', () => ({
  app: {},
  Menu: {},
  BrowserWindow: {
    getFocusedWindow: () => null,
    getAllWindows: () => windows.list,
  },
}))

const { menuTemplate, sendMenuAction } = await import('./menu')

describe('menu actions', () => {
  it('without a window, New and Open open an empty one; other items do nothing', () => {
    windows.list = []
    const noWindow = vi.fn()
    sendMenuAction('project.new', noWindow)
    sendMenuAction('project.open', noWindow)
    sendMenuAction('project.save', noWindow)
    sendMenuAction('mode.plan', noWindow)
    expect(noWindow).toHaveBeenCalledTimes(2)
  })

  it('with a window, every item goes to it', () => {
    const send = vi.fn()
    windows.list = [{ isDestroyed: () => false, webContents: { send } }]
    const noWindow = vi.fn()
    sendMenuAction('project.open', noWindow)
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'project.open')
    expect(noWindow).not.toHaveBeenCalled()
  })

  it('goes to the window the target picks (the Library window passes items on)', () => {
    const send = vi.fn()
    const other = { isDestroyed: () => false, webContents: { send } }
    windows.list = []
    sendMenuAction('mode.plan', vi.fn(), () => other as never)
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'mode.plan')
  })

  it('Window → Library opens the Library window with Ctrl/Cmd+Shift+L', () => {
    const openLibrary = vi.fn()
    const template = menuTemplate('darwin', false, { noWindow: vi.fn(), openLibrary })
    const windowMenu = template.find((m) => m.role === 'windowMenu')
    const items = windowMenu?.submenu as {
      label?: string
      accelerator?: string
      click?: () => void
    }[]
    const item = items.find((i) => i.label === 'Library')
    expect(item?.accelerator).toBe('CmdOrCtrl+Shift+L')
    item?.click?.()
    expect(openLibrary).toHaveBeenCalledOnce()
  })

  it('Help → DFYOM Help (F1) sends help.open, or opens the Help window without one (DF229)', () => {
    const send = vi.fn()
    const openHelp = vi.fn()
    const win = {
      isDestroyed: () => false,
      isVisible: () => true,
      isFocused: () => true,
      focus: vi.fn(),
      webContents: { send },
    } as never
    let target: never | undefined = win
    const template = menuTemplate('darwin', false, {
      noWindow: vi.fn(),
      openLibrary: vi.fn(),
      openHelp,
      target: () => target,
    })
    const items = template.find((m) => m.role === 'help')?.submenu as {
      label?: string
      accelerator?: string
      click?: () => void
    }[]
    const help = items[0]
    expect(help).toMatchObject({ label: `${APP_NAME} Help`, accelerator: 'F1' })
    help?.click?.()
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'help.open')
    target = undefined
    help?.click?.()
    expect(openHelp).toHaveBeenCalledOnce()
  })

  it('Help → Open-source licences opens the notices window', () => {
    const openLicences = vi.fn()
    const template = menuTemplate('darwin', false, {
      noWindow: vi.fn(),
      openLibrary: vi.fn(),
      openLicences,
    })
    const items = template.find((m) => m.role === 'help')?.submenu as {
      label?: string
      click?: () => void
    }[]
    items.find((i) => i.label === 'Open-source licences')?.click?.()
    expect(openLicences).toHaveBeenCalledOnce()
  })

  // DF1518: in Run Cmd+Shift+Z goes to work Z zero: the window must know it was the key
  it('Edit → Redo tells the window when macOS took its key, not when the item was chosen', () => {
    const send = vi.fn()
    const target = { isDestroyed: () => false, webContents: { send } } as never
    const redo = (platform: NodeJS.Platform) =>
      (
        menuTemplate(platform, false, {
          noWindow: vi.fn(),
          openLibrary: vi.fn(),
          target: () => target,
        }).find((m) => m.label === 'Edit')?.submenu as {
          label?: string
          accelerator?: string
          click?: (item: unknown, win: unknown, e: object) => void
        }[]
      ).find((i) => i.label === 'Redo')!
    const key = { triggeredByAccelerator: true, metaKey: true, shiftKey: true }
    redo('darwin').click?.(null, null, key)
    expect(send).toHaveBeenLastCalledWith('dfyom:menu.action', 'edit.redo', true)
    // a click, and Return on the highlighted item
    redo('darwin').click?.(null, null, { triggeredByAccelerator: false })
    expect(send).toHaveBeenLastCalledWith('dfyom:menu.action', 'edit.redo')
    redo('darwin').click?.(null, null, { triggeredByAccelerator: true })
    expect(send).toHaveBeenLastCalledWith('dfyom:menu.action', 'edit.redo')
    expect(redo('linux').accelerator).toBe('Ctrl+Y')
  })

  // DF1661: in Run Ctrl/Cmd+G opens Go to: the window must know it was the key
  it('Plan → Generate toolpaths tells the window when it was the key, not when the item was chosen', () => {
    const send = vi.fn()
    const target = { isDestroyed: () => false, webContents: { send } } as never
    for (const [platform, mod] of [
      ['darwin', { metaKey: true }],
      ['linux', { ctrlKey: true }],
      ['win32', { ctrlKey: true }],
    ] as const) {
      const generate = (
        menuTemplate(platform, false, {
          noWindow: vi.fn(),
          openLibrary: vi.fn(),
          target: () => target,
        }).find((m) => m.label === 'Plan')?.submenu as {
          label?: string
          accelerator?: string
          click?: (item: unknown, win: unknown, e: object) => void
        }[]
      ).find((i) => i.label === 'Generate toolpaths')!
      expect(generate.accelerator).toBe('CmdOrCtrl+G')
      generate.click?.(null, null, { triggeredByAccelerator: true, ...mod })
      expect(send).toHaveBeenLastCalledWith('dfyom:menu.action', 'plan.generate', true)
      // a click, and Return on the highlighted item
      generate.click?.(null, null, { triggeredByAccelerator: false })
      expect(send).toHaveBeenLastCalledWith('dfyom:menu.action', 'plan.generate')
      generate.click?.(null, null, { triggeredByAccelerator: true })
      expect(send).toHaveBeenLastCalledWith('dfyom:menu.action', 'plan.generate')
    }
  })

  it('Help → Connect an agent… sends help.connectAgent and brings its window to the front (A4)', () => {
    const send = vi.fn()
    const focus = vi.fn()
    const target = {
      isDestroyed: () => false,
      isVisible: () => true,
      isFocused: () => false,
      focus,
      webContents: { send },
    } as never
    const template = menuTemplate('darwin', false, {
      noWindow: vi.fn(),
      openLibrary: vi.fn(),
      target: () => target,
    })
    const items = template.find((m) => m.role === 'help')?.submenu as {
      label?: string
      click?: () => void
    }[]
    items.find((i) => i.label === 'Connect an agent…')?.click?.()
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'help.connectAgent')
    expect(focus).toHaveBeenCalledOnce()
  })

  it('About DFYOM: Help on every platform and the macOS app menu, one dialog (DF960)', () => {
    type Item = { label?: string; role?: string; submenu?: unknown; click?: () => void }
    const send = vi.fn()
    const focus = vi.fn()
    const openAbout = vi.fn()
    const win = {
      isDestroyed: () => false,
      isVisible: () => true,
      isFocused: () => false,
      focus,
      webContents: { send },
    } as never
    let target: never | undefined = win
    const abouts = (platform: NodeJS.Platform, role: string) => {
      const menu = (
        menuTemplate(platform, false, {
          noWindow: vi.fn(),
          openLibrary: vi.fn(),
          openAbout,
          target: () => target,
        }) as Item[]
      ).find((m) => m.role === role)
      return ((menu?.submenu ?? []) as Item[]).filter((i) => i.label === `About ${APP_NAME}`)
    }
    const items = [
      ...abouts('linux', 'help'),
      ...abouts('win32', 'help'),
      ...abouts('darwin', 'help'),
      ...abouts('darwin', 'appMenu'),
    ]
    expect(items).toHaveLength(4)
    for (const i of items) i.click?.()
    expect(send.mock.calls).toEqual(items.map(() => ['dfyom:menu.action', 'help.about']))
    expect(focus).toHaveBeenCalledTimes(4)
    expect(openAbout).not.toHaveBeenCalled()
    // no project window: the system's panel
    target = undefined
    items[0]?.click?.()
    expect(openAbout).toHaveBeenCalledOnce()
  })

  it('Settings… (Ctrl/Cmd+,): the macOS app menu, else File; it sends app.settings', () => {
    type Item = {
      label?: string
      accelerator?: string
      role?: string
      submenu?: unknown
      click?: () => void
    }
    const find = (items: Item[]) => items.find((i) => i.label === 'Settings…')
    const mac = menuTemplate('darwin', false) as Item[]
    const appMenu = mac.find((m) => m.role === 'appMenu')
    const macItem = find(appMenu?.submenu as Item[])
    expect(macItem?.accelerator).toBe('CmdOrCtrl+,')
    expect(find(mac.find((m) => m.label === 'File')?.submenu as Item[])).toBeUndefined()
    const win = menuTemplate('win32', false) as Item[]
    expect(win.find((m) => m.role === 'appMenu')).toBeUndefined()
    const winItem = find(win.find((m) => m.label === 'File')?.submenu as Item[])
    expect(winItem?.accelerator).toBe('CmdOrCtrl+,')
    const send = vi.fn()
    windows.list = [{ isDestroyed: () => false, webContents: { send } }]
    Object.assign(windows.list[0]!, { isVisible: () => false, isFocused: () => false })
    winItem?.click?.()
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'app.settings')
  })

  it('Settings brings its window to the front unless it is hidden', () => {
    const focus = vi.fn()
    const target = (visible: boolean) =>
      ({
        isDestroyed: () => false,
        isVisible: () => visible,
        isFocused: () => false,
        focus,
        webContents: { send: vi.fn() },
      }) as never
    sendMenuAction('app.settings', vi.fn(), () => target(false))
    expect(focus).not.toHaveBeenCalled()
    sendMenuAction('app.settings', vi.fn(), () => target(true))
    expect(focus).toHaveBeenCalledOnce()
    sendMenuAction('mode.plan', vi.fn(), () => target(true))
    expect(focus).toHaveBeenCalledOnce()
  })

  it('Window → Shape Editor goes to the target window with Ctrl/Cmd+Shift+E', () => {
    const send = vi.fn()
    const win = { isDestroyed: () => false, isVisible: () => false, webContents: { send } }
    const template = menuTemplate('darwin', false, {
      noWindow: vi.fn(),
      openLibrary: vi.fn(),
      target: () => win as never,
    })
    const windowMenu = template.find((m) => m.role === 'windowMenu')
    const items = windowMenu?.submenu as {
      label?: string
      accelerator?: string
      click?: () => void
    }[]
    const item = items.find((i) => i.label === 'Shape Editor')
    expect(item?.accelerator).toBe('CmdOrCtrl+Shift+E')
    item?.click?.()
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'window.shapeEditor')
  })

  it('File → Import… (Ctrl/Cmd+I) sends file.import and brings its window to the front (IM9)', () => {
    const send = vi.fn()
    const focus = vi.fn()
    const win = {
      isDestroyed: () => false,
      isVisible: () => true,
      isFocused: () => false,
      focus,
      webContents: { send },
    }
    const template = menuTemplate('darwin', false, {
      noWindow: vi.fn(),
      openLibrary: vi.fn(),
      target: () => win as never,
    })
    const file = template.find((m) => m.label === 'File')
    const items = file?.submenu as { label?: string; accelerator?: string; click?: () => void }[]
    const item = items.find((i) => i.label === 'Import…')
    expect(item?.accelerator).toBe('CmdOrCtrl+I')
    item?.click?.()
    expect(focus).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'file.import')
  })

  it('File → Close project sends project.close, without a shortcut (DF1527)', () => {
    const send = vi.fn()
    const win = { isDestroyed: () => false, webContents: { send } }
    const template = menuTemplate('linux', false, {
      noWindow: vi.fn(),
      openLibrary: vi.fn(),
      target: () => win as never,
    })
    const items = template.find((m) => m.label === 'File')?.submenu as {
      label?: string
      accelerator?: string
      click?: () => void
    }[]
    const item = items.find((i) => i.label === 'Close project')
    expect(item?.accelerator).toBeUndefined()
    item?.click?.()
    expect(send).toHaveBeenCalledWith('dfyom:menu.action', 'project.close')
  })

  it('File → Open Recent lists the recent projects and clears them (DF114)', () => {
    const open = vi.fn()
    const clear = vi.fn()
    const fileItems = (recent?: Parameters<typeof menuTemplate>[2]) =>
      (menuTemplate('darwin', false, recent).find((m) => m.label === 'File')?.submenu ?? []) as {
        label?: string
        enabled?: boolean
        submenu?: unknown
        click?: () => void
      }[]
    const empty = fileItems().find((i) => i.label === 'Open Recent')
    expect(empty?.enabled).toBe(false)
    const recent = fileItems({
      noWindow: vi.fn(),
      openLibrary: vi.fn(),
      recent: { items: [{ label: 'Lid', path: '/w/Lid.dfyom' }], open, clear },
    }).find((i) => i.label === 'Open Recent')
    const sub = recent?.submenu as { label?: string; click?: () => void }[]
    expect(sub.map((i) => i.label)).toEqual(['Lid', undefined, 'Clear Menu'])
    sub[0]?.click?.()
    sub[2]?.click?.()
    expect(open).toHaveBeenCalledWith('/w/Lid.dfyom')
    expect(clear).toHaveBeenCalledOnce()
  })
})
