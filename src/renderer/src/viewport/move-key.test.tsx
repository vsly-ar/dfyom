// Spec: docs/conventions/ui.md#move-and-resize-in-the-view-df1190
import { fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { expect, it } from 'vitest'
import { useMoveKey } from './move-key'

function View({ enabled = true }: { enabled?: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const on = useMoveKey(ref, enabled)
  return (
    <>
      <div ref={ref} data-testid="view">
        {on ? 'on' : 'off'}
      </div>
      <p data-testid="beside" />
    </>
  )
}
const view = () => screen.getByTestId('view')
const press = () => fireEvent.keyDown(window, { key: 'Control', ctrlKey: true })

it('is on while Ctrl is held over the view', () => {
  render(<View />)
  press()
  expect(view()).toHaveTextContent('off')
  fireEvent.keyUp(window, { key: 'Control' })
  fireEvent.pointerMove(view())
  press()
  expect(view()).toHaveTextContent('on')
  fireEvent.keyUp(window, { key: 'Control' })
  expect(view()).toHaveTextContent('off')
  // held before the pointer came
  fireEvent.pointerMove(view(), { ctrlKey: true })
  expect(view()).toHaveTextContent('on')
  fireEvent.pointerMove(screen.getByTestId('beside'), { ctrlKey: true })
  expect(view()).toHaveTextContent('off')
})

it('ends with a shortcut, a released key the window missed, and a lost focus', () => {
  render(<View />)
  fireEvent.pointerMove(view())
  press()
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
  expect(view()).toHaveTextContent('off')
  fireEvent.pointerMove(view(), { ctrlKey: true })
  expect(view()).toHaveTextContent('off')
  fireEvent.keyUp(window, { key: 'Control' })
  press()
  expect(view()).toHaveTextContent('on')
  // Shift and Alt go with it
  fireEvent.keyDown(window, { key: 'Alt', ctrlKey: true, altKey: true })
  expect(view()).toHaveTextContent('on')
  fireEvent.pointerMove(view())
  expect(view()).toHaveTextContent('off')
  press()
  fireEvent.blur(window)
  expect(view()).toHaveTextContent('off')
})

it('is off where nothing can move', () => {
  render(<View enabled={false} />)
  fireEvent.pointerMove(view(), { ctrlKey: true })
  press()
  expect(view()).toHaveTextContent('off')
})
