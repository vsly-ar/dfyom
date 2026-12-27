// Component test helper for help-tip coverage (DF229): every labelled control of a converted form
// has a help tip, i.e. a non-empty accessible description and a field with an article for F1
// (`data-help-article`). Used by the Library (HL2, HL3) and Design (HL6) tests.
// Doc: docs/plans/proposal-help-tips.md#27-tests
import { within } from '@testing-library/react'

/**
 * The labelled controls in `scope` without a help tip: no description, or not inside a field with
 * an article for F1 (`data-help-article`). Name, Notes and a preset's name are exempt (HLQ7), as
 * are the controls `exempt` names.
 */
export function untipped(
  scope: HTMLElement,
  exempt: (el: HTMLElement) => boolean = () => false,
  /** HL5: choice groups (segmented controls) too. */
  choices = false,
): { missing: string[]; checked: number } {
  const controls = [
    ...within(scope).queryAllByRole('combobox'),
    ...within(scope).queryAllByRole('textbox'),
    ...within(scope).queryAllByRole('switch'),
    ...within(scope).queryAllByRole('checkbox'),
    ...within(scope).queryAllByRole('group'),
    ...(choices ? within(scope).queryAllByRole('radiogroup') : []),
    ...scope.querySelectorAll<HTMLElement>('output'),
  ].filter((c) => {
    const name = c.getAttribute('aria-label') ?? (c as HTMLInputElement).labels?.[0]?.textContent
    if (name === 'Name' || name === 'Notes' || /^Name of /.test(name ?? '')) return false
    // a bed grid and the editor's action bar are groups of fields or buttons, not controls
    if (/^Grid \d/.test(name ?? '') || name === 'Item actions') return false
    // a note (DF1533) is a text with its own (i) and a pencil, not a control
    if (/^(Design note|Note): /.test(name ?? '')) return false
    return !exempt(c)
  })
  const missing: string[] = []
  for (const c of controls) {
    const name =
      c.getAttribute('aria-label') ?? (c as HTMLInputElement).labels?.[0]?.textContent ?? c.id
    if (c.closest('[data-help-article]') === null) missing.push(`${name} has no More ›`)
    const ids = (c.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
    const text = ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
    if (text.trim() === '') missing.push(`${name} has no description`)
  }
  return { missing, checked: controls.length }
}
