import { act, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { cssRule } from '../../test/css'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Button } from '../Button/Button'
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog'
import { Checkbox } from '../Checkbox/Checkbox'
import { Dialog, DialogClose, type DialogProps } from './Dialog'
import { PRIMARY_KEY_ARM_MS } from './primary-key'
import { dialogCollision } from './modal-stack'

describe('Dialog', () => {
  it('opens from its trigger, is named and described, and returns focus when closed', async () => {
    const { user } = renderUi(
      <Dialog
        title="Export gCode"
        description="Writes the plan for GRBL."
        trigger={<Button>Export…</Button>}
        footer={
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
        }
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Export…' })
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Export gCode' })
    expect(dialog).toHaveAccessibleDescription('Writes the plan for GRBL.')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('traps focus and closes with Escape', async () => {
    const { user } = renderUi(
      <Dialog title="Tool change" defaultOpen footer={<Button>Continue</Button>}>
        <p>Change to tool 2.</p>
      </Dialog>,
    )
    const cont = screen.getByRole('button', { name: 'Continue' })
    await user.tab()
    expect(cont).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has no axe violations while open', async () => {
    renderUi(
      <Dialog
        title="Export gCode"
        description="Writes the plan."
        defaultOpen
        footer={<Button>Close</Button>}
      />,
    )
    await screen.findByRole('dialog')
    await expectNoAxeViolations()
  })
})

describe('Dialog layout (hardening DF632)', () => {
  const css = 'src/renderer/src/ui/Dialog/Dialog.module.css'

  it('never grows past its width for a wide child: a column of full-width parts, a wrapping footer', () => {
    // UX audit 2026-12-12 H3: four footer buttons widened the 420 px Scratch outline dialog past
    // the window (a sideways scroll bar, the primary button off screen)
    expect(cssRule(css, '.content')).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
    })
    expect(cssRule(css, '.content > *')).toMatchObject({ 'min-width': '0' })
    expect(cssRule(css, '.footer')).toMatchObject({
      'flex-wrap': 'wrap',
      'justify-content': 'flex-end',
    })
  })

  it('scrolls only the body between the title and the footer (UI audit #16, DF392)', () => {
    renderUi(
      <Dialog
        title="Export"
        description="Writes the plan."
        defaultOpen
        footer={<Button>Save</Button>}
      >
        <p>Body</p>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Export' })
    const scroll = dialog.querySelector('[data-dialog-scroll]')!
    // title, the scrolling part (description and body), the footer, in that order
    expect(scroll.parentElement).toBe(dialog)
    expect(scroll).toContainElement(screen.getByText('Writes the plan.'))
    expect(scroll).toContainElement(screen.getByText('Body'))
    expect(scroll).not.toContainElement(screen.getByRole('heading', { name: 'Export' }))
    expect(scroll.nextElementSibling).toHaveAttribute('data-dialog-footer')
    expect(dialog).toHaveAccessibleDescription('Writes the plan.')
    // the dialog clips to its rounded corners; the part between title and footer scrolls
    expect(cssRule(css, '.content')).toMatchObject({ overflow: 'hidden' })
    expect(cssRule(css, '.content > .scroll')).toMatchObject({
      'min-height': '0',
      overflow: 'auto',
      'scrollbar-width': 'thin',
    })
    expect(cssRule(css, '.footer')).not.toHaveProperty('position')
  })

  it('an end-placed dialog stops below the Position table and keeps 360 px in a short window', () => {
    expect(cssRule(css, ".content[data-placement='end']")).toMatchObject({
      bottom: '40px',
      'max-height': 'min(calc(100% - 64px - 40px), max(360px, calc(100% - 300px - 40px)))',
    })
  })
})

describe('a context menu in a modal dialog (design review R21)', () => {
  it('is kept above the dialog footer, free up to the window edge elsewhere', () => {
    renderUi(
      <Dialog
        title="Shapes"
        open
        footer={
          <DialogClose>
            <Button>Done</Button>
          </DialogClose>
        }
      >
        <button type="button">Shape 1</button>
      </Dialog>,
    )
    const row = screen.getByRole('button', { name: 'Shape 1' })
    const dialog = screen.getByRole('dialog', { name: 'Shapes' })
    const footer = dialog.querySelector('[data-dialog-footer]')!
    expect(footer).toContainElement(screen.getByRole('button', { name: 'Done' }))
    footer.getBoundingClientRect = () => ({ height: 44 }) as DOMRect
    // a 420 px dialog centred in a 1024 × 768 window: bound below by the footer, elsewhere by the
    // window's edge less 8 px
    dialog.getBoundingClientRect = () =>
      ({ top: 300, left: 302, right: 722, bottom: 480, height: 180, width: 420 }) as DOMRect
    expect(window.innerWidth).toBe(1024)
    expect(dialogCollision(row)).toEqual({
      boundary: dialog,
      padding: { top: -292, right: -294, bottom: 52, left: -294 },
    })
  })

  it('is free outside a modal dialog', () => {
    renderUi(<button type="button">Shape 1</button>)
    expect(dialogCollision(screen.getByRole('button', { name: 'Shape 1' }))).toBeUndefined()
  })

  // QoL research 2026-12-12 Q3 (hardening DF656): Cmd/Ctrl+Enter presses the footer's primary
  describe('Cmd/Ctrl+Enter', () => {
    /** A field that commits on blur, as the app's fields do, and a primary that reads the value. */
    function Form({
      onCreate,
      enabled = true,
    }: {
      onCreate: (v: string) => void
      enabled?: boolean
    }): React.JSX.Element {
      const [value, setValue] = useState('')
      const [text, setText] = useState('')
      return (
        <Dialog
          title="Stock"
          defaultOpen
          footer={
            <>
              <DialogClose>
                <Button>Cancel</Button>
              </DialogClose>
              <Button
                variant="primary"
                icon={null}
                disabled={!enabled}
                onClick={() => onCreate(value)}
              >
                Create part
              </Button>
            </>
          }
        >
          <label>
            Length
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => setValue(text)}
            />
          </label>
        </Dialog>
      )
    }

    it('commits the focused field, then presses the primary', async () => {
      const onCreate = vi.fn()
      const { user } = renderUi(<Form onCreate={onCreate} />)
      await user.click(screen.getByRole('textbox', { name: 'Length' }))
      await user.keyboard('120{Control>}{Enter}{/Control}')
      await waitFor(() => expect(onCreate).toHaveBeenCalledWith('120'))
      expect(onCreate).toHaveBeenCalledTimes(1)
    })

    it('names the keys on the primary only', () => {
      renderUi(<Form onCreate={() => undefined} />)
      expect(screen.getByRole('button', { name: 'Create part' })).toHaveAttribute(
        'aria-keyshortcuts',
        'Enter Control+Enter',
      )
      expect(screen.getByRole('button', { name: 'Cancel' })).not.toHaveAttribute(
        'aria-keyshortcuts',
      )
    })

    it('never presses a disabled primary', async () => {
      const onCreate = vi.fn()
      const { user } = renderUi(<Form onCreate={onCreate} enabled={false} />)
      await user.click(screen.getByRole('textbox', { name: 'Length' }))
      await user.keyboard('{Control>}{Enter}{/Control}')
      await new Promise((r) => setTimeout(r, 20))
      expect(onCreate).not.toHaveBeenCalled()
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })

    it('answers no confirmation that loses work', async () => {
      const onConfirm = vi.fn()
      const { user } = renderUi(
        <ConfirmDialog
          title="Remove plan?"
          description="Its toolpaths are deleted."
          confirmLabel="Remove plan"
          onConfirm={onConfirm}
          enterKey={false}
          defaultOpen
        />,
      )
      await screen.findByRole('alertdialog')
      await user.keyboard('{Control>}{Enter}{/Control}')
      await new Promise((r) => setTimeout(r, 20))
      expect(onConfirm).not.toHaveBeenCalled()
    })
  })

  // hardening DF674: plain Enter presses the primary where Enter means nothing else
  describe('Enter', () => {
    function Simple({
      onGo,
      enabled = true,
      primaryKey,
      initialFocus,
    }: {
      onGo: () => void
      enabled?: boolean
      primaryKey?: DialogProps['primaryKey']
      initialFocus?: DialogProps['initialFocus']
    }): React.JSX.Element {
      return (
        <Dialog
          title="Probe"
          defaultOpen
          {...(primaryKey === undefined ? {} : { primaryKey })}
          {...(initialFocus === undefined ? {} : { initialFocus })}
          footer={
            <>
              <DialogClose>
                <Button>Cancel</Button>
              </DialogClose>
              <Button variant="primary" icon={null} disabled={!enabled} onClick={onGo}>
                Go
              </Button>
            </>
          }
        >
          <label>
            Length
            <input />
          </label>
          <label>
            Note
            <textarea />
          </label>
          <Checkbox label="Keep open" />
          <p>Plain text</p>
        </Dialog>
      )
    }
    const wait = (ms = 20) => act(() => new Promise((r) => setTimeout(r, ms)))

    it("initialFocus='dialog' focuses the dialog itself; Enter presses the primary once", async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} initialFocus="dialog" />)
      const dialog = await screen.findByRole('dialog', { name: 'Probe' })
      await waitFor(() => expect(dialog).toHaveFocus())
      await user.keyboard('{Enter}')
      await waitFor(() => expect(onGo).toHaveBeenCalledTimes(1))
      await wait()
      expect(onGo).toHaveBeenCalledTimes(1)
    })

    it('on a checkbox Enter is the dialog’s; Space still ticks it', async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} />)
      const box = screen.getByRole('checkbox', { name: 'Keep open' })
      act(() => box.focus())
      await user.keyboard('{Enter}')
      await waitFor(() => expect(onGo).toHaveBeenCalledTimes(1))
      expect(box).not.toBeChecked()
      await user.keyboard(' ')
      expect(box).toBeChecked()
    })

    it('a focused button presses itself, never the primary too', async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} initialFocus="dialog" />)
      const cancel = screen.getByRole('button', { name: 'Cancel' })
      act(() => cancel.focus())
      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await wait()
      expect(onGo).not.toHaveBeenCalled()
    })

    it('a focused primary presses once', async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} />)
      act(() => screen.getByRole('button', { name: 'Go' }).focus())
      await user.keyboard('{Enter}')
      await wait()
      expect(onGo).toHaveBeenCalledTimes(1)
    })

    it('a text area keeps Enter (a new line); a field commits, never presses the primary', async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} />)
      await user.click(screen.getByRole('textbox', { name: 'Note' }))
      await user.keyboard('a{Enter}b')
      expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('a\nb')
      await wait()
      expect(onGo).not.toHaveBeenCalled()
      // a single-line field: Enter is its commit (apply.md#keyboard)
      await user.click(screen.getByRole('textbox', { name: 'Length' }))
      await user.keyboard('5{Enter}')
      await wait()
      expect(onGo).not.toHaveBeenCalled()
    })

    it('never presses a disabled primary', async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} enabled={false} initialFocus="dialog" />)
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
      await user.keyboard('{Enter}')
      await wait()
      expect(onGo).not.toHaveBeenCalled()
    })

    it('primaryKey={false}: no key presses it, and the primary names none', async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} primaryKey={false} initialFocus="dialog" />)
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
      await user.keyboard('{Enter}{Control>}{Enter}{/Control}')
      await wait()
      expect(onGo).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: 'Go' })).not.toHaveAttribute('aria-keyshortcuts')
    })

    it("'armed': no key until PRIMARY_KEY_ARM_MS after it opened, then Enter presses it", async () => {
      const onGo = vi.fn()
      const now = vi.spyOn(performance, 'now')
      const start = 1_000_000
      now.mockReturnValue(start)
      const { user } = renderUi(<Simple onGo={onGo} primaryKey="armed" initialFocus="dialog" />)
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
      await user.keyboard('{Enter}')
      await wait()
      expect(onGo).not.toHaveBeenCalled()
      now.mockReturnValue(start + PRIMARY_KEY_ARM_MS)
      await user.keyboard('{Enter}')
      await waitFor(() => expect(onGo).toHaveBeenCalledTimes(1))
      now.mockRestore()
    })

    it('ignores an auto-repeated Enter', async () => {
      const onGo = vi.fn()
      const { user } = renderUi(<Simple onGo={onGo} initialFocus="dialog" />)
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
      await user.keyboard('{Enter>3/}')
      await wait()
      expect(onGo).toHaveBeenCalledTimes(1)
    })
  })
})
