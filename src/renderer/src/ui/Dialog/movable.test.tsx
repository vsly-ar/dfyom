// Hardening DF990: dialogs and floating panels move by their title row or Alt + arrows and stay in
// the window. jsdom lays nothing out: the box is given, the offset read from `translate`.
// Doc: docs/conventions/ui.md#moving-a-dialog-df990
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderUi } from '../../test/render'
import { ConfirmDialog, Dialog, FloatingPanel, FloatingPanelTitle, MinimizedPanel } from '..'
import { UiProvider } from '../UiProvider/UiProvider'
import { clampOffset, MOVE_HANDLE } from './movable'

const HOME = { left: 300, top: 200, width: 400, height: 300 }
const WINDOW = { width: 1000, height: 800 }

const offsetOf = (el: HTMLElement) => {
  const [x = 0, y = 0] = el.style.getPropertyValue('translate').split(' ').map(parseFloat)
  return { x: x || 0, y: y || 0 }
}

/** Every box is HOME plus the element's own offset, in a 1000 × 800 window. */
function layOut() {
  vi.stubGlobal('innerWidth', WINDOW.width)
  vi.stubGlobal('innerHeight', WINDOW.height)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const o = offsetOf(this)
    return new DOMRect(HOME.left + o.x, HOME.top + o.y, HOME.width, HOME.height)
  })
}

function drag(on: Element, dx: number, dy: number) {
  const at = { pointerId: 1, button: 0 }
  fireEvent.pointerDown(on, { ...at, clientX: 400, clientY: 210 })
  fireEvent.pointerMove(window, { ...at, clientX: 400 + dx, clientY: 210 + dy })
  fireEvent.pointerUp(window, { ...at, clientX: 400 + dx, clientY: 210 + dy })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('clampOffset', () => {
  it('keeps the box in the window, and the title of one that is too large', () => {
    expect(clampOffset({ x: 50, y: -40 }, HOME, WINDOW)).toEqual({ x: 50, y: -40 })
    expect(clampOffset({ x: 900, y: 900 }, HOME, WINDOW)).toEqual({ x: 292, y: 292 })
    expect(clampOffset({ x: -900, y: -900 }, HOME, WINDOW)).toEqual({ x: -292, y: -192 })
    expect(clampOffset({ x: 0, y: -900 }, HOME, WINDOW, 56).y).toBe(-144)
    const large = { left: 0, top: 0, width: 1200, height: 900 }
    expect(clampOffset({ x: 99, y: 99 }, large, WINDOW)).toEqual({ x: 8, y: 8 })
  })
})

describe('a modal dialog', () => {
  it('follows its title, not its body or its buttons, and opens at its own place again', () => {
    layOut()
    const dialog = (open: boolean) => (
      <Dialog
        open={open}
        title="Export"
        minimize={{ label: 'Minimize', line: 'x', onMinimize: () => {} }}
      >
        <p>Body</p>
      </Dialog>
    )
    const { rerender } = renderUi(dialog(true))
    const box = () => screen.getByRole('dialog', { name: 'Export' })
    drag(screen.getByText('Export'), 60, -30)
    expect(offsetOf(box())).toEqual({ x: 60, y: -30 })
    drag(screen.getByText('Body'), 50, 50)
    drag(screen.getByRole('button', { name: 'Minimize' }), 50, 50)
    expect(offsetOf(box())).toEqual({ x: 60, y: -30 })
    // dropped past the edge it stays inside; a second drag starts from where it is
    drag(screen.getByText('Export'), 5000, 0)
    expect(offsetOf(box())).toEqual({ x: 292, y: -30 })
    drag(screen.getByText('Export'), -10, 0)
    expect(offsetOf(box())).toEqual({ x: 282, y: -30 })
    rerender(<UiProvider>{dialog(false)}</UiProvider>)
    rerender(<UiProvider>{dialog(true)}</UiProvider>)
    expect(offsetOf(box())).toEqual({ x: 0, y: 0 })
  })

  it('comes back inside when the window gets smaller; one never moved is left to its CSS', () => {
    layOut()
    renderUi(
      <Dialog open title="Export">
        <p>Body</p>
      </Dialog>,
    )
    const box = screen.getByRole('dialog', { name: 'Export' })
    act(() => void window.dispatchEvent(new Event('resize')))
    expect(box.style.getPropertyValue('translate')).toBe('')
    drag(screen.getByText('Export'), 292, 0)
    vi.stubGlobal('innerWidth', 800)
    act(() => void window.dispatchEvent(new Event('resize')))
    expect(offsetOf(box).x).toBe(92)
  })

  it('moves with Alt + arrows, but not from a field or a list that took the key', () => {
    layOut()
    renderUi(
      <Dialog open title="Export">
        <input aria-label="Name" />
        <button type="button" onKeyDown={(e) => e.preventDefault()}>
          Row
        </button>
      </Dialog>,
    )
    const box = screen.getByRole('dialog', { name: 'Export' })
    const outside = vi.fn()
    window.addEventListener('keydown', outside)
    fireEvent.keyDown(box, { key: 'ArrowRight', altKey: true })
    fireEvent.keyDown(box, { key: 'ArrowUp', altKey: true })
    window.removeEventListener('keydown', outside)
    expect(offsetOf(box)).toEqual({ x: 24, y: -24 })
    expect(outside).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'ArrowRight' })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowRight', altKey: true })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Row' }), {
      key: 'ArrowRight',
      altKey: true,
    })
    expect(offsetOf(box)).toEqual({ x: 24, y: -24 })
  })

  it('a dialog opened from it moves alone', () => {
    layOut()
    renderUi(
      <Dialog open title="Outer">
        <Dialog open title="Inner">
          <p>Body</p>
        </Dialog>
      </Dialog>,
    )
    drag(screen.getByText('Inner'), 40, 0)
    expect(offsetOf(screen.getByRole('dialog', { name: 'Inner' })).x).toBe(40)
    expect(offsetOf(screen.getByText('Outer').closest<HTMLElement>('[role="dialog"]')!).x).toBe(0)
  })

  it('a confirmation too; Enter still confirms', async () => {
    layOut()
    const confirmed = vi.fn()
    renderUi(
      <ConfirmDialog
        open
        title="Home?"
        description="It moves."
        confirmLabel="Home"
        onConfirm={confirmed}
      />,
    )
    const box = screen.getByRole('alertdialog')
    drag(screen.getByText('Home?'), 30, 20)
    fireEvent.keyDown(box, { key: 'ArrowDown', altKey: true })
    expect(offsetOf(box)).toEqual({ x: 30, y: 44 })
    expect(confirmed).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(confirmed).toHaveBeenCalledOnce())
  })
})

