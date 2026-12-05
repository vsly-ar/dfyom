// The active (i) (hardening DF228 RL5, docs/conventions/info-tips.md#active-i). RL6: an open view
// closes when its scope (the mode's selection) changes.
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { UiProvider } from '../UiProvider/UiProvider'
import type { ActiveView } from './ActiveInfo'
import { Info } from './Info'
import { InfoChoicesProvider, InfoScope, InfoSlot, useInfoSlotHost } from './infoSlot'

const TEXT = 'Home moves each axis to its limit switch.'

function Section({
  views,
  choices = {},
  onChoose = () => {},
}: {
  views: readonly ActiveView[]
  choices?: Record<string, string>
  onChoose?: (c: Record<string, string>) => void
}): React.JSX.Element {
  const host = useInfoSlotHost()
  const [picked, setPicked] = useState(choices)
  return (
    <InfoChoicesProvider
      choices={picked}
      choose={(c) => {
        setPicked(c)
        onChoose(c)
      }}
    >
      <section aria-label="Homing">
        <h3>
          Homing
          <InfoSlot value={host.el}>
            <Info label="About Homing" infoId="run.homing" active={views}>
              {TEXT}
            </Info>
          </InfoSlot>
        </h3>
        <div data-testid="slot-host">{host.slot}</div>
        <button type="button">After</button>
      </section>
    </InfoChoicesProvider>
  )
}

const cycle: ActiveView = { kind: 'anim', label: 'Homing cycle', render: () => <p>cycle body</p> }
const sketch: ActiveView = { kind: 'sketch', label: 'Plate', render: () => <p>plate body</p> }

describe('ActiveInfo', () => {
  it('opens its view in the slot on a click and closes it on a second click', async () => {
    const { user } = renderUi(<Section views={[cycle]} />)
    const info = screen.getByRole('button', { name: 'About Homing' })
    expect(info).toHaveAttribute('aria-expanded', 'false')
    expect(info).not.toHaveAttribute('aria-haspopup')
    expect(info).toHaveAccessibleDescription(TEXT)
    await user.click(info)
    const view = screen.getByRole('group', { name: 'Homing cycle' })
    expect(screen.getByTestId('slot-host')).toContainElement(view)
    expect(view).toHaveTextContent('cycle body')
    expect(info).toHaveAttribute('aria-expanded', 'true')
    await expectNoAxeViolations()
    await user.click(info)
    expect(info).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(screen.queryByText('cycle body')).toBeNull())
  })

  it('opens on Enter and closes on Escape from inside the view, the focus back on the (i)', async () => {
    const { user } = renderUi(<Section views={[cycle]} />)
    const info = screen.getByRole('button', { name: 'About Homing' })
    info.focus()
    await user.keyboard('{Enter}')
    const close = screen.getByRole('button', { name: /close homing cycle/i })
    close.focus()
    await user.keyboard('{Escape}')
    expect(info).toHaveFocus()
    expect(info).toHaveAttribute('aria-expanded', 'false')
  })

  it('offers its views in a menu on Shift+F10 and right-click; a pick is remembered', async () => {
    const onChoose = vi.fn()
    const { user } = renderUi(<Section views={[cycle, sketch]} onChoose={onChoose} />)
    const info = screen.getByRole('button', { name: 'About Homing' })
    expect(info).toHaveAttribute('aria-haspopup', 'menu')
    expect(info).toHaveAttribute('data-several')
    info.focus()
    await user.keyboard('{Shift>}{F10}{/Shift}')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    fireEvent.contextMenu(info)
    await user.click(await screen.findByRole('menuitemradio', { name: 'Plate' }))
    expect(onChoose).toHaveBeenCalledWith({ 'run.homing': 'sketch' })
    expect(screen.getByRole('group', { name: 'Plate' })).toHaveTextContent('plate body')
    // the remembered pick is the (i)'s click now
    await user.click(info)
    await user.click(info)
    expect(screen.getByRole('group', { name: 'Plate' })).toBeInTheDocument()
  })

  it('opens the remembered view first', async () => {
    const { user } = renderUi(
      <Section views={[cycle, sketch]} choices={{ 'run.homing': 'sketch' }} />,
    )
    await user.click(screen.getByRole('button', { name: 'About Homing' }))
    expect(screen.getByRole('group', { name: 'Plate' })).toBeInTheDocument()
  })

  it('a show view calls open and reads as pressed while on', async () => {
    const open = vi.fn()
    const { user, rerender } = renderUi(
      <Section views={[{ kind: 'show', label: 'Homing corner', open, on: false }]} />,
    )
    const info = screen.getByRole('button', { name: 'About Homing' })
    expect(info).toHaveAttribute('aria-pressed', 'false')
    expect(info).not.toHaveAttribute('aria-expanded')
    await user.click(info)
    expect(open).toHaveBeenCalledOnce()
    rerender(
      <UiProvider>
        <Section views={[{ kind: 'show', label: 'Homing corner', open, on: true }]} />
      </UiProvider>,
    )
    expect(info).toHaveAttribute('aria-pressed', 'true')
    expect(info).toHaveAttribute('data-open')
    await expectNoAxeViolations()
  })

  it('without a slot opens in a card under the icon that closes on a press elsewhere', async () => {
    const { user } = renderUi(
      <>
        <Info label="About Plate" infoId="x" active={[sketch]}>
          {TEXT}
        </Info>
        <button type="button">Elsewhere</button>
      </>,
    )
    await user.click(screen.getByRole('button', { name: 'About Plate' }))
    expect(screen.getByRole('group', { name: 'Plate' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }))
    await waitFor(() => expect(screen.queryByText('plate body')).toBeNull())
  })

  it('without views it stays the plain (i)', () => {
    renderUi(
      <Info label="About Homing" infoId="run.homing" active={[]}>
        {TEXT}
      </Info>,
    )
    const info = screen.getByRole('button', { name: 'About Homing' })
    expect(info).not.toHaveAttribute('aria-expanded')
    expect(info).not.toHaveAttribute('data-info-id')
  })

  it('closes an open view when its scope (the selection) changes, not on a re-render', async () => {
    function Scoped(): React.JSX.Element {
      const [scope, set] = useState('plan-1|setup-1')
      return (
        <InfoScope value={scope}>
          <Section views={[cycle]} />
          <button type="button" onClick={() => set('plan-1|setup-1')}>
            Same setup
          </button>
          <button type="button" onClick={() => set('plan-1|setup-2')}>
            Setup 2
          </button>
        </InfoScope>
      )
    }
    const { user } = renderUi(<Scoped />)
    const info = screen.getByRole('button', { name: 'About Homing' })
    await user.click(info)
    expect(screen.getByText('cycle body')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Same setup' }))
    expect(screen.getByText('cycle body')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Setup 2' }))
    expect(info).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(screen.queryByText('cycle body')).toBeNull())
  })
})
