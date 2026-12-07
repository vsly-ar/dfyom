// The setup inspector's Tiling section (DF184): hidden while the stock fits, "Tile this setup"
// with the axis, overlap, margin, seam, marks and islands, the read-out and "Remove tiling" on a
// tile, read-only, axe.
// Doc: docs/modes/tiling.md#ui
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { untipped } from '../../test/help-coverage'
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
    expect(onUpdate).toHaveBeenCalledWith({
      tiling: { axis: 'y', overlap: '50', margin: '5', seam: '0.5', aids: 'marks', islands: true },
    })
    await expectNoAxeViolations()
  })

  it('HL5: every tiling control has its help tip with its article', async () => {
    renderUi(
      <Tiling setup={setup()} units="mm" readOnly={false} warnings={[travel]} onUpdate={vi.fn()} />,
    )
    const group = screen.getByRole('region', { name: /^Tiling/ })
    const r = untipped(group, undefined, true)
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(3)
    expect(screen.getByLabelText('Margin').closest('[data-help-article]')).toHaveAttribute(
      'data-help-article',
      expect.stringMatching(/^tiling/),
    )
    await expectNoAxeViolations()
  })

  it('sends margin, seam, registration holes; islands only with marks', async () => {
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
    const islands = () => screen.queryByRole('checkbox', { name: 'Marks on the part' })
    await user.click(islands()!)
    expect(islands()!.getAttribute('aria-checked')).toBe('false')
    const margin = screen.getByLabelText('Margin')
    await user.clear(margin)
    await user.type(margin, '8{Enter}')
    const seam = screen.getByLabelText('Seam')
    await user.clear(seam)
    await user.type(seam, '1{Enter}')
    await user.click(screen.getByRole('button', { name: 'Tile this setup' }))
    expect(onUpdate).toHaveBeenLastCalledWith({
      tiling: { axis: 'y', overlap: '50', margin: '8', seam: '1', aids: 'marks', islands: false },
    })
    await user.click(screen.getByRole('radio', { name: 'Registration holes' }))
    expect(islands()).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Tile this setup' }))
    expect(onUpdate).toHaveBeenLastCalledWith({
      tiling: { axis: 'y', overlap: '50', margin: '8', seam: '1', aids: 'holes', islands: false },
    })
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

  it('on a bed with holes: the push in holes, the overlap entered in its field (DF198 BH6)', async () => {
    const onUpdate = vi.fn()
    const tile = {
      group: 'setup-1',
      index: 0,
      count: 3,
      axis: 'y' as const,
      window: 190,
      start: 0,
      overlap: 50,
      asked: 45,
      margin: 5,
      seam: 0.5,
    }
    const { user, container, unmount } = renderUi(
      <Tiling
        setup={setup({ tile, placement: { y: 17 } })}
        units="mm"
        readOnly={false}
        warnings={[]}
        pitch={{ x: 20, y: 20 }}
        onUpdate={onUpdate}
      />,
    )
    expect(screen.getByText(/push 140 mm/)).toBeTruthy()
    expect(container.querySelector('[data-tile-pitch]')?.textContent).toBe(
      'Push 7 holes × 20 mm · overlap 50 mm (45 mm entered)',
    )
    expect((screen.getByLabelText('Overlap') as HTMLInputElement).value).toBe('45')
    await user.click(screen.getByRole('button', { name: 'Update tiling' }))
    expect(onUpdate).toHaveBeenCalledWith({
      tiling: expect.objectContaining({ overlap: '45' }) as unknown,
    })
    await expectNoAxeViolations()
    unmount()
    // under one pitch; no pattern: no line
    const under = { ...tile, overlap: 95, asked: undefined }
    const { container: c2, unmount: u2 } = renderUi(
      <Tiling
        setup={setup({ tile: under })}
        units="mm"
        readOnly={false}
        warnings={[]}
        pitch={{ y: 100 }}
        onUpdate={onUpdate}
      />,
    )
    expect(c2.querySelector('[data-tile-pitch="under"]')?.textContent).toBe(
      'Push under 1 hole of 100 mm',
    )
    u2()
    const { container: c3 } = renderUi(
      <Tiling
        setup={setup({ tile })}
        units="mm"
        readOnly={false}
        warnings={[]}
        onUpdate={onUpdate}
      />,
    )
    expect(c3.querySelector('[data-tile-pitch]')).toBeNull()
  })

  it("offers to move a zero outside the tile's reach into its window (TG #559)", async () => {
    const onUpdate = vi.fn()
    const tile = {
      group: 'setup-1',
      index: 0,
      count: 2,
      axis: 'y' as const,
      window: 190,
      start: 70,
      overlap: 50,
      margin: 5,
      seam: 0.5,
    }
    const outside: PlanWarning = {
      code: 'plan.tiling',
      severity: 'warning',
      message: 'the work zero of Top (X 0 Y 0) lies outside its reach',
      rule: 'zeroOutsideReach',
      params: { setupId: 'setup-1', fixAt: '0,70' },
    }
    const { user, unmount } = renderUi(
      <Tiling
        setup={setup({ tile })}
        units="mm"
        readOnly={false}
        warnings={[outside]}
        onUpdate={onUpdate}
      />,
    )
    expect(screen.getByText(/Move it to X 0 mm Y 70 mm, in the window/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Move the zero into the window' }))
    expect(onUpdate).toHaveBeenCalledWith({ zero: { at: ['0 mm', '70 mm'] } })
    await expectNoAxeViolations()
    unmount()
    // read-only: the note without the button; no finding: neither
    const { unmount: again } = renderUi(
      <Tiling
        setup={setup({ tile })}
        units="mm"
        readOnly
        warnings={[outside]}
        onUpdate={onUpdate}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Move the zero into the window' })).toBeNull()
    again()
    renderUi(
      <Tiling
        setup={setup({ tile })}
        units="mm"
        readOnly={false}
        warnings={[]}
        onUpdate={onUpdate}
      />,
    )
    expect(screen.queryByText(/outside this tile's reach/)).toBeNull()
  })
})
