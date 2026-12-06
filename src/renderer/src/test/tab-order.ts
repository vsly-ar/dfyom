// Tab-order checks for forms and dialogs (DF235): Tab goes through the given stops in order and
// reaches every one. user-event's `tab()` moves focus with one `focus()` call, so it never runs
// what a browser runs between the blur of the field being left and the focus of the next one
// (microtasks: a modal dialog's FocusScope that refocuses its container when the blur removed
// nodes). `browserTab` does: the old field blurs with focus on the body and the next element as
// `relatedTarget`, microtasks settle, and the next element only gets focus when nothing else took
// it meanwhile, as in Chromium. Doc: docs/conventions/ui.md#keyboard-and-focus
import { act } from '@testing-library/react'
import { expect } from 'vitest'

const CANDIDATES =
  'input, select, textarea, button, a[href], [tabindex], [contenteditable="true"], summary'

function hidden(el: Element, scope: Element): boolean {
  for (let e: Element | null = el; e !== null && e !== scope.parentElement; e = e.parentElement) {
    if (e.hasAttribute('hidden') || e.hasAttribute('inert')) return true
    const style = getComputedStyle(e)
    if (style.display === 'none' || style.visibility === 'hidden') return true
  }
  return false
}

/**
 * The Tab stops in `scope`, in document order (no positive tabindex in this app). A roving-focus
 * group's root (Radix toggle and radio groups: tabindex 0, it passes focus to its current item)
 * counts as one stop with its item: a focus in it is on that stop.
 */
export function tabStops(scope: Element): HTMLElement[] {
  const all = [...scope.querySelectorAll<HTMLElement>(CANDIDATES)].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !(el as HTMLInputElement).disabled &&
      !(el instanceof HTMLInputElement && el.type === 'hidden') &&
      !hidden(el, scope),
  )
  return all.filter((el) => !all.some((other) => other !== el && el.contains(other)))
}

/** The stop `el` belongs to: itself, or the roving group root it lies in (null: none). */
function stopOf(stops: readonly HTMLElement[], el: Element | null): HTMLElement | null {
  if (el === null) return null
  return stops.find((s) => s === el || s.contains(el)) ?? null
}

/**
 * One Tab (or Shift+Tab) as a browser does it inside `scope` (a dialog's content: the trap wraps
 * at its ends). Redispatches the blur of `from` with the next stop as `relatedTarget`.
 */
export async function browserTab(scope: HTMLElement, shift = false): Promise<void> {
  const from = document.activeElement as HTMLElement | null
  const stops = tabStops(scope)
  const current = stopOf(stops, from)
  const at = current === null ? -1 : stops.indexOf(current)
  const to = stops[(at + (shift ? -1 : 1) + stops.length) % stops.length]
  if (to === undefined) return
  if (from === null) return act(async () => to.focus())
  const retarget = (e: Event) => {
    if (!(e instanceof FocusEvent) || e.relatedTarget !== null || e.target !== from) return
    e.stopImmediatePropagation()
    from.dispatchEvent(new FocusEvent(e.type, { bubbles: e.bubbles, relatedTarget: to }))
  }
  await act(async () => {
    window.addEventListener('blur', retarget, true)
    window.addEventListener('focusout', retarget, true)
    try {
      from.blur()
    } finally {
      window.removeEventListener('blur', retarget, true)
      window.removeEventListener('focusout', retarget, true)
    }
  })
  // the blur's re-render and observers have run: the browser moves on unless focus moved
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  if (document.activeElement === document.body || document.activeElement === null)
    await act(async () => to.focus())
}

function describe(el: Element | null): string {
  if (el === null) return 'nothing'
  const label =
    el.getAttribute('aria-label') ??
    (el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent : null) ??
    el.textContent?.trim().slice(0, 40)
  return `<${el.tagName.toLowerCase()}${el.getAttribute('role') ? ` role=${el.getAttribute('role')}` : ''}> "${label ?? ''}"`
}

/**
 * Focuses `stops[0]` and Tabs (browser-like) through `scope`, expecting focus on each stop in turn
 * and nothing between them; then Shift+Tab back to the first. `scope` is where Tab stays (a
 * dialog's content).
 */
export async function expectTabOrder(
  scope: HTMLElement,
  stops: readonly HTMLElement[],
): Promise<void> {
  const [first] = stops
  if (first === undefined) return
  await act(async () => first.focus())
  const at = () => describe(stopOf(stops, document.activeElement) ?? document.activeElement)
  const visited = [at()]
  for (let i = 1; i < stops.length; i++) {
    await browserTab(scope)
    visited.push(at())
  }
  expect(visited).toEqual(stops.map(describe))
  const back = [at()]
  for (let i = stops.length - 2; i >= 0; i--) {
    await browserTab(scope, true)
    back.push(at())
  }
  expect(back).toEqual([...stops].reverse().map(describe))
}

/**
 * Every Tab stop in `scope` is reached by Tab, one after another in document order (the visual
 * order of this app's single-column forms), and Shift+Tab walks back; returns the stops so a test
 * can check that a field it names is among them.
 */
export async function expectTabReachesAll(scope: HTMLElement): Promise<HTMLElement[]> {
  const stops = tabStops(scope)
  await expectTabOrder(scope, stops)
  return stops
}
