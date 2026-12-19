// The paced React view of a store (hardening DF690) and the 3D view's frame pace: a change right
// after a slow render waits that render's cost and is then rendered once, at its latest state; a
// fast window renders each change at once; a store listener sees every change. A slow frame holds
// the next request as long as it took, a fast one does not. Renders and frames share one budget
// (DF908): each waits for the cost of the last paced work of either kind.
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import { describe, expect, it } from 'vitest'
import { createStore } from 'zustand/vanilla'
import { framePacer, SLOW_FRAME_MS } from '../viewport/frame-pace'
import { paceBudget, pacedView, type PaceClock } from './paced-view'

/** A fake clock: `cost` ms pass in each render; timers run when `advance` passes them. */
function fakeClock(): PaceClock & { t: number; cost: number; advance(ms: number): void } {
  const timers: { at: number; fn: () => void }[] = []
  const c = {
    t: 0,
    cost: 0,
    now: () => c.t,
    setTimeout(fn: () => void, ms: number) {
      const timer = { at: c.t + ms, fn }
      timers.push(timer)
      return timer
    },
    clearTimeout(h: unknown) {
      const i = timers.indexOf(h as (typeof timers)[number])
      if (i >= 0) timers.splice(i, 1)
    },
    // the render the listeners scheduled takes `cost`, then the commit is done
    afterRender(fn: () => void) {
      c.t += c.cost
      fn()
    },
    advance(ms: number) {
      const end = c.t + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const next = timers[0]
        if (next === undefined || next.at > end) break
        timers.shift()
        c.t = next.at
        next.fn()
      }
      c.t = end
    },
  }
  return c
}

describe('pacedView (DF690)', () => {
  it('renders each change at once while renders are cheap', () => {
    const store = createStore(() => ({ n: 0 }))
    const clock = fakeClock()
    const view = pacedView(store, { clock })
    const seen: number[] = []
    view.subscribe(() => seen.push(view.getState().n))
    for (let i = 1; i <= 3; i++) {
      store.setState({ n: i })
      clock.advance(100)
    }
    expect(seen).toEqual([1, 2, 3])
  })

  it('after a slow render, waits its cost and renders only the latest state', () => {
    const store = createStore(() => ({ n: 0 }))
    const clock = fakeClock()
    clock.cost = 150
    const view = pacedView(store, { clock })
    const seen: { n: number; at: number }[] = []
    view.subscribe(() => seen.push({ n: view.getState().n, at: clock.t }))
    // ten pushes a second, each render 150 ms
    for (let i = 1; i <= 10; i++) {
      store.setState({ n: i })
      clock.advance(100)
    }
    clock.advance(1000)
    // never a queue: fewer renders than pushes, each the latest, the last one shown
    expect(seen.length).toBeLessThan(10)
    expect(seen.at(-1)!.n).toBe(10)
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.n).toBeGreaterThan(seen[i - 1]!.n)
      // a render's cost passed between two renders (half the time free for input)
      expect(seen[i]!.at - seen[i - 1]!.at).toBeGreaterThanOrEqual(2 * 150)
    }
    expect(view.cost).toBe(150)
  })

  it('the store stays live: its own listeners and getState see every change', () => {
    const store = createStore(() => ({ n: 0 }))
    const clock = fakeClock()
    clock.cost = 500
    const view = pacedView(store, { clock })
    view.subscribe(() => undefined)
    const live: number[] = []
    store.subscribe((s) => live.push(s.n))
    store.setState({ n: 1 })
    store.setState({ n: 2 })
    store.setState({ n: 3 })
    expect(live).toEqual([1, 2, 3])
    expect(store.getState().n).toBe(3)
    // the view showed the first and waits to show the last
    expect(view.getState().n).toBe(1)
    clock.advance(500)
    expect(view.getState().n).toBe(3)
  })

  it("the user's change renders at once, with the held push; only the machine's wait", () => {
    const store = createStore(() => ({ n: 0, ticked: false }))
    const clock = fakeClock()
    clock.cost = 200
    let machine = true
    const view = pacedView(store, { clock, deferrable: () => machine })
    const seen: string[] = []
    view.subscribe(() => seen.push(`${view.getState().n}${view.getState().ticked ? '+' : ''}`))
    store.setState({ n: 1 })
    clock.advance(50)
    // a push within the last render's cost waits
    store.setState({ n: 2 })
    expect(seen).toEqual(['1'])
    // a click: rendered at once, the held push with it
    machine = false
    store.setState({ ticked: true })
    machine = true
    expect(seen).toEqual(['1', '2+'])
    // the held push's timer does not render it again
    clock.advance(1000)
    expect(seen).toEqual(['1', '2+'])
  })

  it('off: every change goes to React at once (component tests)', () => {
    const store = createStore(() => ({ n: 0 }))
    const clock = fakeClock()
    clock.cost = 500
    const view = pacedView(store, { clock, enabled: false })
    const seen: number[] = []
    view.subscribe(() => seen.push(view.getState().n))
    store.setState({ n: 1 })
    store.setState({ n: 2 })
    expect(seen).toEqual([1, 2])
  })
})

