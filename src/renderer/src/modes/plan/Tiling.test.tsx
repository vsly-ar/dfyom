// The setup inspector's Tiling section (DF184): hidden while the stock fits, "Tile this setup"
// with the axis and overlap, the read-out and "Remove tiling" on a tile, read-only, axe.
// Doc: docs/modes/tiling.md#ui
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Tiling } from './Tiling'

const setup = (extra: object = {}): SetupDTO =>
  ({
    id: 'setup-1',
    name: 'Top',
    workOffset: 'G54',
    operations: [],
    ...extra,
  }) as unknown as SetupDTO

const travel: PlanWarning = {
  code: 'plan.machine',
  severity: 'warning',
  message: 'stock length exceeds the Y travel',
  rule: 'travel',
  params: { axis: 'y', size: 400, travel: 200 },
}

describe('Tiling', () => {
  it('is hidden while the stock fits the travel', () => {
    const { container } = renderUi(
      <Tiling setup={setup()} units="mm" readOnly={false} warnings={[]} onUpdate={vi.fn()} />,
    )
    expect(container.textContent).toBe('')
  })

  it('tiles a setup longer than the travel along its axis', async () => {
    const onUpdate = vi.fn()
    const { user } = renderUi(
      <Tiling
        setup={setup()}
        units="mm"
        readOnly={false}
        warnings={[travel]}
        onUpdate={onUpdate}
      />,
    )
    expect(screen.getByText(/longer than the 200 mm travel/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Tile this setup' }))
    expect(onUpdate).toHaveBeenCalledWith({ tiling: { axis: 'y', overlap: '50' } })
    await expectNoAxeViolations()
  })

  it('shows a tile and removes the tiling; read-only has no buttons', async () => {
    const onUpdate = vi.fn()
    const tile = {
      group: 'setup-1',
      index: 1,
      count: 2,
      axis: 'y' as const,
      window: 190,
      start: 40,
      overlap: 50,
      margin: 5,
      seam: 0.5,
    }
    const { user, unmount } = renderUi(
      <Tiling
        setup={setup({ tile })}
        units="mm"
        readOnly={false}
        warnings={[]}
        onUpdate={onUpdate}
      />,
    )
    expect(screen.getByText(/Tile 2 of 2 · window 190 mm · push 140 mm/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Remove tiling' }))
    expect(onUpdate).toHaveBeenCalledWith({ tiling: null })
    await expectNoAxeViolations()
    unmount()
    renderUi(
      <Tiling setup={setup({ tile })} units="mm" readOnly warnings={[]} onUpdate={onUpdate} />,
    )
    expect(screen.queryByRole('button', { name: 'Remove tiling' })).toBeNull()
  })
})
