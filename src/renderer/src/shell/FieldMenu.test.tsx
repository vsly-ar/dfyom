import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { quantityFromSource } from '../../../core/expression/quantity'
import { None } from '../../../shared/result'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { Popover, QuantityInput } from '../ui'
import { FieldMenu } from './FieldMenu'

const mm = (source: string) =>
  quantityFromSource(
    source,
    { kind: 'length', defaultUnit: 'mm' },
    { resolve: () => None },
  ).unwrap()

let clip = ''
beforeEach(() => {
  clip = ''
})
afterEach(() => vi.restoreAllMocks())

function show(ui: React.JSX.Element) {
  const r = renderUi(
    <>
      {ui}
      <FieldMenu />
    </>,
  )
  // user-event brings its own clipboard with `setup`
  vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => Promise.resolve(clip))
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation((t) => {
    clip = t
    return Promise.resolve()
  })
  return r
}

const rightClick = (el: HTMLElement) => {
  fireEvent.pointerDown(el, { button: 2 })
  fireEvent.contextMenu(el, { clientX: 10, clientY: 10 })
}
const item = (name: string) => screen.getByRole('menuitem', { name: new RegExp(`^${name}`) })
const closed = () => waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

describe('FieldMenu (DF1192)', () => {
  it('copies a formula from one field and pastes it over the value of another', async () => {
    const commitA = vi.fn()
    const commitB = vi.fn()
    const field = (label: string, source: string, onCommit: () => void) => (
      <QuantityInput
        label={label}
        kind="length"
        defaultUnit="mm"
        stepKind="xy"
        value={mm(source)}
        onCommit={onCommit}
      />
    )
    const { user } = show(
      <>
        {field('Length', '101 + 3.11 mm', commitA)}
        {field('Width', '8', commitB)}
      </>,
    )
    const from = screen.getByLabelText('Length')
    const to = screen.getByLabelText('Width')
    rightClick(from)
    expect(screen.getByRole('menu', { name: 'Edit text' })).toBeInTheDocument()
    await user.click(item('Copy'))
    await closed()
    expect(clip).toBe('101 + 3.11 mm')
    expect(from).toHaveFocus()

    rightClick(to)
    await user.click(item('Paste'))
    await waitFor(() => expect(to).toHaveValue('101 + 3.11 mm'))
    expect(to).toHaveFocus()
    expect(commitB).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(commitB).toHaveBeenCalledOnce()
    expect(commitB.mock.calls[0]![0]).toMatchObject({ source: '101 + 3.11 mm', canonical: 104.11 })
    expect(commitA).not.toHaveBeenCalled()
  })

  it('does not blur the field: a draft stays uncommitted and the selection stays', async () => {
    const onBlur = vi.fn()
    const { user } = show(<input aria-label="Name" defaultValue="Lid plate" onBlur={onBlur} />)
    const name = screen.getByLabelText<HTMLInputElement>('Name')
    await user.click(name)
    name.setSelectionRange(0, 3)
    rightClick(name)
    await user.keyboard('{Escape}')
    await closed()
    expect(name).toHaveFocus()
    expect(onBlur).not.toHaveBeenCalled()
    expect([name.selectionStart, name.selectionEnd]).toEqual([0, 3])
    rightClick(name)
    await user.click(item('Cut'))
    await waitFor(() => expect(name).toHaveValue(' plate'))
    expect(clip).toBe('Lid')
    await user.tab()
    expect(onBlur).toHaveBeenCalledOnce()
  })

  it('a popover around the field stays open', async () => {
    const { user } = show(
      <Popover label="Sizes" content={<input aria-label="Size" defaultValue="4" />}>
        <button>Open</button>
      </Popover>,
    )
    await user.click(screen.getByRole('button', { name: 'Open' }))
    const size = screen.getByLabelText('Size', { selector: 'input' })
    clip = '12'
    rightClick(size)
    await user.click(item('Paste'))
    await waitFor(() => expect(size).toHaveValue('12'))
  })

  it('offers only what can run, and nothing outside text fields', async () => {
    const { user } = show(
      <>
        <input aria-label="Fixed" readOnly defaultValue="5" />
        <input aria-label="Empty" />
        <input aria-label="On" type="checkbox" />
      </>,
    )
    rightClick(screen.getByLabelText('Fixed'))
    expect(item('Cut')).toHaveAttribute('data-disabled')
    expect(item('Copy')).not.toHaveAttribute('data-disabled')
    expect(item('Paste')).toHaveAttribute('data-disabled')
    await expectNoAxeViolations(screen.getByRole('menu'))
    await user.keyboard('{Escape}')
    await closed()
    rightClick(screen.getByLabelText('Empty'))
    expect(item('Cut')).toHaveAttribute('data-disabled')
    expect(item('Paste')).not.toHaveAttribute('data-disabled')
    expect(item('Select all')).toHaveAttribute('data-disabled')
    await user.keyboard('{Escape}')
    await closed()
    rightClick(screen.getByLabelText('On'))
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
