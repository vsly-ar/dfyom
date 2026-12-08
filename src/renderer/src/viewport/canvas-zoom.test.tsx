import { fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { applyCanvasZoom, useCanvasZoom, type CanvasZoomHandlers } from './canvas-zoom'
import { IS_MAC_WHEEL } from './wheel'

function Canvas(props: { id: string; handlers: CanvasZoomHandlers }) {
  const ref = useRef<HTMLDivElement>(null)
  useCanvasZoom(ref, props.handlers)
  return <div ref={ref} data-testid={props.id} tabIndex={0} />
}

const handlers = (): CanvasZoomHandlers => ({ zoom: vi.fn(), fit: vi.fn() })
const mod = IS_MAC_WHEEL ? { metaKey: true } : { ctrlKey: true }

describe('useCanvasZoom', () => {
  it('Cmd/Ctrl + plus, minus, 0 zoom and fit the canvas under the pointer, else the focused one', () => {
    const a = handlers()
    const b = handlers()
    const { getByTestId, unmount } = render(
      <>
        <Canvas id="a" handlers={a} />
        <Canvas id="b" handlers={b} />
        <input data-testid="field" />
      </>,
    )
    // no canvas is the target: the key is left to the interface zoom
    const free = new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true, ...mod })
    document.body.dispatchEvent(free)
    expect(free.defaultPrevented).toBe(false)

    fireEvent.pointerEnter(getByTestId('a'))
    const taken = new KeyboardEvent('keydown', {
      key: '=',
      bubbles: true,
      cancelable: true,
      ...mod,
    })
    getByTestId('field').dispatchEvent(taken)
    expect(taken.defaultPrevented).toBe(true)
    expect(a.zoom).toHaveBeenCalledWith(1)
    fireEvent.keyDown(document.body, { key: '-', ...mod })
    expect(a.zoom).toHaveBeenLastCalledWith(-1)
    fireEvent.keyDown(document.body, { key: '0', ...mod })
    expect(a.fit).toHaveBeenCalledTimes(1)
    fireEvent.pointerLeave(getByTestId('a'))

    getByTestId('b').focus()
    expect(applyCanvasZoom('in')).toBe(true)
    expect(b.zoom).toHaveBeenCalledWith(1)
    getByTestId('field').focus()
    expect(applyCanvasZoom('in')).toBe(false)
    unmount()
  })

  it('plain + and Alt combinations are not canvas zoom keys', () => {
    const a = handlers()
    const { getByTestId, unmount } = render(<Canvas id="a" handlers={a} />)
    fireEvent.pointerEnter(getByTestId('a'))
    fireEvent.keyDown(document.body, { key: '=' })
    fireEvent.keyDown(document.body, { key: '=', altKey: true, ...mod })
    expect(a.zoom).not.toHaveBeenCalled()
    unmount()
  })
})
