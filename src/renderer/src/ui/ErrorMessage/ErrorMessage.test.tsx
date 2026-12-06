import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Dialog } from '../Dialog/Dialog'
import { ErrorMessage } from './ErrorMessage'

const IO: AppErrorData = {
  code: 'persist.io',
  message: 'atomic write failed: EACCES',
  issues: [{ path: ['target'], rule: 'readOnly', message: 'the folder is read-only' }],
  frames: [{ where: 'writeFileAtomic' }, { where: 'project.save' }],
}

const ABORTED: AppErrorData = { code: 'op.aborted', message: 'aborted', issues: [], frames: [] }

describe('ErrorMessage', () => {
  it('shows the friendly text as an alert, the details only on request', async () => {
    const { user } = renderUi(<ErrorMessage error={IO} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('The file could not be read or written.')
    expect(screen.queryByText('atomic write failed: EACCES')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByText('atomic write failed: EACCES')).toBeVisible()
    expect(screen.getByText('persist.io')).toBeVisible()
    expect(screen.getByText('writeFileAtomic ← project.save')).toBeVisible()
  })

  it('prefers the catalogue message and offers a retry for retryable errors', async () => {
    const onRetry = vi.fn()
    const { user } = renderUi(
      <ErrorMessage
        error={IO}
        message="Export failed: the folder is read-only. Choose another folder."
        onRetry={onRetry}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Export failed')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  // DF228 RL10: labels, not sentences: a title on screen, the sentence behind its (i)
  it('shows the code’s title with the sentence behind its (i), whole in the alert', () => {
    renderUi(<ErrorMessage error={IO} />)
    const alert = screen.getByRole('alert')
    expect(screen.getByText('File error')).toBeVisible()
    const info = screen.getByRole('button', { name: 'About File error' })
    expect(info).toHaveAccessibleDescription('The file could not be read or written.')
    // the alert announces the whole sentence (visually hidden text beside the title)
    expect(alert).toHaveTextContent('File errorThe file could not be read or written.')
  })

  it('takes the call site’s title, its message behind the (i)', () => {
    renderUi(<ErrorMessage error={IO} title="Export failed" message="The folder is read-only." />)
    expect(screen.getByText('Export failed')).toBeVisible()
    expect(screen.getByRole('button', { name: 'About Export failed' })).toHaveAccessibleDescription(
      'The folder is read-only.',
    )
  })

  it('shows the sentence in full inside a dialog', () => {
    renderUi(
      <Dialog title="Import" open>
        <ErrorMessage error={IO} />
      </Dialog>,
    )
    expect(screen.getByText('The file could not be read or written.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'About File error' })).toBeNull()
  })

  it('copies the details for bug reports', async () => {
    const { user } = renderUi(<ErrorMessage error={IO} />)
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await user.click(screen.getByRole('button', { name: 'Details' }))
    await user.click(screen.getByRole('button', { name: 'Copy details' }))
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"code": "persist.io"'))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('shows a cancellation neutrally, as a status', () => {
    renderUi(<ErrorMessage error={ABORTED} />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('The operation was cancelled.')
  })

  it('has no axe violations, details open', async () => {
    const { user } = renderUi(<ErrorMessage error={IO} onRetry={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Details' }))
    await expectNoAxeViolations()
  })
})
