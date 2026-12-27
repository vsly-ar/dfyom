// DF1532: what a round bar does not take is refused by the commands, in either order.
// Doc: docs/architecture/library.md#shape-df1532
import type { ErrorCode } from '../../shared/errors/codes'
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { expectErrCode } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { stepPath } from '../import/step/step.testing'
import { importStep, stepSetup } from './reference-step.testing'
import { designSetup, type DesignSetup } from './design.fixture'

const BAR = {
  shape: 'roundBar',
  length: '100',
  diameter: '50',
  material: { name: '6061-T6', class: 'aluminum' },
}
const setup = () =>
  designSetup({ services: { region2d: nodeRegion2d(), experimental: () => true } })
const toBar = (s: DesignSetup) => ['design.part.update', { partId: s.partId, stock: BAR }] as const

const CASES: [string, (s: DesignSetup) => readonly [string, object]][] = [
  [
    'planes',
    (s) => [
      'design.plane.set',
      { partId: s.partId, name: 'Slope', face: '+z', hinge: 'vMin', angle: '20' },
    ],
  ],
  [
    'features',
    (s) => [
      'design.edgeBreak.add',
      {
        partId: s.partId,
        on: 'stock.top',
        form: 'chamfer',
        width: '1',
        targets: [{ edgeOf: 'stock.top' }],
      },
    ],
  ],
  [
    'operations',
    (s) => [
      'design.pocket.add',
      {
        partId: s.partId,
        on: 'stock.side[1]',
        shape: { kind: 'circle', center: ['20', '10'], diameter: '6' },
        depth: '5',
      },
    ],
  ],
]

const refused = async (
  s: DesignSetup,
  name: string,
  args: object,
  code: ErrorCode = 'input.malformed',
) => expectErrCode(await s.d.dispatch(name, args, uiSource()), code).issues

describe('a round bar does not take', () => {
  it.each(CASES)('%s: refused on a bar, and a bar refused where one is', async (what, make) => {
    const on = await setup()
    await on.run(...toBar(on))
    const said = await refused(on, ...make(on))
    expect(said[0]).toMatchObject({
      rule: 'roundBar',
      path: expect.arrayContaining(['parts', on.partId, what]) as unknown,
    })
    const off = await setup()
    await off.run(...make(off))
    const then = await refused(off, ...toBar(off))
    expect(then.every((i) => i.rule === 'roundBar')).toBe(true)
    // nothing else of the part is in the way
    await off.run('design.part.update', { partId: off.partId, name: 'Still editable' })
  })

  it('splitting', async () => {
    const s = await setup()
    await s.run(...toBar(s))
    const said = await refused(
      s,
      'design.split.set',
      {
        partId: s.partId,
        split: { lines: [{ axis: 'x', at: '50' }] },
      },
      'model.invariant',
    )
    expect(said[0]?.rule).toBe('splitBar')
  })

  it('a size from a model; new parts from its bodies are blocks of its material', async () => {
    const s = await stepSetup({
      stock: { name: 'Bar', ...BAR },
      services: { experimental: () => true },
    })
    const path = stepPath('two-bodies')
    const said = await refused(s, 'design.reference.import', {
      partId: s.partId,
      path,
      sizeStock: true,
    })
    expect(said[0]).toMatchObject({ path: ['sizeStock'], rule: 'roundBar' })
    const { partIds } = await importStep(s, 'two-bodies', { asParts: true })
    for (const id of partIds!)
      expect(s.d.doc.snapshots[s.d.doc.parts[id]!.stock]!.values).toMatchObject({
        shape: 'block',
        material: BAR.material,
      })
  })
})
