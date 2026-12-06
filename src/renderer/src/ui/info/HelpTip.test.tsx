// Help tips in the (i) kit (DF229): layout, the description text, hover persistence, Escape, term
// links (inert without HelpLinks, opening the Help window with it) and the label's $N chip.
// Doc: docs/conventions/info-tips.md#help-tips-df229
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Field } from '../Field/Field'
import { FieldInput } from '../Field/FieldInput'
import { InspectorGroup } from '../InspectorGroup/InspectorGroup'
import { Term } from '../Term/Term'
import type { HelpTip } from './help-tip'
import { GrblCode, HelpLinksProvider, type HelpLinks } from './HelpTipView'
import { Info, LabelInfo } from './Info'

const PULL_OFF: HelpTip = {
  what: '[[Homing]] backs off this far to release the [[limit switch]]; machine zero ends there.',
  why: 'Too small: homing fails.',
  typical: '1–3 mm',
  unset: '1 mm (GRBL default)',
  grbl: 27,
  more: { article: 'pull-off' },
}
const SPEECH =
  'Homing backs off this far to release the limit switch; machine zero ends there. Too small: homing fails. Typical: 1–3 mm. Unset: 1 mm (GRBL default). GRBL setting 27.'

const KNOWN = new Set(['homing', 'limit switch', 'pull-off', 'grbl-27', 'doc'])
function links(): HelpLinks & { open: ReturnType<typeof vi.fn<(target: string) => void>> } {
  return {
    open: vi.fn<(target: string) => void>(),
    resolves: (t) => KNOWN.has(t.split('#')[0]!.toLowerCase()),
    definition: (t) => (t === 'doc' ? 'Depth of cut: how deep one pass cuts.' : undefined),
  }
}

function field(provided?: HelpLinks) {
  const ui = (
    <div>
      <input aria-label="Before" />
      <Field
        label={
          <>
            Pull-off
            <GrblCode n={27} />
          </>
        }
        info={PULL_OFF}
      >
        <FieldInput defaultValue="1" unit="mm" />
      </Field>
    </div>
  )
  return renderUi(
    provided === undefined ? ui : <HelpLinksProvider links={provided}>{ui}</HelpLinksProvider>,
  )
}

describe('help tips (DF229)', () => {
  it('a field reads its tip as one text; the $N chip is spelled in its name', async () => {
    field()
    const input = screen.getByRole('textbox', { name: 'Pull-off, GRBL setting 27' })
    expect(input).toHaveAccessibleDescription(SPEECH)
    await expectNoAxeViolations()
  })

  it('lays out what, why, Typical, Unset, GRBL; rich (44 ch); links inert without HelpLinks', async () => {
    const { user } = field()
    await user.hover(screen.getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Homing backs off')
    expect(tip).toHaveTextContent('Typical1–3 mm')
    expect(tip).toHaveTextContent('Unset1 mm (GRBL default)')
    expect(tip).toHaveTextContent('GRBL$27')
    expect(tip.querySelector('[data-rich]')).not.toBeNull()
    expect(within(tip).queryByRole('button')).toBeNull()
    expect(within(tip).queryByText('More ›')).toBeNull()
  })

  it('term links, $N chips and More › open the Help window; none is a Tab stop', async () => {
    const provided = links()
    const { user } = field(provided)
    await user.hover(screen.getByTestId('field-info'))
    const tip = await screen.findByRole('tooltip')
    const buttons = within(tip).getAllByRole('button', { hidden: true })
    for (const b of buttons) expect(b).toHaveAttribute('tabindex', '-1')
    // hover persistence: the pointer moves onto the tip and clicks a link
    await user.hover(tip)
    await user.click(within(tip).getByText('limit switch'))
    expect(provided.open).toHaveBeenLastCalledWith('limit switch')
    await user.click(within(tip).getByRole('button', { name: 'More in Help' }))
    expect(provided.open).toHaveBeenLastCalledWith('pull-off')
    // a click on the label's chip opens the setting's article without focusing the field
    const input = screen.getByRole('textbox', { name: 'Pull-off, GRBL setting 27' })
    await user.click(document.querySelector('[data-help-target="grbl-27"]')!)
    expect(provided.open).toHaveBeenLastCalledWith('grbl-27')
    expect(input).not.toHaveFocus()
    // F1's article sits on the field
    expect(input.closest('[data-help-article]')).toHaveAttribute('data-help-article', 'pull-off')
  })

  it('Escape closes a tip opened by keyboard focus without moving focus', async () => {
    const { user } = field(links())
    await user.click(screen.getByRole('textbox', { name: 'Before' }))
    await user.tab()
    const input = screen.getByRole('textbox', { name: 'Pull-off, GRBL setting 27' })
    expect(input).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Homing')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    expect(input).toHaveFocus()
  })

  it('Info, LabelInfo and a group take a HelpTip; a one-line tip stays narrow', async () => {
    const short: HelpTip = { what: 'Where the switches sit; Z always homes up.' }
    const { user } = renderUi(
      <HelpLinksProvider links={links()}>
        <Info label="About Homing">{PULL_OFF}</Info>
        <LabelInfo label="About Corner" info={short}>
          Corner
        </LabelInfo>
        <InspectorGroup title="Motion" info={PULL_OFF}>
          <p>fields</p>
        </InspectorGroup>
      </HelpLinksProvider>,
    )
    expect(screen.getByRole('button', { name: 'About Homing' })).toHaveAccessibleDescription(SPEECH)
    await user.hover(screen.getByRole('button', { name: 'About Corner' }))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent(short.what)
    expect(tip.querySelector('[data-rich]')).toBeNull()
    expect(screen.getByRole('region', { name: 'Motion' })).toHaveAccessibleDescription(SPEECH)
    await expectNoAxeViolations()
  })

  it('Term with an id shows its article’s first sentence and opens it on click', async () => {
    const provided = links()
    const { user } = renderUi(
      <HelpLinksProvider links={provided}>
        <p>
          Cut <Term id="doc">DOC</Term> deep.
        </p>
      </HelpLinksProvider>,
    )
    const term = screen.getByRole('link', { name: 'DOC' })
    await user.hover(term)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Depth of cut')
    await user.click(term)
    expect(provided.open).toHaveBeenCalledWith('doc')
    await expectNoAxeViolations()
  })
})
