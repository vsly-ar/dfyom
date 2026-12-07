// The setup inspector's On the machine group (hardening DF198 SP4): the two fields (blank =
// anywhere), clearing one axis and both, the reach readout with the stock past it, Take from Run
// (disabled with its reason until Run knows the corner), a tile copy read-only, axe.
// Doc: docs/modes/stock-placement.md#ui-sketch
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { untipped } from '../../test/help-coverage'
import { UiProvider } from '../../ui/UiProvider/UiProvider'
import { Placement, reachLine } from './Placement'

const setup = (extra: object = {}): SetupDTO =>
  ({
    id: 'setup-1',
    name: 'Top',
    workOffset: 'G54',
    operations: [],
    ...extra,
  }) as unknown as SetupDTO

// the DF198 board: 288 × 200 on a 300 mm X travel, placed at X 22.8
const board = [288, 200] as const
const reach = { x: [-22.8, 277.2] as [number, number] }

describe('reachLine', () => {
  it('gives each placed axis its stretch and the stock past it; unplaced: anywhere', () => {
    expect(reachLine(reach, board, 'mm')).toBe(
      'X −22.8 – 277.2 mm (right 10.8 mm out) · Y anywhere',
    )
    expect(reachLine({ y: [5, 150] }, board, 'mm')).toBe(
      'X anywhere · Y 5 – 150 mm (front 5 mm, back 50 mm out)',
    )
    expect(reachLine({}, board, 'mm')).toBe('X anywhere · Y anywhere')
  })
})

describe('Placement', () => {
  it('HL5: every placement control has its help tip with its article; the buttons a tooltip', async () => {
    const { user } = renderUi(
      <Placement
        setup={setup({ placement: { x: 22.8 } })}
        units="mm"
        readOnly={false}
        hasMachine
        reach={reach}
        stock={board}
        run={{ x: 10, y: 20 }}
        onUpdate={vi.fn()}
      />,
    )
    const region = screen.getByRole('region', { name: 'On the machine' })
    const r = untipped(region)
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(2)
    expect(
      screen.getByRole('combobox', { name: 'Stock left edge' }).closest('[data-help-article]'),
    ).toHaveAttribute('data-help-article', 'stock-placement')
    // no native title: Take from Run names what it stores in its tooltip (HLQ8)
    const take = screen.getByRole('button', { name: 'Take from Run' })
    expect(take).not.toHaveAttribute('title')
    await user.hover(take)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/Run’s stock corner: X 10/)
    await expectNoAxeViolations()
  })

  it('sets an axis, clears it by emptying it and both with Clear', async () => {
    const onUpdate = vi.fn()
    const { user } = renderUi(
      <Placement
        setup={setup({ placement: { x: 22.8 } })}
        units="mm"
        readOnly={false}
        hasMachine
        reach={reach}
        stock={board}
        run={undefined}
        onUpdate={onUpdate}
      />,
    )
    expect(screen.getByRole('region', { name: 'On the machine' })).toBeTruthy()
    const left = screen.getByRole('combobox', { name: 'Stock left edge' })
    const front = screen.getByRole('combobox', { name: 'Stock front edge' })
    expect(left).toHaveProperty('value', '22.8 mm')
    expect(front).toHaveProperty('value', '')
    expect(front.getAttribute('placeholder')).toBe('anywhere')
    expect(
      screen.getByText('Reach on the stock: X −22.8 – 277.2 mm (right 10.8 mm out) · Y anywhere'),
    ).toBeTruthy()
    await user.click(front)
    await user.keyboard('41{Enter}')
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: { y: '41' } })
    await user.clear(left)
    await user.keyboard('{Enter}')
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: { x: null } })
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: null })
    await expectNoAxeViolations()
  })

  it('takes the corner from Run once Run knows it; disabled with its reason before', async () => {
    const onUpdate = vi.fn()
    const props = {
      setup: setup(),
      units: 'mm' as const,
      readOnly: false,
      hasMachine: true,
      reach: {},
      stock: board,
      onUpdate,
    }
    const { user, rerender } = renderUi(<Placement {...props} run={undefined} />)
    const take = screen.getByRole('button', { name: 'Take from Run' })
    expect(take).toHaveProperty('disabled', true)
    expect(take.getAttribute('aria-describedby')).toBeTruthy()
    expect(screen.getByText(/Connect in Run with this plan and setup/)).toBeTruthy()
    // nothing placed: no Clear
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    rerender(
      <UiProvider>
        <Placement {...props} run={{ x: 22.8, y: 41 }} />
      </UiProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Take from Run' }))
    expect(onUpdate).toHaveBeenCalledWith({ placement: { x: '22.8 mm', y: '41 mm' } })
    await expectNoAxeViolations()
  })

  it('shows a tile copy read-only, and says when the plan has no machine', () => {
    renderUi(
      <Placement
        setup={setup({
          placement: { x: 22.8, y: -100 },
          tile: { index: 1, count: 2, axis: 'y', window: 200, start: 0, overlap: 50 },
        })}
        units="mm"
        readOnly={false}
        hasMachine={false}
        reach={{}}
        stock={board}
        run={{ x: 22.8, y: 41 }}
        onUpdate={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('Stock front edge')).toHaveProperty('readOnly', true)
    expect(screen.getByText(/A tile copy follows tile 1's placement/)).toBeTruthy()
    expect(screen.getByText('The plan has no machine: the reach is not known.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Take from Run' })).toBeNull()
  })
})
