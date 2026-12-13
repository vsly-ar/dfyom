// QuantityInput inside a modal Dialog (design review R20): the dialog's focus trap sends the focus
// back to the field when it leaves the dialog, and that return must not open the adjust panel
// again (it reopened on every blur, and e2e had to Tab out of the field instead of clicking on).
// Doc: docs/conventions/ui.md#field (adjust panel)
import { act, screen, waitFor } from '@testing-library/react'
import { PointerEventsCheckLevel, userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { quantityFromSource } from '../../../../core/expression/quantity'
import type { Quantity } from '../../../../core/quantity/quantity'
import { None } from '../../../../shared/result'
import { cssRule } from '../../test/css'
import { renderUi } from '../../test/render'
import { Dialog } from '../Dialog/Dialog'
import { QuantityInput } from './QuantityInput'

const q = (source: string): Quantity =>
  quantityFromSource(
    source,
    { kind: 'length', defaultUnit: 'mm' },
    { resolve: () => None },
  ).unwrap()

function Host({ onOpenChange }: { onOpenChange?: (open: boolean) => void }): React.JSX.Element {
  const [value, setValue] = useState<Quantity>(q('3'))
  return (
    <>
      <button type="button">Outside</button>
      <Dialog
        title="Offset Shape 1"
        description="A new shape at this distance."
        open
        {...(onOpenChange ? { onOpenChange } : {})}
      >
        <QuantityInput
          label="Distance"
          kind="length"
          defaultUnit="mm"
          stepKind="xy"
          value={value}
          onCommit={setValue}
        />
        <button type="button">Inward</button>
      </Dialog>
    </>
  )
}

const CSS = 'src/renderer/src/ui/QuantityInput/QuantityInput.module.css'

const panel = () => screen.queryByRole('dialog', { name: 'Adjust Distance' })

describe('QuantityInput in a modal dialog (R20)', () => {
  it('a focus the trap brings back does not reopen the adjust panel; a click on the field does', async () => {
    const { user } = renderUi(<Host />)
    const input = screen.getByRole('combobox', { name: 'Distance' })
    await user.click(input)
    expect(panel()).not.toBeNull()
    // the focus leaves the dialog (a click on the window's frame, another layer): the trap
    // returns it to the field at once
    act(() => screen.getByRole('button', { name: 'Outside', hidden: true }).focus())
    expect(input).toHaveFocus()
    await waitFor(() => expect(panel()).toBeNull())
    // the field's own click opens it again
    await user.click(input)
    expect(panel()).not.toBeNull()
  })

  it('a blur with no target that comes straight back (the trap) leaves the panel closed', async () => {
    const { user } = renderUi(<Host />)
    const input = screen.getByRole('combobox', { name: 'Distance' })
    await user.click(input)
    expect(panel()).not.toBeNull()
    act(() => {
      input.blur()
      input.focus()
    })
    expect(input).toHaveFocus()
    expect(panel()).toBeNull()
  })

  it('the trap’s return is told from the user’s focus however long the blur takes (a loaded machine)', async () => {
    const { user } = renderUi(<Host />)
    const input = screen.getByRole('combobox', { name: 'Distance' })
    await user.click(input)
    expect(panel()).not.toBeNull()
    // slow on purpose, after the field's blur (React's listener below the body) and before the
    // trap's return (its listener on the document)
    const slow = () => {
      const end = performance.now() + 80
      while (performance.now() < end);
    }
    document.body.addEventListener('focusout', slow)
    try {
      act(() => screen.getByRole('button', { name: 'Outside', hidden: true }).focus())
    } finally {
      document.body.removeEventListener('focusout', slow)
    }
    expect(input).toHaveFocus()
    await waitFor(() => expect(panel()).toBeNull())
  })

  it('Tab to another control in the dialog and back opens it as before', async () => {
    const { user } = renderUi(<Host />)
    const input = screen.getByRole('combobox', { name: 'Distance' })
    await user.click(input)
    await user.keyboard('{Escape}')
    expect(panel()).toBeNull()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Inward' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(input).toHaveFocus()
    expect(panel()).not.toBeNull()
  })

  it('portals the panel above the dialog: a press in it keeps the dialog open (DF245)', async () => {
    const onOpenChange = vi.fn()
    const { user } = renderUi(<Host onOpenChange={onOpenChange} />)
    const input = screen.getByRole('combobox', { name: 'Distance' })
    await user.click(input)
    const adjust = panel()
    expect(adjust).not.toBeNull()
    const dialog = screen.getByRole('dialog', { name: 'Offset Shape 1' })
    expect(dialog.contains(adjust)).toBe(false)
    // the modal dialog turns pointer events off on the body; the panel turns them back on (jsdom
    // applies no stylesheet, so the rule is read and the press made past the check)
    expect(cssRule(CSS, '.panel')).toMatchObject({ 'pointer-events': 'auto' })
    const press = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never })
    await press.click(screen.getByRole('button', { name: 'Increase' }))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(input).toHaveFocus()
    expect(input).toHaveValue('4')
  })

  it('Ctrl+down moves focus into the portalled panel; the trap lets it (DF245)', async () => {
    const { user } = renderUi(<Host />)
    const input = screen.getByRole('combobox', { name: 'Distance' })
    await user.click(input)
    await user.keyboard('{Escape}')
    expect(panel()).toBeNull()
    await user.keyboard('{Control>}{ArrowDown}{/Control}')
    await waitFor(() => expect(screen.getAllByRole('radio')[0]).toHaveFocus())
    await user.keyboard('{Escape}')
    expect(input).toHaveFocus()
  })
})
