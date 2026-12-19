import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { WarningList, type WarningListLabels } from './WarningList'

const labels: WarningListLabels = {
  list: 'Warnings',
  dismiss: 'Dismiss',
  dismissed: (n) => `${n} dismissed`,
  show: 'Show',
  hide: 'Hide',
  tier: { soft: 'Note', hard: 'Warning', error: 'Error' },
}

describe('WarningList', () => {
  it('shows hard and soft warnings with their tier, subject and fix', async () => {
    const onApply = vi.fn()
    const onSelect = vi.fn()
    const { user } = renderUi(
      <WarningList
        labels={labels}
        items={[
          {
            id: 'a',
            tier: 'hard',
            subject: 'Pocket 1',
            onSelect,
            text: 'No tool can make this corner.',
            fix: { label: 'Use ≥ 3.2 mm', onApply },
          },
          { id: 'b', tier: 'soft', text: 'Needs pecking.' },
          { id: 'c', tier: 'error', text: 'No tool assigned.' },
        ]}
      />,
    )
    const list = screen.getByRole('list', { name: 'Warnings' })
    expect(list).toHaveTextContent('Warning: Pocket 1No tool can make this corner.')
    await user.click(screen.getByRole('button', { name: 'Use ≥ 3.2 mm' }))
    expect(onApply).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: 'Pocket 1' }))
    expect(onSelect).toHaveBeenCalledOnce()
    expect(list).toHaveTextContent('Error: No tool assigned.')
    // only soft warnings can be dismissed
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1)
    await expectNoAxeViolations()
  })

  it('offers further fixes after the first, each its own command (DF198 BH3)', async () => {
    const exact = vi.fn()
    const pitch = vi.fn()
    const { user } = renderUi(
      <WarningList
        labels={labels}
        items={[
          {
            id: 'a',
            tier: 'hard',
            text: 'Out of reach.',
            fix: { label: 'Move the stock to X 12 mm', onApply: exact },
            moreFixes: [{ label: 'Move the stock one hole left: X 2.8 mm', onApply: pitch }],
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Move the stock one hole left: X 2.8 mm' }))
    expect([exact.mock.calls.length, pitch.mock.calls.length]).toEqual([0, 1])
    await user.click(screen.getByRole('button', { name: 'Move the stock to X 12 mm' }))
    expect(exact).toHaveBeenCalledOnce()
    await expectNoAxeViolations()
  })

  it('collapses dismissed soft warnings behind the disclosure "n dismissed"', async () => {
    const { user } = renderUi(
      <WarningList
        labels={labels}
        items={[{ id: 'b', tier: 'soft', text: 'Needs pecking.' }]}
        empty="None"
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Needs pecking.')).not.toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: '1 dismissed' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Needs pecking.')).toBeInTheDocument()
  })

  it('marks warnings Apply may change, and the whole list as outdated until Apply', async () => {
    renderUi(
      <WarningList
        labels={labels}
        items={[
          {
            id: 'a',
            tier: 'soft',
            text: 'No tool can make this corner.',
            pendingApply: 'May change on Apply: the tool is chosen again.',
          },
        ]}
        empty="None"
        outdated="Outdated until Apply."
      />,
    )
    expect(screen.getByText('Outdated until Apply.')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Warnings' })
    expect(list).toHaveTextContent('May change on Apply: the tool is chosen again.')
    expect(list.querySelector('[data-pending]')).not.toBeNull()
    await expectNoAxeViolations()
  })

  // hardening DF182: the same finding on every position of a clone group is one row
  it('collapses a repeat group into one row; the instances on request; the group selects', async () => {
    const selectGroup = vi.fn()
    const selectOne = vi.fn()
    const text = 'The Flat 1/16 has 5 mm flutes; the walls are 4.9 mm deep.'
    const instance = (n: number) => ({
      id: `w${n}`,
      tier: 'hard' as const,
      subject: n === 1 ? 'Bolt hole 1 · hex recess' : `Bolt hole 1 · hex recess · ${n}`,
      onSelect: () => selectOne(n),
      text,
      group: {
        key: 'clones1 hole1_hex flutes',
        of: 'Bolt hole 1 · hex recess',
        onSelect: selectGroup,
      },
    })
    const { user } = renderUi(
      <WarningList
        labels={{
          ...labels,
          group: {
            subject: (of, n) => `${of} — ${n} instances`,
            show: (n) => `Show the ${n} instances`,
            hide: 'Hide the instances',
            list: (of) => `Instances of ${of}`,
          },
        }}
        items={[
          ...[1, 2, 3].map(instance),
          { id: 'other', tier: 'hard', subject: 'Pocket 1', text: 'Another finding.' },
          // another finding of the same clone group (the caller's key differs) is another row
          {
            ...instance(4),
            text: 'Something else.',
            group: { key: 'clones1 hole1_hex reach', of: 'Bolt hole 1 · hex recess' },
          },
        ]}
      />,
    )
    const list = screen.getByRole('list', { name: 'Warnings' })
    expect(list.querySelectorAll(':scope > li')).toHaveLength(3)
    expect(list).toHaveTextContent('Bolt hole 1 · hex recess — 3 instances')
    expect(screen.getAllByText(text)).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Bolt hole 1 · hex recess — 3 instances' }))
    expect(selectGroup).toHaveBeenCalledOnce()
    const more = screen.getByRole('button', { name: 'Show the 3 instances' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await user.click(more)
    const instances = screen.getByRole('list', { name: 'Instances of Bolt hole 1 · hex recess' })
    expect(instances.querySelectorAll('li')).toHaveLength(3)
    await user.click(screen.getByRole('button', { name: 'Bolt hole 1 · hex recess · 3' }))
    expect(selectOne).toHaveBeenCalledWith(3)
    expect(screen.getByRole('button', { name: 'Hide the instances' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await expectNoAxeViolations()
  })

  it('without group labels every item keeps its row', () => {
    renderUi(
      <WarningList
        labels={labels}
        items={[1, 2].map((n) => ({
          id: `w${n}`,
          tier: 'hard' as const,
          text: 'Same.',
          group: { key: 'k', of: 'Hole 1 · drill' },
        }))}
      />,
    )
    expect(screen.getAllByText('Same.')).toHaveLength(2)
  })
  // hardening DF228 RL10: a finding card is a label; its sentence sits behind the (i)
  it('shows a titled finding as its title with the sentence behind an (i) and as its description', async () => {
    const onSelect = vi.fn()
    const onApply = vi.fn()
    const text = 'Pocket 1 breaks through over bed hole C3: the bit cuts into the flush insert.'
    const { user } = renderUi(
      <WarningList
        labels={{ ...labels, about: (t) => `About ${t}` }}
        items={[
          {
            id: 'a',
            tier: 'hard',
            title: 'Breakthrough over C3',
            subject: 'Pocket 1',
            onSelect,
            text,
            fix: { label: 'Move the stock to X 12 mm', onApply },
          },
          { id: 'b', tier: 'soft', title: 'Spindle power not set', text: 'No power is set.' },
        ]}
      />,
    )
    const list = screen.getByRole('list', { name: 'Warnings' })
    const card = within(list).getAllByRole('listitem')[0]!
    expect(screen.getByText('Breakthrough over C3')).toBeVisible()
    expect(screen.getByText(text)).not.toBeVisible()
    expect(card).toHaveAccessibleDescription(text)
    expect(
      screen.getByRole('button', { name: 'About Breakthrough over C3' }),
    ).toHaveAccessibleDescription(text)
    // the link, the fix and the dismiss stay
    await user.click(screen.getByRole('button', { name: 'Pocket 1' }))
    expect(onSelect).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: 'Move the stock to X 12 mm' }))
    expect(onApply).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1)
    await expectNoAxeViolations()
  })

  it('keeps the sentence visible under the title in a dialog (sentence="visible")', async () => {
    renderUi(
      <WarningList
        labels={labels}
        sentence="visible"
        items={[
          {
            id: 'a',
            tier: 'hard',
            title: 'Spindle speed out of range',
            text: 'Spindle speed is outside the range.',
          },
        ]}
      />,
    )
    expect(screen.getByText('Spindle speed out of range')).toBeVisible()
    expect(screen.getByText('Spindle speed is outside the range.')).toBeVisible()
    expect(screen.queryByRole('button', { name: /^About/ })).toBeNull()
    expect(screen.getByRole('listitem')).toHaveAccessibleDescription(
      'Spindle speed is outside the range.',
    )
    await expectNoAxeViolations()
  })
})
