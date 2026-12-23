// DF1272: the edges "Chamfer all edges" and `design.edge.list` offer are those the part has:
// headless, with the real solid. Whatever is listed gives a bevel without a finding.
// Doc: docs/conventions/ui.md#pick-edges-eb3
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from './edge-break.fixture'
import { planOf, ui } from '../plan/left-out.fixture'

type Features = Parameters<typeof planOf>[0]
type Listed = { edges: { edgeOf: string }[]; leftOut: { edgeOf: string; reason: string }[] }

async function part(...features: Features) {
  const p = await planOf(features)
  const list = async (args: object = {}) =>
    expectOk(await p.d.dispatch('design.edge.list', { partId: p.partId, ...args }, ui))
      .value as Listed
  /** One chamfer on everything listed: its findings. */
  const breakAll = async (args: { on?: string; form?: string } = {}) => {
    const { edges } = await list(args)
    expectOk(
      await p.d.dispatch(
        'design.edgeBreak.add',
        { partId: p.partId, on: 'stock.top', ...args, targets: edges },
        ui,
      ),
    )
    const e = expectOk(await p.evaluations.evaluate(p.partId, new AbortController().signal))
    expect(e.status).toBe('done')
    return e.evaluation!.warnings.filter((w) => w.code.startsWith('dfm.edgeBreak'))
  }
  return { ...p, list, breakAll }
}

describe('design.edge.list (DF1272)', () => {
  /** Pocket 2 takes Pocket 1's rim away; Pocket 3 stands free. */
  const features: Features = [
    pocket(5, rect(30, 30, 10, 10)),
    pocket(6, rect(30, 30, 30, 30)),
    pocket(4, rect(75, 30, 20, 20)),
  ]

  it('leaves out an edge the part does not have; all of the rest give bevels without findings', async () => {
    const p = await part(...features)
    expect(await p.list()).toEqual({
      edges: [{ edgeOf: 'stock.top' }, { edgeOf: 'pocket2' }, { edgeOf: 'pocket3' }],
      leftOut: [{ edgeOf: 'pocket1', reason: 'gone' }],
    })
    expect(await p.breakAll()).toEqual([])
    // broken now
    expect((await p.list()).edges).toEqual([])
  })

  it('an edge too steep for the V-bit is left out, with a pointed enough one listed', async () => {
    const p = await part(
      ['plane.set', { hinge: 'vMin', angle: '45°' }],
      pocket(0, rect(50, 10, 110, 20.2), { slope: 'plane1' }),
      // a slot up the slope, its end taken by a deeper pocket: only its two climbing sides are left
      pocket(18, rect(50, 3, 10, 20)),
      pocket(19, rect(50, 17, 30, 12)),
      ['line', { paths: [{ segment: { start: ['20', '45'], end: ['80', '45'] } }], depth: '2' }],
    )
    const wide = await p.list()
    expect(wide.leftOut).toContainEqual({ edgeOf: 'pocket2', reason: 'steep' })
    // a groove needs its wall picked
    expect(wide.edges.map((e) => e.edgeOf)).not.toContain('line1')
    expect((await p.list({ angle: 60 })).edges).toContainEqual({ edgeOf: 'pocket2' })
    expect(await p.breakAll()).toEqual([])
  })

  it('a Clones source stands for its copies; with one copy broken, the others by themselves', async () => {
    const clones: Features[number] = [
      'clones',
      {
        source: { operationIds: ['pocket1'] },
        rows: [{ kind: 'offset', count: 2, du: '30', dv: '0' }],
      },
    ]
    const first = pocket(4, rect(20, 30, 16, 12))
    const p = await part(first, clones)
    expect((await p.list()).edges).toEqual([{ edgeOf: 'stock.top' }, { edgeOf: 'pocket1' }])
    expect(await p.breakAll()).toEqual([])
    const q = await part(first, clones, chamfer('clones1_2_pocket1'))
    expect((await q.list()).edges).toEqual([
      { edgeOf: 'stock.top' },
      { edgeOf: 'clones1_3_pocket1' },
    ])
    expect(await q.breakAll()).toEqual([])
  })

  it('a fillet’s: only what it can round', async () => {
    const p = await part(pocket(4, rect(75, 30, 20, 20)), [
      'drilling',
      { center: ['30', '30'], diameter: '6' },
    ])
    expect((await p.list({ form: 'fillet' })).edges.map((e) => e.edgeOf)).toEqual([
      'stock.top',
      'pocket1',
    ])
    expect((await p.list()).edges.map((e) => e.edgeOf)).toContain('drill1')
    expectErrCode(await p.d.dispatch('design.edge.list', { partId: 'nope' }, ui), 'input.malformed')
  })
})
