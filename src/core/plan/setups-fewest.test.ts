// DF1273: a chamfer on an edge that is cut from the other side does not split its own side in two
// setups when that side can simply come second.
// Doc: docs/modes/edge-chamfers.md#fewest-setups-df1273
import { describe, expect, it } from 'vitest'
import { pocket, rect } from '../design/edge-break.fixture'
import { expectOk } from '../../shared/testing/result'
import { planOf, ui, type Features } from './left-out.fixture'

const relief = (depth: number, shape = rect(25, 30, 20, 20, 3)): Features[number] =>
  pocket(depth, shape, { on: 'stock.bottom' })
const outline: Features[number] = [
  'profile',
  { side: 'outside', slotWidth: '6.3', shape: rect(50, 30, 80, 44) },
]
/** A through pocket: cut all to chips, it frees nothing. */
const window: Features[number] = pocket(12, rect(65, 30, 20, 16, 3), { through: true })
const exit = (...ids: string[]): Features[number] => [
  'edgeBreak',
  { on: 'stock.bottom', targets: ids.map((edgeOf) => ({ edgeOf, on: 'stock.bottom' })) },
]

async function setups(...features: Features) {
  const p = await planOf(features, { thickness: '12' })
  return {
    ...p,
    names: () => p.d.doc.plans[p.planId]!.setups.map((x) => x.name),
    ops: (i: number) =>
      p.d.doc.plans[p.planId]!.setups[i]!.operations.flatMap((o) => o.designOperationIds),
  }
}

describe('the fewest setups (DF1273)', () => {
  it('an exit edge: the top first, then the whole bottom', async () => {
    const p = await setups(relief(4), window, exit('pocket2'))
    expect(p.names()).toEqual(['Top', 'Bottom'])
    expect(p.ops(0)).toEqual(['pocket2'])
    expect(p.ops(1)).toEqual(['pocket1', 'edgeBreak1_edge1'])
    await p.evaluate()
    expect(await p.export()).toHaveLength(2)
    expect(p.findings().filter((w) => w.severity === 'error')).toEqual([])
  })

  it('the chamfer follows the cuts of its side, also with its tool still in the spindle', async () => {
    const p = await setups(
      relief(6, rect(45, 30, 80, 40, 3)),
      pocket(7, rect(40, 30, 16, 12, 3)),
      ['edgeBreak', { on: 'stock.top', targets: [{ edgeOf: 'pocket2' }] }],
      exit('pocket2'),
    )
    expect(p.names()).toEqual(['Top', 'Bottom'])
    expect(p.ops(0)).toEqual(['pocket2', 'edgeBreak1_edge1'])
    expect(p.ops(1)).toEqual(['pocket1', 'edgeBreak2_edge1'])
  })

  it('without such an edge the order stays: the bottom first', async () => {
    expect((await setups(relief(4), outline)).names()).toEqual(['Bottom', 'Top'])
  })

  it('a cut-out keeps the rest of the bottom before it: no milling on tabs or a skin', async () => {
    const skin = (pass: boolean): Features[number] => [
      'profile',
      { ...outline[1], skin: { thickness: '0.3', pass } },
    ]
    const three = ['Bottom', 'Top', 'Bottom 2']
    const tabs = await setups(relief(4), outline, exit('profile1'))
    expect(tabs.names()).toEqual(three)
    expect([tabs.ops(0), tabs.ops(2)]).toEqual([['pocket1'], ['edgeBreak1_edge1']])
    for (const cut of [outline, skin(true), skin(false)])
      expect((await setups(relief(4), window, cut, exit('pocket2'))).names()).toEqual(three)
  })

  it('a cut-out with only its bevels below: two setups', async () => {
    const p = await setups(outline, exit('profile1'))
    expect(p.names()).toEqual(['Top', 'Bottom'])
    expect(p.ops(1)).toEqual(['edgeBreak1_edge1'])
  })

  it('a faced bottom stays first, as the datum', async () => {
    const p = await setups(
      ['facing', { depth: '0.5', on: 'stock.bottom' }],
      window,
      exit('pocket1'),
    )
    expect(p.names()).toEqual(['Bottom', 'Top', 'Bottom 2'])
  })

  it('so does one that clears under a through cut, which would go deeper without it', async () => {
    const hole: Features[number] = [
      'drilling',
      { center: ['25', '30'], diameter: '6', bottom: 'through' },
    ]
    const p = await setups(relief(8), hole, window, exit('pocket2'))
    expect(p.names()).toEqual(['Bottom', 'Top', 'Bottom 2'])
  })

  it('edges broken from both sides need three setups in either order: the default one', async () => {
    const p = await setups(
      relief(5, rect(45, 30, 80, 40, 3)),
      pocket(8, rect(40, 30, 16, 12, 3)),
      exit('pocket2'),
      ['edgeBreak', { on: 'stock.top', targets: [{ edgeOf: 'pocket1', on: 'stock.top' }] }],
    )
    expect(p.names()).toEqual(['Bottom', 'Top', 'Bottom 2'])
  })

  it('a plan that exists keeps its order', async () => {
    const p = await setups(relief(4), window)
    const run = async (name: string, args: object) =>
      expectOk(await p.d.dispatch(name, args, ui)).value
    await run('design.edgeBreak.add', { partId: p.partId, ...exit('pocket2')[1] })
    await run('project.apply', {})
    await run('plan.rebuild', { planId: p.planId })
    expect(p.names()).toEqual(['Bottom', 'Top', 'Bottom 2'])
  })
})
