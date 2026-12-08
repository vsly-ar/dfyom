import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { on: vi.fn() } }))

const { canvasZoomOfInput } = await import('./canvas-zoom')

const input = (key: string, mods: { meta?: boolean; control?: boolean } = {}) => ({
  type: 'keyDown' as const,
  key,
  code: '',
  control: mods.control ?? false,
  meta: mods.meta ?? false,
  alt: false,
})

describe('canvasZoomOfInput', () => {
  it('takes Cmd/Ctrl + plus, minus, 0 only while a canvas is the target', () => {
    expect(canvasZoomOfInput(input('=', { meta: true }), true, true)).toBe('in')
    expect(canvasZoomOfInput(input('-', { control: true }), false, true)).toBe('out')
    expect(canvasZoomOfInput(input('0', { meta: true }), true, true)).toBe('fit')
    // no canvas under the pointer or focused: the View menu's interface zoom
    expect(canvasZoomOfInput(input('=', { meta: true }), true, false)).toBeUndefined()
  })

  it('ignores key-up and other keys', () => {
    expect(
      canvasZoomOfInput({ ...input('=', { meta: true }), type: 'keyUp' }, true, true),
    ).toBeUndefined()
    expect(canvasZoomOfInput(input('s', { meta: true }), true, true)).toBeUndefined()
  })
})
