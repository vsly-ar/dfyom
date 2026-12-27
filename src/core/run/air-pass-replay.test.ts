// @module-tag heavy
// DF1557: the air pass of an exported file, replayed on the stock with every tool's Z0 set on the
// surface the file names: it cuts nothing, whatever the tools are zeroed on, on a tilted plane too.
// Doc: docs/modes/run-air-pass.md#zeros-on-other-surfaces-df1557
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { drill, facedTop, onPlane, planned, rect, type Run } from '../post/tilted-plan.fixture'
import { replayZeros } from '../post/zero-replay.fixture'
import { liftFile, type AirPassFileOptions } from './air-pass-file'
import { prepareGcodeFile } from './gcode-file'

type Planned = Awaited<ReturnType<typeof planned>>

const AT = { workZero: [-300, -200, -90], mpos: [-300, -200, -1] } as const

const lift = (text: string, o: AirPassFileOptions = {}) => {
  const file = prepareGcodeFile(text)
  expect(file.refusals).toEqual([])
  return liftFile(file, { ceiling: -1, ...o }, AT)
}

/** What the air pass of setup `id`'s file takes from the stock the setups before it left (mm³). */
function taken(t: Planned, id: string, text: string): number {
  const after = t.setups().slice(t.setups().findIndex((s) => s.id === id) + 1)
  const none = after.map((s) => [s.id, ''] as const)
  const of = (x: string) => replayZeros(t.app.d, t.planId, new Map([[id, x], ...none])).deeper
  return of(text) - of('')
}

const two = async (run: Run, partId: string, on?: string) => {
  const add = (shape: object, depth: string) =>
    run('design.pocket.add', { partId, ...(on === undefined ? {} : { on }), shape, depth })
  await add(rect('70', '30', '24'), '4')
  // a smaller corner: a smaller tool, after the first
  await add({ ...rect('90', '10', '8'), cornerRadius: '2.2' }, '3')
}
const plane = [{ hinge: 'uMax', angle: 20 }] as const

/** The air pass of a plan's setup, as Run streams it. */
const ofPlan = async (t: Planned, setupId: string) =>
  expectOk(
    await t.app.export({ setupId, workZero: AT.workZero, airPass: { ceiling: -1 } }),
  ).lines.join('\n')

const cases: readonly {
  readonly name: string
  readonly planes: Parameters<typeof planned>[0]
  readonly design: (run: Run, partId: string) => Promise<void>
  /** The stock over Z0 by the file (mm). */
  readonly top: number
}[] = [
  {
    name: 'a tool zeroed on a floor',
    planes: [],
    design: async (run, partId) => {
      await run('design.facing.add', { partId, depth: '6' })
      await two(run, partId)
    },
    top: 0,
  },
  {
    name: 'a tilted setup',
    planes: plane,
    design: (run, partId) => two(run, partId, 'plane1'),
    // the block's far edge over the hinge edge: 100 · sin 20°
    top: 34.202,
  },
  {
    name: 'a tilted setup after the top was faced',
    planes: plane,
    design: async (run, partId) => {
      await facedTop(run, partId)
      await two(run, partId, 'plane1')
      await drill(run, partId, 'plane1', '80')
    },
    // the raw stock, not the 33.262 left: that one is only sure not to be too large
    top: 34.202,
  },
  {
    name: 'a corner that stands inside the box round an earlier cut',
    planes: [
      { hinge: 'vMin', angle: 5 },
      { hinge: 'uMax', angle: 8 },
    ],
    design: async (run, partId) => {
      // round, past the edge: both corners of the stock's highest edge stay
      await run('design.pocket.add', {
        ...{ partId, on: 'plane1', depth: '5' },
        shape: { kind: 'circle', center: ['30', '30'], diameter: '62' },
      })
      const small = { ...rect('6', '6', '10'), cornerRadius: '3' }
      await run('design.pocket.add', { partId, on: 'plane2', shape: small, depth: '4' })
      await two(run, partId, 'plane2')
    },
    top: 13.917,
  },
]

describe('an air pass cuts nothing (DF1557)', () => {
  it.each(cases)(
    '$name',
    async ({ planes, design, top }) => {
      const t = await planned(planes, design)
      const { id } = t
        .setups()
        .find((s) => s.plane === (planes.length === 0 ? undefined : `plane${planes.length}`))!
      const text = expectOk(await t.file(id))
      expect(text).toContain('(Z0 for tool ')
      expect(taken(t, id, text)).toBeGreaterThan(1000)
      const r = expectOk(lift(text))
      expect(r.stockTop).toBeCloseTo(top, 2)
      expect(taken(t, id, r.lines.join('\n')), 'the file').toBeLessThan(1)
      expect(taken(t, id, await ofPlan(t, id)), 'the plan').toBeLessThan(1)
    },
    120_000,
  )

  it('a tilted file that does not say how high the stock is wants the stock top', async () => {
    const t = await planned(plane, async (run, partId) => {
      await onPlane(run, partId, 'plane1', '70')
    })
    const { id } = t.setups().find((s) => s.plane !== undefined)!
    const text = expectOk(await t.file(id)).replace(
      /\(Z0 on the plane: .*\)/,
      '(Z0 on the plane: at the height of the hinge edge)',
    )
    expect(expectErrCode(lift(text), 'run.airPass').issues[0]?.rule).toBe('airPassStockHeight')
    expect(expectOk(lift(text, { stockTop: 34.3 })).stockTop).toBe(34.3)
  }, 120_000)
})
