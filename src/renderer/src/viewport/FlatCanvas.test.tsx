// The flat canvas's view of a new drawing (DF1501): fitted before it is first drawn, not after a
// frame at the zoom of the one before.
import { act, renderHook } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { expect, it } from 'vitest'
import type { Bounds2 } from '../../../core/geometry/2d/model'
import { useFlatViewport } from './FlatCanvas'

const box = (size: number): Bounds2 => ({ min: [0, 0], max: [size, size] })
const rootRef = { current: null }

function drawings() {
  /** The zooms that reached the screen (a render React drops does not). */
  const drawn: number[] = []
  const r = renderHook(
    ({ name, size, there }: { name: string; size: number; there: boolean }) => {
      const flat = useFlatViewport({
        rootRef,
        size: { width: 400, height: 400 },
        bounds: there ? box(size) : undefined,
        refitKey: name,
        fitWhen: there,
      })
      const { scale } = flat.view
      useLayoutEffect(() => void drawn.push(scale))
      return flat
    },
    { initialProps: { name: 'a', size: 10, there: true } },
  )
  return { ...r, drawn }
}

it('a new drawing has its own zoom from the first render on', () => {
  const t = drawings()
  const first = t.result.current.view.scale
  t.drawn.length = 0
  t.rerender({ name: 'b', size: 100, there: true })
  expect(t.result.current.view.scale).toBeCloseTo(first / 10)
  expect(t.drawn.length).toBeGreaterThan(0)
  for (const zoom of t.drawn) expect(zoom).toBeCloseTo(first / 10)
})

it('the same drawing keeps the user’s zoom, a new one does not', () => {
  const t = drawings()
  const first = t.result.current.view.scale
  act(() => {
    const { view, setUserView } = t.result.current
    setUserView({ ...view, scale: 2 * view.scale })
  })
  t.rerender({ name: 'a', size: 20, there: true })
  expect(t.result.current.view.scale).toBeCloseTo(first * 2)
  t.rerender({ name: 'b', size: 20, there: true })
  expect(t.result.current.view.scale).toBeCloseTo(first / 2)
})

it('a drawing that comes later is fitted when it is there', () => {
  const t = drawings()
  const first = t.result.current.view.scale
  t.rerender({ name: 'b', size: 40, there: false })
  t.rerender({ name: 'b', size: 40, there: true })
  expect(t.result.current.view.scale).toBeCloseTo(first / 4)
})
