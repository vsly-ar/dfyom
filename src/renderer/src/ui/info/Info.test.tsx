// The plain (i) and InfoSlot (hardening DF228 RL4, docs/conventions/info-tips.md#plain-i).
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPortal } from 'react-dom'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { UiProvider } from '../UiProvider/UiProvider'
import { Info, LabelInfo } from './Info'
import { InfoSlot, useInfoSlot, useInfoSlotHost } from './infoSlot'

const TEXT = 'Home moves each axis to its limit switch.'

describe('Info (plain (i))', () => {
  it('is a Tab stop named "About …", described by its text', async () => {
    const { user } = renderUi(
      <>
        <button type="button">Before</button>
        <Info label="About Homing">{TEXT}</Info>
      </>,
    )
    await user.tab()
    await user.tab()
    const info = screen.getByRole('button', { name: 'About Homing' })
    expect(info).toHaveFocus()
    expect(info).toHaveAccessibleDescription(TEXT)
  })

  it('shows its text on keyboard focus at once and on hover after the tooltip delay', async () => {
    const { user } = renderUi(<Info label="About Homing">{TEXT}</Info>)
    await user.tab()
    expect(await screen.findByRole('tooltip')).toHaveTextContent(TEXT)
    await user.tab()
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const u = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
      await u.hover(screen.getByRole('button', { name: 'About Homing' }))
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(screen.getByRole('tooltip')).toHaveTextContent(TEXT)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a click or Enter shows the text (a press does not hide it, unlike a button tooltip)', async () => {
    const outer = vi.fn()
    const { user } = renderUi(
      // inside a label a click would toggle the control: the (i) keeps the click
      <label onClick={outer}>
        Spindle <Info label="About Spindle">{TEXT}</Info>
      </label>,
    )
    await user.click(screen.getByRole('button', { name: 'About Spindle' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent(TEXT)
    expect(outer).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('tooltip')).toHaveTextContent(TEXT)
  })

  it('Escape closes it and still reaches the capture-phase feed hold (ui.md decision 11)', async () => {
    // MachineToolbar's binding while a job streams: document, capture phase
    const hold = vi.fn()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hold()
    }
    document.addEventListener('keydown', onKey, true)
    try {
      const { user } = renderUi(<Info label="About Homing">{TEXT}</Info>)
      await user.tab()
      expect(await screen.findByRole('tooltip')).toBeInTheDocument()
      await user.keyboard('{Escape}')
      expect(hold).toHaveBeenCalledTimes(1)
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
      expect(screen.getByRole('button', { name: 'About Homing' })).toHaveFocus()
    } finally {
      document.removeEventListener('keydown', onKey, true)
    }
  })

  it('exposes its text under `id` for the control it explains', () => {
    render(
      <UiProvider>
        <button type="button" disabled aria-describedby="why">
          Home
        </button>
        <Info id="why" label="About Status">
          Connect to a machine first.
        </Info>
      </UiProvider>,
    )
    expect(screen.getByRole('button', { name: 'Home' })).toHaveAccessibleDescription(
      'Connect to a machine first.',
    )
  })

  it('LabelInfo: a short label with its sentence behind the (i)', async () => {
    renderUi(
      <LabelInfo label="About Workholding" info="No workholding in this setup.">
        Workholding: none
      </LabelInfo>,
    )
    expect(screen.getByText('Workholding: none')).toBeVisible()
    expect(screen.getByRole('button', { name: 'About Workholding' })).toHaveAccessibleDescription(
      'No workholding in this setup.',
    )
    await expectNoAxeViolations()
  })

  it('has no axe violations, closed and open', async () => {
    const { user } = renderUi(
      <p>
        Homing <Info label="About Homing">{TEXT}</Info>
      </p>,
    )
    await expectNoAxeViolations()
    await user.tab()
    await screen.findByRole('tooltip')
    await expectNoAxeViolations()
  })
})

describe('InfoSlot (ported from cnc-code)', () => {
  function Viewish(): React.JSX.Element | null {
    const slot = useInfoSlot()
    return slot === null ? <span>no slot</span> : createPortal(<span>in the slot</span>, slot)
  }
  function Section(): React.JSX.Element {
    const { slot, el } = useInfoSlotHost()
    return (
      <section aria-label="Homing">
        {slot}
        <InfoSlot value={el}>
          <Viewish />
        </InfoSlot>
      </section>
    )
  }

  it('gives the (i) inside it the slot element; outside a host there is none', async () => {
    render(
      <>
        <Section />
        <Viewish />
      </>,
    )
    expect(await screen.findByText('in the slot')).toBeInTheDocument()
    expect(screen.getByText('in the slot').parentElement).toHaveAttribute('data-info-slot')
    expect(screen.getByText('no slot')).toBeInTheDocument()
    await expectNoAxeViolations()
  })
})
