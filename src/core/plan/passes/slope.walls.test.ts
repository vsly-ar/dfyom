// @module-tag heavy
// OP3 (DF1152): the walls' ring of a sloped pocket runs only where a vertical wall stands, when the
// slope finish follows: the clearing cuts the steps itself, so the finish meets no more than before.
// Proven on a height field, each operation after the truth before it.
// Spec: docs/modes/sloped-floor.md#walls-only-at-walls-df1152
import { describe, expect, it } from 'vitest'
import type { Toolpath, ToolpathTool } from '../../toolpath/model'
import { Field, sloped, vbit } from './slope.fixture'

type Pocket = Parameters<typeof sloped>[0][number]

const OPEN: Pocket = {
  center: ['40', '6'],
  length: '90',
  width: '12.02',
  depth: '1',
  angle: '45°',
  hinge: 'vMax',
}
const CLOSED: Pocket = { center: ['40', '25'], length: '40', width: '14', depth: '1', angle: '45°' }

async function cut(pocket: Pocket, clearing: 'adaptive' | 'offset', finish: boolean) {
  const x = await sloped([pocket], [vbit('6', '90°')])
  const id = x.ops()[0]!.id
  await x.update(id, {
    passes: [
      {
        type: 'clear',
        params: clearing === 'adaptive' ? { clearing } : {},
        feeds: { overrides: { ...x.feeds.overrides, stepdown: '2' } },
      },
      { type: 'slope', enabled: finish, feeds: x.feeds },
    ],
  })
  const steps = x.chain(true)
  return { clear: steps[0]!, finish: steps[1] }
}

/** The fed length (mm) of the walls' ring. */
function ring(tp: Toolpath): number {
  let length = 0
  let from: readonly number[] = [0, 0, 0]
  for (const p of tp.passes)
    for (const m of p.moves) {
      if (m.kind === 'drill') continue
      if (p.kind === 'finish' && m.role === 'cut')
        length += Math.hypot(m.to[0] - from[0]!, m.to[1] - from[1]!)
      from = m.to
    }
  return length
}

/** Sweeps a toolpath: the rapids' worst depth into material and the deepest bite of a fed cut. */
function sweep(field: Field, tp: Toolpath, tool: ToolpathTool) {
  let bite = 0
  const rapid = field.sweep(tp, tool, (_at, m, _p, deep) => {
    if (m.kind !== 'drill' && m.role === 'cut') bite = Math.max(bite, deep)
  })
  return { rapid, bite }
}

describe('the walls’ ring only at walls (OP3)', () => {
  it.each(['adaptive', 'offset'] as const)(
    'open at the low side and both ends, %s: no ring; the finish whole, its bites within a layer',
    async (clearing) => {
      const { clear, finish } = await cut(OPEN, clearing, true)
      expect(ring(clear.tp)).toBe(0)
      const field = new Field(0.1, [80, 50])
      expect(sweep(field, clear.tp, clear.cutter).rapid).toBeLessThan(0.05)
      // the leave (0.2 mm normal) stands everywhere over the slope: the clearing cut no deeper
      const slopeAt = (v: number) => -1 - (12.01 - v)
      let least = Infinity
      for (let u = 1; u < 79; u += 0.7)
        for (let v = 0.5; v < 11.9; v += 0.1) least = Math.min(least, field.at(u, v) - slopeAt(v))
      expect(least).toBeGreaterThan(0.2 * Math.SQRT2 - 0.12)
      const f = sweep(field, finish!.tp, finish!.cutter)
      expect(f.rapid).toBeLessThan(0.05)
      // a layer takes 0.5 mm on 45° (`layerDepth`), a cell's rise measured on top
      expect(f.bite).toBeLessThan(0.5 + 0.12)
      for (let u = 5; u < 75; u += 3)
        for (let v = 0.5; v < 8.5; v += 0.5)
          expect(Math.abs(field.at(u, v) - slopeAt(v)), `${u} ${v}`).toBeLessThan(0.15)
    },
    120_000,
  )

  it.each([
    ['9.02', 'offset', {}],
    ['13.02', 'offset', {}],
    ['9.02', 'adaptive', { tiled: true }],
  ] as const)(
    'after another operation, %s mm wide, %s %o: the ring cuts the low strip the clearing cannot',
    async (width, clearing, change) => {
      // the truth after the first pocket ends the lowest level's material at the stock's edge: a
      // strip the tool does not fit in, so no clearing is made for it (it stood 4 mm high)
      const first: Pocket = { center: ['40', '38'], length: '20', width: '12', depth: '1' }
      const slope: Pocket = { ...OPEN, width, center: ['40', `${Number(width) / 2}`] }
      const x = await sloped([first, slope], [vbit('6', '90°')])
      await x.update(x.ops()[1]!.id, {
        passes: [
          {
            type: 'clear',
            params: clearing === 'adaptive' ? { clearing } : {},
            feeds: { overrides: { ...x.feeds.overrides, stepdown: '2' } },
          },
          { type: 'slope', enabled: true, feeds: x.feeds },
        ],
      })
      const field = new Field(0.1, [80, 50])
      for (const s of x.chain(true, change).slice(0, 2))
        expect(sweep(field, s.tp, s.cutter).rapid).toBeLessThan(0.05)
      let most = -Infinity
      for (let v = 0.25; v < Number(width) - 6.5; v += 0.1)
        most = Math.max(most, field.at(40, v) - (-1 - (Number(width) - 0.01 - v)))
      // the leave and one step of 2 mm, a cell's rise measured on top
      expect(most).toBeLessThan(0.2 * Math.SQRT2 + 2 + 0.12)
    },
    120_000,
  )

  it.each(['adaptive', 'offset'] as const)(
    'closed all round, %s: the ring stays; it stays without a slope finish',
    async (clearing) => {
      expect(ring((await cut(CLOSED, clearing, true)).clear.tp)).toBeGreaterThan(100)
      const open = await cut(OPEN, clearing, false)
      expect(open.finish).toBeUndefined()
      expect(ring(open.clear.tp)).toBeGreaterThan(80)
    },
    120_000,
  )
})