describe('floating panels', () => {
  it('the jog window stays under the toolbar and opens where it was left', () => {
    layOut()
    const panel = (open: boolean) => (
      <FloatingPanel open={open} onOpenChange={() => {}} remember="test-jog">
        <div {...MOVE_HANDLE}>
          <FloatingPanelTitle>Jog</FloatingPanelTitle>
        </div>
      </FloatingPanel>
    )
    const { rerender } = renderUi(panel(true))
    drag(screen.getByText('Jog'), -100, -900)
    expect(offsetOf(screen.getByRole('dialog', { name: 'Jog' }))).toEqual({ x: -100, y: -144 })
    rerender(<UiProvider>{panel(false)}</UiProvider>)
    rerender(<UiProvider>{panel(true)}</UiProvider>)
    expect(offsetOf(screen.getByRole('dialog', { name: 'Jog' }))).toEqual({ x: -100, y: -144 })
  })

  it('the minimized panel moves by its title and by key from its button', () => {
    layOut()
    const open = vi.fn()
    renderUi(<MinimizedPanel title="Tool change 2" icon="pause" openLabel="Open" onOpen={open} />)
    const box = screen.getByRole('group', { name: 'Tool change 2' })
    drag(screen.getByText('Tool change 2'), 10, 20)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Open' }), {
      key: 'ArrowLeft',
      altKey: true,
    })
    expect(offsetOf(box)).toEqual({ x: -14, y: 20 })
    expect(open).not.toHaveBeenCalled()
  })
})
