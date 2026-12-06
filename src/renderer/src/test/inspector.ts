// Component test helpers for the inspector chrome (DF110): select a tab, open a closed accordion
// or a More row before using the fields inside (they stay mounted but hidden).
// Doc: docs/conventions/inspector-layout.md#inspector-structure-df110
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'
import { expect } from 'vitest'

type User = ReturnType<typeof userEvent.setup>

/** Selects tab `name` ("Feeds") in `scope` unless it is selected. */
export async function openInspectorTab(
  user: User,
  scope: HTMLElement,
  name: string,
): Promise<void> {
  const tab = within(scope).getByRole('tab', { name: new RegExp(`^${name}\\b`) })
  if (tab.getAttribute('aria-selected') !== 'true') await user.click(tab)
  await waitFor(() => expect(tab).toHaveAttribute('aria-selected', 'true'))
}

/** Opens accordion `title` ("Tool setup") in `scope` unless it is open; returns its region. */
export async function openInspectorGroup(
  user: User,
  scope: HTMLElement,
  title: string,
): Promise<HTMLElement> {
  const region = within(scope).getByRole('region', { name: title })
  const toggle = region.querySelector<HTMLElement>(
    ':scope > div > h3 > button[aria-expanded], :scope > div > h4 > button[aria-expanded]',
  )
  if (toggle?.getAttribute('aria-expanded') === 'false') await user.click(toggle)
  return region
}

/** Opens the More row in `scope` whose button names `field` ("More (…, Overshoot)"). */
export async function openInspectorMore(
  user: User,
  scope: HTMLElement,
  field: string,
): Promise<void> {
  const button = within(scope).getByRole('button', { name: new RegExp(`^More \\(.*${field}`) })
  if (button.getAttribute('aria-expanded') === 'false') await user.click(button)
}

/** v0.7 PW5: the Plan dock under the 3D view (a plan operation selected). */
export const planDock = (): HTMLElement => screen.getByRole('region', { name: 'Dock' })

/** v0.7 PW5: selects the Plan dock's tab `name` ("Feeds"); returns the tab's content. */
export async function openDockTab(name: string): Promise<HTMLElement> {
  const dock = await screen.findByRole('region', { name: 'Dock' })
  // Radix selects on mousedown; jsdom's panel group prevents the pointerdown (as in Run's tests)
  const tab = within(dock).getByRole('tab', { name: new RegExp(`^${name}\\b`) })
  if (tab.getAttribute('aria-selected') !== 'true') fireEvent.mouseDown(tab, { button: 0 })
  await waitFor(() => expect(tab).toHaveAttribute('aria-selected', 'true'))
  return dock.querySelector<HTMLElement>(`[data-plan-tab='${name.toLowerCase()}']`)!
}

/**
 * v0.7 PW5: types `text` into a field of the Plan dock. jsdom lays everything out at 0 × 0, so
 * the shell's panel group takes a click there for its navigator splitter and focuses it: the
 * field is focused directly instead of clicked.
 */
export async function typeInDock(user: User, field: HTMLElement, text: string): Promise<void> {
  field.focus()
  await user.type(field, text, { skipClick: true })
}

/**
 * v0.7 PW5: shows pass `name` ("Walls") in the Plan dock's Passes tab; returns its params group
 * (the region named after the pass).
 */
export async function showPass(user: User, name: string): Promise<HTMLElement> {
  const tab = await openDockTab('Passes')
  const list = within(tab).getByRole('list', { name: 'Passes of the operation' })
  const button = within(list).getByRole('button', { name: new RegExp(`^${name}\\b`) })
  if (button.getAttribute('aria-current') !== 'true') await user.click(button)
  return within(tab).findByRole('region', { name })
}
