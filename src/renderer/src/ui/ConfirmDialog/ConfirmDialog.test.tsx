import { act, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Button } from '../Button/Button'
import { ConfirmDialog } from './ConfirmDialog'

const props = {
  title: 'Remove plan “Roughing”?',
  description: 'Its toolpaths and export settings are deleted. This cannot be undone.',
  confirmLabel: 'Remove plan',
}

describe('ConfirmDialog', () => {
  it('is an alert dialog naming the item; losing work, Cancel is focused first', async () => {
    const { user } = renderUi(
      <ConfirmDialog
        {...props}
        enterKey={false}
        onConfirm={() => {}}
        trigger={<Button>Remove…</Button>}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Remove…' }))
    const dialog = screen.getByRole('alertdialog', { name: props.title })
    expect(dialog).toHaveAccessibleDescription(props.description)
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Remove plan' })).toHaveAttribute(
      'data-variant',
      'danger',
    )
  })

  it('confirms only through the named action', async () => {
    const onConfirm = vi.fn()
    const { user } = renderUi(<ConfirmDialog {...props} defaultOpen onConfirm={onConfirm} />)
    await user.keyboard('{Escape}')
    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('calls onConfirm and closes', async () => {
    const onConfirm = vi.fn()
    const { user } = renderUi(<ConfirmDialog {...props} defaultOpen onConfirm={onConfirm} />)
    await user.click(screen.getByRole('button', { name: 'Remove plan' }))
    expect(onConfirm).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  // hardening DF674: Enter confirms (the Probe Z? kind), unless the action loses work
  describe('Enter', () => {
    const probe = { title: 'Probe Z?', description: 'The bit moves down.', confirmLabel: 'Probe' }
    const wait = () => act(() => new Promise((r) => setTimeout(r, 20)))

    it('opens focused on itself; Enter presses the confirm action once and closes', async () => {
      const onConfirm = vi.fn()
      const { user } = renderUi(<ConfirmDialog {...probe} defaultOpen onConfirm={onConfirm} />)
      const dialog = await screen.findByRole('alertdialog', { name: 'Probe Z?' })
      await waitFor(() => expect(dialog).toHaveFocus())
      expect(screen.getByRole('button', { name: 'Probe' })).toHaveAttribute(
        'aria-keyshortcuts',
        'Enter',
      )
      // Space presses nothing (no button holds the focus)
      await user.keyboard(' ')
      await wait()
      expect(onConfirm).not.toHaveBeenCalled()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    })

    it('Tab reaches Cancel first; Enter on it cancels, never confirms', async () => {
      const onConfirm = vi.fn()
      const { user } = renderUi(<ConfirmDialog {...probe} defaultOpen onConfirm={onConfirm} />)
      await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveFocus())
      await user.tab()
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
      await wait()
      expect(onConfirm).not.toHaveBeenCalled()
    })

    it('never presses a disabled confirm action; Escape cancels', async () => {
      const onConfirm = vi.fn()
      const { user } = renderUi(
        <ConfirmDialog {...probe} confirmDisabled defaultOpen onConfirm={onConfirm} />,
      )
      await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveFocus())
      await user.keyboard('{Enter}')
      await wait()
      expect(onConfirm).not.toHaveBeenCalled()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('alertdialog')).toBeNull()
    })

    it('enterKey={false}: Enter on the focused Cancel cancels', async () => {
      const onConfirm = vi.fn()
      const { user } = renderUi(
        <ConfirmDialog {...props} enterKey={false} defaultOpen onConfirm={onConfirm} />,
      )
      await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus())
      expect(screen.getByRole('button', { name: 'Remove plan' })).not.toHaveAttribute(
        'aria-keyshortcuts',
      )
      await user.keyboard('{Enter}')
      await wait()
      expect(onConfirm).not.toHaveBeenCalled()
    })
  })

  it('has no axe violations while open', async () => {
    renderUi(<ConfirmDialog {...props} defaultOpen onConfirm={() => {}} />)
    await screen.findByRole('alertdialog')
    await expectNoAxeViolations()
  })
})
