// The Help window against the fake bridge (window kind `help`) with the bundled articles: the
// target main sends, crosslinks, back and forward, search by `$N`, See also / Linked from /
// Sources, the contents for an unknown target, F1 in a project window, and axe.
// Doc: docs/conventions/ui.md#help-window-df229, docs/conventions/testing.md
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../../shared/settings'
import { App } from '../App'
import { createShell, ShellProvider } from '../shell/ShellContext'
import { createFakeBridge } from '../test/bridge'
import { expectNoAxeViolations, renderUi } from '../test/render'
import { Field } from '../ui'
import { HelpRoot } from './HelpRoot'

function renderHelp(target: string | null = 'pull-off') {
  const bridge = createFakeBridge(DEFAULT_SETTINGS, 'help')
  bridge.emitHelpTarget(target)
  const r = renderUi(
    <ShellProvider shell={createShell(bridge)}>
      <App />
    </ShellProvider>,
  )
  return { bridge, ...r }
}

const title = () => screen.getByRole('heading', { level: 1 })

describe('Help window (DF229)', () => {
  it('opens on the target, follows crosslinks, back and forward', async () => {
    const { bridge } = renderHelp('pull-off')
    await waitFor(() => expect(title()).toHaveTextContent('Pull-off'))
    expect(screen.getByRole('navigation', { name: 'Contents' })).toBeInTheDocument()
    expect(screen.getByRole('main')).toBeInTheDocument()
    const article = screen.getByRole('article')
    fireEvent.click(within(article).getAllByRole('button', { name: 'homing' })[0]!)
    expect(title()).toHaveTextContent('Homing')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(title()).toHaveTextContent('Pull-off')
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }))
    expect(title()).toHaveTextContent('Homing')
    // opened again by main (a term link elsewhere): navigates
    bridge.emitHelpTarget('$27')
    await waitFor(() => expect(title()).toHaveTextContent('$27 Homing switch pull-off distance'))
  })

  it('shows See also, Linked from and Sources with a copyable address', async () => {
    renderHelp('grbl-27')
    await waitFor(() => expect(title()).toHaveTextContent('$27'))
    const seeAlso = screen.getByRole('region', { name: 'See also' })
    expect(within(seeAlso).getByRole('button', { name: 'Pull-off' })).toBeInTheDocument()
    const linked = screen.getByRole('region', { name: 'Linked from' })
    expect(within(linked).getByRole('button', { name: 'GRBL settings' })).toBeInTheDocument()
    const sources = screen.getByRole('region', { name: 'Sources' })
    expect(sources).toHaveTextContent('GPL-3.0-or-later')
    expect(within(sources).getByRole('button', { name: 'Copy source address' })).toBeInTheDocument()
    expect(document.querySelector('a[href]')).toBeNull()
  })

  it('searches by $N and opens the hit', async () => {
    renderHelp(null)
    await waitFor(() => expect(title()).toHaveTextContent('Contents'))
    const user = userEvent.setup()
    const search = screen.getByRole('combobox', { name: 'Search help' })
    await user.type(search, '$27')
    const options = within(screen.getByRole('listbox', { name: 'Search results' })).getAllByRole(
      'option',
    )
    expect(options[0]).toHaveTextContent('$27 Homing switch pull-off distance')
    expect(options.map((o) => o.textContent)).toContainEqual(expect.stringContaining('Pull-off'))
    await user.keyboard('{Enter}')
    expect(title()).toHaveTextContent('$27 Homing switch pull-off distance')
  })

  it('shows the contents for an unknown target', async () => {
    renderHelp('no-such-thing')
    await waitFor(() => expect(screen.getByText('No article “no-such-thing”')).toBeInTheDocument())
    expect(title()).toHaveTextContent('Contents')
  })

  it('has no axe violations', async () => {
    const { container } = renderHelp('steps-per-mm')
    await waitFor(() => expect(title()).toHaveTextContent('Steps per mm'))
    await expectNoAxeViolations(container)
  })

  it('F1 in another window opens the focused field’s article, else the contents', async () => {
    const bridge = createFakeBridge(DEFAULT_SETTINGS, 'library')
    const r = renderUi(
      <ShellProvider shell={createShell(bridge)}>
        <HelpRoot>
          <Field label="Travel" info={{ what: 'How far.', more: { article: 'travel' } }}>
            <input />
          </Field>
        </HelpRoot>
      </ShellProvider>,
    )
    const input = within(r.container).getByRole('textbox', { name: 'Travel' })
    input.focus()
    fireEvent.keyDown(window, { key: 'F1' })
    expect(bridge.helpOpens).toEqual(['travel'])
    input.blur()
    fireEvent.keyDown(window, { key: 'F1' })
    expect(bridge.helpOpens).toEqual(['travel', null])
  })
})
