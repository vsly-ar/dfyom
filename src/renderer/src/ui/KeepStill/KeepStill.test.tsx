// Spec: docs/conventions/ui.md#content-that-arrives-late (jsdom has no layout: positions are given)
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeepStill } from './KeepStill'

const ROW = 30

/** A scrolled panel: `rows` in the Checks, then a field; everything one row high. */
function Panel({ subject = 'a', rows }: { subject?: string; rows: readonly string[] }) {
  return (
    <div data-testid="scroller" style={{ overflowY: 'auto' }}>
      <KeepStill subject={subject} content={rows.join()} after="[data-checks]">
        <section data-checks="">
          {rows.map((r) => (
            <p key={r}>{r}</p>
          ))}
        </section>
        <input aria-label="field" />
      </KeepStill>
    </div>
  )
}

/** Lays the panel out: a row per finding, the scroller's offset taken off. */
function layout() {
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const scroller = this.closest('[data-testid=scroller]')!
    const rows = [...scroller.querySelectorAll('p')]
    const at = this instanceof HTMLParagraphElement ? rows.indexOf(this) : rows.length
    return new DOMRect(0, at * ROW - scroller.scrollTop, 100, ROW)
  })
}

afterEach(() => vi.restoreAllMocks())

describe('KeepStill', () => {
  it('a finding that arrives scrolls the panel, the field below stays where it was', () => {
    layout()
    const r = render(<Panel rows={['one']} />)
    const top = () => r.getByLabelText('field').getBoundingClientRect().top
    const before = top()
    r.rerender(<Panel rows={['one', 'two']} />)
    expect(top()).toBe(before)
    expect(r.getByTestId('scroller').scrollTop).toBe(ROW)
    r.rerender(<Panel rows={['one']} />)
    expect(r.getByTestId('scroller').scrollTop).toBe(0)
  })

  it('another subject is new content: nothing is kept', () => {
    layout()
    const r = render(<Panel rows={['one']} />)
    r.rerender(<Panel subject="b" rows={['one', 'two', 'three']} />)
    expect(r.getByTestId('scroller').scrollTop).toBe(0)
  })
})
