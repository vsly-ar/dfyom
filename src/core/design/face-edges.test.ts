// DF1272: the edges "Chamfer all edges" and `design.edge.list` offer are those the part has:
// headless, with the real solid. Whatever is listed gives a bevel without a finding.
// Doc: docs/conventions/ui.md#pick-edges-eb3
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from './edge-break.fixture'
import { len } from '../library/library.fixture'
import { flat6 } from '../plan/plan.fixture'
import { planOf, ui } from '../plan/left-out.fixture'

type Features = Parameters<typeof planOf>[0]
type Listed = { edges: { edgeOf: string }[]; leftOut: { edgeOf: string; reason: string }[] }

async function setup(features: Features, options?: Parameters<typeof planOf>[1]) {
  const p = await planOf(features, options)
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

const part = (...features: Features) => setup(features)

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
    // FT12: a face the part does not have is no face without edges
    const e = expectErrCode(
      await p.d.dispatch('design.edge.list', { partId: p.partId, on: 'top' }, ui),
      'input.malformed',
    )
    expect(e.message).toContain('valid: stock.top, stock.bottom')
  })

  describe('the far edge of a blind cut (DF1271)', () => {
    /** From below a wide pocket 6 deep; from the top two blind cuts into it and one that is not. */
    const blind: Features = [
      pocket(6, rect(45, 30, 80, 40, 3), { on: 'stock.bottom' }),
      pocket(7, rect(40, 30, 16, 12, 3)),
      ['drilling', { center: ['65', '26'], diameter: '8', bottom: 'flat', depth: '7' }],
      pocket(7, { kind: 'circle', center: ['18', '30'], diameter: '7' } as never),
      pocket(4, rect(92, 30, 8, 12, 3)),
    ]
    const thin = (...f: Features) => setup(f, { thickness: '12' })
    const FAR = ['pocket2', 'drill1', 'pocket3']

    it('is listed with its face, where the part has it, and gives a bevel at that floor', async () => {
      const p = await thin(...blind)
      const { edges, leftOut } = await p.list({ on: 'stock.bottom' })
      expect(edges).toEqual([
        { edgeOf: 'stock.bottom' },
        { edgeOf: 'pocket1' },
        ...FAR.map((edgeOf) => ({ edgeOf, on: 'stock.bottom' })),
      ])
      // the pocket that ends in the material has none: not even left out
      expect(leftOut).toEqual([])
      expect(await p.breakAll({ on: 'stock.bottom' })).toEqual([])
      const { breaks } = expectOk(
        await p.evaluations.evaluate(p.partId, new AbortController().signal),
      ).evaluation!
      const z = breaks.slice(-3).map((b) => b.runs!.flatMap((r) => r.points.map((q) => q[2])))
      for (const heights of z) for (const h of heights) expect(h).toBeCloseTo(-6, 2)
    })

    it('the target keeps its face; without one it is the near edge', async () => {
      const p = await thin(...blind)
      const add = async (target: object) => {
        const r = expectOk(
          await p.d.dispatch(
            'design.edgeBreak.add',
            { partId: p.partId, on: 'stock.bottom', targets: [target] },
            ui,
          ),
        ).value as { featureId: string }
        const own = () =>
          p.d.doc.parts[p.partId]!.operations.find((o) => o.featureId === r.featureId)
        expect(own()).toBeDefined()
        expectOk(
          await p.d.dispatch(
            'design.edgeBreak.update',
            { partId: p.partId, featureId: r.featureId, width: '0.4' },
            ui,
          ),
        )
        return own()?.on ?? 'stock.top'
      }
      expect(await add({ edgeOf: 'pocket2', on: 'stock.bottom' })).toBe('stock.bottom')
      expect(await add({ edgeOf: 'pocket2' })).toBe('stock.top')
    })

    const wide = pocket(6, rect(50, 30, 94, 50, 3), { on: 'stock.bottom' })
    /** `features` with every far edge from below broken: the evaluation, the exported bottom. */
    const cut = async (features: Features, form = 'chamfer') => {
      const p = await thin(...features)
      const targets = (await p.list({ on: 'stock.bottom', form })).edges.filter((e) => 'on' in e)
      const size = form === 'fillet' ? { radius: '1' } : {}
      const q = await planOf(
        [...features, ['edgeBreak', { on: 'stock.bottom', form, ...size, targets }]],
        {
          thickness: '12',
          tools: [{ ...flat6(), name: 'Ball 4', type: 'ballEndMill', diameter: len('4') }],
        },
      )
      await q.evaluate()
      const { breaks, warnings } = expectOk(
        await q.evaluations.evaluate(q.partId, new AbortController().signal),
      ).evaluation!
      expect(warnings.filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
      expect(q.findings().filter((w) => w.severity === 'error')).toEqual([])
      const program = (await q.export()).at(-1)!
      return { targets, breaks, broken: program.slice(program.lastIndexOf('(Tool change to')) }
    }
    /** The extent of a program in X. */
    const reach = (program: string) => {
      const all = (w: string) =>
        [...program.matchAll(new RegExp(`${w}(-?[\\d.]+)`, 'g'))].map((m) => Number(m[1]))
      const x = all('X')
      return [Math.min(...x), Math.max(...x)]
    }

    it('of a Clones source stands for its copies’, a mirrored one’s too (DF1274)', async () => {
      const turned = { ...rect(25, 22, 20, 10, 3), rotation: '20°' }
      for (const row of [
        { kind: 'offset', count: 1, du: '50', dv: '0' },
        { kind: 'mirror', flip: 'u', at: '50' },
      ]) {
        const { targets, breaks, broken } = await cut([
          wide,
          pocket(7, turned),
          ['clones', { source: { operationIds: ['pocket2'] }, rows: [row] }],
        ])
        expect(targets).toEqual([{ edgeOf: 'pocket2', on: 'stock.bottom' }])
        expect(breaks.map((b) => b.operation)).toEqual([
          'edgeBreak1_edge1',
          'edgeBreak1_edge1_clones1n2',
        ])
        const length = (b: (typeof breaks)[number]) => b.runs!.reduce((sum, r) => sum + r.length, 0)
        expect(length(breaks[1]!)).toBeCloseTo(length(breaks[0]!), 3)
        // both are cut, as far from one end of the stock as from the other
        const [from, to] = reach(broken)
        expect(from! + to!).toBeCloseTo(100, 0)
        expect(broken).toMatch(/\nG1 Z-1 /)
      }
    })

    it('is rounded by a fillet, a drilling’s left to a chamfer', async () => {
      const { targets, breaks, broken } = await cut(
        [
          wide,
          pocket(7, rect(30, 30, 16, 12, 3)),
          ['drilling', { center: ['70', '30'], diameter: '8', bottom: 'flat', depth: '7' }],
        ],
        'fillet',
      )
      expect(targets).toEqual([{ edgeOf: 'pocket2', on: 'stock.bottom' }])
      expect(breaks.map((b) => b.runs?.length)).toEqual([8])
      // the ball's last pass, half its Ø below the arc's centre, touches the wall
      expect(broken).toMatch(/\nG1 Z-3 F\d+\nX35 F\d+\nG3 X36 /)
    })

    it('of a drill point is there once the full diameter is through (DF1275)', async () => {
      const far = async (depth: string) => {
        const p = await thin(wide, [
          'drilling',
          { center: ['70', '30'], diameter: '8', bottom: 'drillPoint', depth },
        ])
        return (await p.list({ on: 'stock.bottom' })).edges.filter((e) => e.edgeOf === 'drill1')
      }
      expect(await far('5')).toEqual([])
      expect(await far('7')).toEqual([{ edgeOf: 'drill1', on: 'stock.bottom' }])
    })

    it('is cut in the plan from the other side, after its operation, and exports', async () => {
      const q = await planOf(
        [
          ...blind,
          [
            'edgeBreak',
            {
              on: 'stock.bottom',
              targets: FAR.map((edgeOf) => ({ edgeOf, on: 'stock.bottom' })),
            },
          ],
        ],
        { thickness: '12' },
      )
      const { setups } = q.d.doc.plans[q.planId]!
      const at = (id: string) =>
        setups.findIndex((s) => s.operations.some((o) => o.designOperationIds.includes(id)))
      for (const id of FAR) expect(at('edgeBreak1_edge1')).toBeGreaterThan(at(id))
      // DF1273: the top first saves the second bottom setup
      expect(setups.map((x) => x.name)).toEqual(['Top', 'Bottom'])
      expect(at('pocket1')).toBe(1)
      const bottom = setups[1]!.operations.flatMap((o) => o.designOperationIds)
      expect(bottom.indexOf('edgeBreak1_edge1')).toBeGreaterThan(bottom.indexOf('pocket1'))
      await q.evaluate()
      const last = (await q.export()).at(-1)!
      // from below at the lower floor, mirrored: 26 mm from the front is 34 mm from the back
      expect(last).toMatch(/\nX65 Y30\.5\nZ-4\nG1 Z-6 /)
      expect(last).toMatch(/\nX18 Y27\n/)
      expect(Math.min(...[...last.matchAll(/Z(-[\d.]+)/g)].map((m) => Number(m[1])))).toBe(-7)
      expect(q.findings().filter((w) => w.severity === 'error')).toEqual([])
    })
  })
})
