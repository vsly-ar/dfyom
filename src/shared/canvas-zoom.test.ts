import { describe, expect, it } from 'vitest'
import { canvasZoomKey, type ZoomKeyLike } from './canvas-zoom'

const key = (k: string, mods: Partial<ZoomKeyLike> = {}): ZoomKeyLike => ({
  key: k,
  ctrl: false,
  meta: false,
  alt: false,
  shift: false,
  ...mods,
})

describe('canvasZoomKey', () => {
  it('Cmd on macOS: = and + zoom in, - and _ out, 0 fits, on the number pad too', () => {
    expect(canvasZoomKey(key('=', { meta: true }), true)).toBe('in')
    expect(canvasZoomKey(key('+', { meta: true }), true)).toBe('in')
    expect(canvasZoomKey(key('-', { meta: true }), true)).toBe('out')
    expect(canvasZoomKey(key('_', { meta: true }), true)).toBe('out')
    expect(canvasZoomKey(key('0', { meta: true }), true)).toBe('fit')
    expect(canvasZoomKey(key('+', { meta: true, code: 'NumpadAdd' }), true)).toBe('in')
    expect(canvasZoomKey(key('-', { meta: true, code: 'NumpadSubtract' }), true)).toBe('out')
  })

  it('Ctrl elsewhere; the other modifier, Alt or no modifier are not ours', () => {
    expect(canvasZoomKey(key('=', { ctrl: true }), false)).toBe('in')
    expect(canvasZoomKey(key('=', { ctrl: true }), true)).toBeUndefined()
    expect(canvasZoomKey(key('=', { meta: true }), false)).toBeUndefined()
    expect(canvasZoomKey(key('=', { meta: true, ctrl: true }), true)).toBeUndefined()
    expect(canvasZoomKey(key('=', { meta: true, alt: true }), true)).toBeUndefined()
    expect(canvasZoomKey(key('='), true)).toBeUndefined()
    expect(canvasZoomKey(key('s', { meta: true }), true)).toBeUndefined()
  })

  it('Shift+0 is not 0: Go to work zero in Run (DF1518)', () => {
    const shift = { ctrl: true, shift: true }
    expect(canvasZoomKey(key(')', { ...shift, code: 'Digit0' }), false)).toBeUndefined()
    // a layout that types 0 with Shift, and the number pad
    expect(canvasZoomKey(key('0', { ...shift, code: 'Digit0' }), false)).toBeUndefined()
    expect(canvasZoomKey(key('Insert', { ...shift, code: 'Numpad0' }), false)).toBeUndefined()
    expect(canvasZoomKey(key('+', shift), false)).toBe('in')
  })
})
