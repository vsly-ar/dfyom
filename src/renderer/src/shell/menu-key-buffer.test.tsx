// QoL research 2026-12-12 Q9 (hardening DF659): letters typed before a shortcut's menu has focus
// reach it in order; a shortcut ends the hold; without a menu the held keys are dropped.
// Doc: docs/conventions/ui.md#keyboard-and-focus
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdKeysForMenu } from './menu-key-buffer'

const press = (key: string, init: KeyboardEventInit = {}) =>
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  )
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

function menu(): { el: HTMLElement; keys: string[] } {
  const el = document.createElement('div')
  el.setAttribute('role', 'menu')
  el.tabIndex = -1
  const keys: string[] = []
  el.addEventListener('keydown', (e) => keys.push(e.key))
  document.body.append(el)
  return { el, keys }
}

describe('holdKeysForMenu', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  it('gives the letters and Enter typed before the menu took focus to the menu, in order', async () => {
    const page: string[] = []
    const onPage = (e: KeyboardEvent) => page.push(e.key)
    window.addEventListener('keydown', onPage)
    holdKeysForMenu()
    press('Shift')
    press('p')
    press('Enter')
    window.removeEventListener('keydown', onPage)
    // while held, the page saw only the modifier
    expect(page).toEqual(['Shift'])
    const m = menu()
    m.el.focus()
    // one key per task: on a loaded machine a fixed wait ended between the two
    await vi.waitFor(() => expect(m.keys).toEqual(['p', 'Enter']))
  })

  it('ends at a shortcut: that key and the ones after it act as usual', async () => {
    const page: string[] = []
    const onPage = (e: KeyboardEvent) => page.push(e.key)
    window.addEventListener('keydown', onPage)
    holdKeysForMenu()
    press('z', { metaKey: true })
    press('p')
    window.removeEventListener('keydown', onPage)
    expect(page).toEqual(['z', 'p'])
  })

  it('drops the held keys when no menu comes', async () => {
    holdKeysForMenu(document, 5)
    press('p')
    await tick(20)
    const m = menu()
    m.el.focus()
    await tick(10)
    expect(m.keys).toEqual([])
  })
})
