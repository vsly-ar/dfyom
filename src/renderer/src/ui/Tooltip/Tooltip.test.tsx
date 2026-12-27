import { readFileSync } from 'node:fs'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { renderUi } from '../../test/render'
import { Dialog } from '../Dialog/Dialog'
import { UiProvider } from '../UiProvider/UiProvider'
import { escapeTakenOnlyByTooltip, Tooltip } from './Tooltip'

describe('Tooltip', () => {
  it('opens on keyboard focus at once and describes its trigger', async () => {
    const { user } = renderUi(
      <Tooltip content="Undo Add pocket (Pocket 2)" shortcut="⌘Z">
        <button type="button">Undo</button>
      </Tooltip>,
    )
    await user.tab()
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip).toHaveTextContent('Undo Add pocket (Pocket 2)⌘Z')
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveAccessibleDescription(
      /Undo Add pocket/,
    )
  })

  it('DF1542: the focus a dialog opens with shows no tip; Tab and hovering do', async () => {
    const { user } = renderUi(
      <Dialog title="Add variable" defaultOpen>
        <Tooltip content="A letter first">
          <input aria-label="Name" />
        </Tooltip>
        <Tooltip content="A number or a formula">
          <input aria-label="Value" />
        </Tooltip>
      </Dialog>,
    )
    const name = screen.getByRole('textbox', { name: 'Name' })
    await waitFor(() => expect(name).toHaveFocus())
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.hover(name)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('A letter first')
    await user.hover(screen.getByRole('heading', { name: 'Add variable' }))
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    await user.tab()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('A number or a formula')
    await user.tab({ shift: true })
    await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent('A letter first'))
  })

  it('opens on hover only after --delay-tooltip (450 ms)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
      render(
        <UiProvider>
          <Tooltip content="Fit">
            <button type="button">F</button>
          </Tooltip>
        </UiProvider>,
      )
      await user.hover(screen.getByRole('button', { name: 'F' }))
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(screen.queryByRole('tooltip')).toBeNull()
      act(() => {
        vi.advanceTimersByTime(200)
      })
      expect(screen.getByRole('tooltip')).toHaveTextContent('Fit')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stays down when focus returns from the dialog its trigger opened (DF48)', async () => {
    function Opener(): React.JSX.Element {
      const [open, setOpen] = useState(false)
      const opener = useRef<HTMLButtonElement>(null)
      return (
        <>
          <Tooltip content="Shapes">
            <button ref={opener} type="button" onClick={() => setOpen(true)}>
              S
            </button>
          </Tooltip>
          <Dialog
            title="Shapes"
            open={open}
            onOpenChange={setOpen}
            onCloseAutoFocus={(e) => {
              e.preventDefault()
              opener.current?.focus()
            }}
          >
            <button type="button">Inside</button>
          </Dialog>
          <button type="button">Other</button>
        </>
      )
    }
    const { user } = renderUi(<Opener />)
    await user.tab()
    await screen.findByRole('tooltip')
    await user.keyboard('{Enter}')
    await screen.findByRole('dialog', { name: 'Shapes' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // focus is back on the trigger, the tooltip stays down
    expect(screen.getByRole('button', { name: 'S' })).toHaveFocus()
    expect(screen.queryByRole('tooltip')).toBeNull()
    // Tab away and back: keyboard focus shows it again
    await user.tab()
    await user.tab({ shift: true })
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Shapes')
  })

  it('a control tooltip shows its one short line under the name and shortcut (DF229)', async () => {
    const { user } = renderUi(
      <Tooltip content="Set X zero" shortcut="Z" line="Current X becomes work X 0 (G54)">
        <button type="button">=0</button>
      </Tooltip>,
    )
    await user.tab()
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip).toHaveTextContent('Set X zeroZCurrent X becomes work X 0 (G54)')
    const content = document.querySelector('[data-line]')!
    expect(content.querySelector('kbd')).toHaveTextContent('Z')
    expect(screen.getByRole('button', { name: '=0' })).toHaveAccessibleDescription(
      /Set X zero.*Current X becomes work X 0/,
    )
  })

  it('closes with Escape', async () => {
    const { user } = renderUi(
      <Tooltip content="Fit">
        <button type="button">F</button>
      </Tooltip>,
    )
    await user.tab()
    await screen.findByRole('tooltip')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it("marks an Escape only a control tooltip took; another handler's or a help tip's is not (DF240 follow-up)", async () => {
    const seen: boolean[] = []
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') seen.push(e.defaultPrevented && escapeTakenOnlyByTooltip(e))
    }
    window.addEventListener('keydown', onKey)
    const { user } = renderUi(
      <>
        <Tooltip content="Fit">
          <button type="button">F</button>
        </Tooltip>
        <Tooltip content="Reverts">
          <input
            aria-label="Text"
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.preventDefault()
            }}
          />
        </Tooltip>
        <Tooltip content="About" hoverable>
          <button type="button">i</button>
        </Tooltip>
      </>,
    )
    // a button's control tooltip; a field that takes Escape itself; a hoverable (help) tooltip
    for (let i = 0; i < 3; i++) {
      await user.tab()
      await screen.findByRole('tooltip')
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    }
    window.removeEventListener('keydown', onKey)
    expect(seen).toEqual([true, false, false])
  })

  describe("a control's tooltip never takes a click (user report 2026-12-06)", () => {
    function Pad({ onMinus }: { onMinus: () => void }): React.JSX.Element {
      return (
        <>
          <Tooltip content="Jog Y+">
            <button type="button">Y+</button>
          </Tooltip>
          <button type="button" onClick={onMinus}>
            Y−
          </button>
        </>
      )
    }
    const content = () => document.querySelector<HTMLElement>('[data-state][data-side]')

    it('takes no pointer events and has no exit animation', async () => {
      const { user } = renderUi(<Pad onMinus={() => undefined} />)
      await user.tab()
      await screen.findByRole('tooltip')
      expect(content()).toHaveAttribute('data-control')
      const css = readFileSync(
        `${process.cwd()}/src/renderer/src/ui/Tooltip/Tooltip.module.css`,
        'utf8',
      )
      const rules = css.replace(/\s+/g, ' ')
      expect(rules).toMatch(/\.content\[data-control\] \{ pointer-events: none; \}/)
      expect(rules).toMatch(
        /\.content\[data-control\]\[data-state='closed'\] \{ animation: none; \}/,
      )
    })

    it('goes at once when the pointer leaves for the neighbour, whose click lands', async () => {
      const minus = vi.fn()
      const { user } = renderUi(<Pad onMinus={minus} />)
      await user.hover(screen.getByRole('button', { name: 'Y+' }))
      await screen.findByRole('tooltip', {}, { timeout: 1000 })
      // the pointer moving onto the tooltip does not keep it (not hoverable)
      await user.hover(content() as HTMLElement)
      expect(screen.queryByRole('tooltip')).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Y−' }))
      expect(minus).toHaveBeenCalledOnce()
    })

    it('goes at once on a press and on any key', async () => {
      const { user } = renderUi(<Pad onMinus={() => undefined} />)
      const plus = screen.getByRole('button', { name: 'Y+' })
      await user.hover(plus)
      await screen.findByRole('tooltip', {}, { timeout: 1000 })
      await user.pointer({ keys: '[MouseLeft>]', target: plus })
      expect(screen.queryByRole('tooltip')).toBeNull()
      await user.pointer({ keys: '[/MouseLeft]', target: plus })
      await user.unhover(plus)
      await user.hover(plus)
      await screen.findByRole('tooltip', {}, { timeout: 1000 })
      await user.keyboard('{ArrowUp}')
      expect(screen.queryByRole('tooltip')).toBeNull()
    })

    it('a hoverable tooltip (the (i), a term) keeps Radix hoverable content', async () => {
      const { user } = renderUi(
        <Tooltip content="Stepdown: 1.5 mm per pass" hoverable>
          <span tabIndex={0}>Stepdown</span>
        </Tooltip>,
      )
      await user.hover(screen.getByText('Stepdown'))
      await screen.findByRole('tooltip', {}, { timeout: 1000 })
      expect(content()).not.toHaveAttribute('data-control')
      await user.hover(content() as HTMLElement)
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
    })
  })

  // DF976: a scroller's `scroll` event comes a frame after it scrolled
  describe('a scroll (DF976)', () => {
    const open = async () => {
      const { user } = renderUi(
        <div data-testid="scroller">
          <Tooltip content="Stepdown: 1.5 mm per pass" hoverable>
            <span tabIndex={0}>Stepdown</span>
          </Tooltip>
        </div>,
      )
      const scroller = screen.getByTestId('scroller')
      scroller.scrollTop = 12
      await user.tab()
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
      return scroller
    }

    it('from before it opened does not close it', async () => {
      const scroller = await open()
      fireEvent.scroll(scroller)
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
    })

    it('of the trigger after it opened closes it', async () => {
      const scroller = await open()
      fireEvent.scroll(scroller)
      scroller.scrollTop = 40
      fireEvent.scroll(scroller)
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    })
  })
})
