// DF1525: the side panels' sizes come back as the user left them (docs/conventions/ui.md#app-shell)
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../../shared/settings'
import { createFakeBridge } from '../test/bridge'
import { createShell, ShellProvider } from './ShellContext'
import { usePanelSizes } from './usePanelSizes'

const DEFAULTS = { navigator: '16rem', inspector: '24rem' } as const

function mountSizes(panelSizes: Record<string, Record<string, number>> = {}) {
  const shell = createShell(createFakeBridge({ ...DEFAULT_SETTINGS, panelSizes }))
  return {
    shell,
    hook: renderHook(() => usePanelSizes('shell', DEFAULTS), {
      wrapper: ({ children }) => <ShellProvider shell={shell}>{children}</ShellProvider>,
    }).result,
  }
}
const saved = (shell: ReturnType<typeof createShell>) =>
  shell.settings.getState().settings.panelSizes['shell']

describe('usePanelSizes', () => {
  it('starts from the remembered px, else from the defaults', () => {
    expect(mountSizes().hook.current.start).toEqual(DEFAULTS)
    expect(mountSizes({ shell: { navigator: 310 } }).hook.current.start).toEqual({
      navigator: '310px',
      inspector: '24rem',
    })
  })

  it('writes at once what the user changed, and only that', () => {
    const { shell, hook } = mountSizes()
    act(() => hook.current.onSizesChanged({ navigator: 256, viewport: 760, inspector: 384 }, false))
    expect(saved(shell)).toBeUndefined()
    act(() =>
      hook.current.onSizesChanged({ navigator: 300.4, viewport: 715.6, inspector: 384 }, true),
    )
    expect(saved(shell)).toEqual({ navigator: 300 })
    expect(hook.current.sizeOf('navigator')).toBe('300px')
    // the mounted panels keep their start size, or the group would lay itself out again
    expect(hook.current.start.navigator).toBe('16rem')
  })

  it('a window that got wider or narrower by itself writes nothing', () => {
    const { shell, hook } = mountSizes({ shell: { navigator: 310, inspector: 500 } })
    act(() => hook.current.onSizesChanged({ navigator: 310, viewport: 700, inspector: 500 }, false))
    act(() => hook.current.onSizesChanged({ navigator: 280, viewport: 400, inspector: 315 }, false))
    expect(saved(shell)).toEqual({ navigator: 310, inspector: 500 })
  })

  it('a panel the user closed keeps its size', () => {
    const { shell, hook } = mountSizes({ shell: { navigator: 310 } })
    act(() => hook.current.onSizesChanged({ navigator: 310, viewport: 700 }, false))
    act(() => hook.current.onSizesChanged({ navigator: 0, viewport: 1010 }, true))
    expect(saved(shell)).toEqual({ navigator: 310 })
    expect(hook.current.sizeOf('navigator')).toBe('310px')
  })

  it('a reset gives the default size and remembers it', () => {
    const { shell, hook } = mountSizes({ shell: { navigator: 310 } })
    act(() => hook.current.onSizesChanged({ navigator: 310, viewport: 700 }, false))
    act(() =>
      hook.current.reset('navigator', (size) => {
        expect(size).toBe('16rem')
        hook.current.onSizesChanged({ navigator: 256, viewport: 754 }, false)
      }),
    )
    expect(saved(shell)).toEqual({ navigator: 256 })
  })
})
