// KeepStill: a column in a scrolled panel whose content can grow by itself (a finding that arrives
// late): what the user reads stays where it is on screen, and the panel scrolls by what was added
// above it. "What the user reads" is the element with the keyboard focus or under the pointer, else
// the group after the one that grew (`after`). Doc: docs/conventions/ui.md#content-that-arrives-late
import { Component, createRef, type ReactNode } from 'react'

export interface KeepStillProps {
  /** Another subject (a selection): its content is new, nothing is kept. */
  subject: string
  /** The content that arrives: only its change is evened out. */
  content: unknown
  /** Selector of the group that grows; the element after it stays when nothing is pointed at. */
  after: string
  className?: string | undefined
  children: ReactNode
}

function scrollerOf(el: Element | null): Element | undefined {
  for (let e = el; e !== null; e = e.parentElement) {
    const overflow = getComputedStyle(e).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && e.scrollHeight > e.clientHeight) return e
  }
  return undefined
}

interface Kept {
  readonly anchor: Element
  readonly top: number
}

export class KeepStill extends Component<KeepStillProps> {
  private readonly root = createRef<HTMLDivElement>()

  override getSnapshotBeforeUpdate(prev: KeepStillProps): Kept | null {
    const root = this.root.current
    if (root === null || prev.subject !== this.props.subject || prev.content === this.props.content)
      return null
    const focused = document.activeElement
    const hovered = [...root.querySelectorAll(':hover')].at(-1)
    const next = root.querySelector(this.props.after)?.nextElementSibling
    // (no such group yet: it comes before everything that is there now)
    const anchor =
      focused !== null && focused !== root && root.contains(focused)
        ? focused
        : (hovered ?? next ?? root.firstElementChild)
    if (anchor === null) return null
    return { anchor, top: anchor.getBoundingClientRect().top }
  }

  override componentDidUpdate(_prev: KeepStillProps, _state: unknown, kept: Kept | null): void {
    if (kept === null || !kept.anchor.isConnected) return
    const moved = kept.anchor.getBoundingClientRect().top - kept.top
    if (moved === 0) return
    const scroller = scrollerOf(this.root.current)
    if (scroller !== undefined) scroller.scrollTop += moved
  }

  override render(): ReactNode {
    return (
      <div ref={this.root} className={this.props.className}>
        {this.props.children}
      </div>
    )
  }
}
