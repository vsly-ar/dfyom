import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { TruncatedText } from './TruncatedText'

/** jsdom lays nothing out: give every TruncatedText a box `client` wide holding `scroll` of text. */
function widths(scroll: number, client: number): () => void {
  const proto = HTMLElement.prototype
  const sw = Object.getOwnPropertyDescriptor(proto, 'scrollWidth')
  const cw = Object.getOwnPropertyDescriptor(proto, 'clientWidth')
  Object.defineProperty(proto, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-truncated-text') ? scroll : 0
    },
  })
  Object.defineProperty(proto, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-truncated-text') ? client : 0
    },
  })
  return () => {
    if (sw) Object.defineProperty(proto, 'scrollWidth', sw)
    else Reflect.deleteProperty(proto, 'scrollWidth')
    if (cw) Object.defineProperty(proto, 'clientWidth', cw)
    else Reflect.deleteProperty(proto, 'clientWidth')
  }
}

describe('TruncatedText (DF229 HLQ8)', () => {
  it('shows no tooltip and takes no Tab stop when the text fits', async () => {
    const restore = widths(80, 120)
    try {
      const { user } = renderUi(
        <p>
          <TruncatedText>Bracket</TruncatedText>
        </p>,
      )
      const text = screen.getByText('Bracket')
      expect(text).not.toHaveAttribute('title')
      expect(text).not.toHaveAttribute('tabindex')
      await user.hover(text)
      await new Promise((r) => setTimeout(r, 600))
      expect(screen.queryByRole('tooltip')).toBeNull()
    } finally {
      restore()
    }
  })

  it('shows the full text in the shared tooltip on hover when clipped', async () => {
    const restore = widths(300, 120)
    try {
      const { user } = renderUi(
        <p>
          <TruncatedText>A rather long project name that cannot fit</TruncatedText>
        </p>,
      )
      await user.hover(screen.getByText('A rather long project name that cannot fit'))
      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        'A rather long project name that cannot fit',
      )
    } finally {
      restore()
    }
  })

  it('standing alone and clipped, keyboard focus reveals it (a Tab stop of its own)', async () => {
    const restore = widths(300, 120)
    try {
      const { user } = renderUi(
        <p>
          <TruncatedText>/Users/me/Projects/cnc/very/deep/folder/bracket.dfyom</TruncatedText>
        </p>,
      )
      await user.tab()
      expect(document.querySelector('[data-truncated-text]')).toHaveFocus()
      expect(await screen.findByRole('tooltip')).toHaveTextContent('bracket.dfyom')
      await expectNoAxeViolations()
    } finally {
      restore()
    }
  })

  it('inside a control, the control’s keyboard focus reveals it; no Tab stop of its own', async () => {
    const restore = widths(300, 120)
    try {
      const { user } = renderUi(
        <button type="button">
          <TruncatedText>Pocket for the long bearing seat</TruncatedText>
        </button>,
      )
      const text = screen.getByText('Pocket for the long bearing seat')
      expect(text).not.toHaveAttribute('tabindex')
      await user.tab()
      expect(screen.getByRole('button')).toHaveFocus()
      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        'Pocket for the long bearing seat',
      )
      fireEvent.blur(screen.getByRole('button'))
      await new Promise((r) => setTimeout(r, 50))
      expect(screen.queryByRole('tooltip')).toBeNull()
    } finally {
      restore()
    }
  })

  it('inside a <label> (DF235): never a Tab stop; Tab goes control to control and the labelled control’s keyboard focus reveals it', async () => {
    const restore = widths(300, 120)
    try {
      const { user } = renderUi(
        <div>
          <label htmlFor="w">
            <TruncatedText>Width (Y)</TruncatedText>
          </label>
          <input id="w" />
          <label htmlFor="t">
            <TruncatedText>Thickness (Z)</TruncatedText>
          </label>
          <input id="t" />
        </div>,
      )
      for (const el of document.querySelectorAll('[data-truncated-text]'))
        expect(el).not.toHaveAttribute('tabindex')
      await user.tab()
      expect(screen.getByRole('textbox', { name: 'Width (Y)' })).toHaveFocus()
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Width (Y)')
      await user.tab()
      expect(screen.getByRole('textbox', { name: 'Thickness (Z)' })).toHaveFocus()
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Thickness (Z)')
    } finally {
      restore()
    }
  })

  it('revealOnFocus off: the host’s focus leaves it closed (the host shows the text its own way)', async () => {
    const restore = widths(300, 120)
    try {
      const { user } = renderUi(
        <div>
          <label htmlFor="t">
            <TruncatedText revealOnFocus={false}>Thickness (Z)</TruncatedText>
          </label>
          <input id="t" />
        </div>,
      )
      await user.tab()
      expect(screen.getByRole('textbox', { name: 'Thickness (Z)' })).toHaveFocus()
      await new Promise((r) => setTimeout(r, 50))
      expect(screen.queryByRole('tooltip')).toBeNull()
      await user.hover(screen.getByText('Thickness (Z)'))
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Thickness (Z)')
    } finally {
      restore()
    }
  })

  it('a short form of a longer value (a file name of its path) always has its tooltip', async () => {
    const restore = widths(80, 120)
    try {
      const { user } = renderUi(
        <p>
          <TruncatedText full="/Users/me/cnc/bracket.nc">bracket.nc</TruncatedText>
        </p>,
      )
      await user.tab()
      expect(document.querySelector('[data-truncated-text]')).toHaveFocus()
      expect(await screen.findByRole('tooltip')).toHaveTextContent('/Users/me/cnc/bracket.nc')
    } finally {
      restore()
    }
  })
})
