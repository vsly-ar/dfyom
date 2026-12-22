/** Keyboard focus (`:focus-visible`); true where the engine cannot tell (jsdom). */
export function isFocusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible')
  } catch {
    return true
  }
}
