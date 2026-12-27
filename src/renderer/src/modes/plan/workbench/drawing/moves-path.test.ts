// The texts of a pass's paths, kept with its moves (DF1501): each layer has exactly the moves it
// had when every layer read all of them, and is written again only for another scale or limit.
import { beforeEach, expect, it, vi } from 'vitest'
import { engagementBand, type DrawSegment, type PassMoves } from './drawing-model'
import { movesPath, type PathOf } from './moves-path'
import { segmentsPath } from './segments-path'

vi.mock('./segments-path', async (original) => {
  const real = await original<typeof import('./segments-path')>()
  return { ...real, segmentsPath: vi.fn(real.segmentsPath) }
})
const texts = vi.mocked(segmentsPath)
beforeEach(() => {
  texts.mockClear()
})

const GROUPS = ['cut', 'entry', 'leadLink', 'nonCutting'] as const
const BANDS = ['light', 'under', 'atLimit', 'over'] as const

function moves(seed: number): PassMoves {
  let r = seed
  const random = () => (r = (r * 48271) % 2147483647) / 2147483647
  const at = () => [random() * 50, random() * 50, -random() * 5] as const
  const segments = Array.from({ length: 400 }, (): DrawSegment => {
    const group = GROUPS[Math.floor(random() * 4)]!
    return {
      a: at(),
      b: at(),
      role: 'cut',
      group,
      rapid: false,
      ...(group === 'cut' ? { engagement: random() * 120 } : {}),
    }
  })
  return { segments, drills: [], helix: undefined, entry: undefined, engagementLimit: 90 }
}

/** As each layer picked its moves before. */
const picks = (of: PathOf, limit: number) => (s: DrawSegment) =>
  of === 'touching'
    ? s.group !== 'nonCutting'
    : (BANDS as readonly PathOf[]).includes(of)
      ? s.engagement !== undefined && engagementBand(s.engagement, limit) === of
      : s.group === of

it('each layer has its moves, at any scale', () => {
  for (const m of [moves(3), moves(4)])
    for (const scale of [
      { x: 2, y: 2 },
      { x: 2, y: 9 },
    ])
      for (const view of ['plan', 'section'] as const)
        for (const of of [...GROUPS, ...BANDS, 'touching'] as const)
          for (const limit of [60, 90])
            expect(movesPath(m, of, limit, view, scale)).toBe(
              segmentsPath(m.segments, picks(of, limit), view, scale, of === 'nonCutting'),
            )
})

it('is written once per layer, view and limit, again for another scale or other moves', () => {
  const m = moves(5)
  const all = (scale: number, of = m) => {
    texts.mockClear()
    for (const view of ['plan', 'section'] as const)
      for (const g of [...GROUPS, 'touching'] as const)
        movesPath(of, g, 0, view, { x: scale, y: scale })
    return texts.mock.calls.length
  }
  expect([all(2), all(2), all(3), all(3), all(2)]).toEqual([10, 0, 10, 0, 10])
  expect(all(2, moves(6))).toBe(10)
  texts.mockClear()
  movesPath(m, 'over', 60, 'plan', { x: 2, y: 2 })
  movesPath(m, 'over', 90, 'plan', { x: 2, y: 2 })
  expect(texts).toHaveBeenCalledTimes(2)
})
