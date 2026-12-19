// focusNewItem (hardening DF594, DF658, DF926): after Add › item the new item's first field takes
// the focus, also when the closing menu moved it from its item to its own content first.
// Doc: docs/conventions/ui.md#keyboard-and-focus
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { focusNewItem } from './focus-new-item'

let frames: FrameRequestCallback[] = []
const flush = (n: number) => {
  for (let i = 0; i < n && frames.length > 0; i++) {
    const now = frames
    frames = []
    now.forEach((cb) => cb(0))
  }
}

/** An open menu with one item, its trigger, and the new item's inspector with a Name field. */
function page() {
  document.body.innerHTML = `
    <button id="trigger">Add</button>
    <div role="menu" tabindex="-1" id="menu"><div role="menuitem" tabindex="-1" id="item">Chamfer</div></div>
    <section data-inspector-for="eb1"><input id="name" /></section>
    <input id="elsewhere" />`
  const get = (id: string) => document.getElementById(id)!
  return { trigger: get('trigger'), menu: get('menu'), item: get('item'), name: get('name') }
}

describe('focusNewItem', () => {
  beforeEach(() => {
    frames = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('focuses the new field once the menu is gone', () => {
    const { trigger, menu, item, name } = page()
    item.focus()
    focusNewItem('eb1', [item, trigger])
    flush(3)
    expect(document.activeElement).toBe(item)
    menu.remove()
    flush(1)
    expect(document.activeElement).toBe(name)
  })

  it('DF926: focus the closing menu moved to its own content is still the add’s', () => {
    const { trigger, menu, item, name } = page()
    item.focus()
    focusNewItem('eb1', [item, trigger])
    // the item's pointer leave focuses the menu content before the first frame (slow frames)
    menu.focus()
    flush(2)
    menu.remove()
    flush(1)
    expect(document.activeElement).toBe(name)
  })

  it('leaves the focus alone once the user moved it elsewhere', () => {
    const { trigger, menu, item } = page()
    item.focus()
    focusNewItem('eb1', [item, trigger])
    menu.remove()
    document.getElementById('elsewhere')!.focus()
    flush(3)
    expect(document.activeElement).toBe(document.getElementById('elsewhere'))
  })
})