describe('framePacer (DF690)', () => {
  const setup = () => {
    const clock = fakeClock()
    const requests: number[] = []
    const pacer = framePacer(() => requests.push(clock.t), clock)
    const draw = (ms: number) =>
      pacer.timed(() => {
        clock.t += ms
      })
    return { clock, requests, pacer, draw }
  }

  it('a fast frame never holds the next request', () => {
    const { requests, pacer, draw } = setup()
    draw(SLOW_FRAME_MS - 1)
    pacer.invalidate()
    pacer.invalidate()
    expect(requests).toHaveLength(2)
  })

  it('after a slow frame, requests wait its cost and come as one', () => {
    const { clock, requests, pacer, draw } = setup()
    draw(300)
    const end = clock.t
    pacer.invalidate()
    pacer.invalidate()
    clock.advance(100)
    pacer.invalidate()
    expect(requests).toEqual([])
    clock.advance(200)
    expect(requests).toEqual([end + 300])
    expect(pacer.cost).toBe(300)
  })

  it('dispose drops a held request', () => {
    const { clock, requests, pacer, draw } = setup()
    draw(300)
    pacer.invalidate()
    pacer.dispose()
    clock.advance(1000)
    expect(requests).toEqual([])
  })
})

describe('one budget for renders and frames (DF908)', () => {
  it('a render and a slow frame take turns, each followed by its cost free', () => {
    const clock = fakeClock()
    const budget = paceBudget()
    const store = createStore(() => ({ n: 0 }))
    clock.cost = 200
    const view = pacedView(store, { clock, budget })
    const work: string[] = []
    const pacer = framePacer(() => work.push(`frame ${clock.t}`), clock, budget)
    view.subscribe(() => {
      work.push(`render ${clock.t}`)
      // the render's commit asks for a frame: not drawn right after the render
      pacer.invalidate()
    })
    // a push renders (0–200); the frame it asks for waits until 400
    store.setState({ n: 1 })
    expect(work).toEqual(['render 0'])
    clock.advance(200)
    expect(work).toEqual(['render 0', 'frame 400'])
    // the frame costs 300 (400–700): a push meanwhile renders at 1000, not at 400 + 200
    pacer.timed(() => {
      clock.t += 300
    })
    store.setState({ n: 2 })
    clock.advance(299)
    expect(work).toEqual(['render 0', 'frame 400'])
    clock.advance(1)
    expect(work).toEqual(['render 0', 'frame 400', 'render 1000'])
    // its frame at 1000 + 2 × 200
    clock.advance(400)
    expect(work).toEqual(['render 0', 'frame 400', 'render 1000', 'frame 1400'])
  })

  it('a held request whose turn another took waits again', () => {
    const clock = fakeClock()
    const budget = paceBudget()
    const requests: number[] = []
    const pacer = framePacer(() => requests.push(clock.t), clock, budget)
    budget.spent(0, 100)
    pacer.invalidate()
    // other paced work (100–250) before the request's turn at 200
    clock.advance(100)
    budget.spent(100, 250)
    clock.advance(150)
    expect(requests).toEqual([])
    clock.advance(150)
    expect(requests).toEqual([400])
  })
})
