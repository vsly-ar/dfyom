// The toolbar's simulation chip (DF227 SM1) capped at "Simulation · Max" (DF360); hardening DF634
// (UX audit 2026-12-12 M8): a longer text drops the word, not the factor.
// Doc: docs/conventions/ui.md#run-mode-safety-ui
import { readFileSync } from 'node:fs'
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderUi } from '../../test/render'
import { VirtualChip } from './MachineToolbar'

describe('simulation chip (DF634)', () => {
  it('shows the whole text while it fits the cap', () => {
    const { container } = renderUi(<VirtualChip scale="10×" />)
    const chip = container.firstElementChild!
    expect(chip).toHaveTextContent(/^Simulation · 10×$/)
    expect(chip).not.toHaveAttribute('data-short')
  })

  it('past the cap shows the icon and the factor; the word stays its text, off screen', () => {
    const { container } = renderUi(<VirtualChip scale="100×" />)
    const chip = container.firstElementChild!
    expect(chip).toHaveAttribute('data-short')
    // e2e and screen readers still find "Simulation · 100×"
    expect(chip).toHaveTextContent(/^Simulation · 100×$/)
    expect(screen.getByText('100×')).toBeVisible()
    expect(chip.querySelector('svg')).not.toBeNull()
    // the cap the component counts against: 16 characters (the wide window's rule comes first)
    const css = readFileSync('src/renderer/src/modes/run/Run.module.css', 'utf8')
    expect(css).toMatch(/\.serialChip,\s*\.virtualChip \{\s*max-width: calc\(16ch \+ 18px\);/)
  })
})
