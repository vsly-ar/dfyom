// @module-tag heavy
// DF1317: a setup after one that cannot be generated: the export checks its moves with that metal
// still there and says so; Plan says it too. It was left unchecked without a word.
// Spec: docs/modes/safe-links.md#material-check-df224 (Earlier setup not known)
import { describe, expect, it, vi } from 'vitest'
import { fail } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { pocket, rect } from '../design/edge-break.fixture'

import { len } from '../library/library.fixture'
import { planOf, ui, type Features } from './left-out.fixture'
import { flat6 } from './plan.fixture'

const RULE = 'earlierUnknown'
/** Pocket 1 in the top, Pocket 2 on `on`, in its opening. */
const features = (on: string): Features => [
  ['plane.set', { hinge: 'vMin', angle: '15°' }],
  pocket(8, rect(50, 20, 60, 30, 5)),
  pocket(3, rect(50, on === 'stock.side[0]' ? 12 : 20, 30, 12, 3), { on }),
]
const tool = (d: string, flute: string) => ({
  ...flat6(),
  name: `Flat ${d}`,
  diameter: len(d),
  fluteLength: len(flute),
})

/** `split`: Pocket 2 in a second setup of the same face. */
async function planned(on: string, split = false) {
  const p = await planOf(features(on), {
    mill: false,
    thickness: '30',
    tools: [tool('40', '20'), tool('4', '3.5')],
  })
  const setups = () => p.d.doc.plans[p.planId]!.setups
  const of = (id: string) =>
    setups().flatMap((s) =>
      s.operations.filter((o) => o.designOperationIds.includes(id)).map((op) => ({ op, setup: s })),
    )[0]!
  if (split)
    await p.run('plan.setup.split', {
      setupId: of('pocket2').setup.id,
      planOperationIds: [of('pocket2').op.id],
    })
  const cutWith = async (id: string, d: string) => {
    const { items } = expectOk(p.d.query('library.tool.list', {}, ui)).value as {
      items: { id: string; name: string }[]
    }
    const toolLibraryItemId = items.find((t) => t.name === `Flat ${d}`)!.id
    const planOperationId = of(id).op.id
    await p.run('plan.tool.assign', { planOperationId, toolLibraryItemId })
    const overrides = { spindleSpeed: '12000', feedRate: '900', plungeRate: '300' }
    await p.run('plan.operation.update', { planOperationId, passes: [{ feeds: { overrides } }] })
  }
  const said = async (id: string) => ({
    exported: expectOk(await p.exportedSetup(of(id).setup.id)).warnings.filter(
      (w) => w.rule === RULE,
    ),
    plan: p.findings().filter((w) => w.rule === RULE),
  })
  return { p, of, cutWith, said, export: (id: string) => p.exportedSetup(of(id).setup.id) }
}

describe('a setup after one that cannot be generated (DF1317)', () => {
  // the setup cut first fails: the top one before a tilted one, the bottom one before the top one
  it.each([
    ['plane1', 'pocket1', 'pocket2'],
    ['stock.bottom', 'pocket2', 'pocket1'],
  ])(
    'with a pocket on %s: the export and Plan say it',
    async (on, failing, exported) => {
      const p = await planned(on)
      expect(await p.said(exported)).toEqual({ exported: [], plan: [] })
      // too wide for the pocket's corners
      await p.cutWith(failing, '40')
      const { exported: warned, plan } = await p.said(exported)
      const { op, setup } = p.of(failing)
      const own = p.of(exported).setup
      const name = failing === 'pocket1' ? 'Pocket 1' : 'Pocket 2'
      for (const found of [warned, plan]) {
        expect(found).toMatchObject([
          { severity: 'warning', params: { setupId: own.id, operations: op.id } },
        ])
        expect(found[0]!.message).toContain(
          `${own.name}: ${name} in ${setup.name} cannot be generated`,
        )
      }
    },
    60_000,
  )

  it('a move into that metal is refused, and the refusal names the operation', async () => {
    const p = await planned('pocket1.floor', true)
    await p.cutWith('pocket2', '4')
    expect(await p.said('pocket2')).toEqual({ exported: [], plan: [] })
    await p.cutWith('pocket1', '40')
    const e = (await p.export('pocket2')).unwrapErr()
    expect(e.code).toBe('plan.travel.collision')
    expect(e.message).toMatch(/^Pocket 2: .*Pocket 1 in .* cannot be generated/)
  }, 60_000)

  it('a setup that does not count on it is checked as ever, without a word', async () => {
    const p = await planned('stock.side[0]')
    await p.cutWith('pocket1', '40')
    expect(await p.said('pocket2')).toEqual({ exported: [], plan: [] })
  }, 60_000)

  // DF1335: the values resolve, the generator gives up
  it('one whose generation fails: Plan says it from then on, until it is generated', async () => {
    const { p, of } = await planned('stock.bottom')
    const said = () => p.findings().filter((w) => w.rule === RULE)
    const { op } = of('pocket2')
    const run = p.workers.run.bind(p.workers)
    const broken = vi
      .spyOn(p.workers, 'run')
      .mockImplementation((task, input, ctl) =>
        task.name === 'toolpath.generate' && JSON.stringify(input).includes('"pocket2"')
          ? Promise.resolve(fail('geometry.evaluation', 'no rings'))
          : run(task, input, ctl),
      )
    expect(said()).toEqual([])
    const outcomes = await p.generate()
    expect(outcomes.filter((x) => x.status === 'failed')).toMatchObject([
      { planOperationId: op.id },
    ])
    expect(said()).toMatchObject([
      { severity: 'warning', params: { setupId: of('pocket1').setup.id, operations: op.id } },
    ])
    broken.mockRestore()
    await p.generate()
    expect(said()).toEqual([])
  }, 60_000)
})
